# D6 — production discovery audit

**Gate status: open.** Discovery currently uses only the deterministic
fake studio provider. Every idea and evidence row is labeled `demo: true`; live
discovery is off, so no live YouTube Data API adapter reads
`YOUTUBE_DATA_API_KEY`. Do **not** remove the demo labels to make the surface
look finished.

> **Credential status (2026-12-02):** `YOUTUBE_DATA_API_KEY` now holds a real
> 39-character `AIza` Data API key, not the OAuth client secret. The client secret
> is correctly named `YOUTUBE_DATA_CLIENT_SECRET`; `YOUTUBE_DATA_CLIENT_ID` is the
> Google OAuth Web client ID. Live discovery is still off because
> `YOUTUBE_DISCOVERY_MODE` is unset. A YouTube account is connected to Freebuff
> integrations, but that connection gives the server no credential and no token.

## 0. Implemented locally, disabled by default

The read-only slice exists and is fake-backed tested. `server/studio-providers.ts`
is the selection seam: it keeps the fake provider unless
`YOUTUBE_DISCOVERY_MODE=live`, an `AIza` Data API key, and the Supabase ledger
configuration all exist. The default is demo, so every route still uses the fake
provider and every card stays demo-labeled.

- `server/studio-providers.ts` — the disabled-by-default seam. A `live` request
  without a usable key or ledger stays on the fake bundle, records a reason, and
  logs one reason-only startup warning; a missing migration 41 or 42 fails closed
  at the first reservation.
- `GET /api/studio/discover` is read-only. An absent or expired current batch
  returns `needsBatch: true` with no cards; saving preferences reloads this GET
  and never creates a batch. `POST /api/studio/discover/refresh` creates the
  first batch with one search, but a refresh of an existing batch reuses its
  saved video ids through one `videos.list` call (one data unit, no search).
  User traffic is capped at 80 searches in Google's separate 100/day bucket and
  9,500 data-pool units, holding 20 searches and 500 units back for QA, retries,
  and this audit. Search calls do not spend the data-pool reserve; each account
  also gets four new batches/day, one refresh/day, ten minutes between batches,
  and one search in flight.
- `server/youtube-data.ts` — injected `search.list`/`videos.list` client. It refuses
  any value that is not a 39-character `AIza` Data API key, so the OAuth client
  secret in `YOUTUBE_DATA_CLIENT_SECRET` cannot be sent to Google.
- `server/discovery-youtube.ts` — maps public videos to evidence with observed
  metrics, `demo: false`, and a 30-day expiry. It reserves quota before every call
  and never downloads media, transcripts, or comments.
- `server/discovery-quota.ts` plus migrations 41–42 — Pacific-Time daily `search` and
  `units` buckets, reserved atomically by one SQL statement so two instances cannot
  both take the last unit, plus the per-account batch/refresh counters and search
  lease. Discovery responses include read-only usage for both buckets, the next
  batch and saved-refresh costs, and `canRefresh` reasons; the Discover panel shows
  the remaining budget and disables the action before an exhausted bucket would
  refuse it. Per-account caps are enforced by the ledger when the action runs.
  A search or videos call that throws refunds the account's batch or refresh slot
  through the release RPCs, while the quota reservations stay spent: Google may
  have charged the call and a timeout is ambiguous.

Wiring requires all of: `YOUTUBE_DISCOVERY_MODE=live`, an `AIza` Data API key,
migrations 41–42 applied to the target schema, and a recorded product decision.
Run `npm run verify:youtube-gate -- --discovery` before enabling live: it checks
the mode and key shape, reads both ledger tables through PostgREST, and probes the
release RPCs with a nonexistent owner so no row changes. The OAuth submission
default does not run these ledger probes; `--technical` stays local-only. Until
every input is present the adapter is inert and the seam reports a demo reason.

## 1. Current local evidence

```bash
cd storyframe
npm run verify:local-gates
```

The D6 section checks that every idea and evidence item is demo-labeled,
evidence ids resolve, limitations are present, and converting an idea retains
the project provenance. That is a local fake-backed check, not production
provider evidence.

Between audits, run `npm run monitor:discovery-quota` to read both ledgers for
the current Pacific day without writing anything. It warns at 70% and turns
critical at 90% of each user cap, reports any reserve or account-cap breach, and
shows the day's batches, refreshes, and in-flight searches. Exit codes are
0 clear, 1 warning, 2 critical, 3 unavailable/configuration, and 4 invalid
usage.

## 2. What must exist before the audit

- [ ] A server-side YouTube Data API adapter reads `YOUTUBE_DATA_API_KEY` with a
      restricted key, calls `search.list` and `videos.list` under the documented
      quota budget, and fails closed on quota exhaustion.
- [ ] The adapter stores only ids, snippets, statistics, and URLs. It does not
      download media, transcripts, or comments.
- [ ] Each evidence row records `sourceUrl`, `sourceId`, `retrievedAt`,
      `metricObservedAt`, and `expiresAt` no more than 30 days out.
- [ ] A durable daily quota ledger covers searches, data units, uploads, and
      analytics queries, keyed to the Pacific-Time day.
- [ ] The idea generator distinguishes live evidence from demo evidence and
      never presents a model-generated claim as a provider observation.
- [ ] A product decision records whether the launch is evidence-only or includes
      the optional SerpApi trend path. Do not add a second provider silently.

## 3. Audit checks

- [ ] Open every evidence card and confirm the source URL resolves to the cited
      public video and the stored id matches.
- [ ] Confirm the metric, observation window, and retrieval time are present and
      consistent; do not infer missing metrics.
- [ ] Confirm `expiresAt` is within the 30-day storage limit and expired rows are
      re-fetched or removed.
- [ ] Confirm provider and quota terms permit the launch use case, caching, and
      attribution. Record the policy version/date reviewed.
- [ ] Confirm a conversion retains `sourceUrl`, `sourceId`, `retrievedAt`, and
      `expiresAt` in the project provenance.
- [ ] Confirm demo labels appear only on genuinely demo data. Any card without
      live provider evidence remains labeled.
- [ ] Confirm every limitation/claim is accurate for the source; do not let
      popularity stand in for factual support.
- [ ] Confirm a quota-exhausted response is a clean refusal, not a silent demo
      fallback.

## Evidence

| Check | Source/provider | Artifact | Result | Owner/date |
| --- | --- | --- | --- | --- |
| Local provenance gate | local fake | `npm run verify:local-gates` |  |  |
| Live source resolution | YouTube |  |  |  |
| Metrics/windows | YouTube |  |  |  |
| 30-day expiry | database |  |  |  |
| Quota ledger/fail-closed | YouTube |  |  |  |
| Policy/terms review | YouTube |  |  |  |
| Demo-label review | UI |  |  |  |

**Exit criteria:** every row has an owner/date and artifact; no demo row is
presented as production evidence; the launch-scope decision is recorded. Until
then, D6 stays open and discovery stays demo-labeled.
