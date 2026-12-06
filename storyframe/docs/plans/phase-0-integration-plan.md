# Phase 0 — integration plan from the actual environment

**Written:** 2026-12-05. **Scope:** documentation only. This file supplies the
Phase 0 deliverable that was missing: the provider matrix, the entity plan, the
environment inventory, the cost-rate schema, the deployment proposal, and the
phase dependency checklist, all taken from the checkout rather than from a
template.

Sources: `storyframe/.env.example`, the root `Configuration inventory`,
`storyframe/render.yaml`, `supabase/migrations/`, `storyframe/README.md`, and
the read-only evidence in
[`../audits/phase-completion-audit.md`](../audits/phase-completion-audit.md).
No secret value was printed, no provider was called for this file, and nothing
was provisioned or deployed. Provider states marked “live” were read from
`GET /api/health` on 2026-12-04/05; a `working` state means the key answered the
provider's account endpoint, not that a generation succeeded.

## 1. Hosting capability check

| Requirement | Verdict | Basis |
| --- | --- | --- |
| Frontend | Supported | Vite + React builds `dist/`; the Node server serves it with immutable hashed assets and a `no-store` `index.html` (`server/static.ts`) |
| Secure server routes | Supported | One origin, relative `/api` paths, no CORS headers, Supabase access token verified per request |
| Supabase authentication | Supported, configured | `/api/health` reports `ready.auth: true`; email/password sign-in, sign-up and recovery |
| Database migrations | Supported, applied | 42 SQL migrations; `npm run verify:sql` on in-memory PostgreSQL; hosted project applied through 42 |
| R2 access | Supported, configured | SigV4 presign in `server/r2.ts`; `/api/health` reports `ready.storage: true`; bucket CORS per origin |
| Asynchronous jobs | Supported | In-process sweep timers with per-sweep and per-row `job_leases`; rows persist before the provider call |
| Webhooks or polling | Both | Polling for JSON2Video, EveryPixel and Leonardo; inbound Stripe webhook; outbound signed webhooks with retry |
| Python/FastAPI hosting | Not supported, not needed | The service is Node/TypeScript only; no Python service exists in the tree |
| Tests and browser verification | Supported locally | Vitest suite plus `verify:*` live harnesses; browser checks need an owner account |

The single-instance shape is deliberate: the sweeps are the clock that advances
paid work, and Workers cannot run them at the required cadence. A second
instance is safe because every sweep claims a stored lease first.

```
Browser (Vite + React, built to dist/)
  │  relative /api, Supabase access token
  ▼
Node HTTP server (one process, 0.0.0.0:PORT)
  ├─ Supabase Auth      verify the caller, resolve the owner id
  ├─ Supabase REST      projects, ledgers, jobs, leases (service role)
  ├─ Cloudflare R2      private media, presigned GET/PUT
  ├─ Ollama Cloud       planning, ad concepts, transcript analysis
  ├─ Deepgram           Aura-2 narration, Nova-3 transcription
  ├─ JSON2Video         movie renders (poll to ready, copy the MP4)
  ├─ EveryPixel         lip sync (poll, copy the MP4)
  ├─ Cloudflare AI / Leonardo   image generation (poll)
  ├─ Pexels / Pixabay   stock search, imported into R2
  ├─ Resend             invitation email (opt-in)
  └─ Stripe             checkout + signed webhook (test mode until approved)
```

## 2. Provider matrix

| Provider | Configuration | State | Notes |
| --- | --- | --- | --- |
| Ollama Cloud | `OLLAMA_API_KEY`, `OLLAMA_BASE_URL` | Configured, working (live) | Five model IDs enabled; Nemotron has no direct-cloud ID and stays disabled |
| Supabase | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Configured, verified (live) | Auth, ledger and storage ready flags true; migrations applied through 42 |
| Cloudflare R2 | `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Configured, verified (live) | Private bucket; a stale CORS rule leaves uploads `pending` |
| Deepgram | `DEEPGRAM_API_KEY` | Configured, working (live) | Aura-2 TTS and the separate Nova-3 pre-recorded STT adapter |
| JSON2Video | `JSON2VIDEO_API_KEY` | Configured, working (live) | Free-plan ceiling: 60 s per movie (paid plans: 30 min); movie JSON limit 2 MB |
| Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_API_TOKEN` | Configured, working (live) | Image generation provider |
| Leonardo | `LEONARDO_API_KEY` | Configured, **invalid** (live) | `/me` answers 401; the key must be rotated before P7 can pass |
| EveryPixel Labs | `EVERYPIXEL_CLIENT_ID`, `EVERYPIXEL_SECRET_ID` | Present, unknown | No cheap account probe; lip sync is verified only by a real render |
| Pexels | `PEXELS_API_KEY` | Configured, working (live) | Stock search |
| Pixabay | `PIXABAY_API_KEY` | Configured, working (live) | Results cached at least 24 h per its terms |
| ElevenLabs | `ELEVENLABS_API_KEY` | Configured, working (live), unused | SDK installed; no route or narration adapter calls it |
| Resend | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Key working; sender missing | Without the sender, invitations create a token but send no email |
| Stripe | `BILLING_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Configured (test mode), unverified hosted | A selected provider with a missing credential refuses startup |
| YouTube Data | `YOUTUBE_DATA_API_KEY`, `YOUTUBE_DISCOVERY_MODE` | Mode absent → demo | Live evidence also needs migrations 41–42 and the service-role ledger |
| YouTube OAuth | `YOUTUBE_DATA_CLIENT_ID`, `YOUTUBE_DATA_CLIENT_SECRET`, `YOUTUBE_TOKEN_ENCRYPTION_KEY`, `YOUTUBE_OAUTH_FLOW`, `YOUTUBE_PUBLISH_MODE` | Configured, no app-authorized channel | OAuth plumbing, a resumable upload adapter (`server/youtube-publish.ts`), and a YouTube Analytics adapter (`server/youtube-analytics.ts`) exist and are tested against injected transports; live mode still needs an app-authorized channel and approved Data Access |

Exact model IDs are **unresolved until tested**. The only per-family evidence is
the 2026-11-24 historical table in the application README (five successes,
Nemotron absent). P1 must re-send one request per enabled family on the current
build and record the reply text, not just latency and tokens.

## 3. Database and entity plan

42 migrations, applied in filename order; `npm run verify:sql` discovers every
file and rejects a malformed or duplicate timestamp.

| Group | Entities |
| --- | --- |
| Accounts and projects | `profiles`, `projects`, `scenes`, `sources`, `project_revisions`, `claims` |
| Usage and cost | `ai_usage`, `narration_usage`, `video_usage`, `lipsync_usage`, `footage_transcription_usage`, `image_generations`, `provider_rate_card`, `account_credit_ledger` |
| Media | `media_references`, `media_metadata`, `stock_search_cache` |
| Planning | `generation_proposals`, `model_health` |
| Footage (12A–12C) | `footage_sources`, `footage_transcripts`, `footage_transcript_revisions`, `footage_clip_proposals` |
| Renders and jobs | `render_snapshots`, `provider_jobs`, `lipsync_exports`, `edit_plans`, `job_leases` |
| Phase 11 | `products`, `campaigns`, `product_ad_concepts` |
| Phase 15 | `billing_subscriptions`, `billing_checkout_sessions`, `billing_events`, `billing_orphaned_subscriptions` |
| Studio expansion (16, 19–21, D1–D5) | `studio_records` (projects, backups, brands, formats, teams, publishing, API keys, public jobs, discovery preferences, idea batches, ideas, evidence) |
| Discovery ledgers | `youtube_quota_ledger`, `youtube_discovery_account_ledger` |
| Read models | `project_spend_totals`, `project_spend_breakdown`, `project_spend_unpriced`, `project_credit_summary` |

Rules that the schema enforces: every project query filters on the verified
owner id; the ledger is read-only for authenticated users and written with the
service role; deleting a project preserves its cost history; one pending paid
job per account where the provider allows only one; one active narration track
per kind.

## 4. Environment inventory

Names only. Defaults and bounds are in [`../../.env.example`](../../.env.example);
`render.yaml` pins the deploy-mode values.

| Group | Names |
| --- | --- |
| Origin and bind | `APP_ORIGIN`, `HOST`, `PORT`, `NODE_ENV` |
| Ollama | `OLLAMA_API_KEY`, `OLLAMA_BASE_URL`, five `OLLAMA_MODEL_*` IDs, five `AI_ROUTE_*` overrides, `AI_*` bounds |
| Supabase | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `AUTH_TIMEOUT_MS`; browser: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |
| R2 and media | `R2_*`, `MEDIA_*` bounds, `MEDIA_SWEEP_INTERVAL_MS`, `CLOUDFLARE_API_TOKEN` (CORS script only) |
| Stock | `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `STOCK_*` bounds |
| Images | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_API_TOKEN`, `LEONARDO_API_KEY`, `IMAGE_*` bounds |
| Narration and STT | `DEEPGRAM_API_KEY`, `NARRATION_*`, `FOOTAGE_TRANSCRIPTION_*` |
| Video | `JSON2VIDEO_API_KEY`, `VIDEO_*` including `VIDEO_MAX_SECONDS` and the three memory caps |
| Lip sync | `EVERYPIXEL_CLIENT_ID`, `EVERYPIXEL_SECRET_ID`, `LIPSYNC_*` |
| Email and webhooks | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `WEBHOOK_*` |
| Billing | `BILLING_PROVIDER`, `BILLING_WEBHOOK_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BILLING_PLANS_JSON` |
| Long-form | `LONG_FORM_PROVIDER`, `LONG_FORM_MIN_SECONDS` |
| Jobs | `JOB_LEASE_TTL_MS`, `JOB_ROW_DEADLINE_MS` |
| Discovery and publishing | `YOUTUBE_DATA_API_KEY`, `YOUTUBE_DISCOVERY_MODE`, `YOUTUBE_PUBLISH_MODE`, YouTube OAuth values |

Twenty-two values are `sync: false` in `render.yaml`; the rest have code
defaults. `VITE_SUPABASE_*` are build-time and must exist before the first
build.

## 5. Provider cost-rate schema

Spend is recorded per provider call and priced by an effective-dated rate card,
so a price change never rewrites history.

| Ledger | Unit | Rate source | Notes |
| --- | --- | --- | --- |
| `ai_usage` | USD estimate + token counts | `provider_rate_card` by model | Unknown rates are surfaced as unpriced, never guessed |
| `narration_usage` | USD estimate + characters | Deepgram rate version | `deepgram-nova-3-prerecorded-2026-11-28` for STT; requests opt out of MIP |
| `video_usage` | provider credits + seconds | `JSON2VIDEO_RATE_VERSION` | 1 credit per rendered second; never converted to USD silently |
| `lipsync_usage` | provider seconds + USD | EveryPixel rate | Rolling 24-hour guard |
| `image_generations` | attempts + USD | provider-reported cost when returned | Failed attempts still count |
| R2 | bytes + Class A/B operations | verified R2 rates | Account-level free allowance reported separately |
| `account_credit_ledger` | credits | customer / promotional / adjustment | Deliberately separate from provider spend |

## 6. Resource and deployment proposal

- **One Render web service**, Starter plan (always-on, 512 MB). Free sleeps
  after 15 idle minutes and no sweep runs while it sleeps, so paid work stalls.
- **Build:** `npm ci --include=dev && npm run build`; **start:** `npm start`;
  **health check:** `/api/health`.
- **Memory caps:** `VIDEO_MAX_BYTES=67108864`, `LIPSYNC_MAX_INPUT_BYTES=16777216`,
  `LIPSYNC_MAX_OUTPUT_BYTES=67108864`, chosen from
  `npm run measure:memory` so every copy path stays under ~350 MiB.
- **Auto-deploy:** `autoDeployTrigger: commit`. `checksPass` deadlocks against
  the post-deploy preflight and must not be used.
- **Verification:** the post-deploy workflow waits for `/api/version` to serve
  the pushed commit, runs `npm run preflight:deploy`, records the release
  baseline and closes superseded baseline pull requests.
- **Data:** one hosted Supabase project with all migrations, one private R2
  bucket with a CORS rule for the production origin, and no second instance
  required for correctness.
- **Not proposed:** Workers, containers, or a Python service. Each would move
  the sweeps, the SigV4 signer, or the single-origin shape and buys nothing at
  this scale.

## 7. Phase dependency checklist

- P1 (live Ollama) → P5, P10, P11, P12C, P18, D3.
- P2 (two hosted accounts) → every signed-in journey, including P4 and P17.
- P3 (hosted R2 round trip) → P9 render inputs, P12A ingest, P16A restore.
- P9 (real render) → P10, P12D/12E, P16C/16D, P18.
- P8 (real narration) → P10, P18; P12B (real STT) → P12C → P12D.
- P14 (reconciled spend) → P15 metering and prices.
- P16B email sender → P17 invitation evidence.
- P20 → after an app-authorized channel (upload and analytics scopes) and approved Data Access; the upload and analytics adapters exist.
- P21, P22, D6 → only after their remaining environments and acceptance evidence exist.

## 8. Approval boundaries

This plan authorizes nothing by itself. Provisioning, deploying, paid provider
calls, live charges, and any change to hosted configuration each need the
owner's explicit approval, and the live calls stay inside the limits in the
audit's retest checklist. Model IDs remain unverified until P1 records a reply
for each family.

## 9. Revision — 2026-12-06

Two code changes moved since the 2026-12-05 plan, and the provider matrix now
records the upload adapter that the plan understated; no provider contract, cost
rate, or deployment shape changed.

- **P20 upload (already shipped, now recorded):** `server/youtube-publish.ts` is
  a real resumable upload adapter, selected only by `YOUTUBE_PUBLISH_MODE=live`
  with OAuth and video exports configured. Confirmation still requires an exact
  draft and a finished render.
- **P20 analytics:** `server/youtube-analytics.ts` reads views, likes, and
  comments for one video over an inclusive seven-day window with the owner's
  channel token. It preserves the API's metric names, definitions, and window,
  refuses a missing or malformed report instead of inventing a value, and never
  claims causation. A demo publication keeps its labeled demo metrics.
- **P21B templates:** a template is an owner-scoped, sanitized snapshot with a
  monotonic `version`; `PUT /api/studio/templates/:id` re-captures it from an
  editable project and advances the revision. A capture records an explicit
  placeholder asset slot for every removed reference (scene id, heading, and
  count). An applied project carries the count on each scene as
  `placeholderAssetCount`, so Storyboard and Preview show the media slots a scene
  still needs; the optional field survives project saves and is absent on legacy
  templates. Applying any revision mints new project and scene ids and keeps no
  private asset id.

**Credential state in this checkout (2026-12-06, names only).** Present: Ollama,
Supabase URL and service-role key, Deepgram, JSON2Video, the Cloudflare account
id, Leonardo, EveryPixel, Pexels, Pixabay, ElevenLabs, the Resend key, the Stripe
secret key, and the YouTube Data API key plus OAuth client id, client secret,
and token-encryption key. Absent here: the R2 endpoint/bucket/key names, the
Cloudflare AI token, `RESEND_FROM_EMAIL`, `STRIPE_WEBHOOK_SECRET`,
`YOUTUBE_PUBLISH_MODE`, `YOUTUBE_OAUTH_FLOW`, and the public Supabase build
values. Hosted project settings and the Integrations page are the authority; a
local absence is not evidence that the project lacks a key.

Keys alone cannot make P20 live. The remaining gate is an app-authorized channel
with the `youtube.upload` and `yt-analytics.readonly` scopes, plus approved Data
Access for public uploads. Until then the fake publisher and demo analytics
remain the only reachable paths.
