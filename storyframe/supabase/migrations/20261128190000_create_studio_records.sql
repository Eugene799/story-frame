-- Phases 16, 19, 20, 21 and D1: one server-owned record table for the fake
-- collaboration, backup, format, language, publishing, API, template, and
-- discovery features. Each kind has an explicit allowlist; payloads are JSONB
-- so the fake slices can evolve without a migration per screen.
--
-- Private media and account data are never exposed through this table to
-- browser sessions. The API returns narrow projections after an owner/member
-- check, and only the service role can read or write rows.

create table if not exists public.studio_records (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in (
    'preference', 'brand', 'team_member', 'invitation', 'comment', 'approval',
    'format_plan', 'backup', 'language_variant', 'publish_account',
    'publication', 'api_key', 'template', 'idea_batch', 'idea', 'evidence',
    'public_job', 'workspace_member'
  )),
  record_key text not null check (char_length(record_key) between 1 and 200),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists studio_records_owner_kind_key
  on public.studio_records (owner_id, kind, record_key);

create index if not exists studio_records_owner_kind_updated_idx
  on public.studio_records (owner_id, kind, updated_at desc);

alter table public.studio_records enable row level security;
revoke all on public.studio_records from anon, authenticated;
grant select, insert, update, delete on public.studio_records to service_role;

-- API credentials are stored as a SHA-256 digest in record_key and never in
-- plaintext; the one-time token is returned only by the create response.
create unique index if not exists studio_records_api_key_digest
  on public.studio_records (record_key)
  where kind = 'api_key';

-- An invitation token is a one-time bearer credential; its digest must be
-- globally unique so accepting it cannot be ambiguous across workspaces.
create unique index if not exists studio_records_invitation_digest
  on public.studio_records (record_key)
  where kind = 'invitation';
