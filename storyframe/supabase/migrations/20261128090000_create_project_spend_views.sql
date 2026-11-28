-- Phase 14 slice 1: read-only per-project spend views.
--
-- The existing ledgers already record every billable attempt before the provider
-- call. This migration does not add cost columns, rates, budgets, or writers;
-- it only normalizes those rows into a USD view and indexes the project lookups.
--
-- Planning and video have no published USD rate, so they contribute
-- `usd_counted = null` and an `unpriced_quantity` instead. Image, narration, and
-- lip sync contribute the USD they already store. A settled image row uses its
-- actual cost when known, otherwise its estimate; narration's calculated
-- `cost_usd` is both its reserve and its settled cost; lip sync currently has
-- only an estimate, so its actual stays null.
--
-- The views are server-side read models. `service_role` needs an explicit
-- select grant; the browser gets none.

create index if not exists ai_usage_project_spend_idx
  on public.ai_usage (project_id);
create index if not exists narration_usage_project_spend_idx
  on public.narration_usage (project_id);
create index if not exists video_usage_project_spend_idx
  on public.video_usage (project_id);
create index if not exists lipsync_usage_project_spend_idx
  on public.lipsync_usage (project_id);
-- image_generations already has (owner_id, project_id, created_at desc); the
-- spend reads are owner+project, so a second project-only index buys nothing.

create or replace view public.project_spend
with (security_invoker = true) as
select
  user_id as owner_id,
  project_id,
  case when status = 'pending' then 'reserved' else 'settled' end as state,
  null::numeric(12, 6) as usd_counted,
  null::numeric(12, 6) as actual_usd,
  (coalesce(prompt_eval_count, 0) + coalesce(eval_count, 0))::numeric as unpriced_quantity,
  'token'::text as unit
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
  'image'::text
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
  'character'::text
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
  'credit'::text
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
  'second'::text
from public.lipsync_usage
where project_id is not null;

create or replace view public.project_spend_totals
with (security_invoker = true) as
select
  owner_id,
  project_id,
  coalesce(sum(usd_counted), 0) as committed_usd,
  coalesce(sum(case when state = 'reserved' then usd_counted else 0 end), 0) as reserved_usd,
  coalesce(sum(case when state = 'settled' then actual_usd else 0 end), 0) as actual_usd,
  count(*) filter (where coalesce(unpriced_quantity, 0) > 0) as unpriced_events
from public.project_spend
group by owner_id, project_id;

create or replace view public.project_spend_unpriced
with (security_invoker = true) as
select
  owner_id,
  project_id,
  unit,
  sum(unpriced_quantity) as unpriced_quantity
from public.project_spend
where coalesce(unpriced_quantity, 0) > 0
group by owner_id, project_id, unit;

revoke all on public.project_spend from anon, authenticated;
revoke all on public.project_spend_totals from anon, authenticated;
revoke all on public.project_spend_unpriced from anon, authenticated;
grant select on public.project_spend to service_role;
grant select on public.project_spend_totals to service_role;
grant select on public.project_spend_unpriced to service_role;
