-- Phase 12B: Deepgram transcript revisions and idempotent billing.
--
-- A transcript is one head row per immutable footage source. The original
-- provider response and every correction are full snapshots in
-- footage_transcript_revisions; revisions are append-only, and the head moves
-- only through the functions below. Cue ids and timings are not editable after
-- the original, so later edit/export work can point at a stable revision.
--
-- The usage ledger is reserved before the provider call. The reservation
-- function serializes per owner, enforces rolling minute/USD limits, and returns
-- an existing attempt for the same idempotency key instead of charging twice.
-- Settlement uses the provider-reported duration and channel count, because
-- Deepgram bills processed seconds multiplied by channels.

-- Audio-channel prerequisite decision: keep migration 29 as the immutable
-- 12A source contract and add the billing field here, in the additive 12B
-- migration. Migration 29 is not edited after it is authored. This also lets
-- an environment that already applied 29 roll forward without a table rewrite.
--
alter table public.footage_sources
  add column if not exists audio_channels integer;

-- Null is reserved for a legacy 12A row that was ingested before channel
-- probing. No automatic backfill is performed: SQL cannot infer channels from
-- an MP4, and 12A rows refuse UPDATE. The server reads a missing value as 0,
-- lists "channels unmeasured", and refuses transcription with
-- 422 FOOTAGE_CHANNELS_UNMEASURED before reserving or calling Deepgram. New
-- rows always carry a measured value; the constraint below rejects 0.
alter table public.footage_sources
  drop constraint if exists footage_sources_audio_channels_check;
alter table public.footage_sources
  add constraint footage_sources_audio_channels_check
  check (audio_channels is null or audio_channels between 1 and 32);

alter table public.provider_rate_card
  drop constraint if exists provider_rate_card_unit_check;
alter table public.provider_rate_card
  add constraint provider_rate_card_unit_check
  check (unit in ('token', 'image', 'character', 'credit', 'second', 'gb_month', 'operation', 'minute'));

insert into public.provider_rate_card
  (provider, model_key, unit, rate_usd, rate_status, rate_version, effective_from, source_url, verified_on, notes)
values
  (
    'deepgram', 'nova-3', 'minute', 0.0043, 'fixed',
    'deepgram-nova-3-prerecorded-2026-11-28', '2026-11-28T00:00:00Z',
    'https://deepgram.com/pricing', '2026-11-28',
    'Nova-3 monolingual pre-recorded PAYG promo rate per processed minute; channels multiply processed seconds. Rechecked 2026-11-28; MIP opt-in/out has no listed-price impact per Deepgram changelog 2026-03-05.'
  )
on conflict (provider, model_key, unit, effective_from) do nothing;

create table if not exists public.footage_transcripts (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  footage_id uuid not null unique references public.footage_sources (id) on delete cascade,
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  current_revision integer not null default 1 check (current_revision > 0),
  current_sha256 text not null check (current_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists footage_transcripts_owner_project_idx
  on public.footage_transcripts (owner_id, project_id, created_at desc);

create table if not exists public.footage_transcript_revisions (
  id uuid primary key,
  transcript_id uuid not null references public.footage_transcripts (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  revision integer not null check (revision > 0),
  origin text not null check (origin in ('original', 'correction')),
  parent_revision integer check (parent_revision is null or parent_revision > 0),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  request_sha256 text check (request_sha256 is null or request_sha256 ~ '^[0-9a-f]{64}$'),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 128),
  created_at timestamptz not null default now(),
  unique (transcript_id, revision),
  check (origin <> 'correction' or request_sha256 is not null)
);

create unique index if not exists footage_transcript_revisions_idempotency_idx
  on public.footage_transcript_revisions (transcript_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists footage_transcript_revisions_lookup_idx
  on public.footage_transcript_revisions (owner_id, transcript_id, revision desc);

create or replace function public.reject_footage_transcript_revision_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'footage_transcript_revisions rows are immutable' using errcode = '55000';
end;
$$;

drop trigger if exists footage_transcript_revisions_immutable on public.footage_transcript_revisions;
-- Updates are refused. Deletes are not blocked here because the project/user
-- cascades must still be able to clean up transcript data; service_role has no
-- direct delete grant, so the append-only application path cannot delete rows.
create trigger footage_transcript_revisions_immutable
  before update on public.footage_transcript_revisions
  for each row execute function public.reject_footage_transcript_revision_mutation();

create table if not exists public.footage_transcription_usage (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  footage_id uuid references public.footage_sources (id) on delete set null,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending'
    check (status in ('pending', 'succeeded', 'failed', 'unknown')),
  estimated_seconds numeric(12, 3) not null check (estimated_seconds > 0),
  channels integer not null check (channels between 1 and 32),
  estimated_cost_usd numeric(18, 9) not null check (estimated_cost_usd >= 0),
  actual_seconds numeric(12, 3) check (actual_seconds is null or actual_seconds > 0),
  actual_channels integer check (actual_channels is null or actual_channels between 1 and 32),
  actual_cost_usd numeric(18, 9) check (actual_cost_usd is null or actual_cost_usd >= 0),
  rate_version text not null check (char_length(rate_version) between 1 and 120),
  provider_request_id text check (provider_request_id is null or char_length(provider_request_id) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, idempotency_key)
);

create index if not exists footage_transcription_usage_window_idx
  on public.footage_transcription_usage (owner_id, created_at desc);

-- The per-owner lock makes the limit check and reservation one decision. A
-- duplicate key returns the original row, including a pending/failed outcome,
-- so the route can avoid a second provider call and explain what happened.
create or replace function public.reserve_footage_transcription(
  p_owner_id uuid,
  p_project_id uuid,
  p_footage_id uuid,
  p_idempotency_key text,
  p_request_sha256 text,
  p_estimated_seconds numeric,
  p_channels integer,
  p_estimated_cost_usd numeric,
  p_daily_minutes numeric,
  p_daily_usd numeric,
  p_window_seconds integer
)
returns table (
  usage_id uuid,
  allowed boolean,
  existing boolean,
  status text,
  request_sha256 text,
  minutes_used numeric,
  spent_usd numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_row public.footage_transcription_usage%rowtype;
  minutes_total numeric;
  usd_total numeric;
  inserted public.footage_transcription_usage%rowtype;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) < 8 then
    raise exception 'an idempotency key is required' using errcode = '22023';
  end if;
  if p_estimated_seconds <= 0 or p_channels < 1 or p_channels > 32 then
    raise exception 'the transcription estimate is invalid' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_owner_id::text));

  select usage.* into existing_row
    from public.footage_transcription_usage usage
   where usage.owner_id = p_owner_id
     and usage.idempotency_key = p_idempotency_key;

  if found then
    select
      coalesce(sum(coalesce(usage.actual_seconds, usage.estimated_seconds) * coalesce(usage.actual_channels, usage.channels)) / 60, 0),
      coalesce(sum(coalesce(usage.actual_cost_usd, usage.estimated_cost_usd)), 0)
      into minutes_total, usd_total
      from public.footage_transcription_usage usage
     where usage.owner_id = p_owner_id
       and usage.created_at >= now() - make_interval(secs => p_window_seconds);
    return query
      select existing_row.id, true, true, existing_row.status,
             existing_row.request_sha256, minutes_total, usd_total;
    return;
  end if;

  -- A different key must not start a second paid call for the same source
  -- while the first attempt is still pending. The owner lock above makes this
  -- check atomic with the insert below.
  select usage.* into existing_row
    from public.footage_transcription_usage usage
   where usage.owner_id = p_owner_id
     and usage.footage_id = p_footage_id
     and usage.status = 'pending'
   order by usage.created_at desc
   limit 1;

  if found then
    select
      coalesce(sum(coalesce(usage.actual_seconds, usage.estimated_seconds) * coalesce(usage.actual_channels, usage.channels)) / 60, 0),
      coalesce(sum(coalesce(usage.actual_cost_usd, usage.estimated_cost_usd)), 0)
      into minutes_total, usd_total
      from public.footage_transcription_usage usage
     where usage.owner_id = p_owner_id
       and usage.created_at >= now() - make_interval(secs => p_window_seconds);
    return query
      select existing_row.id, true, true, existing_row.status,
             existing_row.request_sha256, minutes_total, usd_total;
    return;
  end if;

  select
    coalesce(sum(coalesce(usage.actual_seconds, usage.estimated_seconds) * coalesce(usage.actual_channels, usage.channels)) / 60, 0),
    coalesce(sum(coalesce(usage.actual_cost_usd, usage.estimated_cost_usd)), 0)
    into minutes_total, usd_total
    from public.footage_transcription_usage usage
   where usage.owner_id = p_owner_id
     and usage.created_at >= now() - make_interval(secs => p_window_seconds);

  if (p_daily_minutes > 0 and minutes_total + (p_estimated_seconds * p_channels / 60) > p_daily_minutes)
     or (p_daily_usd > 0 and usd_total + p_estimated_cost_usd > p_daily_usd) then
    return query select null::uuid, false, false, null::text, null::text, minutes_total, usd_total;
    return;
  end if;

  insert into public.footage_transcription_usage
    (id, owner_id, project_id, footage_id, idempotency_key, request_sha256,
     estimated_seconds, channels, estimated_cost_usd, rate_version)
  values
    (gen_random_uuid(), p_owner_id, p_project_id, p_footage_id, p_idempotency_key,
     p_request_sha256, p_estimated_seconds, p_channels, p_estimated_cost_usd,
     'deepgram-nova-3-prerecorded-2026-11-28')
  returning * into inserted;

  return query
    select inserted.id, true, false, inserted.status, inserted.request_sha256,
           minutes_total, usd_total;
end;
$$;

create or replace function public.create_footage_transcript(
  p_transcript_id uuid,
  p_revision_id uuid,
  p_owner_id uuid,
  p_project_id uuid,
  p_footage_id uuid,
  p_source_sha256 text,
  p_body jsonb,
  p_content_sha256 text
)
returns public.footage_transcripts
language plpgsql
security definer
set search_path = public
as $$
declare
  source_sha text;
  created public.footage_transcripts%rowtype;
begin
  select source.sha256 into source_sha
    from public.footage_sources source
   where source.id = p_footage_id
     and source.project_id = p_project_id
     and source.owner_id = p_owner_id;

  if source_sha is null then
    raise exception 'footage source not found' using errcode = 'P0002';
  end if;
  if source_sha <> p_source_sha256 then
    raise exception 'footage source changed' using errcode = '40001';
  end if;

  insert into public.footage_transcripts
    (id, owner_id, project_id, footage_id, source_sha256, current_revision, current_sha256)
  values
    (p_transcript_id, p_owner_id, p_project_id, p_footage_id, p_source_sha256, 1, p_content_sha256)
  returning * into created;

  insert into public.footage_transcript_revisions
    (id, transcript_id, owner_id, revision, origin, parent_revision, body, content_sha256)
  values
    (p_revision_id, p_transcript_id, p_owner_id, 1, 'original', null, p_body, p_content_sha256);

  return created;
end;
$$;

create or replace function public.append_footage_transcript_revision(
  p_transcript_id uuid,
  p_revision_id uuid,
  p_owner_id uuid,
  p_base_revision integer,
  p_request_sha256 text,
  p_body jsonb,
  p_content_sha256 text,
  p_idempotency_key text
)
returns table (
  revision_id uuid,
  revision integer,
  origin text,
  parent_revision integer,
  body jsonb,
  content_sha256 text,
  created_at timestamptz,
  current_revision integer,
  idempotent boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  head public.footage_transcripts%rowtype;
  previous public.footage_transcript_revisions%rowtype;
  next_revision integer;
  inserted public.footage_transcript_revisions%rowtype;
begin
  select transcript.* into head
    from public.footage_transcripts transcript
   where transcript.id = p_transcript_id
     and transcript.owner_id = p_owner_id
   for update;

  if not found then
    raise exception 'transcript not found' using errcode = 'P0002';
  end if;

  select revision.* into previous
    from public.footage_transcript_revisions revision
   where revision.transcript_id = p_transcript_id
     and revision.idempotency_key = p_idempotency_key;

  if found then
    if previous.request_sha256 is distinct from p_request_sha256 then
      raise exception 'idempotency key reused for a different correction' using errcode = '22000';
    end if;
    return query
      select previous.id, previous.revision, previous.origin, previous.parent_revision,
             previous.body, previous.content_sha256, previous.created_at,
             head.current_revision, true;
    return;
  end if;

  if head.current_revision <> p_base_revision then
    raise exception 'transcript revision conflict' using errcode = '40001';
  end if;

  next_revision := head.current_revision + 1;
  insert into public.footage_transcript_revisions
    (id, transcript_id, owner_id, revision, origin, parent_revision, body,
     content_sha256, request_sha256, idempotency_key)
  values
    (p_revision_id, p_transcript_id, p_owner_id, next_revision, 'correction',
     head.current_revision, p_body, p_content_sha256, p_request_sha256, p_idempotency_key)
  returning * into inserted;

  update public.footage_transcripts
     set current_revision = next_revision,
         current_sha256 = p_content_sha256,
         updated_at = now()
   where id = p_transcript_id;

  return query
    select inserted.id, inserted.revision, inserted.origin, inserted.parent_revision,
           inserted.body, inserted.content_sha256, inserted.created_at,
           next_revision, false;
end;
$$;

alter table public.footage_transcripts enable row level security;
alter table public.footage_transcript_revisions enable row level security;
alter table public.footage_transcription_usage enable row level security;
revoke all on public.footage_transcripts from anon, authenticated;
revoke all on public.footage_transcript_revisions from anon, authenticated;
revoke all on public.footage_transcription_usage from anon, authenticated;
grant select on public.footage_transcripts to service_role;
grant select on public.footage_transcript_revisions to service_role;
grant select, insert, update on public.footage_transcription_usage to service_role;
revoke all on function public.reserve_footage_transcription(uuid, uuid, uuid, text, text, numeric, integer, numeric, numeric, numeric, integer) from public;
revoke all on function public.create_footage_transcript(uuid, uuid, uuid, uuid, uuid, text, jsonb, text) from public;
revoke all on function public.append_footage_transcript_revision(uuid, uuid, uuid, integer, text, jsonb, text, text) from public;
grant execute on function public.reserve_footage_transcription(uuid, uuid, uuid, text, text, numeric, integer, numeric, numeric, numeric, integer) to service_role;
grant execute on function public.create_footage_transcript(uuid, uuid, uuid, uuid, uuid, text, jsonb, text) to service_role;
grant execute on function public.append_footage_transcript_revision(uuid, uuid, uuid, integer, text, jsonb, text, text) to service_role;

-- Include transcription attempts in the project spend read model. A failed
-- attempt stays counted at its reserved estimate, matching the other ledgers.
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

  union all
  select
    owner_id,
    project_id,
    case when status = 'pending' then 'reserved' else 'settled' end,
    coalesce(actual_cost_usd, estimated_cost_usd),
    case when status = 'succeeded' then actual_cost_usd else null end,
    null::numeric,
    'minute'::text,
    'deepgram'::text,
    'nova-3'::text,
    rate_version,
    created_at
  from public.footage_transcription_usage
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

revoke all on public.project_spend from anon, authenticated;
grant select on public.project_spend to service_role;
