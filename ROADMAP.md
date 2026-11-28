# StoryFrame roadmap and merge gates

The application lives in [`storyframe/`](storyframe/README.md). This file is the
repo-level status and sequencing view so the phase prompts at repository root
are not mistaken for completed work.

## Current state

- Branch: `phase-11-fixes`
- Last commit: `167f53b` — effective-dated provider spend provenance.
- Branch position: 9 commits ahead of `phase-10-11`, 0 behind; no open PR or issue
  is visible on the connected repository.
- CI: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs the offline
  checks (`check`, `test`, `build`, `verify:sql`) from `storyframe/`.
- Implemented: Phases 1–11, plus Phase 14 slices 1–3 (read-only project spend
  views; effective-dated provider rate card and provider/model provenance;
  project-attributable R2 storage and Class A/B operation accounting) and the
  image-ledger retention fix.
- Not implemented: Phases 12–13, the rest of Phase 14, Phases 15–22, and the
  optional D1–D6 discovery track.

## Merge and deployment gates

These are ordered; the branch can merge as code before every hosted check, but
it is not safely deployable until the migration gate passes.

1. **Apply hosted migrations 24–28 in filename order.** They are currently
   documented as unapplied. Migration 26 changes project deletion from
   cascade-delete to `on delete set null`; until it runs, hosted project
   deletion still erases image cost rows. Migration 27 creates the rate card and
   the breakdown view the spend route reads; migration 28 adds the R2 ledger and
   the storage/operation views.
2. **Run the deploy preflight and live routes.** At minimum:
   `npm run verify:sql` locally, `npm run preflight:deploy -- <origin>`, and the
   relevant live route checks. The preflight checks the Phase 11 variant columns
   and all six Phase 14 spend/R2 views.
3. **Push the branch and open the PR.** No PR exists yet, so GitHub CI has not
   run against these commits. The local checks are green, but that is not the
   same as a green remote check run.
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
| 12 — footage repurposing | Not started | Separate Deepgram STT verification and price; JSON2Video trim/reframe capability check |
| 13 — scoped AI editing | Not started | Edit-plan contract, allowlisted commands, fingerprint recheck, bounded undo |
| 14 — actual cost ledger | Slices 1–3 landed | Credit accounting, promotional/customer-credit states, reconciliation |
| 15 — subscriptions and payments | Not started | Phase 14 metering; owner approval for the payment provider and prices |
| 16 — backups, teams, brands, formats | Not started | Independent substeps; backup/restore first |
| 17 — launch audit | Not started | Real journeys for Modes A, B, and C |
| 19 — multilingual versions | Not started | Verified translation/voice behavior and timing changes |
| 20 — publishing and analytics | Not started | One verified publishing integration and authorized metrics |
| 21 — public API and templates | Not started | Scoped credentials, idempotency, signed webhooks, sanitized templates |
| 22 — load and disaster recovery | Not started | Measured load and exercised recovery runbooks |
| D1–D6 — discovery | Optional | Niche profile, trend ingestion, idea generation, refresh, project conversion, controls |

Phase 12 must stop at a blocked prerequisite rather than faking a transcript or
claiming trim precision that JSON2Video has not demonstrated. Phase 15 must not
be wired to a payment provider until the metering model and product prices are
approved.

## Ranked follow-ups

Ranked by value per unit of risk, not by phase number.

1. **Close the migration/deploy gate.** Small, critical, and the only item that
   prevents a silent image-cost loss on the current hosted deployment.
2. **Push and verify CI on the branch.** Small, critical for an evidence-backed
   merge; the workflow already exists.
3. **Hosted image-history verification.** Medium; proves the migration and
   owner-settled orphan path outside the fake store.
4. **Phase 14 remainder: credit accounting.** Provider spend, the effective-dated
   rate card, and project-attributable R2 storage/operations are now covered; add
   promotional-credit and customer-credit states plus reconciliation. This is the
   highest-value unblocked feature because Phase 15 depends on it.
5. **Phase 12A–12B: ingest and transcription.** High product value, but it
   needs the separate Deepgram STT contract verified before code claims it.
6. **Phase 13: scoped edit plans.** High value for controlled AI editing; build
   the validated plan and undo path before any mutation endpoint.
7. **Phase 16A: versioned backup and restore.** High risk reduction; include
   referenced media, not metadata JSON alone.
8. **Phase 17: launch audit.** Mandatory before any release decision; it is a
   gate, not a feature.
9. **Phase 15: subscriptions and payments.** Large and approval-bound; do it
   only after Phase 14 measures representative workflows.
10. **Phase 19–22 and D1–D6.** Sequence after the core modes and cost controls;
    each needs its own live acceptance evidence.

## Alignment fixes in this pass

- The orphan-job `429` message now says **Settle it** rather than suggesting a
  refresh route that does not exist without a project.
- The application README title and Phase 14 wording now match the committed
  slices and the landed slice 3 R2 accounting.
- The repo README now points at the application README and this roadmap.

Remaining known defects are operational rather than untested code paths: the
five hosted migrations, the missing remote PR/check run, and the lack of a
post-migration live image-history check. No local test failure is being hidden.
