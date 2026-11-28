-- Phase 14 slice 2: effective-dated provider prices and per-provider spend.
--
-- The ledgers already carry the amount they counted, and the image, narration,
-- video, and lip-sync rows carry their own rate version. This migration adds a
-- small, server-only rate card for the nominal price behind those units, then
-- annotates every spend row with the provider/model that produced it and the
-- card row effective at that row's timestamp.
--
-- A rate card row is immutable history. A new price is inserted with a later
-- effective_from; the spend view picks the latest matching row, preferring an
-- exact model over a provider-wide `*` row. No card is synthesized for a
-- provider/model/unit that was never verified.

create table if not exists public.provider_rate_card (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (char_length(provider) between 1 and 64),
  model_key text not null check (char_length(model_key) between 1 and 200),
  unit text not null check (unit in ('token', 'image', 'character', 'credit', 'second')),
  -- Null is deliberate for variable, provider-unit, and unpriced rows.
  rate_usd numeric(18, 9) check (rate_usd is null or rate_usd >= 0),
  rate_status text not null
    check (rate_status in ('fixed', 'estimated', 'variable', 'provider_unit', 'unpriced')),
  constraint provider_rate_card_fixed_rate_check
    check (rate_status not in ('fixed', 'estimated') or rate_usd is not null),
  rate_version text not null check (char_length(rate_version) between 1 and 120),
  effective_from timestamptz not null,
  source_url text check (source_url is null or char_length(source_url) <= 1000),
  verified_on date,
  notes text check (notes is null or char_length(notes) <= 1000),
  created_at timestamptz not null default now(),
  unique (provider, model_key, unit, effective_from)
);

create index if not exists provider_rate_card_lookup_idx
  on public.provider_rate_card (provider, unit, model_key, effective_from desc);

alter table public.provider_rate_card enable row level security;
revoke all on public.provider_rate_card from anon, authenticated;
grant select, insert on public.provider_rate_card to service_role;

-- Current verified rows. These mirror the rate versions already written by the
-- provider adapters; providers with no published USD conversion are explicit
-- `variable`, `provider_unit`, or `unpriced`, never zero.
insert into public.provider_rate_card
  (provider, model_key, unit, rate_usd, rate_status, rate_version, effective_from, source_url, verified_on, notes)
values
  (
    'ollama', '*', 'token', null, 'unpriced', 'ollama-unpriced-2026-11-28',
    '2026-11-28T00:00:00Z', null, null,
    'No verified USD token price was available; planning usage remains unpriced.'
  ),
  (
    'cloudflare', 'cloudflare:flux-1-schnell', 'image', null, 'variable',
    'cloudflare-flux-schnell-2026-11-25', '2026-11-25T00:00:00Z',
    'https://developers.cloudflare.com/workers-ai/platform/pricing', '2026-11-25',
    'Billed per 512x512 tile plus steps; the image row carries the calculated USD.'
  ),
  (
    'leonardo', 'leonardo:phoenix-1.0', 'image', null, 'provider_unit',
    'leonardo-phoenix-1.0-2026-11-25', '2026-11-25T00:00:00Z',
    'https://docs.leonardo.ai/docs/pricing-and-plans-faq', '2026-11-25',
    'Billed in API credits by model and parameters; no USD per-image rate is published.'
  ),
  (
    'deepgram', 'aura-2', 'character', 0.00003, 'fixed',
    'deepgram-aura-2-2026-11-25', '2026-11-25T00:00:00Z',
    'https://deepgram.com/pricing', '2026-11-25',
    'Aura-2 list rate of $0.03 per 1,000 characters.'
  ),
  (
    'json2video', 'video-export', 'credit', null, 'provider_unit',
    'json2video-2026-11-25', '2026-11-25T00:00:00Z',
    'https://json2video.com/pricing/', '2026-11-25',
    'Renders are billed in provider credits; no credits-to-USD rate is published.'
  ),
  (
    'everypixel', 'lipsync', 'second', 0.0075, 'estimated',
    'everypixel-lipsync-2026-11', '2026-11-25T00:00:00Z',
    'https://www.everypixel.com/lipsync', '2026-11-25',
    'Published floor of $0.0075 per output second at 720p; lower resolutions are cheaper but unpublished.'
  )
on conflict (provider, model_key, unit, effective_from) do nothing;

-- Preserve the original leading columns and append provenance at the end so
-- existing consumers of project_spend keep their shape.
create or replace view public.project_spend
with (security_invoker = true) as
select
  ledger.owner_id,
  ledger.project_id,
  ledger.state,
  ledger.usd_counted,
  ledger.actual_usd,
  ledger.unpriced_quantity,
  ledger.unit,
  ledger.provider,
  ledger.model_key,
  ledger.rate_version,
  card.rate_version as rate_card_version,
  coalesce(card.rate_status, 'unpriced') as rate_status,
  card.rate_usd,
  ledger.occurred_at
from (
  select
    user_id as owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end as state,
    null::numeric(12, 6) as usd_counted,
    null::numeric(12, 6) as actual_usd,
    (coalesce(prompt_eval_count, 0) + coalesce(eval_count, 0))::numeric as unpriced_quantity,
    'token'::text as unit,
    'ollama'::text as provider,
    coalesce(returned_model, configured_model, model_id)::text as model_key,
    'unpriced'::text as rate_version,
    created_at as occurred_at
  from public.ai_usage
  where project_id is not null

  union all
  select
    owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end,
    coalesce(actual_usd, estimated_usd),
    actual_usd,
    case when coalesce(actual_usd, estimated_usd) is null then 1::numeric end,
    'image'::text,
    provider,
    model_key,
    rate_version,
    created_at
  from public.image_generations
  where project_id is not null

  union all
  select
    owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end,
    cost_usd,
    case when status = 'pending' then null else cost_usd end,
    null::numeric,
    'character'::text,
    'deepgram'::text,
    'aura-2'::text,
    rate_version,
    created_at
  from public.narration_usage
  where project_id is not null

  union all
  select
    owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end,
    null::numeric(12, 6),
    null::numeric(12, 6),
    credits_counted,
    'credit'::text,
    'json2video'::text,
    'video-export'::text,
    rate_version,
    created_at
  from public.video_usage
  where project_id is not null

  union all
  select
    owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end,
    usd_estimate,
    null::numeric(12, 6),
    case when usd_estimate is null then seconds_counted end,
    'second'::text,
    'everypixel'::text,
    'lipsync'::text,
    rate_version,
    created_at
  from public.lipsync_usage
  where project_id is not null
) as ledger
left join lateral (
  select price.rate_version, price.rate_status, price.rate_usd
  from public.provider_rate_card price
  where price.provider = ledger.provider
    and price.unit = ledger.unit
    and (price.model_key = ledger.model_key or price.model_key = '*')
    and price.effective_from <= ledger.occurred_at
  order by (price.model_key = ledger.model_key) desc, price.effective_from desc
  limit 1
) as card on true;

create or replace view public.project_spend_breakdown
with (security_invoker = true) as
select
  owner_id,
  project_id,
  provider,
  model_key,
  unit,
  rate_version,
  rate_card_version,
  rate_status,
  rate_usd,
  coalesce(sum(usd_counted), 0) as committed_usd,
  coalesce(sum(case when state = 'reserved' then usd_counted else 0 end), 0) as reserved_usd,
  coalesce(sum(case when state = 'settled' then actual_usd else 0 end), 0) as actual_usd,
  coalesce(sum(unpriced_quantity), 0) as unpriced_quantity,
  count(*)::integer as events
from public.project_spend
group by
  owner_id, project_id, provider, model_key, unit, rate_version, rate_card_version, rate_status, rate_usd;

revoke all on public.project_spend_breakdown from anon, authenticated;
grant select on public.project_spend_breakdown to service_role;
