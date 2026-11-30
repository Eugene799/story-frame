-- Phase 20: encrypted YouTube OAuth token records live beside the fake-backed
-- studio rows. The payload is ciphertext only; the service role is the only
-- reader, and deleting auth.users cascades the record away.

alter table public.studio_records
  drop constraint if exists studio_records_kind_check;

alter table public.studio_records
  add constraint studio_records_kind_check check (kind in (
    'preference', 'brand', 'team_member', 'invitation', 'comment', 'approval',
    'format_plan', 'backup', 'language_variant', 'publish_account',
    'publication', 'api_key', 'template', 'idea_batch', 'idea', 'evidence',
    'public_job', 'workspace_member', 'long_form', 'youtube_oauth'
  ));
