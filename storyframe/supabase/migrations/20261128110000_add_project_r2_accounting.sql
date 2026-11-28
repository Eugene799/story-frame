-- Phase 14 slice 3: project-attributable R2 storage and operation accounting.
--
-- R2 bills storage and operations at the account level, while StoryFrame owns
-- media by project. This migration keeps two pieces of evidence:
--
--   1. The object lifetimes already in media_metadata, which give each project's
--      share of Standard-class GB-months.
--   2. An append-only r2_usage ledger for operations whose project attribution
--      is known to the server (media completion, playback-URL issuance).
--
-- Operations are estimates unless a server-observed call recorded otherwise.
-- The account-level free allowance is deliberately not allocated to projects;
-- the API reports gross project-attributable usage and a separate note.
--
-- Rates verified against https://developers.cloudflare.com/r2/pricing on
-- 2026-11-28. Egress and DeleteObject/DeleteBucket/AbortMultipartUpload are free
-- and therefore have no rows.

alter table public.provider_rate_card
  drop constraint if exists provider_rate_card_unit_check;

alter table public.provider_rate_card
  add constraint provider_rate_card_unit_check
  check (unit in ('token', 'image', 'character', 'credit', 'second', 'gb_month', 'operation'));

insert into public.provider_rate_card
  (provider, model_key, unit, rate_usd, rate_status, rate_version, effective_from, source_url, verified_on, notes)
values
  (
    'r2', 'standard', 'gb_month', 0.015, 'fixed',
    'r2-standard-2026-11-28', '2026-11-28T00:00:00Z',
    'https://developers.cloudflare.com/r2/pricing', '2026-11-28',
    'Standard storage list rate of $0.015 per GB-month; account-level free tier is 10 GB-months/month.'
  ),
  (
    'r2', 'class-a', 'operation', 0.0000045, 'fixed',
    'r2-standard-2026-11-28', '2026-11-28T00:00:00Z',
    'https://developers.cloudflare.com/r2/pricing', '2026-11-28',
    'Class A list rate of $4.50 per million requests (PutObject, ListObjects, multipart, copies).'
  ),
  (
    'r2', 'class-b', 'operation', 0.00000036, 'fixed',
    'r2-standard-2026-11-28', '2026-11-28T00:00:00Z',
    'https://developers.cloudflare.com/r2/pricing', '2026-11-28',
    'Class B list rate of $0.36 per million requests (GetObject, HeadObject, bucket info).'
  )
on conflict (provider, model_key, unit, effective_from) do nothing;

-- Append-only and server-written. project_id goes null when its project is
-- deleted so the row cannot be re-attributed; media_id does the same for an
-- object that was retained or removed.
create table if not exists public.r2_usage (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  media_id uuid references public.media_metadata (id) on delete set null,
  object_key text check (object_key is null or char_length(object_key) <= 512),
  operation_class text not null check (operation_class in ('a', 'b')),
  operation text not null check (operation in ('put_object', 'head_object', 'get_object')),
  quantity integer not null check (quantity > 0),
  source text not null
    check (source in ('media_lifecycle', 'playback_url', 'server_observed')),
  is_estimated boolean not null default true,
  rate_version text not null check (char_length(rate_version) between 1 and 120),
  -- Lifecycle writes are idempotent; playback rows intentionally have no key.
  dedupe_key text unique,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists r2_usage_owner_project_idx
  on public.r2_usage (owner_id, project_id, occurred_at desc);

alter table public.r2_usage enable row level security;
revoke all on public.r2_usage from anon, authenticated;
grant select, insert on public.r2_usage to service_role;

-- Standard-class storage attributable to a project, accrued as byte-time over
-- a 30-day month. A ready object accrues until now; a deleted object stops at
-- deleted_at. This is a current valuation, not a daily provider invoice.
create or replace view public.project_r2_storage
with (security_invoker = true) as
with lifetimes as (
  select
    media.owner_id,
    media.project_id,
    media.byte_size,
    case when media.status = 'ready' then media.byte_size else 0 end as current_bytes,
    greatest(
      extract(
        epoch from (
          coalesce(media.deleted_at, now()) - coalesce(media.ready_at, media.created_at)
        )
      ),
      0::numeric
    ) as stored_seconds
  from public.media_metadata media
  where media.status in ('ready', 'deleted')
    and media.byte_size > 0
),
totals as (
  select
    owner_id,
    project_id,
    sum(current_bytes)::bigint as storage_bytes,
    sum(byte_size::numeric * stored_seconds) as byte_seconds
  from lifetimes
  group by owner_id, project_id
)
select
  totals.owner_id,
  totals.project_id,
  totals.storage_bytes,
  round(totals.byte_seconds / (1000000000::numeric * 2592000), 9) as gb_month,
  card.rate_version,
  card.rate_usd,
  case
    when card.rate_usd is null then null
    else round(
      totals.byte_seconds / (1000000000::numeric * 2592000) * card.rate_usd,
      9
    )
  end as usd_estimate,
  now() as as_of
from totals
left join lateral (
  select price.rate_version, price.rate_usd
  from public.provider_rate_card price
  where price.provider = 'r2'
    and price.unit = 'gb_month'
    and price.model_key = 'standard'
    and price.effective_from <= now()
  order by price.effective_from desc
  limit 1
) card on true;

revoke all on public.project_r2_storage from anon, authenticated;
grant select on public.project_r2_storage to service_role;

-- Gross operation totals per project and class. `estimated` is true when any
-- contributing row was an estimate. Playback presigns count as estimates
-- because the signed URL may or may not be redeemed. USD comes from the exact
-- rate-card version recorded on each row, so a later price change cannot
-- reprice historical operations.
create or replace view public.project_r2_operations
with (security_invoker = true) as
select
  usage.owner_id,
  usage.project_id,
  usage.operation_class,
  sum(usage.quantity)::bigint as quantity,
  round(sum(usage.quantity * card.rate_usd), 9) as usd_estimate,
  bool_or(usage.is_estimated) as estimated,
  max(usage.rate_version) as rate_version
from public.r2_usage usage
left join lateral (
  select price.rate_usd
  from public.provider_rate_card price
  where price.provider = 'r2'
    and price.unit = 'operation'
    and price.rate_version = usage.rate_version
    and price.model_key = case usage.operation_class when 'a' then 'class-a' else 'class-b' end
  order by price.effective_from desc
  limit 1
) card on true
where usage.project_id is not null
group by usage.owner_id, usage.project_id, usage.operation_class;

revoke all on public.project_r2_operations from anon, authenticated;
grant select on public.project_r2_operations to service_role;
