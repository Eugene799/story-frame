# StoryFrame roadmap and merge gates

The application lives in [`storyframe/`](storyframe/README.md). This file is the
repo-level status and sequencing view so the phase prompts at repository root
are not mistaken for completed work.

## Current state

- Branch: `phase-11-fixes`
- Last commit: `b7c27f4` — records hosted migrations 24–42 as applied in the docs;
  the last code change is `ea2f079` (paginated read-only discovery quota monitoring).
- Branch position: 81 commits ahead of `phase-10-11`, 0 behind, and 80 commits
  ahead of the deployed `961f26c` (`Merge pull request #4`); no open PR or issue
  is visible on the connected repository.
- Deployment: Render `storyframe` still runs `961f26c` (2026-11-27) on the free
  plan with one instance; the candidate branch is not deployed.
- CI: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs the offline
  checks (`check`, `test`, `build`, `verify:sql`) from `storyframe/`.
- Implemented: Phases 1–11, Phase 12A (immutable footage ingest with measured
  MP4 metadata, SHA-256 fingerprint, a verified byte-range read, explicit
  size/duration caps, a real-footage compatibility gate, and a browser Footage
  review player with presigned playback, frame stepping, time jumps, transcript
  seek hooks, and local in/out marks), Phase 12B locally (separate Deepgram
  Nova-3 STT adapter, measured audio channels, append-only original/correction
  revisions, source fingerprints, cue seek, minute rate card, and idempotent
  reservation/settlement ledger), Phase 12C locally (reviewable Ollama clip
  proposals pinned to an exact transcript revision, with server-derived source
  ranges/quotes and deterministic cut-context warnings), Phase 12D–12E locally
  (cue-bounded private MP4 clip exports with burned-in captions, single/batch
  routes, durable sweep and credit accounting), Phase 13 locally (validated
  allowlisted edit plans with lock/timing/provider/cost previews, fingerprint
  rechecks, explicit apply, and one-revision undo), Phase 14 slices 1–4 locally
  (read-only project spend views; effective-dated provider rate card and
  provider/model provenance; project-attributable R2 storage and Class A/B
  operation accounting; a customer/promotional/adjustment credit ledger kept
  separate from provider spend), plus the image-ledger retention fix.
- Local fake slices only: Phases 15, 16, 18, 19, 20, 21, and D1–D5. Phase 18 now includes a persisted
  chapter plan, outline approval, per-chapter idempotent generation, continuity notes, a fake assembly manifest,
  backup/import, and project-delete cleanup.
  No real payment, translation, publishing, public-job provider, long-form model, or render provider is connected.
- Still gates, not fakeable features: Phase 17 (real launch audit), Phase 22 (measured load and isolated restore),
  and D6 (real evidence/Ollama production audit). They remain unimplemented until real integrations and environments
  are tested.

## Merge and deployment gates

These are ordered; the branch can merge as code before every hosted check. The
migration gate has passed; the remaining checks still gate release.

1. **Hosted migrations 24–42 are applied.** Migrations 24–34 and 41–42 were
   applied through the management API on 2026-12-02; 35–40 were applied on
   2026-11-30. The spend/R2 views, footage/transcript/proposal/export schema,
   edit plans, credit ledger, and YouTube quota/account ledgers now exist. The
   last deploy preflight against the Render origin passed 33/33 checks, but that
   service still runs `961f26c`; re-run it after deploying the candidate.
2. **Run the deploy preflight and live routes.** At minimum:
   `npm run verify:sql` locally, `npm run preflight:deploy -- <origin>`, and the
   relevant live route checks. The preflight checks the Phase 11 variant columns,
   the 12B footage/transcript columns, and all six Phase 14 spend/R2 views.
3. **Push the branch and open the PR.** No PR exists yet, so GitHub CI has not
   run against these commits. The local checks are green, but that is not the
   same as a green remote check run. Render auto-deploys `story-frame` after
   checks pass, so merge and deploy deliberately.
4. **Exercise the image-history path against the migrated hosted schema.** The
   local `verify:sql` check proves the FK and view behavior; one live project
   deletion should confirm an image row survives with a null project and remains
   in the account image usage.
5. **Do not ship past Phase 17 without its release audit.** Critical security,
   data-loss, billing, and core-workflow defects are launch blockers, not
   follow-ups.

## Phase status and blockers

| Phase | Status | Next dependency |
| --- | --- | --- |
| 0–11 | Implemented | Keep the live acceptance checks green |
| 12 — footage repurposing | 12A ingest + review player landed; player seek PASS against a live R2 presign; 12B transcription/corrections landed locally (offline route tests PASS; live Deepgram/R2 transcription harness prepared but not run); 12C clip proposals landed locally (exact cue ranges/quotes and context warnings; live Ollama path UNVERIFIED); 12D–12E clip export/batch landed locally (no live JSON2Video render); migrations 29–32 are applied | Approve one real source run |
| 13 — scoped AI editing | Landed locally | Structured allowlisted commands, persisted plans, lock/timing/provider/cost preview, fingerprint recheck, apply, one-revision undo; migration 33 applied |
| 14 — actual cost ledger | Slices 1–4 landed | Rate card, provider/R2 spend, and separate customer/promotional credit states landed locally; payment-credit writes remain Phase 15 |
| 15 — subscriptions and payments | Fake local slice | Fake provider purchase, entitlements, webhooks, cancellation, and render guards; real provider/prices pending |
| 16 — backups, teams, brands, formats | Fake local slice | Versioned media backup/restore, verified-email invitations, roles, comments, approvals, brands, formats; real-export checks pending |
| 17 — launch audit | Not started | Real journeys for Modes A, B, and C |
| 18 — long-form | Fake local slice | Persisted chapter plan, outline approval, per-chapter generation, continuity notes, fake manifest; real multi-chapter export pending |
| 19 — multilingual versions | Fake local slice | Fake translation/timing variants; verified translation/voice behavior and rendered output pending |
| 20 — publishing and analytics | Fake local slice | Fake account/draft/confirmation and demo analytics; one verified publishing integration and real metrics pending |
| 21 — public API and templates | Fake local slice | Scoped hashed keys, idempotent fake jobs, signed payloads, sanitized templates; one real external job pending |
| 22 — load and disaster recovery | Not started | Measured load and exercised recovery runbooks |
| D1–D5 — discovery | Fake local slice | Preferences, demo evidence, ideas, refresh, states, project conversion; real evidence/Ollama pending |
| D6 — production controls/audit | Not started | Real evidence/Ollama, cost/quota/freshness checks, event tracking, mobile/keyboard audit |

Phase 12 must stop at a blocked prerequisite rather than faking a transcript or
claiming trim precision that JSON2Video has not demonstrated. Phase 15 must not
be wired to a payment provider until the metering model and product prices are
approved.

## Ranked follow-ups

Ranked by value per unit of risk, not by phase number.

1. **Deploy the candidate and run the hosted live-route checks.** The migration
   gate and deploy preflight are green, but Render still runs `961f26c`; deploy
   the current branch, then exercise the real project, footage, edit-plan, and
   spend routes against it.
2. **Push and verify CI on the branch.** Small, critical for an evidence-backed
   merge; the workflow already exists.
3. **Hosted image-history verification.** Medium; proves the migration and
   owner-settled orphan path outside the fake store.
4. **Run the live 12D/13/14 acceptance.** Migrations 29–34 are applied, but no
   real source has been transcribed, clipped, or exported and no hosted edit-plan
   row exists.
5. **Phase 16A: versioned backup and restore.** High risk reduction; include
   referenced media, not metadata JSON alone.
6. **Phase 17: launch audit.** Mandatory before any release decision; it is a
   gate, not a feature.
7. **Phase 15: subscriptions and payments.** Large and approval-bound; do it
   only after Phase 14 measures representative workflows.
8. **Replace the Phase 15–21 and D1–D5 fakes with real integrations.** Each
   slice has a local contract and tests; the remaining work is provider/account
   approval and live acceptance evidence, not another fake handler.
9. **Phase 17, 22, and D6 audits.** Run only after real integrations, measured
   load, and an isolated restore environment exist.

## Alignment fixes in this pass

- Phase 12B is implemented locally rather than left as a plan: separate Deepgram
  Nova-3 adapter, measured audio channels, revision-safe corrections, cue seek,
  minute rate card, and idempotent usage settlement. README, `.env.example`, and
  this roadmap now describe the actual state and the remaining live gate.
- Deepgram's Nova-3 pre-recorded rate was rechecked on 2026-11-28 and is
  **unchanged at $0.0043/min**, so the rate-card version stays
  `deepgram-nova-3-prerecorded-2026-11-28`; the note records the public
  MIP/retention policy and the 2026-03-05 changelog's statement that opt-in/out
  has no impact on listed pricing. The project list returns
  **`mip_opt_out: false`**, so the account remains MIP opt-in; every STT request
  now sends `mip_opt_out=true`, giving request-level opt-out without changing
  the project setting or price. Migrations 29–30 are applied, so the live gate
  is now approving one real source through the guarded harness.
- The 12B audio-channel prerequisite is settled as an **additive migration 30**
  field, not an edit to migration 29. New sources must have a measured 1–32
  count; a legacy null row is accepted for display but refused for transcription
  with `422 FOOTAGE_CHANNELS_UNMEASURED` before reservation. There is no silent
  backfill or mono guess; the SQL checks cover the nullable legacy state and the
  `0`/`33` rejections, and the Footage tab disables transcription for that source.
- The orphan-job `429` message now says **Settle it** rather than suggesting a
  refresh route that does not exist without a project.
- The application README title and Phase 14 wording now match the landed
  slices, including slice 3 R2 accounting and slice 4 credit accounting.
- Phase 12D/12E are implemented locally: reviewed cue ranges feed JSON2Video
  `seek`/`duration` with movie-level captions, private output copy, one-pending
  per proposal, three-clip sequential batches, and the existing credit sweep.
- Phase 13 is implemented locally: a bounded structured command list is
  validated against the saved version/fingerprint before a persisted plan;
  apply recomputes it, refuses lock/stale conflicts, and uses the
  `apply_edit_plan` transaction to save the project, mark the plan, and append
  one project revision together; the prior revision is undo. A natural-language
  edit model is not wired; the API/UI accept validated commands.
- Phase 14 slice 4 is landed locally: customer, promotional, and adjustment
  credits have explicit units/statuses, a read-only project summary, idempotency,
  and project-delete preservation. Provider credits are never silently converted
  to dollars; payment writes remain Phase 15.
- The repo README now points at the application README and this roadmap.

Remaining known defects are operational rather than untested local code paths:
the missing remote PR/check run, the lack of a post-migration live image-history
check, and the unverified live Deepgram STT / R2-presign browser path, JSON2Video
clip render/caption behavior, and hosted edit-plan apply. No local test failure
is being hidden.
