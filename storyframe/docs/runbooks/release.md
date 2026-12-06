# Release runbook — promoting a commit to Render

**Scope.** This is the routine promotion path for the hosted service: commit on
`story-frame` → GitHub Actions → Render → verification → rollback. It does not
cover credential activation (see [Phase 17](phase-17-launch-audit.md)), schema
changes beyond the forward-only rule, or DNS cutover.

**Do not use this runbook to make a change the owner has not authorized.** Every
command below that writes (push, revert, rollback) is a release action.

## Hosted settings a push cannot change

These are dashboard or Blueprint settings, not repository content. Verify them
before a release; a push does not update them, and a `render.yaml` change only
applies on a Blueprint sync.

| Setting | Value verified read-only on 2026-12-03 |
| --- | --- |
| Service | `srv-dc3vnonf3r2c739s443g`, `https://storyframe-nse9.onrender.com` |
| Repository | `https://github.com/Eugene799/story-frame`, linked through GitHub |
| Branch | `story-frame` |
| Root directory | `storyframe` |
| Auto-deploy | on, trigger **On Commit** (`commit`) |
| Runtime plan | `free` |
| Build plan | `starter` |
| Deployed commit | `bb545eacea030bd8747cd4e7a1bf1c68801767f2` |
| Last deploy | `dep-dcaiua67bikc739t2j10`, created `2026-12-06T09:47:20Z`, live `09:48:25Z` |
| Post-deploy verification | 2026-12-04: `/api/version` returned commit `b33235086a2e4ac01c11342bd5b7ca62b4f554ca`, built `2026-12-04T10:36:23.038Z`; `preflight:deploy` 34/34, exit 0 |

The `Deployed commit` and `Last deploy` rows are the **recorded baseline**, not a
live reading. Compare them with the live service:

```bash
export GH_TOKEN=<token with repository read access>
export RENDER_API_KEY=<Render key>              # optional: checks the deploy row
export RENDER_SERVICE_ID=srv-dc3vnonf3r2c739s443g
npm run check:runbook -- https://storyframe-nse9.onrender.com
npm run check:runbook -- https://storyframe-nse9.onrender.com --fix
```

The check passes when the live commit is ahead only by documentation commits, so
the docs deploy that keeps the table current does not invalidate it. Proving
that needs the compare API: set `GH_TOKEN` (or the `GITHUB_TOKEN` the workflow
sets) with repository read access. Without a token the gap counts as unproven
and the check fails, saying so. `RENDER_API_KEY` and `RENDER_SERVICE_ID` also
require that the recorded deploy id shipped the recorded commit.

`--fix` rewrites the two rows from the live values instead of pasting the output
by hand: the commit `/api/version` serves, and the newest deploy that shipped
that commit, which is not always the newest deploy while one is still starting.
The runbook edit still goes through a pull request. Without Render credentials,
or when no recent deploy shipped the live commit, it leaves the `Last deploy`
row alone and says so.

The post-deploy workflow runs this check on every release. When only the record
is stale it runs `--fix` itself and opens a pull request titled
`Record the <short> release baseline`, so the release does not need a second
hand-written pull request. That needs `RENDER_API_KEY` as a repository secret,
because the `Last deploy` row can only be written from the service's deploy
list; `RENDER_SERVICE_ID` defaults to the service in the table. Without the
secret the workflow files the issue instead of opening the pull request.

Once that pull request exists the workflow finishes it: it starts the pull
request's own held CI run, waits for branch protection to report
`mergeStateStatus: CLEAN` (which it does only when the required check on the
head is green), squash-merges the pull request, and closes any older open
`Record the <short> release baseline` pull request the merge supersedes. A
release therefore costs no hand-written pull request, no approval click, and no
manual merge. When that pull request merges, the run finishes green: the stale
record was handled, not a failed verification. A failing check, or a head that
never becomes mergeable, fails the step with the pull request number and files
the issue, so a person is involved only when the automation could not finish.

A merge made with `GITHUB_TOKEN` is a push GitHub starts no workflows from, so
the workflow dispatches `Deploy preflight` for the merge commit. That run
verifies the documentation-only deploy the way it verifies any other, and the
runbook check accepts the two rows it just wrote as ahead of the record. If the
dispatch fails the step logs a warning rather than failing a release whose
record is already correct.

GitHub creates the run that a workflow-opened pull request triggers in an
approval-required state, and that is the run branch protection evaluates. The
workflow starts it itself with
`gh api --method POST repos/<owner>/<repo>/actions/runs/<id>/approve`, so the
required check runs without an approval click. A `workflow_dispatch` run cannot
take its place: GitHub evaluates checks only from `push`, `pull_request`,
`pull_request_review`, `pull_request_target`, `deployment` and
`deployment_status` runs, so a dispatched run's checks do not satisfy a
required check even when they pass on the same commit. That is why `ci.yml` has
no `workflow_dispatch` trigger: a manual run there would not count for the gate,
and nothing needs one.

Read the live values without changing anything (the key needs service read
access; never print it):

```bash
curl -fsS -H "Authorization: Bearer $RENDER_API_KEY" \
  https://api.render.com/v1/services/srv-dc3vnonf3r2c739s443g \
  | jq '{branch, autoDeploy, autoDeployTrigger, repo,
         plan: .serviceDetails.plan, buildPlan: .serviceDetails.buildPlan,
         suspended}'
```

Required answers: `branch: "story-frame"`, `autoDeployTrigger: "commit"`,
`repo` naming the repository, `suspended: false`. If the trigger is anything
else, restore it with `PATCH /v1/services/<id>` and
`{"autoDeployTrigger":"commit"}` (dashboard: *Settings → Build & Deploy →
Auto-Deploy → **On Commit***). Never use *After CI Checks Pass*: Render would
wait for every check on the commit, including the `Deploy preflight` check,
while that check waits for the commit to be live, so no merge would deploy.

`render.yaml` declares `plan: starter`, but the running service is on `free`.
That mismatch is known and is not corrected by a push; a Blueprint sync would
try to apply `starter`.

**Stored env must be deployable.** `BILLING_PROVIDER=stripe` requires both
`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; the server throws at startup
without them. `npm run verify:launch` reports missing required key names
without printing values. Fix the stored env before pushing.

## How the gate behaves

- Render deploys as soon as a commit lands on `story-frame`
  (`autoDeployTrigger: commit`). It does not wait for CI: `checksPass` deadlocks
  against `.github/workflows/deploy-preflight.yml`, because Render would wait
  for that workflow's check while the check waits for the deployed commit to be
  live.
- The workflow is `.github/workflows/ci.yml` at the repository root (name `CI`).
  Its one job is named **`Typecheck, unit tests, build, SQL`**. That job name is
  the check name to look for in GitHub and in branch-protection rules. It runs
  on `push` and `pull_request` only; the post-deploy workflow starts the
  baseline pull request's own run instead of dispatching one, because a
  dispatched run's checks do not satisfy the required check.
- The CI job runs in `storyframe/` on Node 26: `npm ci --no-audit --no-fund`,
  `npm run check:migrations`, `npm run check`, `npm test`, `npm run build`,
  `npm run verify:sql`.
- After a green `CI` run on a push to `story-frame`,
  `.github/workflows/deploy-preflight.yml` waits up to 15 minutes for
  `/api/version` to report that commit, runs `npm run preflight:deploy`, and
  uploads the log. It verifies the deploy; it cannot gate it. With
  `RENDER_API_KEY` set the wait also reads the service's deploy list: a
  commit with no Render deploy after three minutes gets one started through
  the API for that commit, so a missed webhook delivery costs no step, a
  deploy that ends `build_failed`, `update_failed`, `canceled`, or
  `pre_deploy_failed` fails the run at once with that cause, and a deploy that
  reports `live` while `/api/version` still serves an older build gets the same
  commit rebuilt with the build cache cleared.
- Because Render no longer blocks on checks, GitHub is the pre-merge gate.
  `story-frame` is protected: it requires a pull request before merging, requires
  the **`Typecheck, unit tests, build, SQL`** check on the pull request head,
  requires that head to be up to date with `story-frame`, and applies those
  rules to administrators. Direct pushes, force pushes, and branch deletion are
  rejected. No approving review is required, so the repository owner can merge
  their own pull request once CI is green.
- The up-to-date requirement is strict status checks (`strict: true`). A pull
  request that was green on an older base cannot merge once `story-frame` moves:
  GitHub reports "This branch is out of date with the base branch" and disables
  the merge button, because CI has not run on the tree that would actually land.
  Update the branch and wait for a fresh green run (step 2).
- A push to any branch other than `story-frame` runs CI but does not deploy.

## 1. Cut and check the candidate locally

```bash
cd storyframe
git fetch origin
git switch -c <candidate-branch> --no-track origin/story-frame
git status --short          # must print nothing
git rev-parse HEAD          # record this as CANDIDATE
```

Cut the branch from `origin/story-frame`; `story-frame` requires a pull request,
so the release lands through one and a direct push is rejected. Do not merge a
commit that has not passed CI.

Run exactly what CI runs:

```bash
npm ci --no-audit --no-fund
npm run check
npm test
npm run build
npm run verify:sql
```

`npm run build` also runs `postbuild`, which writes `dist/version.json` with the
current commit. If the shell exports `NODE_ENV=production`, use
`npm ci --include=dev` or the type packages will be skipped.

Probe the currently deployed origin from a shell that holds the deploy values
(provider `WARN` lines are expected while optional keys are unset):

```bash
npm run preflight:deploy -- https://storyframe-nse9.onrender.com
```

Stop before pushing if any local check fails, `git status` is dirty, or the
preflight reports a `FAIL`. A preflight run against the old deploy proves the
old deploy is healthy; it is a baseline, not evidence for the new commit.
`/api/version` is live on the hosted service, so the public-origin preflight is
7/7 against a healthy deploy and a `/api/version` failure there is a real
failure rather than an expected one. The free instance may be asleep; the first
request can fail with an origin error. Warm `/api/health` and rerun the
preflight before treating that as a regression.

## 2. Push the branch, open the pull request, and watch CI

```bash
git push -u origin HEAD
gh pr create --base story-frame --head "$(git branch --show-current)" \
  --title "<title>" --body "<what changed and how it was checked>"
```

The pull request is the release gate: branch protection requires it, the
`Typecheck, unit tests, build, SQL` check on its head, and a head that is up to
date with `story-frame`. When the base moves while the pull request is open,
GitHub blocks the merge with "This branch is out of date with the base branch";
that is the gate working, not a transient error. Bring the branch up to date and
let CI run again on the new head:

```bash
git fetch origin
git merge --no-edit origin/story-frame   # or: gh pr update-branch <number>
git push
```

The merge creates a new head commit, so the earlier green run no longer counts
and the required check must pass again. Resolve a non-fast-forward by fetching
and merging normally; never `git push --force` a shared branch.

Find the run for the pull request head and wait for it:

```bash
gh run list --workflow CI --branch "$(git branch --show-current)" --limit 3
gh run watch <run-id> --exit-status
```

Confirm the check by name on the exact commit:

```bash
gh api "repos/Eugene799/story-frame/commits/$(git rev-parse HEAD)/check-runs" \
  --jq '.check_runs[] | {name, status, conclusion}'
```

Expected: every check run named `Typecheck, unit tests, build, SQL` on the pull
request head is `status: "completed"` with `conclusion: "success"`. The same job
can appear once for the branch push and once for the pull request; both must
pass. The audited run #100 on `961f26c` took 37 seconds from creation to
success, so a normal run is short; a queued or cancelled run is not a pass. A
newer push cancels the older run because of the workflow's `concurrency` group,
so watch the run for the current HEAD.

When CI finishes, the preflight workflow starts and adds a second check,
`Verify the public origin after deploy`, on the same commit. It verifies the
live deploy; it is not a deploy gate.

Once the required check is green, merge the pull request with a squash merge so
`story-frame` stays linear:

```bash
gh pr merge <number> --squash --delete-branch
```

## 3. Confirm Render started on the merge

```bash
curl -fsS -H "Authorization: Bearer $RENDER_API_KEY" \
  "https://api.render.com/v1/services/srv-dc3vnonf3r2c739s443g/deploys?limit=5" \
  | jq '.[] | {id: .deploy.id, status: .deploy.status,
                commit: .deploy.commit.id,
                createdAt: .deploy.createdAt,
                finishedAt: .deploy.finishedAt}'
```

Expected: a deploy whose `commit` equals the squash merge commit, ending
`status: "live"`. With the `commit` trigger it normally appears within seconds
of the merge and before the merge commit's CI run finishes; that ordering is
expected. Record the merge commit for the checks in step 4:

```bash
MERGE_COMMIT=$(gh pr view <number> --json mergeCommit --jq .mergeCommit.oid)
```

A deploy for a different commit means the branch or trigger is wrong — stop and
inspect, do not trigger a manual deploy.

If no deploy appears within a few minutes of the merge, check the trigger, the
branch, and that Render sees the repository through a Git provider. A push that
never reaches Render leaves no deploy row at all: GitHub does not redeliver a
failed webhook delivery, and Render cannot retry an event it never received
(the `b2b8815` release on 2026-12-03 needed a manual deploy for this reason).
The preflight covers that state itself: after three minutes with no deploy it
starts one through the Render API for the merge commit and keeps waiting, so a
missed webhook costs no step. A manual deploy is only the fallback when that
request fails, and the run names the HTTP status then; it bypasses the trigger,
so use one only after recording why it did not fire.

A deploy can also report `live` while the process keeps serving the previous
build. `/api/version` is `no-store`, so that is a stale build, not a cached
response. The `f5356d88` release on 2026-12-03 did this: the auto-deploy was
`live` at 19:57:33, but `/api/version` kept returning `21227b96` until a
cache-clearing rebuild finished at 20:09:08. The preflight handles that state
too: after three minutes of a `live` deploy that still does not serve the
commit, it starts the same commit again through the API with
`clearCache: clear`, waits for the rebuilt deploy, and fails with that cause if
the origin still serves the older build once the rebuild is `live`. A rejected
rebuild request fails the run with the HTTP status and names a manual deploy
with **Clear build cache** as the fallback.

## 4. Verify what is live

`.github/workflows/deploy-preflight.yml` runs automatically after the `CI`
workflow succeeds on a push to `story-frame`. It waits up to 15 minutes for
`/api/version` on the public origin to report the merge commit, then runs the
deploy preflight with `EXPECTED_COMMIT` set, so a stale or mismatched deploy
fails the job and the log is uploaded as an artifact. With `RENDER_API_KEY` set
the wait also reads the Render deploy list: no deploy for the commit after
three minutes is started through the API and then waited on; a deploy that
ended `build_failed`, `update_failed`, `canceled`, or `pre_deploy_failed` fails
the run with that cause instead of a bare timeout; and a deploy that is `live`
while the origin still serves an older build is started again for the same
commit with the build cache cleared. The rebuild gets its own time, normally
under two minutes on this service, and the run fails with the stale-build cause
if the origin still does not serve the commit once the rebuilt deploy is
`live`. It probes the public origin only; the env and schema portions of
the preflight need deploy values and stay manual. `workflow_run` fires only when the workflow file exists on the
repository's default branch; until then, dispatch it by hand:

```bash
gh workflow run "Deploy preflight" -f commit="$MERGE_COMMIT"
```

The same checks run manually:

```bash
curl -fsS https://storyframe-nse9.onrender.com/api/version | jq .
curl -fsS https://storyframe-nse9.onrender.com/api/health | jq .
EXPECTED_COMMIT="$MERGE_COMMIT" npm run preflight:deploy -- https://storyframe-nse9.onrender.com
```

Accept the release only when all of these hold:

- `/api/version` returns `{"commit": "<MERGE_COMMIT>", "builtAt": "<ISO time>"}`
  with the full commit id equal to `$MERGE_COMMIT`. The endpoint is `no-store`,
  so a CDN or proxy cannot hide an old build.
- `/api/health` returns `200` with
  `{"ok": true, "ready": {"auth": true, "ledger": true, "storage": true}}`.
  `503` means a required deploy value is missing or the process did not start.
- `preflight:deploy` exits `0`. Without deploy values the public-origin part is
  7/7: the built client, its referenced asset, `/privacy`, `/terms`,
  `/api/health`, `/api/version` (commit match), and the unknown-`/api` JSON 404.
  With the deploy env loaded the whole run is 34/34, and optional-provider
  `WARN` lines are not failures.
- The Render deploy record for that commit is `live`.
- The recorded baseline is current. The post-deploy workflow checks it after
  every release; when a release moved it, the workflow rewrites the two rows,
  opens a `Record the <short> release baseline` pull request, and merges it once
  its required check is green. That is a handled stale record, so the run
  finishes green and files no issue. The merge deploys a documentation-only
  commit, which the check accepts as ahead of the row it just wrote. Run
  `npm run check:runbook -- https://storyframe-nse9.onrender.com --fix` by hand
  only when that pull request was not opened or not merged.

`/api/version` is live on the hosted service, so a JSON `404` from it is a
failure rather than an expected state: it means the running build does not
include `server/version.ts`. Do not fall back to the Render deploy record's
commit id in that case; treat the release as unverified.

A failed step in `.github/workflows/deploy-preflight.yml` opens an issue titled
`Post-deploy verification failed for <short sha>` and labelled `post-deploy`, or
comments on the open one for that commit, with the run URL and which check
failed. **A stale recorded
baseline alone neither fails the run nor files an issue**: the workflow records
the check's failure without failing the job, rewrites the rows, opens `Record
the <short> release baseline`, and merges it itself once its required check is
green, so the release needs no click. Every other failure — a failed
probe, a commit that never became live, a rewrite that could not read the
deploys, or a pull request that never turned green or could not be merged —
still files the issue, and its body names the `GH_TOKEN` requirement and the
`--fix` command, so
reproducing the record by hand does not start with pasting output. This is the
notification path: the workflow verifies a deploy and does not gate it, so a red
run does not stop traffic.

## 5. Roll back

Roll back on any of: `/api/health` non-200 or `ok: false`, `/api/version`
commit mismatch, sustained 5xx, or a broken sign-in/upload path. Choose the path
by urgency.

**Immediate — redeploy the last known-good deploy (no CI wait):**

1. Render dashboard → the service → **Deploys**.
2. Find the last deploy that was `live` before this release.
3. **Rollback** to that deploy and confirm.

Render rebuilds and serves that commit immediately; the auto-deploy trigger
applies to new commits, not to an explicit rollback. Verify with `/api/version`
(it must name the older commit) and `/api/health`; `builtAt` changes because the
build is new.

**Auditable — revert the commit and go through CI again:**

```bash
git fetch origin
git switch -c revert/<bad-commit> --no-track origin/story-frame
git revert --no-edit <bad-commit>
git push -u origin HEAD
gh pr create --base story-frame --head "$(git branch --show-current)" \
  --title "Revert <bad-commit>" --body "Restores the last known-good state."
```

Merge the pull request once the required check is green. Render deploys the
revert merge commit, and the preflight verifies it. This leaves a reviewable
trail and is the right path when there is time.

**Schema rule.** Migrations are applied out of band and are forward-only;
[`supabase/migrations/README.md`](../../supabase/migrations/README.md) is the
policy. CI's **Migration immutability (forward-only)** step diffs the migration
directory from the merge base and fails on a modified, deleted, renamed, or
retyped file that already existed there; a new timestamped file is the only
accepted change. Rolling back application code does not roll back the database.
If the release applied a migration, do not revert the migration file or restore
the database as part of a routine rollback: the old code must remain compatible
with the new schema, or ship a forward migration. A restore is a Phase 22
decision.

**Configuration rule.** Render snapshots environment variables when a deploy
starts, and an env edit does not redeploy by itself. If the failure is a missing
or wrong value, fix it and then create a deploy; do not assume the running
instance picked it up.

## 6. Record the evidence

Keep, without secrets or signed URLs:

- candidate and released commit SHA;
- CI run URL, check name `Typecheck, unit tests, build, SQL`, conclusion, start
  and end time;
- Render deploy id, commit, `createdAt`/`finishedAt`, final status;
- `/api/version` and `/api/health` output, and the preflight summary line;
- any rollback: the deploy or revert commit used and the reason.

Add the release row to the evidence table in
[Phase 17](phase-17-launch-audit.md). A green CI run and a `live` deploy are not
a substitute for the hosted journey checks in that runbook.

## Current live baseline (2026-12-04)

On 2026-12-04, PR #49 was squash-merged to `story-frame` as
`b33235086a2e4ac01c11342bd5b7ca62b4f554ca`. Render deploy
`dep-dc99f368bjmc738klao0` was created at `2026-12-04T10:35:56Z` and finished
`live` at `2026-12-04T10:37:02Z`. `/api/version` returned:

```json
{"commit":"b33235086a2e4ac01c11342bd5b7ca62b4f554ca","builtAt":"2026-12-04T10:36:23.038Z"}
```

Post-deploy `preflight:deploy` with
`APP_ORIGIN=https://storyframe-nse9.onrender.com` exited `0` with **34/34**
checks passed. This release does not close P16D: that phase remains **PARTIAL**
until a real square MP4 and a real horizontal MP4 are rendered, downloaded, and
visually inspected with the [P16D runbook](p16d-format-mp4-verification.md).

This documentation update did not trigger a redeploy. Never take a candidate
from this section. Read the live commit from `/api/version` or the Render
deploy list, cut the candidate from `origin/story-frame`, and use
`git rev-parse HEAD` on that branch as CANDIDATE.
