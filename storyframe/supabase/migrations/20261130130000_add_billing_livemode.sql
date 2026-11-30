-- Stripe test and live objects are separate namespaces, but both modes can be
-- pointed at the same deployment and database. Tag the provider state so a
-- webhook from one mode can never mutate a subscription or checkout created in
-- the other. Existing rows predate live mode, so false safely keeps them in the
-- local/test namespace.

alter table public.billing_subscriptions
  add column if not exists livemode boolean not null default false;

alter table public.billing_checkout_sessions
  add column if not exists livemode boolean not null default false;

comment on column public.billing_subscriptions.livemode is
  'True for a Stripe live-mode subscription; false for test/fake state.';
comment on column public.billing_checkout_sessions.livemode is
  'True for a Stripe live-mode checkout session; false for test/fake state.';
