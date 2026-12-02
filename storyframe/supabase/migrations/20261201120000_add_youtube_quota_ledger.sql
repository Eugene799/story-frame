-- D1-D5 discovery quota ledger. YouTube resets Data API quota at midnight
-- Pacific Time, so the application supplies a Pacific-Time `day`; the database
-- only enforces the daily bucket and its atomic reservation.
--
-- Buckets: `search` counts `search.list` calls (Google's separate 100/day
-- bucket) and `units` counts shared non-search quota units. The application
-- reserves 20 search calls and 500 units from user traffic, so its user limits
-- are 80 and 9,500. Search calls do not consume the unit reserve. Upload and
-- Analytics buckets belong to Phase 20 and are intentionally not invented here.
--
-- The per-account fairness ledger and single-search lease live in migration 42.
-- Service-role only: both ledgers are operational state, not user data.

create table if not exists public.youtube_quota_ledger (
  day date not null,
  bucket text not null check (bucket in ('search', 'units')),
  used integer not null default 0 check (used >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, bucket)
);

alter table public.youtube_quota_ledger enable row level security;
revoke all on public.youtube_quota_ledger from anon, authenticated;
-- Writes go through the function below; the service role only needs to read.
grant select on public.youtube_quota_ledger to service_role;

-- A single statement is the whole concurrency story: the insert claims a fresh
-- day, and the conditional update keeps an existing day within its limit with
-- no read-then-write gap between server instances.
create or replace function public.reserve_youtube_quota(
  p_day date,
  p_bucket text,
  p_units integer,
  p_limit integer
)
returns integer
language sql
security definer
set search_path = public
as $$
  insert into public.youtube_quota_ledger (day, bucket, used)
  select p_day, p_bucket, p_units
  where p_units > 0 and p_units <= p_limit
  on conflict (day, bucket) do update
    set used = youtube_quota_ledger.used + excluded.used,
        updated_at = now()
    where youtube_quota_ledger.used + excluded.used <= p_limit
  returning used;
$$;

revoke all on function public.reserve_youtube_quota(date, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.reserve_youtube_quota(date, text, integer, integer)
  to service_role;
