-- Phase 18: persisted chapter plans for fake long-form production.

alter table public.studio_records
  drop constraint if exists studio_records_kind_check;

alter table public.studio_records
  add constraint studio_records_kind_check check (kind in (
    'preference', 'brand', 'team_member', 'invitation', 'comment', 'approval',
    'format_plan', 'backup', 'language_variant', 'publish_account',
    'publication', 'api_key', 'template', 'idea_batch', 'idea', 'evidence',
    'public_job', 'workspace_member', 'long_form'
  ));

-- Long-form plans are keyed by project but studio_records is a shared table, so
-- a project delete removes the plan in the same transaction with a trigger
-- instead of leaving an owner-scoped orphan row.
create or replace function public.delete_project_long_form_plan()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.studio_records
  where owner_id = old.owner_id
    and kind = 'long_form'
    and record_key = 'project-' || old.id::text;
  return old;
end;
$$;

revoke all on function public.delete_project_long_form_plan() from public, anon, authenticated;

drop trigger if exists projects_delete_long_form_plan on public.projects;
create trigger projects_delete_long_form_plan
  after delete on public.projects
  for each row execute function public.delete_project_long_form_plan();
