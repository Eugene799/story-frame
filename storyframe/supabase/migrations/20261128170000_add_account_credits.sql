-- Phase 14 remainder: separate customer/promotional credits from provider spend.
--
-- Every row is either a USD customer credit, a promotional provider credit, or
-- an adjustment. Status is explicit so an estimate is never mistaken for a
-- settled credit, and reconciliation is a later, auditable state. This table is
-- a ledger only; Phase 15 owns payment-provider writes and grants.

create table if not exists public.account_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  kind text not null check (kind in ('customer', 'promotional', 'adjustment')),
  status text not null default 'estimated'
    check (status in ('estimated', 'reserved', 'reported', 'settled', 'reconciled', 'void')),
  unit text not null check (unit in ('usd', 'provider_credit')),
  amount numeric(18, 6) not null check (amount <> 0),
  provider text check (provider is null or char_length(provider) between 1 and 64),
  model_key text check (model_key is null or char_length(model_key) <= 200),
  reference text check (reference is null or char_length(reference) <= 300),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 1 and 200),
  metadata jsonb check (metadata is null or jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists account_credit_idempotency_key
  on public.account_credit_ledger (owner_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists account_credit_project_idx
  on public.account_credit_ledger (project_id, created_at desc);

create index if not exists account_credit_owner_status_idx
  on public.account_credit_ledger (owner_id, status, created_at desc);

alter table public.account_credit_ledger enable row level security;
revoke all on public.account_credit_ledger from anon, authenticated;
grant select, insert, update on public.account_credit_ledger to service_role;

-- Read-only project view. Settled and reconciled credits are usable credit;
-- reserved/reported rows are still pending. Unknown provider units stay in
-- provider_credit_units rather than being silently converted to dollars.
create or replace view public.project_credit_summary
with (security_invoker = true) as
select
  owner_id,
  project_id,
  coalesce(sum(case
    when kind = 'customer' and unit = 'usd' and status in ('settled', 'reconciled')
    then amount else 0 end), 0)::numeric(18, 6) as customer_credit_usd,
  coalesce(sum(case
    when kind = 'customer' and unit = 'usd' and status in ('reserved', 'reported')
    then amount else 0 end), 0)::numeric(18, 6) as customer_pending_usd,
  coalesce(sum(case
    when kind = 'promotional' and unit = 'usd' and status in ('settled', 'reconciled')
    then amount else 0 end), 0)::numeric(18, 6) as promotional_credit_usd,
  coalesce(sum(case
    when kind = 'promotional' and unit = 'provider_credit'
      and status in ('settled', 'reconciled')
    then amount else 0 end), 0)::numeric(18, 6) as provider_credit_units,
  coalesce(sum(case
    when kind = 'adjustment' and unit = 'usd' and status in ('settled', 'reconciled')
    then amount else 0 end), 0)::numeric(18, 6) as adjustment_usd,
  count(*) filter (where status in ('estimated', 'reserved', 'reported', 'settled'))::integer as unreconciled_events,
  count(*) filter (where status = 'reconciled')::integer as reconciled_events
from public.account_credit_ledger
where project_id is not null
group by owner_id, project_id;

revoke all on public.project_credit_summary from anon, authenticated;
grant select on public.project_credit_summary to service_role;
