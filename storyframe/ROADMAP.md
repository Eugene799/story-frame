# StoryFrame roadmap and merge gates

This file is the phase index for the repository. It distinguishes three states:

- **Implemented** — the product path and its local tests exist.
- **Fake-backed** — the product path exists end to end, but the external adapter is
  deliberately local and labeled `fake`. It is safe for development and tests, not a
  claim that a real provider account has been exercised.
- **Open gate** — the remaining work requires hosted resources, real provider accounts,
  measured infrastructure, or an isolated restore environment.

The implementation status below is intentionally conservative. A green local test is not
evidence of a live provider, hosted migration, or production capacity check.

## Phase status

| Phase | State | What exists | Remaining gate |
| --- | --- | --- | --- |
| 1–2 | Implemented | Verified Supabase session boundary, idempotent usage ledger, owner-scoped projects, RLS. | Hosted operational review remains part of Phase 17. |
| 3 | Implemented | Private R2 media, presigned uploads/playback, retention, bucket/database audit. | Hosted bucket policy review remains part of Phase 17. |
| 4 | Implemented | Workspace, dashboard, brief, script, storyboard, preview, explicit saves and conflicts. | — |
| 5 | Implemented | One-model-per-task planning proposals for angles, scripts, storyboards, ad concepts, and transcript clips. | — |
| 6 | Implemented | Protected Pexels/Pixabay search, durable shared cache, attributed imports. | Real provider quota/terms review remains part of Phase 17. |
| 7 | Implemented | Cloudflare Workers AI and Leonardo image generation routes. | Live account verification remains provider-specific. |
| 8 | Implemented | Deepgram narration and uploaded audio. | Live account verification remains provider-specific. |
| 9 | Implemented | JSON2Video render export and Everypixel Labs lip sync. | Live account verification remains provider-specific. |
| 10 | Implemented | Recoverable revision history, pre-render checklist, continuity notes. | — |
| 11 | Implemented | Product/campaign catalog, grounded ad concepts, selected manifest into a project. | — |
| 12A–12E | Implemented | Footage ingest, transcripts/corrections, clip proposals, private clip exports and batches. | Real provider quota/terms review remains part of Phase 17. |
| 13 | Implemented | Allowlisted scoped edit plans, conflicts, previews, fingerprint recheck, one-revision undo. | — |
| 14 | Implemented | Provider spend, storage/operation accounting, customer credits, project spend views. | Hosted rate-card review remains part of Phase 17. |
| 15 | Fake-backed | Fake checkout, subscriptions, cancellation, payload redaction, webhook verification. Stripe adapter exists and passed local test-mode acceptance on 2026-11-30. | Hosted test-mode endpoint and keys, then live keys/webhook; live renewal and allowances. No Stripe Price IDs are needed. Migrations 24–42 are applied. |
| 16A | Implemented | Versioned project backup/import with media bytes, checksums, restore remapping. | Large hosted-bundle drill remains part of Phase 22. |
| 16B | Fake-backed | Invitations, verified-email acceptance, roles, revocation fencing, comments, exact-fingerprint approvals. **Team & review** Studio tab and project **Review** tab added. Resend adapter sends an invitation link and is tested against a local double. | Set `RESEND_FROM_EMAIL` on a verified sending domain, then verify a real invitation. Enterprise SSO is deferred unless launch scope requires it. |
| 16C | Fake-backed | Reusable brand recipes without private media. | — |
| 16D | Implemented | Vertical/square/horizontal center-crop plans and text limits; the newest saved plan supplies the export canvas (`squared`, `full-hd`, or `instagram-story`) and is recorded on the render job. **Project tools** and the **Preview** export section show the active canvas; Project tools marks that plan **Next export**, and Preview refreshes it immediately before export and stops once if it changed. | Real square/horizontal MP4 inspection remains part of Phase 17. |
| 17 | **Open gate** | Local launch-audit checks: secret-free health, auth/origin refusal, API-key digest storage, public-route auth. | Hosted security review, real journeys, secret rotation, provider terms, backup policy, and operational runbooks. |
| 18 | Implemented | Fake and real long-form plans, owner-scoped Pro/Studio gate, durable assembly lease, chapter review, narration/render; duration floor configurable with `LONG_FORM_MIN_SECONDS`; the 300-second cap is fixed. Live run on 2026-12-02 passed the disposable project, Ollama outline, three reviewed chapters, and 1,300-character Deepgram narration ($0.039). | Long-form render is blocked by the JSON2Video plan: the 2026-12-02 account allowed 120 seconds per movie and held 43 credits when the 120-second proof needed 120, and the current free plan caps one movie at 60 seconds, below the 120-second floor. Upgrade the plan to at least 120 seconds per movie (the floor never goes below 120), then rerun `verify:longform-live`. |
| 19 | Fake-backed | Translation variants preserve the original, glossary, timing warnings with the deterministic fake translator only; no live translation adapter ships. | Live translation is outside the launch scope; keep variants demo-labeled. Localized narration also needs non-English Aura-2 models; `server/narration.ts` is currently English-only. |
| 20 | Fake-backed | Account connection, exact draft preview, confirmation, owner-only draft edit/cancel for title, visibility, or schedule, stale refusal, demo analytics with definitions/windows. **Publishing** tab lists drafts, loads demo analytics, and has real YouTube connect/status/disconnect controls. OAuth callback, signed state, PKCE, encrypted token storage, refresh, and revoke are implemented and tested against local doubles; a real resumable-upload adapter (`server/youtube-publish.ts`) is selected only by `YOUTUBE_PUBLISH_MODE=live` when OAuth and video exports are configured; confirmation checks the owner's channel token first, then uploads the newest `ready` render for the draft's project version, with a version claim preventing concurrent uploads and ambiguous claims requiring reconciliation; a missing or stale render or unconnected channel is refused before any upload; an ambiguous live publication can be reconciled through a channel-uploads lookup after a grace period; one exact-title match publishes it, while zero or multiple matches stay ambiguous so a retry cannot duplicate; only the project owner can explicitly confirm a zero match and reopen the draft; the Publishing tab's reconcile action reports resolved, pending, multiple-match, and retry outcomes; a live publication records its upload channel and refuses a different one; automatic checks store attempts, the next pass, the notice time, and a terminal reason that the Publishing tab turns into the owner action; a quota-refused lookup waits for the Pacific reset without spending attempts; an owner-only release returns a wrongly linked video to ambiguous and pauses automatic checks so the sweep cannot re-link it; a live analytics adapter (`server/youtube-analytics.ts`) reads views, likes, and comments for one video over a seven-day window with the owner's channel token, preserving metric definitions and windows and refusing a report instead of inventing values, while demo publications keep labeled demo metrics; `npm run verify:youtube-gate` checks the gate. | Live OAuth client/channel verification, approved Data Access, and the Cloud quota/audit gate. Manual/export is the default unless every gate input is green and Data Access is approved. |
| 21 | Fake-backed | Hashed API keys, scoped public project/job routes, quotas, sanitized owner-scoped templates with monotonic revisions (`version`, refreshed from an editable project via `PUT /api/studio/templates/:id`) explicit placeholder asset slots for every removed reference, per-scene `placeholderAssetCount` on the applied project with remaining slots shown in Storyboard and Preview, and durable signed webhook delivery with HTTPS/SSRF destination checks pinned to the validated address, idempotency, exponential retries, keyset-paginated lease-backed sweeps, and persisted failure records. **Developer** Studio tab added. | Live endpoint acceptance, key rotation policy, and external-client acceptance tests. The public job result itself remains explicitly fake. |
| 22 | **Open gate** | Local concurrent-read smoke, backup restore into a fresh fake instance, and a read-only `npm run verify:load` harness with p50/p95/p99, status counts, and thresholds. | Measured hosted load, multi-instance behavior, isolated disaster-recovery restore, and documented RPO/RTO. |
| D1–D5 | Fake-backed | Preferences, demo evidence cards, save/dismiss/replace/feedback, conversion with provenance, and an editable project-creation summary that creates nothing until it is explicitly accepted. **New ideas** rebuilds the cards from stored evidence with no provider call, and **Update trend data** re-reads the saved sources and keeps the same cards; a new batch dedupes near-duplicate titles and angles against the last two batches of the same format and preferences (normalized text across scripts, Han and kana compared per character, plus 80% content-word overlap), and tells the idea provider which titles and angles were shown recently within a clipped angle budget so long angles cannot truncate the reply schema. A replacement is filtered against the same window, including its own batch, and leaves the card in place when every candidate repeats. The pre-split combined action remains the API default (`action=all`). Cards show audience fit, prompt, and the freshness of each cited source, and the loaded batch can be filtered by niche keyword, duration, evidence region, evidence language, goal, and evidence type; the filters are client-side over the loaded cards and spend no quota. A read-only YouTube adapter with an injected Data API client and a Pacific-Time quota ledger is implemented and fake-backed tested, with a disabled-by-default `selectStudioProviders` seam; every card stays demo-labeled by default. Ideas have an Ollama adapter (`server/discovery-ideas.ts`) behind the same seam: `DISCOVERY_IDEA_MODE=live` with `OLLAMA_API_KEY` and an allowlisted `DISCOVERY_IDEA_MODEL` (default `gemma`) asks for six cards, validates every field and citation, and allows one repair; an invented evidence id is refused. Both modes default to demo. | Set `YOUTUBE_DISCOVERY_MODE=live` with a real `AIza` Data API key; migrations 41–42 are applied. The 2026-12-02 readiness gate passed 6/6 (mode, key shape, ledger reads, release RPCs), but live mode is not enabled and no real evidence card has been exercised. Then verify real evidence, metrics, and the D1–D5 quota budget, and run one short and one long live idea batch with `DISCOVERY_IDEA_MODE=live`. SerpApi Google Trends is deferred unless search-interest is in launch scope. Production discovery policy remains. |
| D6 | **Open gate** | Local discovery audit checks every idea/evidence item is demo-labeled and conversion provenance is retained. | Production provider audit, metric definitions, source licensing, and claim review. |

## Minimum-launch scope and checklist

**Definition of the first real launch:** billing, invitation email, YouTube evidence and
publishing/analytics, text translation for the four launch languages (`es/fr/de/ja`), real
webhook delivery, and the Phase 17/22/D6 gates. ElevenLabs, SerpApi, and enterprise SSO are
deferred. Env names marked **new** are proposed for the adapter; the current code does not
read them yet.

**Scope assumptions (change only with an explicit product decision):**

- **Languages:** English plus `es`, `fr`, `de`, `ja`. ElevenLabs is deferred until Portuguese
  localized narration ships.
- **Discovery:** evidence-backed cards from YouTube Data API. SerpApi is deferred until trend
  data is required.
- **Collaboration:** invitation email only. SSO is deferred until an enterprise customer or
  contract requires it.
- **Billing:** Stripe test mode first, then live keys. No Stripe Price IDs; the adapter uses
  inline `price_data` subscription checkout.

### Integrations kept

| Integration | Minimum-launch role | Credentials |
| --- | --- | --- |
| Stripe | Billing, checkout, and subscription entitlements | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BILLING_PROVIDER=stripe`, `APP_ORIGIN` |
| Resend | Invitation email delivery | `RESEND_API_KEY` (present), `RESEND_FROM_EMAIL` (needs a verified sender) |
| YouTube | Discovery evidence, publishing, and analytics | `YOUTUBE_DATA_CLIENT_ID`, `YOUTUBE_DATA_CLIENT_SECRET`, and a real 39-character `AIza` `YOUTUBE_DATA_API_KEY` are present and correctly named; the Render service has `APP_ORIGIN` and a 32-byte `YOUTUBE_TOKEN_ENCRYPTION_KEY`. No app-authorized channel yet; discovery stays demo-backed until `YOUTUBE_DISCOVERY_MODE=live` is set. A YouTube account is connected to Freebuff integrations, which is not an app authorization. |

### Required order

- [ ] **0. Hosted foundation** — migrations 24–42 are applied and verified: 24–34 and 41–42
  through the management API on 2026-12-02, and 35–40 on 2026-11-30. Migrations 35–40 cover
  billing, studio records, the YouTube OAuth kind, orphan tombstones, and billing livemode. Required existing values:
  `APP_ORIGIN` (exact deployed HTTPS origin, no path or trailing slash), `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY`,
  `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and the
  build-time `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` (or
  `VITE_SUPABASE_ANON_KEY`). No new vendor account.
- [ ] **1. Stripe — Phase 15** — complete the test-mode path below, then live keys and a
  production webhook. Required: Stripe account, restricted `STRIPE_SECRET_KEY` with
  Checkout Sessions read/write and Subscriptions read/write, `STRIPE_WEBHOOK_SECRET`,
  `BILLING_PROVIDER=stripe`, `APP_ORIGIN`. No Price IDs.
- [ ] **2. Resend — Phase 16B** — verified sending domain and `RESEND_FROM_EMAIL`;
  `RESEND_API_KEY` is already present. The invitation route now sends a token-carrying link
  when both values are configured, and returns an explicit delivery status. Verify one real
  invitation and the signed-in acceptance path. No dependency on Stripe; can run in parallel.
- [ ] **3. Google Cloud + YouTube Data API key — D1–D5** — the real `AIza` Data API key is
  present as `YOUTUBE_DATA_API_KEY`; enable YouTube Data API v3 and restrict the key to that
  API. A read-only adapter with an
  injected client and a Pacific-Time quota ledger exists (`server/youtube-data.ts`,
  `server/discovery-youtube.ts`, `server/discovery-quota.ts`, migrations 41–42) and selected
  by `server/studio-providers.ts` only when `YOUTUBE_DISCOVERY_MODE=live` plus the key
  and ledger exist; the default is demo, so discovery stays demo-labeled. Default quota is 100
  `search.list` calls/day plus 10,000 units/day for other endpoints; use `videos.list` /
  `playlistItems.list` for known IDs and reserve search. This supplies live evidence and
  current public video statistics. No OAuth required for public data. Quota budget:
  **D1–D5 request profile and daily quota budget** below.
- [ ] **4. Google OAuth + YouTube publishing/analytics — Phase 20** — same Google Cloud
  project; enable YouTube Data API v3 and YouTube Analytics API; configure the OAuth consent
  screen and test users; authorize a YouTube channel/Brand Account; create an OAuth Web client
  with an exact redirect URI. **New**
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Required scopes:
  `https://www.googleapis.com/auth/youtube.upload`,
  `https://www.googleapis.com/auth/youtube.readonly`, and
  `https://www.googleapis.com/auth/yt-analytics.readonly`. Request offline access and store
  the refresh token server-side only. OAuth verification is required for external users;
  submit it early with the **OAuth verification submission checklist** below. See **Google
  Cloud approval and quota gate** below. Depends on the Google project and a working Phase 9
  render.
- [ ] **5. Translation scope — Phase 19** — no vendor account. The DeepL adapter was removed
  and language variants use only the deterministic fake translator. Live translation is out
  of the launch scope: keep fake variants clearly demo-labeled and do not present them as
  production copy. Localized narration remains a separate code change; `server/narration.ts`
  currently exposes only English Aura-2 models and no ElevenLabs account is needed under
  this scope.
- [ ] **6. Webhook delivery — Phase 21** — no vendor account. The outbound HTTPS POST,
  per-key HMAC signature, idempotency key, exponential retries, HTTPS/SSRF destination
  checks pinned to the validated address, keyset-paginated lease-backed sweep, and
  persisted failure record are implemented and tested locally. Use a public customer
  endpoint or webhook.site to verify delivery and retry behavior once; localhost and
  private destinations are intentionally refused.
- [ ] **7. Live long-form verification — Phase 18** — `OLLAMA_API_KEY`,
  `DEEPGRAM_API_KEY`, `JSON2VIDEO_API_KEY`, `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY`,
  `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; set
  `LONG_FORM_PROVIDER=real` (the default). No new integration. The 2026-12-02 run passed
  the outline, chapter, and narration stages, then the render was refused: that JSON2Video
  plan allowed 120 seconds per movie and the account held 43 credits against the 120 the
  120-second proof needed. The current free plan caps one movie at 60 seconds, below the
  120-second floor, and the harness now refuses before narration; upgrade the plan, then rerun
  `npm run verify:longform-live -- --duration 120 --chapters 3 --save artifacts/live/long-form-120s.mp4`
  through a ready MP4.
- [ ] **8. D6 production discovery audit** — after the YouTube evidence path; verify real
  source URLs, metrics, observation windows, provider terms, and that demo labels are gone
  only where the evidence is genuinely live. Use
  [docs/runbooks/d6-discovery-audit.md](docs/runbooks/d6-discovery-audit.md).
- [ ] **9. Phase 17 launch audit** — after steps 1–8. Hosted security review, secret rotation,
  provider terms, backup policy, real journeys, and operational runbooks. No new vendor
  account required; use the host logs, `/api/health`, and
  [docs/runbooks/phase-17-launch-audit.md](docs/runbooks/phase-17-launch-audit.md).
- [ ] **10. Phase 22 measured load and disaster recovery** — separate staging Supabase
  project and R2 bucket, staging Stripe test credentials, an isolated restore target, and an
  approved load window. `npm run verify:load` is the built-in read-only harness (no `k6`
  dependency); run it against staging, then document the measured load and RPO/RTO using
  [docs/runbooks/phase-22-load-and-dr.md](docs/runbooks/phase-22-load-and-dr.md).
- [ ] **11. Remove launch-path demo labels and record the deferred decisions** — no fake
  translation, publishing, API-key webhook, or discovery labels may be presented as live;
  confirm the deferred list below is still the intended launch scope.

### Google Cloud approval and quota gate

Checked against Google's current documentation on 2026-11-29. This is a planning gate only.
The OAuth credentials are present and correctly named: `YOUTUBE_DATA_CLIENT_ID` is the Google
OAuth Web client ID, `YOUTUBE_DATA_CLIENT_SECRET` holds the client secret, and
`YOUTUBE_DATA_API_KEY` holds a real 39-character `AIza` Data API key. The Render service has
`APP_ORIGIN` and a 32-byte `YOUTUBE_TOKEN_ENCRYPTION_KEY`. The callback and encrypted token
lifecycle are implemented and tested against local Google doubles; publishing and Analytics
adapters remain, and no channel is authorized to the app. Live discovery is not enabled
(`YOUTUBE_DISCOVERY_MODE` is unset), so no real evidence card has been exercised. A YouTube
account is connected to Freebuff integrations, but that is an account link, not an app
authorization, and it gives the server no token. The client type, project ownership, API
restrictions, and the OAuth consent-screen state were not inspected. The client ID alone is
separate from OAuth verification: it authorizes no channel, grants no upload or Analytics
scope, and does not satisfy any part of this gate. The Gemini project IDs
identify a Google Cloud project configured for Gemini; their relationship to the YouTube
client was not inspected, and a Gemini key or project ID cannot authorize YouTube.

**Quota model (per Google Cloud project):**

| API / method | Current default | Cost and consequence |
| --- | --- | --- |
| YouTube Data API `search.list` | 100 calls/day | 1 unit each; separate daily bucket. |
| YouTube Data API `videos.insert` | 100 calls/day | 1 unit each; separate daily bucket. Public and unlisted uploads are allowed without an audit within this bucket. |
| YouTube Data API other endpoints | 10,000 units/day | `videos.list`, `channels.list`, and `playlistItems.list` cost 1; writes often cost 50. Resets at midnight Pacific Time. |
| YouTube Analytics API `reports.query` | Project limit in Cloud Console | 1 unit per request. Google's Analytics docs do not publish a numeric default; read the `youtubeanalytics.googleapis.com` quota in the console. Analytics has no API-key path; requests need a channel-owner OAuth token and, per the method reference, the `youtube.readonly` scope in addition to `yt-analytics.readonly`. |

Defaults are subject to change; the project's Cloud Console quota page is authoritative. All
requests, including invalid ones, cost at least one unit, and each additional page of results
is another call.
The extension path is the **YouTube API Services - Audit and Quota Extension Form**. YouTube
reviews compliance and the stated use case; approved extra quota is limited to that use case.
Do not create additional projects to evade a bucket limit.

**D1–D5 request profile and daily quota budget:**

Prepared 2026-11-29 as a planning budget, not a measured result. It assumes the default
buckets above and the request shape below; the real adapter must enforce the budget
server-side. The project's Cloud Console quota page stays authoritative.

*Request shape for one discovery batch (up to 6 results):*

| Step | Call | Cost | Notes |
| --- | --- | --- | --- |
| 1 | `search.list` with `q`, `type=video`, `maxResults=6` | 1 search-bucket call | The only D1–D5 call that consumes the separate 100/day search bucket. It costs 1 point in that bucket and does not draw from the 10,000-unit data pool. One page only; a second page is another call. |
| 2 | `videos.list` with `part=snippet,statistics,contentDetails` | 1 unit | One call for up to 6 video ids; the snippet already carries the channel id and title. |
| 3 | `playlistItems.list` or `channels.list` | 0 units | Not needed by the current D1–D5 card fields. A channel-stats or uploads lens adds 1 unit per 50 ids. |

*D1–D5 consumption:*

| Phase | Feature | Calls | Data-pool units |
| --- | --- | --- | --- |
| D1 | preferences | none | 0 |
| D2 | new evidence batch | 1 `search.list` + 1 `videos.list` | 1 |
| D3 | save, dismiss, replace, feedback | none; Postgres records only | 0 |
| D4 | refresh | 1 `videos.list` for the saved video ids; no `search.list` by design | 1 |
| D5 | convert to project | none; copy `sourceUrl`, `sourceId`, `retrievedAt`, and `expiresAt` into the idea record | 0 |

*Launch envelope.* Assumptions: 40 daily discovery accounts, 2 new batches and 1 refresh
each, plus Phase 20 on the same project (2 uploads, 10 publish-status polls, and 5 Analytics
queries per day). The account cap is 4 batches/day and 1 refresh/day; this envelope assumes
the lower 2-batch planning rate. That is 80 batches and 80 search calls, so the envelope fits
the 80-call operational cap without assuming any cache hit rate; the remaining 20 calls in
the 100/day bucket are held for QA and retries. A shared query cache may lower usage, but the
budget does not depend on it.

Google's granular quota (June 2026) puts `search.list` and `videos.insert` in separate
100-call/day buckets at 1 point per call. Search does not consume the 10,000-unit data
pool, so the 20-search and 500-unit reserves are independent.

| Bucket or line | Requests/day | Cost/day | Share of default |
| --- | --- | --- | --- |
| `search.list` | 80 batch requests | 80 calls (search bucket) | 80% of separate 100/day; 20 held in reserve |
| `videos.list` for new batches | 80 | 80 units | |
| `videos.list` for refreshes | 40 | 40 units | |
| `videos.list` for publish status | 10 | 10 units | |
| **Data API other endpoints (user traffic)** | | **130 units** | **1.3% of 10,000/day** |
| Data-pool reserve: QA, D6 audit, retries, manual checks | not user traffic | 500 units | 5.0% of 10,000/day |
| **Data API other endpoints plus reserve** | | **630 units** | **6.3% of 10,000/day** |
| `videos.insert` | 2 uploads | 2 upload-bucket calls | 1 point each; 2% of separate 100/day bucket |
| Analytics `reports.query` | 5 | 5 Analytics units | 1 unit per request; the daily limit is only in the console |

A custom thumbnail adds 50 units per upload (`thumbnails.set`); a metadata edit after publish
adds 50 units (`videos.update`). Neither is in the base budget, so enabling either raises the
launch envelope to 730 units/day (7.3%).

*Headroom check.* Phase 20 stays at the launch envelope (2 uploads, 10 status polls, 5
Analytics queries); only discovery scales.

| Daily discovery accounts | Batches/day | Live searches/day | Cache or queue required | Data-pool units/day | First limit reached |
| --- | --- | --- | --- | --- | --- |
| 40 | 80 | 80 | none | 630 (6.3%) | `search.list` |
| 150 | 300 | 80 | 73% of batches | 960 (9.6%) | `search.list` |
| 500 | 1,000 | 80 | 92% of batches | 2,010 (20.1%) | `search.list` |
| 1,000 | 2,000 | 80 | 96% of batches | 3,510 (35.1%) | `search.list` |

Search is the binding constraint at every tier; even at 1,000 daily accounts the data pool
is only 35% used and the upload bucket is 2% used. Capacity above 80 unique searches/day is
an audit request, not a reason to add a project or key.

*Enforcement, fairness, and caching:*

- Keep one durable daily ledger with `search_calls`, `data_units`, `uploads`, and
  `analytics_queries`, keyed to the Pacific-Time day. Check it before every provider call and
  fail closed with `429 YOUTUBE_QUOTA_EXHAUSTED`; never call Google and then decide.
- Per-account caps: 4 new batches/day, 1 refresh/day, 1 search in flight, and at least 10
  minutes between batches. Show the Pacific-midnight reset time when refusing.
- Hold 20 search-bucket calls and 500 data-pool units back from user traffic. Search has
  its own bucket, so the two reserves do not overlap. A `403 quotaExceeded` marks that
  bucket exhausted for the day: no retry, no key rotation, and no second project.
- Validate input locally before every call: invalid requests still cost at least one unit.
- Cache video statistics for 24 hours. Set each evidence row's `expiresAt` to no more than 30
  days, the Developer Policies limit for stored API Data; re-fetch or delete at expiry. A
  shared normalized-query cache is optional and its hit rate is not assumed above.
- Store ids, snippets, statistics, and URLs only. Do not download media, transcripts, or
  comments. Every card links to the watch URL and channel and records provider `youtube`.
- Submit the **YouTube API Services - Audit and Quota Extension Form** when measured usage
  sustains more than 80 unique searches/day, more than 80 uploads/day, more than 8,000
  units/day, or when the Analytics console limit blocks the Publishing tab. Include the
  ledger; approved extra quota is limited to the stated use case.

**Approval and lead time:**

| Gate | When it applies | Published timing |
| --- | --- | --- |
| OAuth brand verification | Public external app | Automated review usually completes in minutes; manual brand review typically takes 2–3 business days. |
| OAuth scope verification | `youtube.upload`, `youtube.readonly`, and `yt-analytics.readonly` for external users | Up to 10 days after a complete submission. Read-only scopes are not exempt; an unverified app shows a warning and a user cap. |
| YouTube API compliance audit / quota extension | Only when the default buckets are insufficient, or a periodic audit is requested | No published SLA. YouTube says its team will contact you "as soon as possible"; treat it as an external gate, not a fixed date. |
| YouTube API Services policy compliance | Always, including uploads | Not an approval, but the app must meet the Developer Policies and privacy requirements. |

Before submitting OAuth verification, have the production privacy policy on the authorized
domain, a public app home page, the exact redirect URI, a YouTube demo video showing the OAuth
grant and each scope's user-visible action, and a written justification for every scope. Use a
separate test project while building and submit only the production project.

**OAuth verification submission checklist:**

Status: prepared 2026-11-29, not submitted. No production Cloud project, consent screen,
OAuth client, or channel authorization exists. The callback/token lifecycle is implemented and
tested against local doubles, and `/`, `/privacy`, and `/terms` render the draft copy; replace
the bracketed placeholders and complete legal review before submitting. Treat this as the
submission packet to fill in later, not as evidence that any hosted step has run.

*1. Project, branding, and domains:*

- [ ] Submit only the production Cloud project. Keep the development/test project separate,
  and remove OAuth clients that are not ready for production (Google's recommendation).
- [ ] Enable YouTube Data API v3 and YouTube Analytics API; confirm both use the same project
  whose quota ledger the budget above describes.
- [ ] Consent screen User Type **External**. Start in **Testing**; publish only after branding
  verification succeeds.
- [ ] App name, logo, user support email, and developer contact email match the live product.
  Both mailboxes are monitored through the review.
- [ ] Authorized domain is a domain the project owns (avoid a shared provider domain), with no
  wildcard and no `localhost`. Verify it in Google Search Console with an account that is an
  Owner or Editor on the Cloud project.
- [ ] OAuth client type **Web application**. Authorized redirect URI is exactly
  `https://<app>/api/oauth/google/callback` and matches the
  registered value. No wildcard, fragment, or `http://` production URI.
- [ ] If an authorized JavaScript origin is used, it is exactly `https://<app>`.
- [ ] Branding verification first: automated review usually finishes in minutes, manual review
  typically takes 2–3 business days, and an approved result must be published within 7 days.
  Data Access verification requires a published branding status.

*2. Scopes and written justification:*

| Scope | User-visible action | Why this scope is the narrowest fit |
| --- | --- | --- |
| `https://www.googleapis.com/auth/youtube.upload` | **Publish to YouTube** sends a confirmed draft (title, description, tags, privacy) to the connected channel. | Read-only scopes cannot insert; `youtube.force-ssl` is broader than uploading. |
| `https://www.googleapis.com/auth/youtube.readonly` | **Connect channel** reads the channel identity, post-publish status reads the uploaded video, and **Load analytics** requires it alongside the analytics scope. | No narrower scope exposes channel and video status; the Analytics method reference requires this scope in addition to `yt-analytics.readonly`. |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | **Load analytics** reads views and likes for the connected channel. | Analytics has no API-key path; `reports.query` needs a channel-owner token, requested together with `youtube.readonly`. |

- [ ] No other scopes are requested, including `youtube`, `youtube.force-ssl`,
  `youtubepartner`, Drive scopes, or profile/email scopes; app sign-in is not Google-based.
- [ ] Each justification names the in-app screen, the exact data read or written, and states
  that Google data is not sold, not used for advertising, and not shared except as the privacy
  policy discloses.
- [ ] The declared scope list in the Verification Center matches the code's authorization
  request exactly; a mismatch is a rejection cause.

*3. Public pages and policy:*

- [ ] Home page is public (no login), names the product, describes the YouTube connect,
  publish, and analytics features, and links to the privacy policy and terms.
- [ ] Privacy policy is on the same domain as the home page, linked on the consent screen, and
  states that the app uses YouTube API Services; links to YouTube's Terms of Service
  (`youtube.com/t/terms`) and Google's Privacy Policy; explains what API Data is accessed,
  collected, stored, and shared (including third parties); covers retention, deletion,
  disconnect, and revoke; and gives a contact.
- [ ] The privacy policy's disclosures match the app's actual data handling and the Google API
  Services User Data Policy.
- [ ] Terms of use page states that using the app means agreeing to YouTube's Terms of Service
  (YouTube API Services Developer Policies III.A.1).
- [ ] Neither page is behind authentication, a paywall, or a region block.
- [ ] **Implemented, copy pending:** `/`, `/privacy`, and `/terms` are now public routes. The
  legal pages render the reviewed Markdown drafts and show a draft notice while bracketed
  entity, contact, and retention values remain. Replace every placeholder, reconcile the
  provider/retention tables, and complete legal review before submitting; do not submit a
  placeholder or an off-domain policy. Draft copy and the fact checklist are in
  [docs/youtube-oauth/README.md](docs/youtube-oauth/README.md),
  [PRIVACY_POLICY.md](docs/youtube-oauth/PRIVACY_POLICY.md), and
  [TERMS_OF_SERVICE.md](docs/youtube-oauth/TERMS_OF_SERVICE.md).

*4. Demo video (unlisted YouTube, English UI):*

1. Sign in, open **Publishing**, and click **Connect YouTube**.
2. Show the complete Google consent screen with the app name visible, the address bar showing
   the OAuth client id, and all three scopes listed. Keep the consent screen in English.
3. Grant access and show the connected channel name back in StoryFrame.
4. Open a project, preview the exact draft, confirm **Publish**, and show the resulting video
   on the channel or the in-app success state with its video URL.
5. Open the analytics view and show the report loaded through the Analytics API.
6. Show disconnect/revoke and where the privacy policy is linked.

- [ ] The video is unlisted, stays available for the whole review, and does not cut away from
  the consent grant or from the action each scope enables.
- [ ] The YouTube link is pasted into the Verification Center; the video is not private,
  age-restricted, or blocked in the reviewer's region.
- [ ] If reviewers cannot create an account, include a working test account and a channel with
  no sensitive content, valid through the review.

*5. Submission packet:*

| Item | Required state | Status |
| --- | --- | --- |
| Production project number | Production only; test clients removed | Not created |
| Published branding | Approved and published before Data Access | Not started |
| Verified domains | Search Console ownership confirmed | Not started |
| OAuth client id and redirect URI | Exact HTTPS callback, no wildcard | Not created |
| Scope list and justifications | Three scopes, per-screen text | Drafted above |
| Demo video | Unlisted, English, shows every scope in use | Not recorded |
| Privacy policy | Public, same domain, Google-data disclosure | Draft prepared 2026-11-29; not published |
| Terms of service | Public, same domain | Draft prepared 2026-11-29; not published |
| Support and developer contacts | Monitored mailboxes | To confirm |
| Up to three documentation links | Help center or feature docs | To select |

*6. Submit, monitor, and re-verify:*

- [ ] Submit Data Access verification from the Verification Center; record the submission time,
  project number, client id, exact scopes, reviewer thread, status, approval date, and any
  conditions.
- [ ] Monitor the support and developer contact mailboxes daily. A paused review waits for the
  requested information; answer within the reviewer's window.
- [ ] Do not change branding, scopes, redirect URIs, or authorized domains during review. If a
  change is unavoidable, cancel the review first, then resubmit.
- [ ] Allow up to 10 days after a complete submission; do not put the review date on the launch
  critical path without the fallbacks below.
- [ ] After approval, repeat consent, upload, status, analytics, and disconnect with a
  non-test account before marking Phase 20 complete.
- [ ] A new scope requires verification. A change to the app name, logo, redirect URI, home
  page, or privacy-policy link requires brand verification again; budget the same lead time.
- [ ] Testing-mode limits: 100 test users, and external Testing refresh tokens expire after 7
  days, so the pilot needs weekly re-consent. Never treat a pilot token as a production
  credential.
- [ ] An unverified published app shows the warning screen and is capped at 100 users; that is
  not a launch state.
- [ ] If rejected, fix the named issue, update this packet, and resubmit; do not resubmit the
  same packet unchanged.

*Common rejection causes to pre-check:* a demo video that skips the consent screen, hides the
client id, or omits a scope's action; a private or region-blocked video; a consent screen not
recorded in English; an app name or logo that differs from the home page; a missing, off-domain, or
login-gated privacy policy; a home page that is only a login wall; a scope with no
demonstrated feature; an unverified domain; or Data Access submitted before branding is
published.

**Fallback if approval is delayed:**

1. **Evidence-only launch:** keep the API-key Data API path. Use `videos.list`,
   `channels.list`, and `playlistItems.list` for known IDs from the 10,000-unit pool; reserve
   `search.list` for the 100-call bucket. Cache and refresh data under the 30-day storage rules.
   This path needs no OAuth.
2. **Manual publish:** ship render/download plus title, description, tags, thumbnail, and a
   YouTube Studio upload checklist. Label any in-app publishing surface as manual/demo, never
   as a live API publish.
3. **Test-user pilot:** use OAuth **Testing** with at most 100 test users on an owned channel.
   Verify upload and Analytics there, but do not present it as public availability.
4. **Cap, do not bypass:** if the audit is delayed, run within 100 uploads/day and 100
   searches/day and queue excess work. Do not split projects or add credentials to evade the
   bucket limits.
5. **Analytics fallback:** use YouTube Studio exports and Data API public counters; keep
   Analytics API views demo-labeled until the OAuth scope is verified. Analytics data normally
   arrives 48–72 hours late.
6. **Scope decision:** manual publishing is a launch-scope change, not a silent substitution.
   Record it in the D6/Phase 20 gate. If a slipped submission date puts the checkpoint inside
   14 days of launch, manual publishing is the default. Do not mark Phase 20 complete until a
   real OAuth upload and Analytics query succeed against the authorized channel.

**Manual-publish go/no-go checkpoint — 2026-12-18, 17:00 UTC:**

Status: prepared 2026-11-29, not executed. The date is a planning checkpoint, not a Google
deadline. The legal drafts linked above are not published, and several required facts are
still unset.

| Field | Required state |
| --- | --- |
| Decision owner | [OWNER NAME/ROLE — confirm before the checkpoint] |
| Date and timing | 2026-12-18 at 17:00 UTC. If Data Access submission slips past 2026-12-04, shift the checkpoint to 10 business days after submission. Do not move it earlier just to keep a 14-day buffer; if the shifted date falls inside 14 days of launch, the slipped-submission rule applies. |
| Slipped-submission rule | If the shifted checkpoint falls inside 14 days of launch, **manual publishing is the default**, even if the remaining inputs later turn green. API publishing needs an approved Data Access review with enough runway to repeat the post-approval upload and Analytics query; do not compress that work to protect the date. |
| Required inputs | (1) production privacy policy and terms live at `https://<app>/privacy` and `/terms`, public and linked from the home page and consent screen; (2) branding approved and published; (3) Data Access submitted, with project number, client id, scopes, and submission date recorded; (4) unlisted English demo video linked; (5) one OAuth Testing upload and one Analytics query succeeded on an owned channel **inside the current 7-day Testing refresh-token window** — consent, upload, and query all dated within 7 days of the checkpoint, re-consented and re-run if the token is older; (6) quota ledger live and fail-closed; (7) support and developer mailboxes monitored. |
| 7-day token window | Testing-mode refresh tokens expire after 7 days. The gate's upload and Analytics query must come from a consent granted within the 7 days before the checkpoint. Record the consent, upload, and query timestamps. Evidence older than 7 days is **not green** and must be re-run after re-consent. |
| API-publish decision | API publishing stays in launch scope **only when every required input above is green and Data Access is approved**. Approval alone does not substitute for a green input, and a green packet alone does not substitute for approval. When both hold, set the post-approval verification date. |
| Manual-publish decision | Manual publishing is the **default** whenever any required input is not green, Data Access is not approved by the checkpoint, or the slipped-submission rule applies. Switch the launch to manual publishing. Do not present an API publish as live. |
| Manual fallback scope | Render/download plus a metadata package (title, description, tags, thumbnail, visibility/schedule) and a YouTube Studio upload checklist. Label the in-app surface **manual/export**. Analytics use Studio exports and public Data API counters and stay labeled demo/export until the OAuth Analytics scope is verified. |
| Record | Record the date, attendees, decision, evidence links, and follow-up owner/date here. A manual decision is a scope change, not a silent substitution. |
| No-hybrid rule | A Testing-mode success is pilot evidence, not public availability. Do not mark Phase 20 complete until a real OAuth upload and Analytics query succeed against the authorized channel after approval. |

Sources checked: [quota and compliance audits](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits),
[Data API quota calculator](https://developers.google.com/youtube/data/determine_quota_cost),
[Analytics quota usage](https://developers.google.com/youtube/analytics/data_model),
[Analytics reports.query](https://developers.google.com/youtube/analytics/reference/reports/query),
[YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies),
[sensitive-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification),
[OAuth app state overview](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview), and the
[YouTube API Services audit form](https://support.google.com/youtube/contact/yt_api_form).

### Deferred from minimum launch

| Integration | Add when | Credential when added |
| --- | --- | --- |
| ElevenLabs multilingual TTS | Portuguese localized narration ships. | `ELEVENLABS_API_KEY` present; SDK and server-only client installed. Read-only voices/subscription check passed 2026-11-29: 10-voice page, active Starter, 0 of 40,000 characters used, no synthesis. Add `eleven_multilingual_v2` and voice IDs when wiring. |
| SerpApi Google Trends | Trend data is required. | **New** `SERPAPI_API_KEY`; `engine=google_trends`. |
| Enterprise SSO / SCIM | An enterprise customer or contract requires SSO/provisioning. | **New** Okta/Entra/Google Workspace SAML metadata or OIDC client ID/secret; SCIM token. |

None of the deferred credentials is read by the current code. Deepgram Aura-2 covers
Spanish, French, German, and Japanese provider-side but not Portuguese; this repository's
`NARRATION_VOICES` list is English-only. Do not add a second TTS provider silently; if
Portuguese narration ships, add ElevenLabs and re-run Phase 19 acceptance for all five
languages.

## Phase 15: no-account validation and Stripe test-mode checklist

**Status: Stripe test-mode gate passed locally; hosted and live steps not executed.** The
no-account path is the repository's existing `fake` provider, which exercises the same
checkout, webhook, entitlement, and cancellation paths locally. The Stripe test-mode gate
was run locally on 2026-11-30 with the existing account; no live charge was made. Repeat it
against the hosted service before switching to live keys. This checklist does not change
runtime code.

Verified dev endpoints: `npm run dev` serves the browser at `http://localhost:3000` (Vite
binds `0.0.0.0:3000`) and the API at `http://127.0.0.1:8787`. `APP_ORIGIN` must name the
browser origin exactly, with no path or trailing slash; `localhost` and `127.0.0.1` are
different origins. These are the defaults from `vite.config.ts` and `server/index.ts`.

### 1. Schema gate — migrations 24–42 applied

Migrations 24–42 are applied and verified. Migrations 24–34 were applied through the Supabase
management API on 2026-12-02, and the deploy preflight passes every schema check for the
variant, footage/transcript, clip-proposal/export, edit-plan, credit, and spend/R2 views.
Migrations 35–40, the Phase 15/launch additions below, were applied on 2026-11-30. Migration 40
was applied after 35–39, and a catalog probe confirmed `livemode boolean not null default false`
on both billing tables. Migrations 41–42 add the service-only YouTube quota and account ledgers
and their reservation/release functions; both were applied on 2026-12-02. The additions are:

1. `20261128180000_create_billing.sql` — creates `billing_subscriptions`,
   `billing_checkout_sessions`, and `billing_events`, with RLS and service-role grants.
2. `20261128190000_create_studio_records.sql` — creates the server-only `studio_records`
   table used by the Studio surfaces; billing does not read it, but it is part of the same
   launch schema.
3. `20261128200000_add_long_form_studio_kind.sql` — adds the `long_form` record kind and
   the project-delete cleanup trigger.
4. `20261129210000_add_youtube_oauth_kind.sql` — adds the `youtube_oauth` record kind used
   by the encrypted channel token store.
5. `20261130120000_create_billing_orphaned_subscriptions.sql` — creates the service-only
   tombstones for provider subscriptions deliberately left without a local row.
6. `20261130130000_add_billing_livemode.sql` — adds test/live mode tags to billing
   subscriptions and checkout sessions. Applied through the management API on 2026-11-30;
   both columns were verified after application.

Verify the schema locally without a hosted connection:

```bash
cd storyframe
npx vitest run tests/migrations.test.ts
```

The test applies migrations through 35, seeds billing rows, then applies 36 through 42 in order.
Verify the hosted schema:

```sql
select relname, relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in (
    'billing_subscriptions',
    'billing_checkout_sessions',
    'billing_events',
    'studio_records'
  );
```

Expected: four rows, every `relrowsecurity = true`. The `billing_*` tables remain
service-role-only; browser sessions cannot read them.

### 2. Environment variables

Use a local `.env`; never commit a real key. The two gates use the same Supabase values but
different billing providers:

| Variable | No-account fake gate | Stripe test-mode gate |
| --- | --- | --- |
| `BILLING_PROVIDER` | `fake` | `stripe` |
| `BILLING_WEBHOOK_SECRET` | local random secret | not used |
| `STRIPE_SECRET_KEY` | not set | `rk_test_...` (or `sk_test_...`) |
| `STRIPE_WEBHOOK_SECRET` | not set | `whsec_...` from the CLI or endpoint |
| `APP_ORIGIN` | `http://localhost:3000` | `http://localhost:3000` |
| `SUPABASE_URL` | required | required |
| `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) | required | required |
| `SUPABASE_SERVICE_ROLE_KEY` | required | required |
| `BILLING_PLANS_JSON` | optional | optional |

Notes:

- A Stripe restricted key needs **Checkout Sessions read/write** and **Subscriptions
  read/write**; cancellation calls the Subscriptions API. It does not need Price IDs.
- `BILLING_PLANS_JSON`, when set, replaces the whole three-plan catalog (names, descriptions,
  prices, and allowances), not a partial price override.
- `HOST` and `PORT` default to `127.0.0.1:8787`; the Vite web server defaults to port 3000.
- The server has no implicit fallback from `stripe` to `fake` or vice versa.

### 3. No-account acceptance — fake provider

1. Set the fake-gate values from the table in the local `.env`. Do not set any `STRIPE_*`
   value for this gate.
2. Run `npm run dev`, open `http://localhost:3000` (the same host as `APP_ORIGIN`), and sign
   in.
3. Open **Plans & billing**, choose a plan and term, start checkout, and use **Complete test
   purchase (no charge)**. With `APP_ORIGIN=http://localhost:3000`, the returned URL is
   `GET http://localhost:3000/api/billing/fake-checkout/<checkoutUUID>` and completion is
   `POST http://localhost:3000/api/billing/fake-checkout/<checkoutUUID>/complete` through the
   Vite proxy. The GET URL is a non-charging JSON stub, not a hosted page.
4. Verify all of the following:
   - the subscription becomes `active` and the selected plan appears;
   - Creator is refused for new long-form work; Pro and Studio are allowed;
   - cancellation is reflected locally and a replay of the same checkout is idempotent;
   - a second checkout is refused with `409 BILLING_SUBSCRIPTION_ACTIVE` while the
     subscription is in effect;
   - a webhook with a missing or invalid `x-storyframe-signature` is refused with `401`;
   - a browser success URL alone never grants an entitlement.
5. Run the fake-gate checks:

   ```bash
   npx vitest run tests/billing.test.ts tests/billing-panel.test.tsx tests/billing-selection.test.ts tests/longform.test.ts tests/longform-panel.test.tsx
   ```

6. This closes only the no-account local gate. Remove the fake values before the Stripe
   test-mode gate.

### 4. Stripe test-mode acceptance

1. Open the existing Stripe account in **test mode** (creating the account is outside this
   checklist). Create the restricted key described above; never use a live key here.
2. Run the Stripe CLI on the same host as the API:

   ```bash
   stripe login
   stripe listen --forward-to http://127.0.0.1:8787/api/billing/webhook
   ```

   Copy the printed `whsec_...` value into `STRIPE_WEBHOOK_SECRET`.
3. Set the Stripe test-mode values from the table, restart `npm run dev`, and open
   `http://localhost:3000`.
4. Start a checkout and pay with `4242 4242 4242 4242`, any future expiry, any CVC, and any
   test postal code.
5. Verify:
   - `billing_checkout_sessions.status = completed`;
   - `billing_subscriptions.status = active` with the expected `plan_id` and `term`;
   - `billing_events.processed_at` is set once for each event id;
   - the UI shows the plan and Pro/Studio can create long-form work;
   - replaying the checkout does not create a second subscription;
   - cancellation and the duplicate-active-checkout refusal behave as in the fake gate.
6. Run the Stripe regression:

   ```bash
   npx vitest run tests/billing-stripe.test.ts tests/billing.test.ts
   ```

7. Use Stripe test clocks or the Dashboard for renewal, `invoice.payment_failed`, and
   subscription updates. The automated tests cover the parser and the delayed-payment
   `completed(unpaid)` → `async_payment_succeeded` sequence; if delayed methods are enabled,
   run that flow once in test mode.
8. Only after this gate passes, add the production endpoint
   `https://<app>/api/billing/webhook` with the five events below and switch to live keys.

### 5. Webhook events

Endpoint: `POST /api/billing/webhook`. Stripe requests must carry `stripe-signature`; the
adapter verifies the HMAC over the timestamp and exact raw body and rejects timestamps older
than 300 seconds. The server must receive the raw body without a proxy or body parser
rewriting it.

| Event | Required behavior |
| --- | --- |
| `checkout.session.completed` | `payment_status=paid` completes the checkout and grants the plan; `payment_status=unpaid` leaves it pending for the async event. |
| `checkout.session.async_payment_succeeded` | Completes the pending checkout and grants the plan. |
| `invoice.payment_failed` | Moves the subscription to `past_due`; render/export guards answer `402`. |
| `customer.subscription.updated` | Syncs provider status, scheduled cancellation, and period dates; never resurrects a deleted subscription. |
| `customer.subscription.deleted` | Marks the subscription canceled. |

The fake provider uses `x-storyframe-signature` instead of `stripe-signature`. No browser
success redirect grants an entitlement.

### 6. Acceptance commands

```bash
cd storyframe
npx vitest run tests/migrations.test.ts tests/billing-selection.test.ts
npx vitest run tests/billing.test.ts tests/billing-panel.test.tsx tests/longform.test.ts tests/longform-panel.test.tsx
npx vitest run tests/billing-stripe.test.ts tests/billing.test.ts
npx tsc --noEmit
```

All tests use local fakes; `tests/billing-stripe.test.ts` stubs the Stripe API and does not
create an account or charge a card.

### 7. Gate result

The no-account gate can pass now. The Stripe test-mode gate passed locally on 2026-11-30:
checkout, signed webhook delivery, duplicate-checkout cancellation, and scheduled
cancellation were exercised against the real test API. Phase 15 remains **Fake-backed** in
the deployed app until the hosted test-mode endpoint, renewal and failed-payment handling,
and live keys are exercised. Record the operator, date, and results; do not mark the live
gate complete from local tests alone.

## Local gates for Phases 17, 22, and D6

Run:

```bash
cd storyframe
npm run verify:local-gates
```

The command runs `tests/local-gates.test.ts`:

- **Phase 17 local audit** — health output contains no provider/service credentials; missing
  sessions and foreign browser origins are refused before project work; public job routes
  require a key; API-key lists never return the one-time token.
- **Phase 22 local load/restore** — 20 concurrent authenticated project reads complete with a
  local p95 smoke bound; a project backup imports into a fresh fake instance with a new
  project id and readable restored document.
- **D6 local discovery audit** — every idea and evidence item is demo-labeled, evidence ids
  resolve, limitations are present, and converting an idea retains project provenance.

These are **local fake-backed gates**. They do not prove hosted load, network isolation,
provider behavior, or disaster recovery. The open-gate column above is the remaining real
work. The read-only `npm run verify:load` harness and the runbooks under
[docs/runbooks](docs/runbooks/README.md) are the execution path for the Phase 17/22/D6
evidence; they do not close a gate by themselves.

## Cross-cutting alignment completed

- The Studio panel now exposes every existing fake slice instead of leaving Team/Review and
  API-key workflows API-only: **Team & review**, **Developer**, and publishing analytics
  (demo or live) in **Publishing**.
- The project editor has a **Review** tab for comments and exact-fingerprint approval. A new
  `GET /api/studio/projects/:id/approval` returns the current fingerprint and latest approval
  so the browser does not have to reimplement the server's canonical hash.
- The Studio intro no longer claims collaboration without a collaboration surface.
- The README title, phase summary, and roadmap link match the repository. This file replaces
  the previously broken `../ROADMAP.md` reference.
- Local gate coverage is part of the normal suite and has a dedicated npm script.

## Verification

```bash
cd storyframe
npm run check
npm test
npm run verify:local-gates
```

The full suite includes the owner/member long-form regressions, two-instance durable lease,
the fake Studio expansion, the new review/team/developer UI tests, and the local gates.
