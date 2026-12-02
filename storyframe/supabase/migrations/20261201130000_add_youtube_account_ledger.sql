-- D1-D5 per-account discovery fairness ledger.
-- The global quota ledger in migration 41 bounds the project; this table
-- bounds one account's share: four new batches/day, one refresh/day, ten
-- minutes between batches, and one search in flight. The search holder is
-- leased so a crashed process cannot block the account forever.
-- Service-role only: this is an operational ledger, not user data.
create table if not exists public.youtube_discovery_account_ledger (
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  batches integer not null default 0 check (batches >= 0),
  refreshes integer not null default 0 check (refreshes >= 0),
  last_batch_at timestamptz,
  search_holder uuid,
  search_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (owner_id, day)
);

alter table public.youtube_discovery_account_ledger enable row level security;
revoke all on public.youtube_discovery_account_ledger from anon, authenticated;
grant select on public.youtube_discovery_account_ledger to service_role;

-- One statement reserves a batch, enforces the gap, and claims the search
-- lease. A live search holder or a full/gapped day refuses without changing
-- any counter, so two instances cannot both take the account's last slot.
create or replace function public.reserve_youtube_discovery_batch(
  p_owner_id uuid,
  p_day date,
  p_limit integer,
  p_min_gap_seconds integer,
  p_holder uuid,
  p_search_ttl_seconds integer,
  p_now timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reserved boolean;
begin
  if p_limit < 1
     or p_min_gap_seconds < 0
     or p_search_ttl_seconds < 1
     or p_holder is null
     or p_now is null then
    return false;
  end if;

  insert into public.youtube_discovery_account_ledger
    (owner_id, day, batches, last_batch_at, search_holder, search_expires_at, updated_at)
  values
    (p_owner_id, p_day, 1, p_now, p_holder,
     p_now + make_interval(secs => p_search_ttl_seconds), p_now)
  on conflict (owner_id, day) do update
    set batches = public.youtube_discovery_account_ledger.batches + 1,
        last_batch_at = p_now,
        search_holder = p_holder,
        search_expires_at = p_now + make_interval(secs => p_search_ttl_seconds),
        updated_at = p_now
    where public.youtube_discovery_account_ledger.batches < p_limit
      and (
        public.youtube_discovery_account_ledger.last_batch_at is null
        or public.youtube_discovery_account_ledger.last_batch_at
           <= p_now - make_interval(secs => p_min_gap_seconds)
      )
      and (
        public.youtube_discovery_account_ledger.search_holder is null
        or public.youtube_discovery_account_ledger.search_expires_at is null
        or public.youtube_discovery_account_ledger.search_expires_at <= p_now
      )
  returning true into v_reserved;

  return coalesce(v_reserved, false);
end;
$$;

create or replace function public.reserve_youtube_discovery_refresh(
  p_owner_id uuid,
  p_day date,
  p_limit integer,
  p_now timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reserved boolean;
begin
  if p_limit < 1 or p_now is null then
    return false;
  end if;

  insert into public.youtube_discovery_account_ledger
    (owner_id, day, refreshes, updated_at)
  values (p_owner_id, p_day, 1, p_now)
  on conflict (owner_id, day) do update
    set refreshes = public.youtube_discovery_account_ledger.refreshes + 1,
        updated_at = p_now
    where public.youtube_discovery_account_ledger.refreshes < p_limit
  returning true into v_reserved;

  return coalesce(v_reserved, false);
end;
$$;

-- Only the holder that claimed the search can release it; a stale process
-- cannot clear a newer holder's lease.
create or replace function public.release_youtube_discovery_search(
  p_owner_id uuid,
  p_day date,
  p_holder uuid
)
returns void
language sql
security definer
set search_path = public
as $$
  update public.youtube_discovery_account_ledger
     set search_holder = null,
         search_expires_at = null,
         updated_at = now()
   where owner_id = p_owner_id
     and day = p_day
     and search_holder = p_holder;
$$;

-- A provider call that throws produced no evidence, so refund the batch slot
-- it reserved. Only the attempt that still holds the search lease may refund,
-- so a stale process cannot decrement a newer attempt's count; the adapter
-- releases that lease separately. The batch's last_batch_at is intentionally
-- kept: the ten-minute gap still protects the search bucket after a retry.
-- The quota reservations are not refunded.
create or replace function public.release_youtube_discovery_batch(
  p_owner_id uuid,
  p_day date,
  p_holder uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released boolean;
begin
  update public.youtube_discovery_account_ledger
     set batches = batches - 1,
         updated_at = now()
   where owner_id = p_owner_id
     and day = p_day
     and batches > 0
     and search_holder = p_holder
  returning true into v_released;

  return coalesce(v_released, false);
end;
$$;

-- A failed refresh re-reads no evidence, so refund its slot. The refresh cap is
-- one per day, and only a successful reservation reaches the release path, so
-- this cannot be called twice for the same reservation.
create or replace function public.release_youtube_discovery_refresh(
  p_owner_id uuid,
  p_day date
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released boolean;
begin
  update public.youtube_discovery_account_ledger
     set refreshes = refreshes - 1,
         updated_at = now()
   where owner_id = p_owner_id
     and day = p_day
     and refreshes > 0
  returning true into v_released;

  return coalesce(v_released, false);
end;
$$;

revoke all on function public.reserve_youtube_discovery_batch(uuid, date, integer, integer, uuid, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.reserve_youtube_discovery_batch(uuid, date, integer, integer, uuid, integer, timestamptz)
  to service_role;

revoke all on function public.reserve_youtube_discovery_refresh(uuid, date, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.reserve_youtube_discovery_refresh(uuid, date, integer, timestamptz)
  to service_role;

revoke all on function public.release_youtube_discovery_search(uuid, date, uuid)
  from public, anon, authenticated;
grant execute on function public.release_youtube_discovery_search(uuid, date, uuid)
  to service_role;

revoke all on function public.release_youtube_discovery_batch(uuid, date, uuid)
  from public, anon, authenticated;
grant execute on function public.release_youtube_discovery_batch(uuid, date, uuid)
  to service_role;

revoke all on function public.release_youtube_discovery_refresh(uuid, date)
  from public, anon, authenticated;
grant execute on function public.release_youtube_discovery_refresh(uuid, date)
  to service_role;
