-- Phase 11: a selected concept exports three controlled hook variants.
--
-- The original one-live-export indexes allowed exactly one row per project.
-- Each variant now reserves its own slot 0..2, so a batch can submit all three
-- without a normal export racing it, while a fourth live row is still refused.
-- Existing rows take slot 0, preserving the one-live guarantee for plain exports.

alter table public.render_snapshots
  add column if not exists variant_index integer not null default 0
    check (variant_index between 0 and 2);

alter table public.provider_jobs
  add column if not exists variant_index integer not null default 0
    check (variant_index between 0 and 2);

drop index if exists public.render_snapshots_export_pending_key;
create unique index if not exists render_snapshots_export_pending_key
  on public.render_snapshots (project_id, variant_index)
  where kind = 'video-export' and status = 'pending';

drop index if exists public.provider_jobs_export_live_key;
create unique index if not exists provider_jobs_export_live_key
  on public.provider_jobs (project_id, variant_index)
  where kind = 'video-export' and status in ('queued', 'running');
