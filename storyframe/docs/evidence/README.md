# Gate-evidence ledger

`gates.json` is the single record of which development-complete gates have
current-build evidence. It follows the 16 ordered gates in the development
complete checklist; a phase table status is not evidence on its own.

Evidence is tied to the **application-code commit**, not the deployed
`/api/version` commit. A documentation-only deploy moves `liveCommit` without
invalidating every gate; a change to application code moves `release`, and the
affected gates must be re-verified.

`npm run verify:gates` validates the ledger. CI runs it, so a gate cannot claim
a pass without a record file, an owner, and a matching application release.

## Statuses

| Status | Meaning | Required fields |
| --- | --- | --- |
| `open` | No accepted current-build evidence yet. This is the default and is never a failure. | `evidence` may be empty; `waiver` must be `null` |
| `pass` | A current-build check was executed and its result was accepted. | At least one evidence entry; every entry must validate |
| `waived` | The owner explicitly accepts not running the check. Not a pass. | `waiver` with `owner`, `date`, and `rationale` |

## Schema

Top level:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | Always `1`. |
| `release` | yes | Full 40-character application-code commit the evidence is tied to. |
| `liveCommit` | no | Full `/api/version` commit that was live when the ledger was updated; may be a documentation-only commit ahead of `release`. |
| `deployId` | no | Render deploy id for the frozen candidate. |
| `updatedAt` | yes | Date the ledger last changed (`YYYY-MM-DD`). |
| `gates` | yes | Exactly one entry for every gate id, in any order. |

Each gate:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | One of the 16 ids in `scripts/verify-gates.ts`. |
| `title` | yes | Human-readable gate name. |
| `status` | yes | `open`, `pass`, or `waived`. |
| `evidence` | yes | Array; empty unless evidence was captured. |
| `waiver` | no | `null` or `{ owner, date, rationale }`. |
| `notes` | no | Short current state; no secrets. |

Each evidence entry:

| Field | Required | Meaning |
| --- | --- | --- |
| `record` | yes | Markdown record under `docs/evidence/`, e.g. `docs/evidence/p1-models.md`. |
| `release` | yes | Must equal the top-level application `release`. |
| `environment` | yes | Where it ran: `local`, `hosted`, `browser`, or `export`. |
| `recordedAt` | yes | Date the check ran (`YYYY-MM-DD`). |
| `owner` | yes | Person accountable for the result. |
| `artifact` | yes | Where the observed result lives (record section, local artifact path, export id). Never a signed URL or private media file. |

## Closing a gate

1. Run the check on the current build, following the gate's checklist entry.
2. Write `docs/evidence/<gate>-<slug>.md` with environment, application commit,
   command or artifact, expected value, observed value, result, and owner/date.
   Keep credentials, signed URLs, and private media out of the repository.
3. Add an evidence entry to that gate in `gates.json` with the application
   `release`, set `status` to `pass`, and update `updatedAt`.
4. Run `npm run verify:gates`, then land the record and ledger through a pull
   request.

For a waiver, record the owner's decision in `waiver.rationale` and in a record
file. A waiver does not turn a failing check into a pass.

When application code changes, `release` changes and the old evidence no longer
matches: re-run the affected checks and update `release`, or set the gate back to
`open`. A documentation-only deploy only updates `liveCommit`; existing evidence
stays valid. The validator rejects evidence whose `release` differs from the
ledger's application release.

## Current state (2026-12-07)

All 16 gates are `open`. The application build is `ed1f65c`; the live origin
serves the documentation baseline `1e326f0`. Health is green, Leonardo reports
working, and CI and the deploy preflight passed, but no signed-in, provider,
render, billing, email, webhook, publishing, load, or discovery journey has been
recorded for this build. The 2026-12-04 audit remains the last full assessment:
**NOT READY**.
