# StoryFrame status and release gates

The application lives in [`storyframe/`](storyframe/README.md). This file is the
repository-level status page. The per-phase evidence is in
[`storyframe/docs/audits/phase-completion-audit.md`](storyframe/docs/audits/phase-completion-audit.md),
the application roadmap in [`storyframe/ROADMAP.md`](storyframe/ROADMAP.md), and
the Phase 0 environment plan in
[`storyframe/docs/plans/phase-0-integration-plan.md`](storyframe/docs/plans/phase-0-integration-plan.md).

## Current state

- Branch: `story-frame`, protected. The required check is
  `Typecheck, unit tests, build, SQL` from [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
- Release automation: [`.github/workflows/deploy-preflight.yml`](.github/workflows/deploy-preflight.yml)
  waits for the live origin to serve the pushed commit, runs the deploy
  preflight, rewrites the stale release rows in
  [`storyframe/docs/runbooks/release.md`](storyframe/docs/runbooks/release.md)
  and merges that documentation pull request itself. A failed verification
  files one `post-deploy` issue, and a later passing run closes it.
- Deployment: the Render web service `storyframe`, one always-on instance,
  built from `storyframe/`. `/api/version` on the service is authoritative for
  the commit being served; the last recorded live verification is `b332350`
  (2026-12-04).
- Release verdict: **0 complete / 24 partial / 4 blocked / 1 deferred** across
  the 29 phases. **Not ready to release.**

The partial and blocked phases are not missing local code. Every phase has an
implementation and offline tests. What is missing is live evidence: no
current-build provider journey, no hosted two-account or billing run, no
inspected square/horizontal or long-form MP4, placeholder legal copy, and the
P17/P22/D6 audits.

## Phase status in one screen

| Area | Phases | State |
| --- | --- | --- |
| Core studio | P1–P16 | Implemented with offline checks; live journeys pending |
| Long-form | P18 | Local slice; real multi-chapter MP4 pending (needs a plan above 60 s) |
| Studio expansion | P19–P21 | Local/demo slices; real translation, publishing and public job pending |
| Discovery | D1–D5 | Local slice; evidence stays demo until `YOUTUBE_DISCOVERY_MODE=live` |
| Gates | P17, P22, D6 | Blocked on real journeys, an approved load window, and live discovery |
| Deferred | P19 | Live translation and localized narration |

## Release gates, in dependency order

1. **P1** — one authenticated Ollama reply per enabled family on the current
   build; Nemotron stays disabled (no direct-cloud ID).
2. **P2** — two disposable hosted accounts: isolation, reload, conflict,
   deletion.
3. **P3** — hosted R2 upload, playback, expiry, shared-reference deletion.
4. **P9** — a real render through the app, then a 90-second render after the
   JSON2Video plan is upgraded.
5. **P6/P7** — one stock search and import; one image per provider (Leonardo
   needs a rotated key).
6. **P10/P11** — one Mode A and one Mode B project through to an inspected MP4.
7. **P14/P15** — reconcile one real project's spend; hosted Stripe test-mode
   checkout and webhook.
8. **P16** — a delivered invitation, a large hosted restore, and inspected
   square/horizontal exports.
9. **Legal and P17** — replace the 35/21 placeholder tokens on `/privacy` and
   `/terms`, then close the launch-audit runbook.
10. **P18/P20/P21/P22/D6**, if they stay in launch scope — long-form MP4,
    publishing adapter, real public job, measured load and isolated restore,
    discovery production audit.

## What only the owner can unblock

| Item | Needed |
| --- | --- |
| Live-test approval and budget | The bounded provider calls in the audit's “Waiting-on-owner items” table |
| Disposable hosted accounts | Two accounts with disposable fixtures |
| Stripe | Hosted test-mode key and webhook secret; no live charge |
| Resend | Verified sending domain and `RESEND_FROM_EMAIL` on Render |
| Leonardo | A new Production API key (health reports `invalid`) |
| JSON2Video | A plan above 60 seconds per movie for P9/P18, with credits |
| YouTube | OAuth verification, an authorized test channel, and a decision on `YOUTUBE_DISCOVERY_MODE` |
| Legal | Entity, address, dates, retention, refunds, liability, DMCA, contacts |
| Phase 22 | Staging Supabase/R2, an isolated restore target, an approved load window |
| Scope | Whether P19–P22 are optional (root prompts) or minimum launch (app roadmap) |

Do not mark a phase complete from a passing build or a mocked test. A provider
that reports `working` on `/api/health` has answered an account endpoint; it
has not generated anything.
