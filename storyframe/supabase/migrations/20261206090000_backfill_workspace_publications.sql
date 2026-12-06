-- Publications belong to the workspace, but rows drafted by a member were
-- written under that member before the ownership change. The project owner
-- could neither see nor reconcile them, and the member could never confirm
-- that an upload was not created. Move every legacy member-owned publication
-- to its workspace owner, keeping the drafting member in data.createdBy for
-- the connected-account lookup and audit.
--
-- Only accepted, active memberships move rows. A revoked member, a stale
-- membership-cleanup row, or a self-membership leaves the publication where it
-- is; those cases need an operator, not a silent reassignment.

update public.studio_records as publication
set
  owner_id = membership.workspace_owner_id,
  data = jsonb_set(publication.data, '{createdBy}', to_jsonb(publication.owner_id::text)),
  updated_at = now()
from (
  select distinct
    publication_row.id as publication_id,
    team_member.owner_id as workspace_owner_id
  from public.studio_records as publication_row
  join public.studio_records as member_row
    on member_row.kind = 'workspace_member'
   and member_row.owner_id = publication_row.owner_id
  join public.studio_records as team_member
    on team_member.kind = 'team_member'
   and team_member.owner_id::text = member_row.data->>'workspaceOwnerId'
   and team_member.id::text = member_row.data->>'memberId'
   and team_member.data->>'status' = 'active'
   and team_member.data->>'userId' = publication_row.owner_id::text
  where publication_row.kind = 'publication'
    and publication_row.data->>'createdBy' is null
    and team_member.owner_id <> publication_row.owner_id
) as membership
where publication.id = membership.publication_id;
