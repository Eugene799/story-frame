# Phase 22 — measured load and disaster recovery

**Gate status: open.** The local gate makes 20 concurrent authenticated project
reads and restores a backup into a fresh fake instance. It does not measure a
hosted deployment, multi-instance behavior, or an isolated restore target.

## 1. Read-only load harness

Against StoryFrame, `npm run verify:load` sends only `GET /api/projects/:id`. It
does not create, update, delete, call an AI/provider, or read billing or storage
objects. Password sign-in also makes a Supabase token request; a direct
`LOAD_TEST_ACCESS_TOKEN` avoids it. Nothing is sent to StoryFrame until
`--approve` is present.

It reports p50/p95/p99 latency, status counts, error rate, throughput, and a JSON
result. The request is authenticated; the token is never printed. Every run sends
one preflight, then the warmup requests, then the measured requests.

The approved path is covered locally by `tests/verify-load-cli.test.ts`, which runs
the CLI against an in-process origin and asserts the request count, the `GET`
method, the bearer header, the report file, and that the token is not printed. It
also proves that a run without `--approve` sends nothing and that a failed
preflight stops the run.

### Credentials

Use a disposable account with one project in the staging environment. Prefer a
short-lived access token:

```bash
export LOAD_TEST_BASE_URL="https://staging.example.com"
export LOAD_TEST_PROJECT_ID="<staging-project-uuid>"
export LOAD_TEST_ACCESS_TOKEN="<short-lived token>"
```

Or let the harness sign in with a disposable account:

```bash
export SUPABASE_URL="https://<project>.supabase.co"
export SUPABASE_PUBLISHABLE_KEY="<publishable key>"
export LOAD_TEST_EMAIL="load-test@example.com"
export LOAD_TEST_PASSWORD="<disposable password>"
```

Do not put any of these values in a tracked file, a report, or a chat message.

### Plan, then run

A run without `--approve` performs no network request and exits `2` after
printing the target and request plan:

```bash
npm run verify:load -- --requests 200 --concurrency 20
```

Then run in an approved staging window:

```bash
npm run verify:load -- \
  --approve \
  --requests 200 \
  --concurrency 20 \
  --warmup 10 \
  --p95-ms 750 \
  --max-error-rate 0 \
  --report artifacts/phase22-load.json
```

Use `--json` for machine-readable stdout. `--timeout-ms` defaults to 15,000.
The defaults are 100 measured requests, 10 in flight, 5 warmup requests, a
1,000 ms p95 bound, and an error budget of 0 (any non-2xx response fails). A
wider `--max-error-rate` is an explicit budget, not a pass without failures. The harness rejects a non-HTTPS origin unless it is
localhost, and rejects a base URL with a path or query.

This is a single-endpoint smoke profile, not a full production capacity test.
A full test must add the read/write mix, project sizes, cold/warm caches, and
provider-independent routes that the launch traffic actually uses.

## 2. Load evidence

| Field | Value |
| --- | --- |
| Environment and deployment id |  |
| Release commit |  |
| Region / instance count |  |
| Requests / concurrency / warmup |  |
| p50 / p95 / p99 |  |
| Error rate and status counts |  |
| Throughput |  |
| Threshold result |  |
| Artifact path (no secrets) |  |
| Operator/date |  |

Record the first saturation point and the bottleneck (CPU, memory, database
connections, provider quota, or network). Do not infer multi-instance behavior
from a single process.

## 3. Restore drill

Use a separate staging Supabase project and R2 bucket. Never restore over
production. Prefer a database backup/PITR restore when available; use the
application backup bundle (`16A`) to verify the application-level restore path.

1. Record the source environment, backup timestamp, and target environment.
2. Create the isolated target and apply every migration in filename order.
3. Restore the database snapshot/PITR, or import a project backup bundle with
   `POST /api/studio/backups/import` using a disposable staging account.
4. Verify sign-in, project read, document content, media references, and one
   non-billable route against the restored target.
5. Verify a restored project gets a new project id and does not collide with the
   source.
6. Delete the disposable account and target resources, or record why they are
   retained.
7. Record the restore duration, data-loss window, and any manual repair.

### RPO/RTO definitions

- **RPO** — the maximum age of data that could be lost, measured from the newest
  recoverable backup/WAL point to the failure time.
- **RTO** — wall-clock time from the restore decision to a verified, serving
  application in the isolated target. Include provisioning and DNS/traffic
  changes if they are part of the real recovery.

| Measure | Target | Measured | Evidence |
| --- | --- | --- | --- |
| Database RPO |  |  |  |
| R2 object RPO |  |  |  |
| Database RTO |  |  |  |
| Full application RTO |  |  |  |
| Last successful restore |  |  |  |

**Exit criteria:** a measured load artifact and a measured restore artifact exist
for the recorded release; RPO/RTO are documented with owners; every failure has
a remediation or an explicit launch-scope decision. The local gate remains
labeled local.
