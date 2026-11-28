-- Preserve the image-generation spending ledger when a project is deleted.
--
-- image_generations is the only billable ledger that still cascades with its
-- project. Deleting a project therefore erased the recorded cost and could
-- reset the account's rolling image guard. Keep the row, clear only its project
-- reference, and let the owner_id cascade remove it with the account.
--
-- The Phase 14 spend views already filter `where project_id is not null`, so an
-- unallocated row is excluded from every project total while remaining visible
-- to the account-level image usage and guard reads.

alter table public.image_generations
  alter column project_id drop not null;

alter table public.image_generations
  drop constraint if exists image_generations_project_id_fkey;

alter table public.image_generations
  add constraint image_generations_project_id_fkey
  foreign key (project_id) references public.projects (id)
  on delete set null;
