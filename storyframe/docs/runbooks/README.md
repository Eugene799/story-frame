# Open-gate runbooks

Phases 17 (launch audit), 22 (measured load and disaster recovery), and D6
(production discovery audit) are **open gates**. The P16D square/horizontal MP4
inspection is also open. The local checks in `tests/local-gates.test.ts` are
deliberately fake-backed and do not close them; the P16D runbook likewise
requires two real rendered MP4s.

These runbooks make the hosted work repeatable. They do not record a hosted
result, and a checked box here is not evidence that a hosted step ran.

| Gate | Runbook | What closes it |
| --- | --- | --- |
| P16D | [Square and horizontal MP4 verification](p16d-format-mp4-verification.md) | Two real JSON2Video renders, downloaded and inspected for canvas, framing, text, product visibility, and audio. |
| Phase 17 | [Launch audit](phase-17-launch-audit.md) | Hosted security/journey review, provider terms, secret rotation, backup policy, and operational evidence. |
| Phase 22 | [Load and disaster recovery](phase-22-load-and-dr.md) | Measured staged load, a restore into an isolated target, and documented RPO/RTO. |
| D6 | [Discovery audit](d6-discovery-audit.md) | Real provider evidence, metric/source review, and demo labels removed only where the data is live. |

## Credentials

[Credential rotation](credential-rotation.md) covers the Cloudflare API tokens
and R2 access keys the app uses: where each value is stored (local `.env`,
Render, and the connected integration), the replacement order, verification,
and revoking the old value after a leak.

## Release

[Release runbook](release.md) is the routine promotion path: push to
`story-frame` (Render deploys on the commit), wait for the CI check
`Typecheck, unit tests, build, SQL`, verify the Render deploy and
`/api/version`, then roll back if needed. A green CI run also triggers
`.github/workflows/deploy-preflight.yml`, which waits for the public origin to
report the pushed commit, probes the live app, and compares the release
runbook's recorded baseline with `/api/version`. When a release moves that
baseline, the workflow rewrites the rows with `--fix`, opens a docs pull request,
starts that pull request's CI run so the required check runs without an approval
click, and squash-merges it once that check is green, closing any older baseline
pull request it supersedes and dispatching the preflight for the merge commit
(GitHub starts no workflows from a `GITHUB_TOKEN` push); any other failed step
opens an issue for the commit instead of failing silently. It is not a launch gate and does not close Phase 17, 22, or
D6.

## Rules

- Use a staging origin and disposable accounts. Do not point a load run or a
  restore drill at production.
- Never paste a token, service-role key, webhook secret, or provider key into
  this repository, a report, a terminal transcript, or a chat message.
- The load harness is read-only. The launch audit is read-only except where a
  step explicitly says it creates or deletes disposable test data.
- Record the operator, date, environment, command, result, and artifact path.
  Keep artifacts free of credentials and signed URLs.
- A local pass is not a hosted pass. Leave the gate open until the evidence
  column is filled in.

## Local commands

```bash
cd storyframe
npm run check
npm test
npm run verify:local-gates
npm run verify:load -- --help
npm run preflight:deploy
GH_TOKEN=<token> npm run check:runbook -- https://storyframe-nse9.onrender.com
```
