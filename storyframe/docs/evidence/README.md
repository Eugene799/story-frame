# Gate-evidence ledger

`gates.json` records which development-complete gates have current-build
evidence. It follows the 16 ordered gates in the development complete checklist;
a phase-table status is not evidence on its own.

Evidence is pinned to the **application-code commit**, not the deployed
`/api/version` commit. A documentation-only deploy moves `liveCommit` without
invalidating gates. A change to application code moves `release`, and every
existing pass fails validation until it is re-verified or reopened.

`npm run verify:gates` validates the ledger and CI runs it. The check is
deliberately small: it enforces what the ledger itself can prove, and leaves the
environment, command, expected/observed values, and artifact path in the record
Markdown.

## Statuses

| Status | Meaning | Required |
| --- | --- | --- |
| `open` | No accepted current-build evidence yet. Never a failure. | `evidence` may be empty; no waiver |
| `pass` | A current-build check ran and its result was accepted. | At least one evidence entry, all from the application `release` |
| `waived` | The owner explicitly accepts not running the check. Not a pass. | `waiver` with `owner`, `date`, and `rationale` |

## Schema

Top level:

| Field | Required | Meaning |
| --- | --- | --- |
| `release` | yes | Full 40-character application-code commit the evidence is tied to. |
| `liveCommit` | no | Full `/api/version` commit that was live when the ledger changed; may be documentation-only and ahead of `release`. |
| `updatedAt` | yes | Date the ledger last changed (`YYYY-MM-DD`). |
| `gates` | yes | Exactly one entry per gate id, in any order. |

Each gate:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | One of the 16 ids in `scripts/verify-gates.ts`. |
| `title` | yes | Human-readable gate name. |
| `status` | yes | `open`, `pass`, or `waived`. |
| `evidence` | yes | Array; empty until evidence is captured. |
| `waiver` | no | `null` or `{ owner, date, rationale }`. |
| `notes` | no | Short current state; no secrets. |

Each evidence entry:

| Field | Required | Meaning |
| --- | --- | --- |
| `record` | yes | Markdown file under `docs/evidence/` with the full observation. |
| `release` | yes | Must equal the application `release`. |
| `recordedAt` | yes | Date the check ran (`YYYY-MM-DD`). |
| `owner` | yes | Person accountable for the result. |

Unknown fields are ignored, so adding descriptive metadata does not require a
validator change.

## The record file

`docs/evidence/<gate>-<slug>.md` holds what the JSON deliberately does not:
environment, release commit, command or artifact path, expected value, observed
value, result, and owner/date. Keep credentials, signed URLs, and private media
out of the repository.

## Closing a gate

1. Run the check on the current build, following the gate's checklist entry.
2. Write the record file with the observation.
3. Add an evidence entry with the application `release`, set `status` to `pass`,
   and update `updatedAt`.
4. Run `npm run verify:gates`; land the record and ledger through a pull request.

A waiver records the owner's decision in a record file and in
`waiver.rationale`; it does not turn a failing check into a pass.

When application code changes, update `release` and re-verify the affected
gates, or set them back to `open`. A documentation-only deploy only updates
`liveCommit`.

## Current state (2026-12-07)

All 16 gates are `open`. The application build is `ed1f65c`; the live origin
serves the documentation baseline `1e326f0`. Health is green, Leonardo reports
working, and CI and the deploy preflight passed, but no signed-in, provider,
render, billing, email, webhook, publishing, load, or discovery journey has been
recorded for this build. The 2026-12-04 audit remains the last full assessment:
**NOT READY**.
