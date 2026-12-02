# Phase 17 — launch audit runbook

**Gate status: open.** This runbook is the hosted review packet. The local
checks below are necessary but not sufficient; provider terms, real journeys,
secret rotation, backup policy, and operational ownership require a hosted
environment and a human reviewer.

## 1. Freeze the candidate

Record the release commit, the deployed origin, the deployment id, the migration
set, and every provider mode (test/live). Do not audit a moving target.

```bash
cd storyframe
git rev-parse HEAD
npm run check
npm test
npm run verify:local-gates
npm run preflight:deploy
```

`preflight:deploy` is a local configuration/readiness check. A pass does not
prove the hosted service is reachable or that the hosted schema is current.

## 2. Hosted configuration and secrets

- [ ] `APP_ORIGIN` is the exact HTTPS origin, with no path or trailing slash.
- [ ] Browser-visible values are only `VITE_SUPABASE_URL` and
      `VITE_SUPABASE_PUBLISHABLE_KEY` (or the anon alias); no secret has a
      `VITE_` prefix.
- [ ] Server-only values are present in the host's secret store, not in the
      repository, build output, client bundle, or logs.
- [ ] Stripe is in test mode for this review and uses a restricted key. The
      provider-first and owner-order audits refuse live keys.
- [ ] Rotate every credential that has appeared in a chat, terminal transcript,
      screenshot, or shared log. Record the rotation date and owner. Never record
      the value.
- [ ] Confirm the provider accounts, billing owners, and support contacts are
      current.

## 3. Authentication, origin, and tenancy

- [ ] `/api/health` is cheap and exposes no provider or service-role credential.
- [ ] Signed-out project, studio, billing, and public-job routes fail closed.
- [ ] A foreign browser `Origin` is refused before project work.
- [ ] Two accounts cannot read or mutate each other's projects, media, studio
      records, billing rows, or public jobs.
- [ ] A workspace member can read shared work but cannot use owner-only billing,
      API-key, or team controls.
- [ ] Password recovery and confirmation links land on the allowlisted origin.
      `npm run e2e:account` is the disposable-account check; record any
      `BLOCKED` mail steps as blocked, not passed.

## 4. Data and storage

- [ ] Every migration through the current filename set is applied in order; the
      hosted catalog matches the local migration test. Migrations 24–42 are
      applied to the hosted project: 24–34 and 41–42 through the management API
      on 2026-12-02, and 35–40 on 2026-11-30. All 42 versions are recorded in
      `supabase_migrations.schema_migrations` with no missing or extra rows.
- [ ] RLS is enabled on the tables that contain user data; browser roles cannot
      read service-only tables.
- [ ] R2 is private; presigned URLs are short-lived, are not logged, and are not
      stored in reports.
- [ ] `npm run audit:media` reports no unexplained drift, or every drift entry
      has an owner and a remediation date.
- [ ] A project deletion removes database rows and makes a best-effort object
      cleanup; the media audit is the documented safety net.

## 5. Provider terms and real journeys

- [ ] Pexels, Pixabay, Deepgram, JSON2Video, Everypixel Labs, Cloudflare,
      Stripe, Resend, and Google/YouTube terms and quota limits were reviewed for
      the launch use case.
- [ ] Each provider has an owner, a spend cap, an error budget, and a support
      path.
- [ ] Run one signed-in journey for each launch surface: project create/edit,
      media upload/playback, planning, narration, render, review/approval,
      billing, invitation email, public API job and webhook, YouTube connect, and
      discovery.
- [ ] Billing test-mode checkout, webhook, cancellation, and failed-payment
      handling were exercised against the hosted endpoint. A local Stripe
      test-mode pass is not a hosted pass.
- [ ] Invitation email was delivered through a verified Resend sender, and the
      signed-in acceptance path was completed.
- [ ] Webhook delivery reached a public customer endpoint and a retry was
      observed. Localhost/private destinations stay refused by design.
- [ ] YouTube OAuth, upload, analytics, and disconnect were exercised on an
      authorized test channel; the Data Access gate is recorded separately.

## 6. Backup, rollback, and operations

- [ ] Database and R2 backup schedules, retention, encryption, and restore
      ownership are documented.
- [ ] The last restore drill is linked; RPO/RTO are recorded in the Phase 22
      runbook, not inferred from a local test.
- [ ] A rollback or forward-fix path exists for the application, schema, and
      provider configuration.
- [ ] `/api/health`, structured logs, error rates, provider failures, billing
      audit alarms, and webhook failures have named owners and alert routes.
- [ ] The on-call rotation and escalation path are current.

## 7. Legal and launch copy

- [ ] `/privacy` and `/terms` are public, on the production domain, and contain
      no bracketed placeholders.
- [ ] The YouTube API Services and Google data disclosures match actual handling.
- [ ] Every demo/fake label is accurate. Do not remove a label until the live
      provider path exists and was exercised.
- [ ] The deferred list in `ROADMAP.md` still matches the launch scope.

## Evidence

| Check | Environment | Command or artifact | Result | Owner/date |
| --- | --- | --- | --- | --- |
| Local typecheck/tests | local | `npm run check`; `npm test` |  |  |
| Local gates | local | `npm run verify:local-gates` |  |  |
| Hosted auth/origin/tenancy | staging |  |  |  |
| Hosted billing test mode | staging |  |  |  |
| Invitation email | staging |  |  |  |
| Webhook delivery/retry | staging |  |  |  |
| YouTube OAuth journey | test channel |  |  |  |
| Media audit | staging | `npm run audit:media` |  |  |
| Backup restore | isolated target | Phase 22 runbook |  |  |
| Provider terms/spend caps | review |  |  |  |

**Exit criteria:** every row has a result and an owner/date; no secret appears in
an artifact; every FAIL has a remediation or an explicit launch-scope decision.
