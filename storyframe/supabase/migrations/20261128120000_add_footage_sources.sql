-- Phase 12A: immutable footage sources.
--
-- The uploaded original is measured and fingerprinted after it is stored, then
-- copied to a server-chosen key that no presigned PUT can overwrite. This row is
-- written once; an UPDATE is refused by trigger, so the duration, dimensions,
-- and fingerprint cannot drift from the bytes they describe while a transcript
-- or clip still cites them.
--
-- `id` is the media id: playback and project deletion follow the existing media
-- paths. `unique (project_id, sha256)` makes identical bytes one source per
-- project; the server reuses the first row instead of storing a second copy.
-- The server gate admits H.264, constant-frame-rate, SDR sources with audio;
-- the codec check below keeps that policy in the table as well.

create table if not exists public.footage_sources (
  id uuid primary key references public.media_metadata (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  filename text not null check (char_length(filename) between 1 and 255),
  content_type text not null check (content_type in ('video/mp4', 'video/quicktime')),
  byte_size bigint not null check (byte_size > 0 and byte_size <= 2147483648),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  duration_seconds numeric(12, 3) not null
    check (duration_seconds > 0 and duration_seconds <= 600),
  width integer not null check (width > 0 and width <= 16384),
  height integer not null check (height > 0 and height <= 16384),
  frame_rate numeric(9, 3) not null check (frame_rate > 0 and frame_rate <= 240),
  -- The compatibility gate only admits H.264 sample entries; keep the row
  -- consistent with that policy even if another writer appears later.
  video_codec text not null check (video_codec in ('avc1', 'avc3')),
  range_verified_at timestamptz not null,
  range_check_offset bigint not null check (range_check_offset >= 0),
  range_check_bytes integer not null check (range_check_bytes > 0 and range_check_bytes <= 1048576),
  created_at timestamptz not null default now(),
  unique (project_id, sha256),
  check (range_check_offset + range_check_bytes <= byte_size)
);

create index if not exists footage_sources_owner_project_idx
  on public.footage_sources (owner_id, project_id, created_at desc);

-- The row describes one fixed set of bytes. Updates are refused rather than
-- trusted to preserve the fingerprint; deletion still follows the project
-- cascade and the media-retention path.
create or replace function public.reject_footage_source_update()
returns trigger
language plpgsql
as $$
begin
  raise exception 'footage_sources rows are immutable' using errcode = '55000';
end;
$$;

drop trigger if exists footage_sources_immutable on public.footage_sources;
create trigger footage_sources_immutable
  before update on public.footage_sources
  for each row execute function public.reject_footage_source_update();

alter table public.footage_sources enable row level security;
revoke all on public.footage_sources from anon, authenticated;
grant select, insert, delete on public.footage_sources to service_role;
