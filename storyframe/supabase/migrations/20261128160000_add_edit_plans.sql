-- Phase 13: validated edit plans are proposed before a project mutation.
--
-- The plan row records the exact base version/fingerprint and allowlisted
-- commands. Applying it recomputes the same plan against the current document,
-- so a stale or lock-conflicted plan cannot write. Editing a project remains a
-- normal project revision, which is the bounded undo point.

create table if not exists public.edit_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  base_version integer not null check (base_version >= 1),
  base_fingerprint text not null check (base_fingerprint ~ '^[0-9a-f]{64}$'),
  status text not null default 'proposed'
    check (status in ('proposed', 'applied', 'discarded')),
  plan jsonb not null check (jsonb_typeof(plan) = 'object'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  applied_at timestamptz,
  applied_version integer check (applied_version is null or applied_version >= 1)
);

create index if not exists edit_plans_project_created_idx
  on public.edit_plans (project_id, created_at desc);

create index if not exists edit_plans_owner_status_idx
  on public.edit_plans (owner_id, status, created_at desc);

alter table public.edit_plans enable row level security;
revoke all on public.edit_plans from anon, authenticated;
grant select, insert, update on public.edit_plans to service_role;

-- The application service holds the only write path; browser sessions have no
-- direct table access, matching every other server-owned work ledger.

-- Applying a plan updates the project and the plan status in one transaction.
-- A caller cannot leave a project saved while its plan still looks proposed, or
-- mark a plan applied while the project stayed behind. The revision trigger on
-- projects still appends the normal one-revision undo point.
create or replace function public.apply_edit_plan(
  p_owner_id uuid,
  p_project_id uuid,
  p_plan_id uuid,
  p_expected_version integer,
  p_expected_fingerprint text,
  p_document jsonb
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.edit_plans%rowtype;
  v_version integer;
begin
  if p_document is null or jsonb_typeof(p_document) <> 'object' then
    raise exception 'edit plan document must be a JSON object' using errcode = '22023';
  end if;

  -- Lock the plan so two apply requests cannot both pass the status check.
  select *
    into v_plan
    from public.edit_plans
   where id = p_plan_id
     and owner_id = p_owner_id
     and project_id = p_project_id
   for update;

  if not found then
    raise exception 'edit plan not found' using errcode = 'P0002';
  end if;
  if v_plan.status <> 'proposed' then
    raise exception 'edit plan is no longer proposed' using errcode = '55000';
  end if;
  if v_plan.expires_at <= now() then
    raise exception 'edit plan expired' using errcode = '55000';
  end if;
  if v_plan.base_version <> p_expected_version
     or v_plan.base_fingerprint <> p_expected_fingerprint then
    raise exception 'edit plan base changed' using errcode = '40001';
  end if;

  update public.projects
     set document = p_document,
         schema_version = coalesce((p_document->>'schemaVersion')::integer, 2),
         version = version + 1,
         updated_at = now()
   where id = p_project_id
     and owner_id = p_owner_id
     and version = p_expected_version
   returning version into v_version;

  if v_version is null then
    raise exception 'project changed before the edit plan applied' using errcode = '40001';
  end if;

  update public.edit_plans
     set status = 'applied',
         applied_at = now(),
         applied_version = v_version
   where id = p_plan_id;

  return v_version;
end;
$$;

revoke all on function public.apply_edit_plan(
  uuid, uuid, uuid, integer, text, jsonb
) from public, anon, authenticated;
grant execute on function public.apply_edit_plan(
  uuid, uuid, uuid, integer, text, jsonb
) to service_role;
