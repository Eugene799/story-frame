-- Phase 12C: reviewable clip proposals pinned to one transcript revision.
--
-- The model is never allowed to write a quote or a source time. The server
-- copies a contiguous cue range into these columns and derives the exact
-- boundaries, so a proposal cannot contain invented spoken words. Every row
-- remains attached to the immutable revision it was generated from; a later
-- correction does not rewrite the proposal's evidence.
--
-- Proposals are review material, not an accepted edit. They are append-only
-- from the service role: no update grant and no browser access.

create table if not exists public.footage_clip_proposals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  footage_id uuid not null references public.footage_sources (id) on delete cascade,
  transcript_id uuid not null references public.footage_transcripts (id) on delete cascade,
  transcript_revision integer not null check (transcript_revision > 0),
  transcript_sha256 text not null check (transcript_sha256 ~ '^[0-9a-f]{64}$'),
  start_cue_id text not null check (char_length(start_cue_id) between 1 and 128),
  end_cue_id text not null check (char_length(end_cue_id) between 1 and 128),
  start_seconds numeric(12, 3) not null check (start_seconds >= 0),
  end_seconds numeric(12, 3) not null check (end_seconds > start_seconds and end_seconds <= 600),
  quote text not null check (char_length(quote) between 1 and 12000),
  heading text not null check (char_length(heading) between 1 and 160),
  rationale text not null check (char_length(rationale) between 1 and 800),
  warnings jsonb not null check (jsonb_typeof(warnings) = 'array'),
  model_id text not null check (char_length(model_id) between 1 and 120),
  created_at timestamptz not null default now(),
  foreign key (transcript_id, transcript_revision)
    references public.footage_transcript_revisions (transcript_id, revision)
    on delete cascade
);

create index if not exists footage_clip_proposals_owner_project_idx
  on public.footage_clip_proposals (owner_id, project_id, footage_id, created_at asc);

alter table public.footage_clip_proposals enable row level security;
revoke all on public.footage_clip_proposals from anon, authenticated;
grant select, insert, delete on public.footage_clip_proposals to service_role;
