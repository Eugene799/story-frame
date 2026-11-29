-- Phase 12D/12E: reviewed footage ranges become exported clips.
--
-- Clip exports reuse render_snapshots, provider_jobs, and video_usage so the
-- existing durable job sweep, credit reservation, project spend view, and
-- account deletion behavior all apply. The new columns preserve the exact
-- transcript revision, cue-derived source range, framing, captions, and source
-- manifest that produced each MP4.

-- Recreate the kind checks so existing rows and the generic/video-export paths
-- keep working while the new clip rows are admitted. The DO block avoids relying
-- on the auto-generated constraint names.
do $$
declare
  existing record;
begin
  for existing in
    select conname
      from pg_constraint
     where conrelid = 'public.render_snapshots'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%kind%'
  loop
    execute format('alter table public.render_snapshots drop constraint %I', existing.conname);
  end loop;
end $$;

alter table public.render_snapshots
  add constraint render_snapshots_kind_check
  check (kind in ('snapshot', 'video-export', 'footage-clip'));

do $$
declare
  existing record;
begin
  for existing in
    select conname
      from pg_constraint
     where conrelid = 'public.provider_jobs'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%kind%'
  loop
    execute format('alter table public.provider_jobs drop constraint %I', existing.conname);
  end loop;
end $$;

alter table public.provider_jobs
  add constraint provider_jobs_kind_check
  check (kind in ('generic', 'video-export', 'footage-clip'));

alter table public.render_snapshots
  add column if not exists footage_id uuid references public.footage_sources (id) on delete set null,
  add column if not exists proposal_id uuid references public.footage_clip_proposals (id) on delete set null,
  add column if not exists transcript_revision integer
    check (transcript_revision is null or transcript_revision > 0),
  add column if not exists transcript_sha256 text
    check (transcript_sha256 is null or transcript_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists start_seconds numeric(12, 3)
    check (start_seconds is null or start_seconds >= 0),
  add column if not exists end_seconds numeric(12, 3)
    check (end_seconds is null or end_seconds > 0),
  add column if not exists framing text
    check (framing is null or framing in ('source', 'vertical', 'square', 'horizontal')),
  add column if not exists captions_enabled boolean not null default false,
  add column if not exists captions_srt text
    check (captions_srt is null or char_length(captions_srt) <= 2097152),
  add column if not exists manifest jsonb
    check (manifest is null or jsonb_typeof(manifest) = 'object');

-- A clip can be adjusted and retried, but only one pending export per proposal
-- exists at a time. A failed row does not block the retry, and a batch may have
-- one pending row per proposal.
create unique index if not exists render_snapshots_clip_pending_key
  on public.render_snapshots (project_id, proposal_id)
  where kind = 'footage-clip' and status = 'pending';

create index if not exists render_snapshots_clip_live_idx
  on public.render_snapshots (kind, status, created_at);

-- The source range must be coherent when present. Existing render kinds leave
-- these columns null, so the check is deliberately conditional.
alter table public.render_snapshots
  drop constraint if exists render_snapshots_clip_range_check;
alter table public.render_snapshots
  add constraint render_snapshots_clip_range_check
  check (
    kind <> 'footage-clip'
    or (
      footage_id is not null
      and proposal_id is not null
      and transcript_revision is not null
      and transcript_sha256 is not null
      and start_seconds is not null
      and end_seconds is not null
      and end_seconds > start_seconds
      and end_seconds - start_seconds <= 90
      and framing is not null
      and manifest is not null
    )
  );
