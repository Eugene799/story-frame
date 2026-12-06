-- A YouTube video can back at most one published publication per workspace
-- owner. A read-then-update check cannot prove that under concurrency: two
-- attaches can both see no link and both write. This partial unique index is
-- the arbiter, and PostgREST reports the losing update as a 23505 conflict.
-- Drafts and ambiguous rows may keep a providerPostId for audit, and a row
-- without a video is unconstrained.
create unique index if not exists studio_records_publication_video_key
  on public.studio_records (owner_id, (data->>'providerPostId'))
  where kind = 'publication'
    and coalesce(data->>'status', '') = 'published'
    and data->>'providerPostId' is not null;
