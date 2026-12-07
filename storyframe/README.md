# StoryFrame — phases 1–16 and 18–21 plus D1–D5; local gates for 17/22/D6

This repository state keeps the Phase 2 pieces — a **server-verified Supabase session boundary**, a **durable,
idempotent usage ledger**, and the **project data model** with owner-scoped access — and the Phase 3 **private media
storage in Cloudflare R2**. It adds Phase 4: a signed-in **workspace** with a dashboard, brief, script, storyboard,
media panel, honest preview, and editable project/script export. Phase 5 adds configurable one-model-per-task planning:
validated JSON proposals for angles, scripts, storyboards, ad concepts, and transcript analysis, kept separate from
accepted content. Phase 6 adds protected Pexels and Pixabay stock search with normalized previews, a durable shared
cache, credited attribution, and server-mediated imports into project media. Phase 7 adds image generation (Cloudflare
Workers AI or Leonardo), Phase 8 adds Deepgram narration with uploaded audio, Phase 9 adds JSON2Video export, and lip
sync through Everypixel Labs renders a talking clip or portrait against an audio track. Phase 10 completes
recoverable revision history, the pre-render media/narration checklist, and optional fiction continuity notes; its
paid factual-and-fiction acceptance run passed on 2026-11-27 against hosted Supabase, R2, Deepgram, and JSON2Video.
Phase 11 adds the owner-scoped product and campaign catalog, grounded three-concept ad generation from a frozen
snapshot, a one-way selected manifest, a dashboard catalog panel, and an apply step that turns the selected manifest
into an approved project revision the existing video export can render. Phase 14 slices 1 and 2 add owner-scoped,
read-only project spend totals over the existing ledgers plus an effective-dated provider rate card and provider/model
cost provenance; the image ledger now survives project deletion so its cost history keeps counting toward the account
guard. Slice 3 adds project-attributable R2 Standard storage and Class A/B operation accounting at verified rates, with
server-written estimate provenance and the account-level free allowance reported separately. Phase 12A adds immutable
footage ingest: measured MP4 metadata, a stored SHA-256 fingerprint, a verified byte-range read, a real-footage
compatibility gate, and a server-owned copy that a replayed upload URL cannot overwrite. A browser **Footage** tab now
requests a fresh presigned playback URL, steps frames, jumps to time, seeks from timestamped transcript cue hooks, and
records local in/out marks for review. Phase 12B adds a separate Deepgram Nova-3 pre-recorded STT adapter, an
append-only original/correction transcript revision model with source fingerprints and cue timestamps, a minute-based
reservation/settlement ledger, and transcript editing in the **Footage** tab. Phase 12C adds reviewable clip proposals
through Ollama: the model chooses cue ids, the server derives exact source ranges and copies the quote from the pinned
transcript revision, and deterministic context warnings flag cuts that start or end mid-thought, cross a speaker, or
sit beside silence. Phase 12D/12E turn reviewed ranges into private MP4 exports with burned-in captions, bounded
single or three-clip batches, and durable sweep/credit accounting. Phase 13 adds validated, allowlisted scoped edit
plans with lock conflicts, provider/cost previews, a fingerprint recheck, and one-revision undo. Phase 14
slice 4 adds a separate customer/promotional credit ledger and credit summary view, never folded into provider spend. Phase 18 adds a
persisted, versioned long-form slice: a chapter outline (3–5 minutes by default) and per-chapter scripts generated through the configured
`script` planning route, explicit outline and chapter review, continuity notes, Deepgram narration, and a real render submitted
through the existing video-export service so the normal sweep settles it and charges video usage. Every planning call is metered
in `ai_usage`, narration in `narration_usage`, and the render in `video_usage`. Assembly remains a deterministic manifest over
the reviewed chapters. `LONG_FORM_PROVIDER=fake` keeps the deterministic offline path for tests, and the plan is covered by
backup/import and project-delete cleanup. The default duration floor is 180 seconds; `LONG_FORM_MIN_SECONDS` lets
an operator match a provider plan that caps one movie below that floor. The 300-second cap is fixed. A plan
restored from a backup has a below-floor chapter/scene timeline raised to the deployment's long-form floor and its
stored total clamped to the fixed 300-second maximum (and the 86,400-second plan-reader bound). A backup whose scene
timeline is above 300 seconds is rejected instead of shortened, because its reviewed narration text is not rescaled
and would overflow a shortened track. Before any paid narration, assembly validates the exact scene document: a plan
below the floor, with an empty scripted chapter, a non-positive scene duration, more than the renderer's 50-scene
limit, or narration text above the hard 15-character-per-second scene timeline budget is refused. The budget counts every character regardless of spacing or word length, so an unspaced blob or whitespace-separated chunks cannot evade it; a 300-second timeline allows 4,500 characters. The 700-long-word case is rejected because that text cannot fit 300 seconds. Phases 16, 19–21, and D1–D5 add the mostly
fake-backed studio expansion: teams and review, backups, brands, formats, languages,
publishing and analytics, API keys and templates, and discovery. Resend invitation
email, durable outbound webhooks, and YouTube upload/analytics are opt-in real adapters;
the remaining provider paths stay explicitly fake. The dashboard **Studio** panel and the
project **Review** tab now expose those workflows. See [ROADMAP.md](ROADMAP.md) for the
phase-by-phase status, the local 17/22/D6 gates, and the real-provider work that still
requires hosted verification.

The account screens use real Supabase email/password sign-in, sign-up, and password recovery, and the signed-in
workspace handles projects, media, planning, and exports. The Phase 1–2 connection-test screen remains a development
harness below the workspace. [Production](#production) covers the deployed Render slice.

## Architecture

```
Browser (Vite + React) → Supabase Auth      (email/password, refresh, sign-out)
      └─ /api/ai/test       (current Supabase access token)
      ↓ Vite dev proxy (dev; production serves both from one process)
Node server (127.0.0.1:8787)
      ├─ Supabase Auth  GET /auth/v1/user  → verified user id
      ├─ Supabase REST  POST /rest/v1/ai_usage → pending reservation
      ├─ Ollama Cloud   POST /api/chat         → final reply
      └─ Supabase REST  PATCH /rest/v1/ai_usage → stored outcome
```

- The browser never receives the Ollama key or the Supabase service-role key.
- User identity always comes from the verified Supabase session; a client-supplied owner id is rejected.
- A billable call is refused unless Supabase auth, the usage ledger, and the Ollama key are all configured.
- `POST /api/ai/test` remains bounded: 4 KB body, 500-character prompt, 120 output tokens, 30 s provider timeout, one
  concurrent request per account, six requests per minute per account, no automatic retries.
- Every test request requires an `Idempotency-Key`. A unique `(user_id, idempotency_key)` reservation is written before
  the provider call, so a retry cannot bill twice.
- A reservation left `pending` by a dead request is settled as `REQUEST_ABANDONED` on a later retry, without calling the
  provider (see `POST /api/ai/test`).
- `GET /api/ai/usage` returns the caller’s own recent completed ledger rows.
- `/api/projects` reads and writes only the caller’s own projects: every query filters on the verified owner id, and
  revision history is written by a database trigger.

Row-level security is enabled on the ledger: authenticated users may only `select` their own rows; writes are made
with the server-only service role. Server-side isolation is also enforced explicitly by filtering reads on the
verified user id.

**The development loop is loopback-only.** `npm run dev` binds the API to `127.0.0.1` and reaches it through the Vite
proxy. In production the same process serves the built client and `/api` from one origin (see [Production](#production)).
Durable cross-instance quotas (the per-account in-flight guards are per process, unlike the sweeps' stored leases),
MFA, general OAuth/account linking (the YouTube channel OAuth flow is implemented), email change, and profile editing
remain future work; the workspace Account panel provides data export and guarded account deletion.

## Run locally

```bash
cd storyframe
npm install
cp .env.example .env
# fill in Ollama + server Supabase values, plus the two VITE_ browser auth values
npm run dev
```

`npm run dev` starts:

- API: `http://127.0.0.1:8787`
- Web: `http://localhost:3000` (Vite proxies `/api` to the API)

Before using the ledger or any project route, apply the migrations in order. See
[Applying the migrations](#applying-the-migrations) for the compatibility check that must pass
first and the current state of the configured project.

Other commands:

```bash
npm run check             # TypeScript type-check (app, server, scripts, tests)
npm test                  # Vitest (109 files / 1,096 tests; mocked providers + fake Supabase)
npm run setup:auth-email   # one-off: Resend DNS gate, Supabase SMTP + rate limit, then the account e2e
npm run check:auth-email-dns # offline fixtures for the Resend DNS gate (also runs in npm test)
npm run verify:auth-email  # read-only: hosted SMTP config, rate limit, and live Resend DNS
npm run verify:local-gates # local fake-backed checks for Phase 17/22/D6 gates
npm run verify:load -- --help # Phase 22 read-only load harness; --approve sends requests
npm run verify:youtube-gate # YouTube OAuth preflight; --technical stays local, --discovery checks live migrations 41–42 and ledger reads
npm run monitor:discovery-quota # read-only discovery ledger usage; 70/90% alerts by default (--json, --warning, --critical)
npm run build             # type-check + production frontend build
npm run smoke:live        # opt-in: five real requests + ledger check (see Tests)
npm run verify:live-routes # provider-free two-user live route + ledger checks
npm run verify:media-live # opt-in: two disposable accounts, real upload + playback through the routes
npm run verify:stock-live # opt-in: real Pexels/Pixabay image and video searches through the adapters
npm run verify:stock-routes-live # opt-in: hosted stock cache + media import/playback/delete through the routes
npm run verify:r2-live    # opt-in: real R2 presign/upload/read/delete check (no bucket is created)
npm run verify:transcription-live -- --source /absolute/path/to/real.mp4 # read-only Deepgram STT preflight; add --approve only for an approved paid run
npm run verify:clip-edit-live # read-only preflight: migrations, source/proposal, exact JSON2Video call + credits, edit plan
npm run verify:clip-edit-live -- --approve # opt-in: one real JSON2Video clip plus one edit-plan apply
npm run verify:sql        # apply every migration to in-memory PostgreSQL and assert RLS, triggers, cascades
npm run audit:media       # read-only bucket-vs-database orphan audit (needs hosted Supabase + R2 values)
npm run audit:billing -- --owner <uuid> # read-only Stripe-vs-local subscription check
npm run audit:billing -- --provider-first [--max-subscriptions <n>] [--cursor <id>] [--state-file <path>] [--coverage-alarm] [--json] # read-only provider-first check (test mode)
npm run start:server      # server without watch
npm start                 # production start, after npm run build
```

`verify:stock-routes-live` also needs `R2_BUCKET_NAME` alongside the Supabase and provider values; the configured
bucket is `story-frame`. Without R2 it still checks search, the durable cache, and the media list, and skips the
import, playback, and delete checks.

### Clip-export and edit-plan live acceptance

`verify:clip-edit-live` is an opt-in check for an already-deployed server and hosted Supabase. The default run is
read-only and uses only GET requests: no route POST, no RPC, and no provider call. It verifies the Phase 12–14
schema, reads the supplied project, footage, transcript, and proposal through the owner's routes, plans the exact clip
with the same pure planner the server uses, and prints the one JSON2Video call and credit estimate. It creates no rows
and makes no provider call. Add `--approve` only after reviewing that output; the approved run submits exactly that one
movie, polls it to `ready`/`failed`, then creates and applies one narration-only edit plan. The edit-plan apply is also the transaction test: project version and the
single appended revision must advance together, and a replay must return `409`.

The deployed target now has migrations 29–34 applied, `JSON2VIDEO_API_KEY` and the R2 credentials configured, and
enough remaining daily video credits for the printed estimate. The dry-run checks the Phase 12–14 tables and columns;
the `apply_edit_plan` function itself is exercised only on the approved apply. The local shell needs:

```bash
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>       # readiness reads only; never printed
STORYFRAME_LIVE_URL=https://<storyframe-host>      # https, or localhost for a local server
STORYFRAME_LIVE_TOKEN=<owner access token>         # never printed
STORYFRAME_LIVE_PROJECT_ID=<project uuid>
STORYFRAME_LIVE_FOOTAGE_ID=<footage uuid>
STORYFRAME_LIVE_PROPOSAL_ID=<ready clip proposal uuid>
# optional
STORYFRAME_LIVE_MAX_CREDITS=10                    # refuse the run above this estimate
STORYFRAME_LIVE_TIMEOUT_MS=900000                 # clip poll deadline
```

The project, footage, transcript, and proposal must already exist and belong to the token's account; the harness
does not upload footage, transcribe, or generate proposals. That keeps the preflight independent of Deepgram and
the language model. The edit-plan command only rewrites the first scene's narration, so it must not be locked; the
preflight refuses before `--approve` if it is. The approved run changes that project document by one revision and
spends provider credit for one clip.

For an external preview hostname, allow it explicitly instead of using a blanket allowlist:

```bash
__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<preview-hostname> npm run dev
```

## Production

Production is one Node process serving the built client and `/api` on the same origin. The browser calls relative
`/api` paths and the API sends no CORS headers, so splitting the frontend and the API across origins would break every
request; one origin is the intended shape.

```bash
npm ci
npm run build                                  # type-check + dist/
NODE_ENV=production HOST=0.0.0.0 PORT=8080 npm start
```

- `npm start` runs `node --import tsx server/index.ts`. `tsx` is a runtime dependency, so the start works on a host that
  installs production dependencies only, and `engines` requires Node `>=22 <27`.
- [`server/static.ts`](server/static.ts) serves `dist`: hashed `/assets/*` are cached as immutable, `index.html` is
  `no-store`, an extension-less path falls back to `index.html`, a missing asset is a `404`, and a path that escapes
  `dist` is never served. `/` boots the public landing page, `/app` boots the workspace, and `/privacy` and `/terms`
  are rendered by the server from the reviewed legal Markdown before the client bundle loads.
- `GET /api/health` answers `200 { ok: true, ready: { auth, ledger, storage }, providers: { ... } }` only when Supabase
  auth, the service-role ledger, and the R2 bucket are all configured. Any missing piece answers `503` with `ok: false`
  and the same per-piece booleans, so a misconfigured instance fails the platform health check instead of serving a
  broken app. `providers` maps each provider to `missing`, `present`, `working`, `invalid`, or `unknown`: `present`
  means the setting exists but has no cheap live check, while Ollama, Deepgram, JSON2Video, Leonardo, Cloudflare,
  ElevenLabs, Resend, Pexels, and Pixabay are probed against their account endpoints with a short timeout and a brief
  process cache, so a revoked key shows `invalid` rather than `working`; EveryPixel stays `present`. No key value is
  returned and provider states do not change the 200/503 result. The core readiness flags do not check that Supabase or
  R2 is reachable, so an outage at one of them still answers `200`: this is a configuration check, not a dependency probe.
- `npm run preflight:deploy -- https://<origin>` validates a live deployment in one command. From a shell holding the
  deploy values it checks the Supabase trio, the R2 quartet, and `APP_ORIGIN` (including that it names the origin being
  probed), warning about provider keys whose feature stays disabled; then it fetches `/` and asserts the page references
  a built bundle and that the bundle is served, `/privacy` and `/terms` as public HTML pages, `/api/health` and asserts
  the instance is ready (naming any false flag), and an unknown `/api` path that must be the JSON `404`. With the Supabase values set it also reads
  `render_snapshots.variant_index`, `provider_jobs.variant_index`, and `footage_clip_proposals.transcript_revision`
  with the service role, so a missing Phase 11 or Phase 12C migration fails the deploy check instead of the first
  affected request. Exit `0` all passed, `1` something failed, `2` no usable origin.
- [`render.yaml`](render.yaml) declares one always-on web service: `npm ci --include=dev && npm run build`, `npm start`,
  `healthCheckPath: /api/health`, `HOST=0.0.0.0`, `NODE_ENV=production`, `autoDeployTrigger: commit` so a merge deploys
  immediately, and every credential as `sync: false` so it is entered in the dashboard. `checksPass` is deliberately not
  used: Render would wait for the `Verify the public origin after deploy` check, which waits for that deploy, so nothing
  would ever go live. The preflight workflow verifies the deployed commit after CI instead. The instance has to stay awake
  on a paid plan: the media, image, video, and lip sync sweeps are in-process timers, so a sleeping instance advances
  nothing.
  A second instance is safe to run — each sweep takes a
  stored lease first — and a restart resumes the paid work (see [Durable job advancement](#durable-job-advancement)).

### Hosting decision: one always-on Node instance

StoryFrame stays on a single always-on Node process. It is not ported to Cloudflare Workers.

- **Why this shape.** The browser calls relative `/api` paths and the API sends no CORS headers, so one origin is
  required, and that origin is this process serving `dist` from disk. The media, image, video, and lip sync sweeps are
  in-process timers, and the Supabase service-role REST calls, the R2 SigV4 signer (`node:crypto`), and the static file
  handler are Node code a Worker would have to replace.
- **Why always-on.** The sweeps are the clock that advances paid work. On a sleeping instance a submitted render, lip
  sync, or image generation stops moving until a request wakes the process, and a render that finishes meanwhile is not
  copied until it does. `plan: starter` in [`render.yaml`](render.yaml) is the paid, always-on plan, and
  [Instance size](#instance-size) sets the media caps that keep it inside 512 MB. The free instance sleeps after
  15 minutes of idle time and is not usable for this app.
- **Why not Workers.** Using Cron Triggers for the sweeps means giving up the in-process timers and the per-process
  in-flight guards: Workers has a one-minute Cron floor, so the lip sync sweep would drop from every 10 s to every 60 s,
  and the account-level guards would need a durable replacement. That port was scoped at 8–12 engineering days against
  a $0–5/month hosting difference, so it buys nothing while the always-on instance costs $7–8/month. Revisit it
  only if hosting becomes the dominant cost or the instance has to scale beyond one process for load rather than uptime.
- **What is already safe about one process.** A second instance can run beside the first without double-paying: every
  sweep claims `job_leases` first, a long-form assembly claims its owner's durable assembly lease, and a restart
  resumes the same rows (see [Durable job advancement](#durable-job-advancement)).

### Instance size

Peak memory is set by the two paths that hold a whole file in memory: a video copy (streamed render, concatenation,
and the bucket PUT body) and a lip sync submit (both inputs, their base64 Data URIs, and the serialized body).
`npm run measure:memory -- <lipsync|video-copy> [MiB]` drives the real service code against in-memory stores and a
fake provider — no network and no paid call — and reports the kernel's `maxRSS` high-water mark. Run one scenario per
process, because the peaks would otherwise add up. The harness baseline is 80–90 MiB (a `tsx` process, like `npm start`).

| Path | Held in memory | Peak RSS |
| --- | --- | --- |
| Video copy | 10 MiB render | 127 MiB |
| Video copy | 32 MiB render | 208 MiB |
| Video copy | 64 MiB render | 311 MiB |
| Video copy | 128 MiB render | 599 MiB |
| Video copy | 256 MiB render (the `VIDEO_MAX_BYTES` default) | 640 MiB |
| Lip sync output copy | 64 MiB MP4 | 343 MiB |
| Lip sync output copy | 128 MiB MP4 | 599 MiB |
| Lip sync submit | 5 MiB source + 5 MiB audio | 153 MiB |
| Lip sync submit | 16 MiB source + 16 MiB audio | 314–327 MiB |
| Lip sync submit | 25 MiB source + 25 MiB audio (the `LIPSYNC_MAX_INPUT_BYTES` default) | 457 MiB |

A copy peaks at roughly two to three times the file size (the download chunks, the concatenation, and the `Uint8Array`
handed to the PUT); a submit holds both inputs, one base64 Data URI per input, and the serialized body all at once. Both
scale with the configured caps rather than with a typical render, so the caps are the sizing case — and the deployed caps
are chosen from these numbers.

**The paid production target is Starter (512 MB), and the current hosted service is Free (also 512 MB) with the same
three caps.** At the defaults, one copy at `VIDEO_MAX_BYTES=256 MiB`
peaks at 640 MiB — more than the whole instance — and a submit at the 25 MiB input cap peaks at 457 MiB, leaving almost
no headroom. [`render.yaml`](render.yaml) therefore sets the three caps the two copy paths and the submit are bounded by:

| Variable | Deployed value | Peak with it |
| --- | --- | --- |
| `VIDEO_MAX_BYTES` | `67108864` (64 MiB) | 311 MiB (video copy) |
| `LIPSYNC_MAX_INPUT_BYTES` | `16777216` (16 MiB) | 314–327 MiB (submit, 16 MiB + 16 MiB inputs) |
| `LIPSYNC_MAX_OUTPUT_BYTES` | `67108864` (64 MiB) | 343 MiB (output copy) |

Every peak stays under 350 MiB, which leaves over 150 MiB for the process, the built client, and a concurrent request.
The trade is a refusal instead of a crash: media above these caps fails as `VIDEO_OUTPUT_INVALID`,
`LIPSYNC_OUTPUT_TOO_LARGE`, or `LIPSYNC_INPUT_TOO_LARGE` rather than killing the instance mid-copy. A long 1080p render
can exceed 64 MiB, so check `npm run measure:memory -- video-copy <MiB>` before raising `VIDEO_MAX_BYTES` on 512 MB —
128 MiB already peaks at ~600 MiB. On a 1 GB instance the three can go back to their defaults: Render's next tier is
Standard, 2 GB at $25/month, and Fly.io's 1 GB shared-cpu-2x is $7.39/month (prices checked 2026-11-26).

### Runtime configuration

Twenty server values must be provided by the host; every other server variable has a default. Together with the two
build-time browser values below, all twenty-two are `sync: false` in [`render.yaml`](render.yaml), so the values are entered
in the dashboard and never committed.

| Feature | Names |
| --- | --- |
| Request origin | `APP_ORIGIN` |
| Billing | `BILLING_PROVIDER` (pinned to `stripe` in [`render.yaml`](render.yaml)), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Supabase (auth, ledger, projects) | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| Private media bucket | `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| Planning and the AI connection test | `OLLAMA_API_KEY` |
| Narration and transcription | `DEEPGRAM_API_KEY` (Aura-2 TTS and the separate Nova-3 STT adapter) |
| Footage transcription bounds | `FOOTAGE_TRANSCRIPTION_TIMEOUT_MS`, `FOOTAGE_TRANSCRIPTION_DAILY_MINUTES`, `FOOTAGE_TRANSCRIPTION_DAILY_USD` |
| Video export | `JSON2VIDEO_API_KEY` |
| Lip sync | `EVERYPIXEL_CLIENT_ID`, `EVERYPIXEL_SECRET_ID` |
| Stock search | `PEXELS_API_KEY`, `PIXABAY_API_KEY` |
| Image generation | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_API_TOKEN`, `LEONARDO_API_KEY` |
| Invitation email | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` (both required to enable delivery) |
| Webhook delivery | `WEBHOOK_SWEEP_INTERVAL_MS`, `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_RETRY_MAX_MS` (all have defaults); destinations must be public HTTPS URLs |

[`render.yaml`](render.yaml) also pins `NODE_ENV=production`, `HOST=0.0.0.0`, `BILLING_PROVIDER=stripe`, and the three
measured caps (`VIDEO_MAX_BYTES`, `LIPSYNC_MAX_INPUT_BYTES`, `LIPSYNC_MAX_OUTPUT_BYTES` — see [Instance size](#instance-size)), and
the platform supplies `PORT`; when it is unset, `server/index.ts` falls back to `8787`. `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are build-time values that `npm run build`
inlines into the browser bundle: they are not read by the server, but the build step needs them or the deployed client
cannot sign in.

A real deployment still needs its own Supabase project with every migration applied, its own R2 bucket with a CORS rule
for the production origin (`npm run cors:preview -- https://<origin>`), `APP_ORIGIN` set to that origin, and accounts
created in the app or through the admin API.

### Zero-cost deploy verification (Render Free)

Render's Free instance is the same 512 MB as Starter, so the deploy can be proven before anything is paid for. Two rules
keep that run at \$0: create the service **by hand on the Free plan** (`render.yaml` pins `plan: starter`, so a Blueprint
deploy creates the paid instance), and leave every paid provider key unset — a missing key disables that feature rather
than spending on it, and `/api/health` does not depend on any provider. Stripe test mode is the exception: once
`BILLING_PROVIDER=stripe` is set, a missing `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` stops startup, so set the
two test-mode values (free) before the deploy that applies it. `deploy:env` writes the provider, so leaving billing off
means skipping that command or removing the one value afterwards.

**0. Prove the probe and the caps line on this machine.** Free removes the bill, not the mistakes, so run the same
production shape on loopback before a service exists. Build once, then start the server with the deploy's mode, bind and
caps and point `preflight` at it:

```bash
npm run build
NODE_ENV=production PORT=8788 HOST=0.0.0.0 \
  VIDEO_MAX_BYTES=67108864 LIPSYNC_MAX_INPUT_BYTES=16777216 LIPSYNC_MAX_OUTPUT_BYTES=67108864 \
  npm start
# in another shell
APP_ORIGIN=http://127.0.0.1:8788 npm run preflight:deploy -- http://127.0.0.1:8788
```

Exit `0` with 33/33 means the probe itself works — the client and its bundle are served, `/api/health` is ready, an
unknown `/api` path is the JSON `404`, and the video-export, footage, transcript, and clip-proposal schema columns plus
all seven spend/R2/credit views are readable.
The schema checks pass now that migrations 24–34 are applied to the hosted project. The startup line already
shows the three caps, so the evidence you will rely on in step 4 has been seen once before it matters. This step cannot speak for the host: `dist/` here is built by the
command above, and every value it checks comes from this shell or this `.env`. Stop the server (`Ctrl-C`, or kill its
PID) before moving on.

**1. Create the service.** *New → Web Service*, this repository and branch, then set by hand what `render.yaml` would:

| Setting | Value |
| --- | --- |
| Plan | **Free** |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Repository link | This repository, connected through a Git provider in *Settings → Build & Deploy* |
| Auto-deploy | **On Commit** (`commit` — see below) |

Add `NODE_ENV=production` and `HOST=0.0.0.0`; the platform supplies `PORT`. That `NODE_ENV` is visible to the build
as well, which makes `npm ci` skip devDependencies, so the build command keeps them with `--include=dev` — otherwise
`npm run check` fails with `TS2688: Cannot find type definition file`.

**Auto-deploy depends on how the repository is linked, so check it instead of assuming.** The previous service — same
public repository URL, auto-deploy on — never deployed on a push: every deploy was API-triggered. The service rebuilt for
this checklist deployed by itself on a push (`trigger: new_commit`), so a public URL is
not on its own enough to make the trigger inert; what matters is whether Render knows the repository through a Git
provider. Confirm *Settings → Build & Deploy → Repository* names the repository rather than a bare URL.
[`render.yaml`](render.yaml) pins `autoDeployTrigger: commit`, and the Render API sets the same value on an existing
service: `PATCH /v1/services/<id>` with `{"autoDeployTrigger":"commit"}` (the dashboard equivalent is *Settings → Build &
Deploy → Auto-Deploy → **On Commit***). Do not select *After CI Checks Pass*: Render would wait for every check on the
commit, including the `Verify the public origin after deploy` check, while that check waits for the commit to be live, so
a merge would never deploy. With `commit`, Render deploys on the push; CI still runs on the pull request and on the merge
commit, and `.github/workflows/deploy-preflight.yml` verifies the deployed commit afterwards.

**2. Set the environment.** Required, or `/api/health` answers `503`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
`APP_ORIGIN` exactly as `https://<service>.onrender.com` (no trailing slash). Also set the three measured caps from
[Instance size](#instance-size): `VIDEO_MAX_BYTES=67108864`, `LIPSYNC_MAX_INPUT_BYTES=16777216`,
`LIPSYNC_MAX_OUTPUT_BYTES=67108864`. `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` must exist before the first
build, because `npm run build` inlines them.

**Stripe test-mode billing.** [`render.yaml`](render.yaml) pins `BILLING_PROVIDER=stripe`; `STRIPE_SECRET_KEY` (a
test-mode `sk_test_...` or restricted `rk_test_...` key) and `STRIPE_WEBHOOK_SECRET` are `sync: false` and must be set
on the service. In the Stripe Dashboard, switch to **test mode**, add a webhook endpoint at
`https://storyframe-nse9.onrender.com/api/billing/webhook` (substitute `https://<service>.onrender.com` for another
service), and subscribe it to `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `invoice.payment_failed`, `customer.subscription.updated`, and
`customer.subscription.deleted`. Copy that endpoint's `whsec_...` into `STRIPE_WEBHOOK_SECRET`; a `stripe listen`
secret is only for local forwarding. Set both credentials before the deploy that applies them — whether it follows a
push or `npm run deploy:env`: a selected provider with a missing credential is a startup error, so the service will not
bind and `/api/health` will not answer.

Save these **before the first deploy reads its environment**: Render snapshots the env when a deploy starts, so a service
created without them brings its first instance up on the code defaults — `256 MiB` caps and a `127.0.0.1` bind, which the
startup line and its loopback warning both show — and only the next deploy runs the values above.

`npm run deploy:env -- --service <srv-id>` writes those non-secret values for you: it reads the literal `value:` entries
from [`render.yaml`](render.yaml), derives `APP_ORIGIN` from the service's own URL, and PUTs each key separately. Pass
`--providers` to also sync provider credentials from project settings: only a key with a successful live check is
written. Ollama, Deepgram, JSON2Video, Leonardo, Cloudflare (with its account id), ElevenLabs, Resend, Pexels, and
Pixabay are checked against their account endpoints; a rejected, unreachable, or unvalidated key is skipped (EveryPixel
has no cheap check), so it cannot replace a working value on Render. Provider values are always hidden. Without
`--providers`, provider credentials on the service are never touched. It needs `RENDER_API_KEY` (shell or `.env`), and
Render does not deploy env changes by itself, so deploy afterwards.

Deliberately unset on this pass: `OLLAMA_API_KEY`, `DEEPGRAM_API_KEY`, `JSON2VIDEO_API_KEY`, `EVERYPIXEL_CLIENT_ID`,
`EVERYPIXEL_SECRET_ID`, `LEONARDO_API_KEY`, `CLOUDFLARE_AI_API_TOKEN`. Those features stay disabled (`…_PROVIDER_DISABLED`)
and `preflight` prints a `WARN` for each one, which is expected here, not a failure. `PEXELS_API_KEY` and `PIXABAY_API_KEY`
are free and can be set if stock search should be verified too.

**3. Point the bucket CORS rule at the origin.** A browser upload is a cross-origin `PUT` to a presigned URL, so a stale
rule leaves media rows `pending` with nothing else to explain it. From a shell with `CLOUDFLARE_API_TOKEN` (R2 edit),
`CLOUDFLARE_ACCOUNT_ID`, and the bucket name:

```bash
npm run cors:preview -- https://<service>.onrender.com
```

Exit `0` means the bucket echoes that exact origin and its own presigned-upload preflight passed. It creates no object.

**4. Probe the deployed origin.**

```bash
APP_ORIGIN=https://<service>.onrender.com \
  npm run preflight:deploy -- https://<service>.onrender.com
```

Exit `0` with every line `PASS`: the eight required values, `APP_ORIGIN` naming the probed origin, the origin serving the
built client and its referenced bundle, `/api/health` at `200` with `ok:true` and no false `ready` flags, an unknown
`/api` path returning the JSON `404`, and both `render_snapshots.variant_index` and `provider_jobs.variant_index`
readable. A missing Phase 11 migration fails the two column checks; a missing Phase 14 spend migration fails the
four view checks (three from slice 1, plus the slice 2 breakdown view). Readiness failures name the group to fix:
`auth` → `SUPABASE_URL` or the publishable key, `ledger` → the service-role key, `storage` → one of the four `R2_*`
values.

Those eight value checks read the environment of the shell running `preflight` (falling back to its `.env`), **not** the
deployed host: they catch a value you are about to paste wrong, while the host's own configuration is visible only
through `/api/health`'s `ready` flags. A host missing those values answers `503`, which fails this check.

The startup line also proves the caps in force on the host. Render's *Logs* tab shows:

```
[storyframe] Limits: video.maxBytes=67108864 (64 MiB) lipsync.maxInputBytes=16777216 (16 MiB) lipsync.maxOutputBytes=67108864 (64 MiB)
```

Those numbers matching `render.yaml` are the evidence that a 512 MB instance runs the measured caps rather than the
code defaults (256 MiB / 25 MiB / 256 MiB).

**5. Browser smoke, no provider spend.** Sign in with an account created in the app or through the admin API,
save a project and reload, upload an image and confirm the row reaches `ready` and plays back — that round trip is what
proves the CORS rule — then check the console: no `4xx/5xx` on `/api/*`, and `403 ORIGIN_NOT_ALLOWED` means `APP_ORIGIN`
does not match the address bar.

**6. Provider-free evidence against the same hosted data.** These run a local instance against the real Supabase project
and R2 bucket and each must exit `0`: `npm run verify:live-routes` (two disposable users, isolation, ledger),
`npm run verify:media-live` (real upload, playback, delete), `npm run verify:image-routes-live` (image route with a fake
provider), `npm run verify:r2-live`, and `npm run verify:stock-routes-live` when the stock keys are set. They prove the
route and storage layers, not the Render instance. Do **not** run `verify:video-live`, `verify:lipsync-live` or
`verify:image-live` on this pass: they spend provider credits or seconds.

**7. What Free cannot prove.** The instance sleeps after 15 minutes without traffic and takes roughly a minute to wake,
and while it is asleep no sweep runs — submitted renders, lip-sync jobs, pending images and media metadata stop
advancing. That is the reason the paid production target is Starter, and it is the one property this pass cannot verify. A real 64 MiB
render copy cannot be exercised for free either; its peak is covered by `npm run measure:memory`, not by this deploy.

Render does report memory for a Free instance, even though it reports no memory limit. On 2026-11-26 its metrics API
(`GET /v1/metrics/memory`, five-minute resolution, ISO `startTime`/`endTime` values) returned 20 samples across eight
instances from 09:30 to 16:55 UTC: the peak was 104.0 MiB (`109,002,750` bytes) at 11:10Z and the low 86.1 MiB. Those
are idle-runtime samples, not the 64 MiB render copy, but they are the figure the gate below asks for, and the
`measure:memory` peaks (311 MiB video, 327 MiB submit, 343 MiB output copy) stay under 400 MB too.

Upgrade that same service to Starter only when all of the following hold: step 3 exit `0`; step 4 exit `0` with every
line `PASS`; `/api/health` at `200` with `auth`, `ledger` and `storage` all true; sign-in, project save, upload → `ready`
and playback working with a clean console; every applicable step 6 script exiting `0`; no `5xx`,
`*_SWEEP_LEASE_UNAVAILABLE`, `EADDRINUSE` or `MODULE_NOT_FOUND` in the Render logs; and, if the service shows memory,
a peak under about 400 MB. The URL and environment survive the plan change, so re-run step 4 afterwards.

**This one move is Dashboard-only.** On 2026-11-26 `PATCH /v1/services/{id}` with
`{"serviceDetails":{"plan":"starter"}}` answered `400 {"message":"cannot change between free and paid plans"}`, and a
top-level `plan` was accepted with `200` but ignored. Render's docs route a Free → paid upgrade through the service's
*Compute* page in the Dashboard, which also takes a payment method if the workspace has none; Save triggers the redeploy
that applies the new plan. Add the paid provider keys only once the instance is on Starter.

**8. After the switch to Starter.** Check the *instance* plan, not the build pipeline: `GET /v1/services/<id>` must
report `serviceDetails.plan: "starter"`. *Build Pipeline* has its own Starter tier and can read Starter while the
instance is still `free`. Wait for the deploy the switch triggers to reach `live`; its startup line must show the same
three caps as `render.yaml` (`video.maxBytes=67108864`, `lipsync.maxInputBytes=16777216`,
`lipsync.maxOutputBytes=67108864`). Re-run step 4 unchanged: 33/33 `PASS`, exit `0`, then `/api/health` `200` with
`auth`, `ledger`, and `storage` true. To prove the instance stays awake, note the time of a successful health request,
leave the service idle for at least 20 minutes, and request `/api/health` again: it should answer without the ~1 minute
boot, the logs should show no new startup banner, and *Events* should show no spin-down. A pending image or render
created before the idle window should advance during it, the sweep behavior Free cannot provide.

Add provider keys cheapest first, one at a time, each on the service (env changes need a redeploy) and each followed by its
matching script locally with the same key: `PEXELS_API_KEY` + `PIXABAY_API_KEY` → `verify:stock-live`;
`CLOUDFLARE_ACCOUNT_ID` + `CF_API_TOKEN` → `verify:image-live`; `DEEPGRAM_API_KEY` → `verify:narration-live`;
`EVERYPIXEL_CLIENT_ID` + `EVERYPIXEL_SECRET_ID` → `verify:lipsync-live`; `JSON2VIDEO_API_KEY` → `verify:video-live`;
`LEONARDO_API_KEY` last and only with a real key (the one on hand is a 36-character UUID that answers `401`). Remove a key
and redeploy if its check fails, so one bad provider cannot disable the rest.

## Durable job advancement

The work itself is durable: `media_metadata`, `image_generations`, `render_snapshots`/`provider_jobs`, and
`lipsync_exports` are Postgres rows written before the provider call. The clock is not: each family advances on a timer
inside the server (`server/job-scheduler.ts`), which is fine for one long-lived process and wrong for two.

- **A second instance** would poll, copy, and settle the same paid job concurrently. Every pass now claims
  `public.job_leases` through `claim_job_lease(...)` before doing any work; a live lease refuses the claim and that
  instance skips the tick. The pass releases the lease when it ends, so the next tick — from either instance — can take
  it.
- **A restart** finds the same rows and resumes them without any crash handling of its own. A pass renews its lease
  every third of the TTL, so the TTL bounds how long a dead holder can block takeover, not how long a pass may run:
  `JOB_LEASE_TTL_MS` (default 90 s) is that bound.

Apply `20261126120000_create_job_leases.sql` before deploying this: without the table and functions, every claim
fails, each sweep logs `<FAMILY>_SWEEP_LEASE_UNAVAILABLE`, and nothing advances. It was applied to the hosted project
on 2026-11-26; a PostgREST probe then claimed a test name, was refused for a second holder, refused a stale renewal,
and answered a browser read with `42501`, and the probe row was released afterwards. A claim that cannot reach the store is
logged the same way and that tick is skipped; the next one tries again. The sweeps therefore stop advancing during a database outage, which is the safe direction: every store
they write through is that same database. `MEDIA_SWEEP_INTERVAL_MS=0` (or the video, image, or lip sync equivalent)
still means "no timer", and media requests keep triggering an opportunistic pass.

An image generation resumes in the background too. The request that starts a Leonardo job polls it for
`IMAGE_GENERATION_TIMEOUT_MS` and returns `202`; the pending sweep (same interval, same `image-sweep` lease) then polls
the stored job id of any pending row older than that window and settles it through the same path `…/refresh` uses. An
instance that dies mid-image therefore finishes the paid job on the next pass instead of waiting for
`IMAGE_PENDING_ABANDON_AFTER_MS`, and a result that cannot be stored yet keeps its row and job id for the next attempt.

An image settlement is claimed per row too. Before a poll result is stored, the instance that will store it claims
`image-settle:<generation id>` in the same `job_leases` table, so no two of a refresh, a resume sweep, and the request
that started the job can store the same paid result. The claim serializes the settle and the row decides whether one is
still needed, so a result another instance stored while a poll ran is reported back rather than duplicated, and a caller
that loses the claim on a still-pending row reports it as pending. The claim is released when the settlement ends, and
its TTL lets the next pass take over if that instance dies mid-settlement. The video, lip sync, and media sweeps claim
per row the same way (`video-row:<id>`, `lipsync-row:<id>`, `media-row:<id>`): the pass holding a row claim is the only
one that may advance or remove that row, so a pass that takes over a lapsed sweep lease leaves a row another instance
is working on, and a refused claim is retried on the next pass. A row claim is renewed every third of its TTL for as
long as its advance runs, so a slow provider poll or copy keeps the row instead of handing it to the next pass. Each
advance also runs under a row deadline (`JOB_ROW_DEADLINE_MS`, default 5 minutes): when it passes, the in-flight poll
or copy is aborted, the claim is released, and the row stays pending for the next pass to retry.

`npm run verify:claim-live` exercises the claims across two local instances against the hosted project. In the image
race one sweeps the job and the other serves `…/refresh`, and only one of them stores the result. In the lip sync race
the sweeper is held inside its finished-MP4 download while a second instance takes the lapsed pass over mid-pass; the
row claim keeps that pass off the row, so the export ends with one media row, one usage row, and one stored MP4.

## Applying the migrations

`npm run verify:sql` proves the migration files against a real PostgreSQL engine before they touch a
hosted project. It discovers every `.sql` file in `supabase/migrations` instead of a hand-maintained
list, and rejects an empty directory, a malformed filename, or a duplicate timestamp. `tests/migrations.test.ts`
also applies migrations through 35, seeds representative project, usage, credit, and billing rows, then
applies 36 through 40 and checks that the new schema and the existing data both survive. They are written for
a project whose `public` schema does not already contain these tables. Apply them in filename order:

1. `20261124090000_create_ai_usage.sql`
2. `20261124100000_add_ai_usage_idempotency.sql`
3. `20261124120000_create_projects.sql`
4. `20261124140000_create_project_children.sql`
5. `20261124150000_create_profiles.sql`
6. `20261124160000_create_media_storage.sql` (Phase 3: upload timestamps, `media_references`)
7. `20261125120000_create_planning.sql` (Phase 5: source excerpts, claim quotes, proposal route/base version, `model_health`)
8. `20261125140000_add_planning_attempt_preflight.sql` (Phase 5: `ai_usage.project_id` and one pending attempt per project)
9. `20261125160000_add_stock_media.sql` (Phase 6: `media_metadata.provenance` and the durable `stock_search_cache` table)
10. `20261125180000_enforce_stock_import_uniqueness.sql` (Phase 6: one ready copy per imported stock rendition per project)
11. `20261125200000_create_image_generations.sql` (Phase 7: persisted image-generation jobs)
12. `20261125210000_add_image_generation_cost_capture.sql` (Phase 7: provider-reported cost)
13. `20261125220000_one_pending_image_generation.sql` (Phase 7: one pending image per account)
14. `20261125230000_create_narration_tracks.sql` (Phase 8: narration/music rows, one active track per kind)
15. `20261125240000_create_narration_usage.sql` (Phase 8: Deepgram preview/generation spending ledger)
16. `20261125250000_atomic_narration_usage_reservation.sql` (Phase 8: atomic per-account reservation function)
17. `20261125260000_preserve_narration_usage_on_project_delete.sql` (Phase 8: keep the Deepgram ledger when a project is deleted)
18. `20261126090000_add_video_render_jobs.sql` (Phase 9: export-scoped render/job kinds and their unique indexes)
19. `20261126100000_create_video_usage.sql` (Phase 9: credits ledger and atomic per-account reservation)
20. `20261126110000_create_lipsync_exports.sql` (Phase 9: lip sync exports and the provider-seconds ledger)
21. `20261126120000_create_job_leases.sql` (Phase 9: one durable advancement lease per sweep name, with claim and renew functions)
22. `20261127090000_create_products_and_campaigns.sql` (Phase 11: owner-scoped products and campaigns)
23. `20261127120000_create_product_ad_concepts.sql` (Phase 11: frozen-snapshot ad-concept sets, one-way selection, manifest)
24. `20261127130000_allow_ad_concept_variants.sql` (Phase 11: variant slots on render and job rows, and their unique indexes)
25. `20261128090000_create_project_spend_views.sql` (Phase 14 slice 1: read-only project spend views and their indexes)
26. `20261128091000_preserve_image_usage_on_project_delete.sql` (preserve image spend when a project is deleted)
27. `20261128100000_add_provider_rate_card_and_spend_provenance.sql` (Phase 14 slice 2: effective-dated rate card and provider/model spend provenance)
28. `20261128110000_add_project_r2_accounting.sql` (Phase 14 slice 3: verified R2 rates, append-only operation ledger, and project storage/operation views)
29. `20261128120000_add_footage_sources.sql` (Phase 12A: immutable footage sources, measured metadata, and range proof)
30. `20261128130000_add_footage_transcripts.sql` (additive Phase 12B: nullable legacy `audio_channels`, original/correction transcript revisions, minute rate, and idempotent transcription ledger)
31. `20261128140000_add_footage_clip_proposals.sql` (Phase 12C: transcript-revision-pinned clip proposals with exact cue ranges and server-owned warnings)
32. `20261128150000_add_footage_clip_exports.sql` (Phase 12D/12E: `footage-clip` render/job kinds, source-range/framing/caption/manifest columns, and one pending export per proposal)
33. `20261128160000_add_edit_plans.sql` (Phase 13: durable validated plan rows pinned to a base project version/fingerprint; browser access revoked)
34. `20261128170000_add_account_credits.sql` (Phase 14: customer/promotional/adjustment credit ledger and a project credit summary view, separate from provider spend)
35. `20261128180000_create_billing.sql` (Phase 15: server-owned subscriptions, fake/provider checkout sessions, and unique webhook event ids)
36. `20261128190000_create_studio_records.sql` (Phases 16–D1: server-owned records for backups, teams and workspace memberships, brands, formats, languages, publishing, API keys, templates, and discovery)
37. `20261128200000_add_long_form_studio_kind.sql` (Phase 18: `long_form` chapter plans in the server-owned record table, plus project-delete cleanup)
38. `20261129210000_add_youtube_oauth_kind.sql` (Phase 20: the `youtube_oauth` record kind used by the encrypted channel token store)
39. `20261130120000_create_billing_orphaned_subscriptions.sql` (Phase 15: service-owned tombstones for provider subscriptions deliberately left without a local row)
40. `20261130130000_add_billing_livemode.sql` (Phase 15: test/live mode tags on subscriptions and checkout sessions; applied through the management API on 2026-11-30 and both columns verified)

Run the compatibility check first. It must return no rows:

```sql
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'ai_usage', 'projects', 'project_revisions', 'scenes', 'media_metadata',
    'media_references', 'sources', 'claims', 'generation_proposals',
    'provider_jobs', 'render_snapshots', 'profiles', 'model_health', 'stock_search_cache',
    'image_generations', 'narration_tracks', 'narration_usage', 'video_usage',
    'lipsync_exports', 'lipsync_usage', 'job_leases',
    'products', 'campaigns', 'product_ad_concepts', 'provider_rate_card',
    'footage_sources', 'footage_transcripts', 'footage_transcript_revisions',
    'footage_transcription_usage', 'footage_clip_proposals', 'edit_plans',
    'account_credit_ledger', 'billing_subscriptions', 'billing_checkout_sessions',
    'billing_events', 'billing_orphaned_subscriptions', 'studio_records'
  );
```

Then apply the files with the CLI, or paste each one into the Supabase SQL editor in the same
order:

```bash
supabase link --project-ref <project-ref>
supabase db push          # applies supabase/migrations in filename order
```

Afterwards, check the running server rather than assuming the schema is ready:

1. `GET /api/ai/status` must report `auth.configured: true` and `ledger.ready: true`.
2. With a real session token, read and write `GET/PUT /api/profile`, create one project, and
   list one child table. A `503` with `PROJECTS_UNAVAILABLE`, `PROFILE_UNAVAILABLE`, or
   `CHILD_STORE_UNAVAILABLE` means the hosted columns still do not match these files.
3. Run `npm run smoke:live` (five billable calls, described under Tests). It creates and deletes
   its own disposable Supabase user; no pre-existing session token is used.

**All forty-two migrations are applied to the configured project
(`myrohtkfsuppcabedwmn`):** the sixth on 2026-11-24, the seventh and eighth (Phase 5) on 2026-11-25, the ninth through
seventeenth (Phases 6–8) on 2026-11-25, and the eighteenth through twenty-first (Phase 9) through the management API,
the last on 2026-11-26. The twenty-second and twenty-third (Phase 11) followed through the same API on 2026-11-27; a
direct probe confirmed all three tables, their select-own policies, an anon request refused with `42501`, and a
service-role read of `product_ad_concepts` returning `200 []`. The twenty-fourth,
`20261127130000_allow_ad_concept_variants.sql`, is applied: `render_snapshots.variant_index` and
`provider_jobs.variant_index` are readable, and `npm run preflight:deploy` passes its column and view checks. The twenty-fifth,
`20261128090000_create_project_spend_views.sql`, is also applied; `GET /api/projects/:id/spend` can read its views. The
twenty-sixth, `20261128091000_preserve_image_usage_on_project_delete.sql`, is applied; deleting a project preserves
its image cost rows with a null project reference. The twenty-seventh,
`20261128100000_add_provider_rate_card_and_spend_provenance.sql`, is applied; the spend route can read
`project_spend_breakdown`. The twenty-eighth,
`20261128110000_add_project_r2_accounting.sql`, is also applied; the spend route can read `project_r2_storage` and
`project_r2_operations`, so R2 accounting is available. Media upload and playback keep their best-effort R2 ledger writes. The twenty-ninth,
`20261128120000_add_footage_sources.sql`, is also applied; footage ingest has its hosted source table. The thirtieth,
`20261128130000_add_footage_transcripts.sql`, is applied; transcript reads, transcription, and corrections have their
hosted tables. The thirty-first,
`20261128140000_add_footage_clip_proposals.sql`, is also applied; proposal reads and generation have their hosted table. `npm run verify:sql` proves all
forty-two files locally; the 12B prerequisite checks cover the migration boundary, additive channel column, nullable legacy state, zero/over-limit rejection, immutable revisions, replay/key-reuse behavior, and the pending-attempt guard. The 12C checks cover the revision-pinned row, exact range, warning-array, authenticated-read denial, and append-only grants. The 12D/12E checks cover the new kinds, one-pending-per-proposal rule, 90-second range cap, required manifest, and service-only grants. The Phase 13 checks cover base-version/fingerprint validation, cascade cleanup, browser denial, and the atomic apply function: one revision, applied status at the returned version, stale-project rollback, double-apply refusal, expiry, and missing-plan/browser denials. The credit checks cover the separate customer/promotional/provider-unit totals, reconciliation counts, idempotency, zero rejection, browser denial, and project-delete preservation. The Phase 15 checks cover one subscription per owner, unique provider ids and checkout idempotency keys, unique provider event ids, and browser denial for all three billing tables. The thirty-fifth migration, `20261128180000_create_billing.sql`, and the thirty-sixth through thirty-eighth (`20261128190000_create_studio_records.sql`, `20261128200000_add_long_form_studio_kind.sql`, `20261129210000_add_youtube_oauth_kind.sql`) were applied through the management API on 2026-11-30. A direct probe confirmed the three billing tables and `studio_records`, RLS enabled with no browser policies, anonymous REST reads refused with `42501`, service-role reads returning `200 []`, the expected unique indexes, and the long-form project-delete trigger. The studio checks cover owner/kind/key uniqueness, the kind allowlist (including `long_form`), global API-key and invitation digest uniqueness, and browser denial. Migrations 24–34 were applied through the management API on 2026-12-02, so the spend, footage, edit-plan, credit, and other routes described above have their hosted schema. The thirty-ninth migration, `20261130120000_create_billing_orphaned_subscriptions.sql`, was applied through the management API on 2026-11-30: a direct probe confirmed the table, its composite primary key and checks, RLS enabled, an anonymous request refused with `42501`, and a service-role read returning `200 []`. It is independent of migrations 24–34, which are applied. The fortieth migration, `20261130130000_add_billing_livemode.sql`, adds mode tags to subscriptions and checkout sessions; it was applied through the management API on 2026-11-30, and a catalog query plus service-role PostgREST reads confirmed both columns. After applying the first two Phase 9 migrations a PostgREST probe returned `200` for
`render_snapshots.kind`, `render_snapshots.media_id`, and `video_usage`.** The Phase 6 catalog was
checked directly after applying it: `media_metadata.provenance` and its object constraint exist,
`media_metadata_ready_stock_import_key` is a partial unique index on the owner, project, provider, asset id, and
rendition where `status = 'ready'`, and `stock_search_cache` exists with RLS enabled, no `authenticated` grants, and
service-role access only. After applying the eighth, a PostgREST probe selecting
`ai_usage.project_id` returned `200`, `pg_indexes` reported `ai_usage_one_pending_project_idx` as a partial unique
index on `(project_id)` where `status = 'pending'`, `GET /api/ai/status` reported `ledger.ready: true`, and
`verify:live-routes` passed **51/51** checks including the owner-scoped planning-status route. After applying the seventh,
direct REST probes for `sources.excerpt`,
`generation_proposals.route`/`base_version`, `claims.supporting_quote`, and `model_health.model_id` all returned
`200`. After
applying it, the hosted catalog was checked directly: `media_metadata` has the four added columns, `media_references`
exists with RLS enabled, one `select` policy for `authenticated`, and only `select` granted to `authenticated`. The
obsolete `public` schema in
`myrohtkfsuppcabedwmn` (16 tables from an earlier project, plus `public.handle_new_user()` attached
to `auth.users`) was exported first — six `model_registry` rows and a catalog snapshot — and then
replaced with the first five migrations (the sixth followed on 2026-11-24). The hosted schema then had
the 12 tables the first six migrations define, RLS and one select-own policy on each, and the `projects_record_revision`
trigger; the old `auth.users` trigger is gone. `GET /api/ai/status` reports `ledger.ready: true`. Live profile, project, child, and
two-user isolation routes were then exercised with disposable users; those users and their rows were
deleted afterwards. `npm run smoke:live` was run twice: the first five-call run exposed a missing
`status` column in the reservation lookup, and after the fix the second five-call run exited 0 with
5/5 families and an identical stored replay. The project is empty again. Keep the compatibility
check above for any other project.

## Environment

### Browser-visible Supabase Auth

These values are compiled into the Vite client and are public configuration. Use only the publishable (or legacy
anon) key; never the service-role key.

| Name | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL used by the browser auth client. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable key used by the browser auth client. `VITE_SUPABASE_ANON_KEY` is accepted as a fallback. |

#### Redirect allowlist for non-localhost origins

Recovery and confirmation links only return to an origin that Supabase lists under **Authentication → URL
Configuration → Redirect URLs**. Any other `redirect_to` is silently rewritten to the project's Site URL (currently
`http://localhost:3000`), so a hosted preview needs its origin allowlisted. The app asks for
`${window.location.origin}/app`, because the root is now the public landing page. The `style.dev` preview
hostname changes whenever the VM is restored (`pv-<chat>-<random>.style.dev`), so allowlist a pattern rather
than one exact host:

```
https://pv-*.style.dev/**
```

Add the production origin and its `/app` callback to the same allowlist, for example
`https://storyframe.example/app`.

Vite also has to accept the hostname: start the dev server with
`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<preview host>`, otherwise loopback requests with that `Host` header get a 403.

Checking an origin costs nothing and sends no mail. `generate_link` returns the `redirect_to` the emailed link will
actually use:

```bash
curl -s -X POST "$SUPABASE_URL/auth/v1/admin/generate_link" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"type":"recovery","email":"someone@example.com","redirect_to":"https://your-preview-origin"}'
```

It comes back unchanged when the origin is allowed and as the Site URL when it is not. Changing the allowlist itself
needs the Supabase dashboard; the service-role key cannot edit URL configuration.

### Server-only

| Name | Purpose |
| --- | --- |
| `OLLAMA_API_KEY` | Ollama Cloud bearer key. Read only in the Node process. |
| `LONG_FORM_PROVIDER` | `real` (default) uses the configured `script` planning route plus Deepgram narration and JSON2Video render; `fake` keeps deterministic chapter content and performs no provider call, for tests and offline development. |
| `LONG_FORM_MIN_SECONDS` | Long-form duration floor in seconds (default 180, allowed 120–300). The 300-second cap is fixed and is not configurable. Lower the floor only to match a provider plan's per-movie allowance; a 120-second JSON2Video plan needs `LONG_FORM_MIN_SECONDS=120`. The free plan renders at most 60 seconds per movie, so no long-form plan can render until the plan is upgraded. |
| `OLLAMA_BASE_URL` | Must be `https://ollama.com`; other values are refused. |
| `SUPABASE_URL` | Supabase project URL used for Auth and the ledger. |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable key sent as `apikey` to Auth. `SUPABASE_ANON_KEY` is accepted as a fallback. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key for ledger reads/writes. Never expose it to the browser. |
| `AUTH_TIMEOUT_MS` | Supabase Auth/ledger timeout (default 5000). |
| `OLLAMA_MODEL_*` | Optional exact-request-id overrides for the six families. |
| `AI_ROUTE_ANGLES`, `AI_ROUTE_SCRIPT`, `AI_ROUTE_STORYBOARD`, `AI_ROUTE_AD_CONCEPT`, `AI_ROUTE_TRANSCRIPT_ANALYSIS` | Planning route override, naming a family key from the allowlist (`gemma`, `deepseek`, `glm`, `gpt-oss`, `minimax`). The default for every route is `gemma`; a value that is unknown, disabled, or lacks the capability disables that route instead of falling back. |
| `AI_TIMEOUT_MS`, `AI_MAX_PROMPT_CHARS`, `AI_MAX_BODY_BYTES`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_REQUESTS_PER_MINUTE` | Optional bounds. `AI_MAX_BODY_BYTES` caps the JSON request body for `/api/ai/test` (default 4096; range 256–65536). |
| `AI_ABANDON_AFTER_MS` | Age at which a pending reservation may be settled as abandoned instead of retried (default 90000, floored at the provider timeout plus three auth timeouts). Planning uses a wider floor of two provider timeouts plus three auth timeouts, covering its initial call and one repair. |
| `APP_ORIGIN` | Optional additional origin restriction for API calls. Required by `BILLING_PROVIDER=stripe` for checkout return URLs. |
| `BILLING_PROVIDER` | Explicit billing adapter: `fake` or `stripe`; unset disables billing, and an unknown value fails startup. |
| `BILLING_WEBHOOK_SECRET` | Local fake-provider webhook signing secret. Required only for `BILLING_PROVIDER=fake`. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Server-only Stripe Checkout and webhook credentials. Required only for `BILLING_PROVIDER=stripe`; never sent to the browser. |
| `HOST`, `PORT` | Server bind address and port. `HOST` defaults to `127.0.0.1`; `PORT` falls back to `8787` when unset. |
| `R2_ENDPOINT` | R2 S3 endpoint (`https://<account-id>.r2.cloudflarestorage.com`). `CLOUDFLARE_S3_ENDPOINT_URL` is accepted as a fallback. |
| `R2_BUCKET_NAME` | Private media bucket. `CLOUDFLARE_R2_BUCKET_NAME` is accepted as a fallback. |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 S3 credentials. Read only in the Node process; never sent to the browser. `CLOUDFLARE_ACCESS_ID` / `CLOUDFLARE_SECRET_ACCESS_KEY` are accepted as fallbacks. |
| `CLOUDFLARE_API_TOKEN` | Optional R2 edit token used only by `npm run cors:preview`; never read by the running server. |
| `MEDIA_IMAGE_MAX_BYTES`, `MEDIA_AUDIO_MAX_BYTES`, `MEDIA_VIDEO_MAX_BYTES` | Per-file bounds (defaults 10 MiB, 25 MiB, 200 MiB). |
| `MEDIA_OWNER_STORAGE_BYTES` | Total pending + ready bytes per account (default 2 GiB). |
| `MEDIA_UPLOAD_URL_SECONDS`, `MEDIA_DOWNLOAD_URL_SECONDS`, `MEDIA_UPLOAD_TTL_MS` | Presigned URL and upload-window lifetimes. |
| `MEDIA_DELETED_RETENTION_MS`, `MEDIA_UNREFERENCED_RETENTION_MS` | Retention windows for deleted rows and unreferenced ready assets. |
| `MEDIA_SWEEP_INTERVAL_MS` | Background sweep cadence and the minimum gap between opportunistic request-triggered passes (default 60000). `0` turns the background timer off. |
| `PEXELS_API_KEY`, `PIXABAY_API_KEY` | Stock provider keys. Read only in the Node process; a Pixabay key is sent as a query parameter and is redacted from logs and errors. |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Phase 16B invitation email. Both are required; otherwise the invitation route returns a token with `not_configured` and the Team tab shows it for manual delivery. |
| `WEBHOOK_SWEEP_INTERVAL_MS`, `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_RETRY_MAX_MS` | Phase 21 durable delivery. The sweep interval is 30 seconds by default (0 disables the timer); attempts default to 5 with exponential backoff from 30 seconds up to one hour. |
| `STOCK_PROVIDER_TIMEOUT_MS`, `STOCK_PAGE_SIZE`, `STOCK_MAX_PAGE`, `STOCK_QUERY_MAX_CHARS` | Provider timeout and search bounds (defaults 8000 ms, 20 results per provider, page 50, 80 characters). |
| `STOCK_PEXELS_CACHE_SECONDS`, `STOCK_PIXABAY_CACHE_SECONDS` | Durable page-cache windows (defaults 3600 and 86400). Pixabay is never below 86400, the provider's caching requirement. |
| `STOCK_CACHE_PAYLOAD_BYTES`, `STOCK_CACHE_LEASE_MS`, `STOCK_CACHE_WAIT_MS` | Maximum cached page size, claim-lease length, and how long a concurrent request waits for the claim holder. |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_API_TOKEN` | Cloudflare Workers AI credentials for image generation. `CF_API_TOKEN` is accepted as the same AI token. Read only in the Node process. |
| `LEONARDO_API_KEY` | Leonardo API key. Read only in the Node process and never stored in a generation row. |
| `IMAGE_POLL_INTERVAL_MS`, `IMAGE_GENERATION_TIMEOUT_MS`, `IMAGE_DOWNLOAD_TIMEOUT_MS` | Leonardo poll cadence, the poll deadline before a `202` is returned, and the provider image download timeout (defaults 1500, 60000, and 30000 ms). |
| `IMAGE_DAILY_IMAGES_PER_USER`, `IMAGE_DAILY_USD_PER_USER` | Per-account spending guard over a rolling 24 hours: recorded attempts and their estimated USD (defaults 20 images and $1.00). Either value set to `0` disables that dimension. Leonardo attempts count toward images but not USD because its rate is unpublished. |
| `IMAGE_PENDING_ABANDON_AFTER_MS`, `IMAGE_PENDING_SWEEP_INTERVAL_MS` | A pending generation older than the abandon window (default 15 minutes, minimum 1 minute) is settled as `IMAGE_GENERATION_ABANDONED` instead of blocking new images. The background sweep runs on the interval (default 60 seconds; `0` disables it, while generation requests still settle stale rows opportunistically); each pass also resumes a pending job older than `IMAGE_GENERATION_TIMEOUT_MS`, the request's own poll window. |
| `STOCK_IMPORT_TIMEOUT_MS`, `STOCK_IMPORT_REDIRECTS` | Import download timeout and redirect bound (defaults 30000 ms, 3 hops). |
| `DEEPGRAM_API_KEY` | Deepgram Aura-2 text-to-speech and Nova-3 pre-recorded transcription key. Read only in the Node process, sent as `Authorization: Token`, and never stored in a narration/transcript row or returned to the browser. |
| `NARRATION_TIMEOUT_MS`, `NARRATION_MAX_AUDIO_BYTES` | Deepgram request timeout and generated-audio size bound (defaults 60000 ms and 25 MiB). Deepgram accepts at most 2,000 characters per Aura-2 request. |
| `NARRATION_DAILY_CHARS_PER_USER`, `NARRATION_DAILY_USD_PER_USER` | Per-account Deepgram spending guard over a rolling 24 hours. Every preview and generation attempt, including a failed provider call, is recorded before it is billed; the next request is refused with `429 NARRATION_SPEND_LIMIT` when it would exceed either limit (defaults 100,000 characters and $3.00). `0` disables that dimension. |
| `FOOTAGE_TRANSCRIPTION_TIMEOUT_MS`, `FOOTAGE_TRANSCRIPTION_DAILY_MINUTES`, `FOOTAGE_TRANSCRIPTION_DAILY_USD` | Separate Nova-3 STT call timeout (default 300000 ms), and rolling 24-hour per-account guard (defaults 60 processed minutes and $1.00). The private source URL is signed for this timeout plus 60 seconds (360 seconds at the default). Both limits count every reserved attempt, including failed or unknown outcomes; `0` disables that dimension. |
| `JSON2VIDEO_API_KEY` | JSON2Video key, sent only as `x-api-key` from the Node process. Without it every export is refused `503 VIDEO_PROVIDER_DISABLED` before a row or a reservation is written. |
| `VIDEO_RESOLUTION` | Documented provider preset (default `full-hd`, 1920×1080 at 25 fps). `custom` is refused because the project document carries no canvas size. |
| `VIDEO_TIMEOUT_MS`, `VIDEO_SWEEP_INTERVAL_MS` | Submit/poll timeout (default 30000; 5000–120000) and the sweep cadence, which is the only clock that advances a render (default 60000; 0–600000). `0` disables the timer and leaves an export to the next deploy. |
| `VIDEO_RENDER_TIMEOUT_MS`, `VIDEO_ABANDON_AFTER_MS` | Provider render deadline (default 20 minutes, never below the provider's own 15-minute timeout) and the age at which a live row is settled `VIDEO_RENDER_ABANDONED` instead of blocking its project (default 45 minutes). |
| `VIDEO_INPUT_URL_SECONDS` | Presigned input TTL, long enough to outlive queueing plus the render window (default 7200; 1200–604800). |
| `VIDEO_DOWNLOAD_TIMEOUT_MS`, `VIDEO_MAX_BYTES`, `VIDEO_MAX_SECONDS` | Output download timeout (default 60000), the streamed byte cap (default 256 MiB; 1 MiB–1 GiB), and the timeline bound before a document is refused (default 60 s, the free plan's per-movie cap; raise it only with a plan that allows longer movies). |
| `VIDEO_TIMING_TOLERANCE_SECONDS` | Rounding margin allowed when measured narration is compared with the scene timeline before `409 VIDEO_NARRATION_OVERFLOW` (default 0.5; 0–5). |
| `VIDEO_DAILY_CREDITS_PER_USER` | Rolling 24-hour per-account credit guard (default 600 credits = ten rendered minutes). `0` disables that dimension. |
| `EVERYPIXEL_CLIENT_ID`, `EVERYPIXEL_SECRET_ID` | Everypixel lip sync credentials. `EVERYPIXEL_CLIENT_SECRET` is accepted as the secret alias; without the pair the feature refuses with `503 LIPSYNC_PROVIDER_DISABLED`. |
| `LIPSYNC_TIMEOUT_MS`, `LIPSYNC_POLL_INTERVAL_MS`, `LIPSYNC_SWEEP_INTERVAL_MS` | Submit/poll timeout (default 60000; 5000–180000), the minimum gap between pending-row status reads (default 5000; 0–120000), and the sweep cadence, the only clock that polls the provider (default 10000; 0 disables the timer). |
| `LIPSYNC_ABANDON_AFTER_MS`, `LIPSYNC_DOWNLOAD_TIMEOUT_MS`, `LIPSYNC_REDIRECTS` | Age at which a live row is settled `LIPSYNC_ABANDONED` (default 3600000; 60000–86400000), the output download timeout (default 60000; 5000–300000), and the redirect-hop bound (default 3; 0–5). |
| `LIPSYNC_MAX_INPUT_BYTES`, `LIPSYNC_MAX_OUTPUT_BYTES` | Per-input base64 size bound (default 25 MiB; 1 KiB–100 MiB) and the finished-video download cap (default 256 MiB; 1 MiB–1 GiB). |
| `LIPSYNC_OUTPUT_HOSTS` | Comma-separated extra output hosts beyond `everypixel.com` and its subdomains; empty by default. Every redirect hop is re-checked against this allowlist. |
| `LIPSYNC_DAILY_SECONDS_PER_USER`, `LIPSYNC_DAILY_USD_PER_USER` | Rolling 24-hour per-account guard counted in provider seconds and USD (defaults 600 seconds and $5.00); either `0` disables that dimension. The provider's 20-second source cap is fixed in `shared/lipsync-contract.ts`, not read from the environment. |
| `JOB_LEASE_TTL_MS` | How long a sweep's stored lease survives without a renewal (default 90000; 30000–3600000). A running pass renews it every third of this value, so it bounds takeover after a crash, not pass length. Without Supabase service-role configuration there is no lease and each sweep runs only in its own process. |
| `JOB_ROW_DEADLINE_MS` | How long one row's advance may run before it is aborted and its claim released (default 300000; 10000–3600000). The aborted row stays pending and the next pass retries it, so a wedged provider poll or copy cannot hold the row until the process dies. |

`.env` is git-ignored; `.env.example` contains placeholders only. Only public Supabase auth configuration uses a
`VITE_` name; no secret is prefixed with `VITE_`, returned by the API, logged, or placed in a URL. The Supabase client
persists session tokens in browser `localStorage` and sends them only to the Node server in the `Authorization` header.

## Authentication

The browser creates a Supabase client with `persistSession` and `autoRefreshToken` enabled. The sign-in screen posts an
email and password to Supabase Auth; an existing session is restored on load. The server still verifies the resulting
access token on every AI and data route. Before a request, the app reads the current session with `getSession()` and
sends the token it returns; the Supabase client refreshes inside its own 90-second pre-expiry margin and single-flights
concurrent refreshes, so the app never starts a second refresh of its own. `onAuthStateChange` updates the screen on
sign-in, token refresh, and sign-out. Sign-out uses `scope: "local"`: it clears this browser's stored session and leaves
the account's other sessions active. Sign-out is paused while a billable request is in flight so its reply is not lost.

The sign-in screen links to account creation and password reset. Sign-up posts to Supabase Auth with
`emailRedirectTo` set to `${window.location.origin}/app`; when the project requires confirmation, the screen says a link was sent
instead of signing the person in, and an address that already has an account is reported so they can sign in or reset
rather than wait for a mail that will not arrive. "Forgot your password?" calls `resetPasswordForEmail` and always
shows the same neutral message. Opening a recovery link emits `PASSWORD_RECOVERY`, which keeps the workspace hidden
behind the new-password screen until the password is saved or recovery is cancelled; cancelling drops the recovery
session. Opening a confirmation or recovery link that still points at the old root URL also boots the workspace. Account
settings are limited to the Account panel's data export and guarded account deletion; there is no MFA, OAuth,
email-change, or profile-editing UI yet, and the connection-test screen remains a development harness.

## API

### `GET /api/ai/status`

Safe configuration data: provider key presence, Supabase auth presence, ledger configuration and **readiness**, fixed
upstream, catalog check date, bounds, and the allowlisted models. Readiness probes the columns added by all three
`ai_usage` migrations, including `project_id`, so a configured but unmigrated project reports `ledger.ready: false`.
`tests/status.test.ts` simulates the schema before the planning-preflight migration and asserts that readiness is
false. No keys or session tokens are returned.

### `POST /api/ai/test`

Headers:

- `Authorization: Bearer <Supabase access token>`
- `Content-Type: application/json`
- `Idempotency-Key: <8-128 chars: A-Z a-z 0-9 . _ : ->`

```json
{
  "model": "gemma",
  "prompt": "Write one short welcome sentence for StoryFrame."
}
```

The server verifies the session, validates the key, and inserts a `pending` reservation before contacting Ollama. The
unique `(user_id, idempotency_key)` index means only one request can own an attempt, including across processes. The
server then calls `https://ollama.com/api/chat` with `stream: false`, `think: false` and `options.num_predict`, stores
the exact success or sanitized error response, and returns only the final `message.content` plus the returned model,
measured latency, and the usage counts Ollama supplied.

Reusing the same key with the same model and prompt returns the stored response without calling Ollama. Reusing it for a
different request returns `409 IDEMPOTENCY_KEY_REUSED`. If the original is still pending, the server returns
`409 IDEMPOTENCY_IN_PROGRESS`. A completed reservation with no stored response (for example a partially written row)
returns `503 IDEMPOTENCY_REPLAY_UNAVAILABLE` instead of re-billing the provider. A key is scoped to the verified user,
so two accounts may use the same key and each attempt is billed once. Use a new key only for a genuinely new attempt.

If the original is still `pending` but older than `AI_ABANDON_AFTER_MS` (default 90 s, never below the provider timeout
plus three auth timeouts), the server assumes that attempt died. It settles the row as a terminal `error` with
`REQUEST_ABANDONED` (HTTP 409, no token counts, zero latency) and returns that response **without contacting Ollama**,
because the original attempt may already have been billed. That key then replays `REQUEST_ABANDONED` for good: only a
new key starts a new paid attempt. The settlement is conditional on the row still being `pending`, still owned by the
caller, and still older than the threshold, so a concurrent completion wins the race and is replayed instead. The
completion write is likewise filtered by the verified caller's user id, so a mismatched reservation id cannot settle
another account's row.

A completion write that fails after Ollama answered is retried once. If it still cannot be recorded, the reply is
returned anyway (HTTP 200) with `X-Storyframe-Usage: unrecorded`, because the provider was already paid for it, and no
second provider call is made. The same header is sent when the conditional completion matches no `pending` row: the
reservation was settled elsewhere, usually as `REQUEST_ABANDONED` by a concurrent retry. A response lost after a
committed write also produces this warning, so it means "not confirmed" rather than proof the row is absent. In the
write-failure case the key stays `pending`, so a later retry can only settle it as `REQUEST_ABANDONED`: the reply was
delivered but the ledger never learned it. The development screen shows that header as a warning beside the reply
instead of an ordinary success.

The development screen keeps one key per attempt while the outcome is unknown (a network failure or an in-progress
request) and starts a fresh key after a recorded outcome — success, a provider error, or `REQUEST_ABANDONED` — so a
recorded failure can be retried without replaying the cached error.

### `GET /api/ai/usage`

Returns the caller’s 20 most recent ledger rows:

```json
{
  "ok": true,
  "usage": [
    {
      "id": "…",
      "modelId": "gemma",
      "configuredModel": "gemma4:31b",
      "returnedModel": "gemma4:31b",
      "promptEvalCount": 22,
      "evalCount": 13,
      "latencyMs": 777,
      "status": "success",
      "errorCode": null,
      "upstreamStatus": null,
      "createdAt": "2026-11-24T…"
    }
  ]
}
```

### `GET /api/profile` and `PUT /api/profile`

Both routes use the verified session only; the owner id never comes from the request body.

- `GET` returns the caller's own workspace record, or `404 PROFILE_NOT_FOUND` when the account has none yet. It does not
  invent a default row.
- `PUT` upserts it (`200`) from
  `{ "displayName": "Ada", "workspaceName": "Ada's studio", "settings": { "theme": "dark" } }`. `displayName` is
  optional and may be null; `workspaceName` is required; `settings` defaults to `{}` and is bounded to 4 KB. Unknown
  fields, including `owner_id`, are rejected with `400 UNEXPECTED_FIELD`.

A workspace is one row per account: `owner_id` is the primary key of `profiles`, so a second account's write cannot land
on the first account's row.

### `GET /api/account/export` and `POST /api/account/delete`

Both routes require a verified session and use the service role only after the session id is verified.

- `GET /api/account/export` returns a `storyframe-account-<date>.json` attachment containing the caller's profile,
  projects, revisions, child records, media metadata, usage, studio records, and billing records. Media bytes,
  provider credentials, YouTube OAuth tokens, API-key material, invitation tokens, and legacy backup rows are
  excluded from the file and deleted with the account. The export is bounded to 32 MiB.
- `POST /api/account/delete` requires `{ "confirmation": "DELETE MY ACCOUNT" }`. It removes cross-account workspace
  memberships, revokes the YouTube connection, expires open hosted checkouts, cancels any active subscription, lists
  and deletes the account's private R2 objects, then deletes the Supabase auth user (cascading every owner-scoped row).
  A storage or provider failure, including a missing R2 configuration, aborts before the auth user is deleted so the
  request can be retried and no private bytes are orphaned; R2 deletes are idempotent. Late provider webhooks for a
  deleted checkout or subscription are acknowledged when the account itself is gone. A subscription deliberately
  orphaned by a canceled duplicate checkout is also recorded and acknowledged; any other out-of-order subscription
  event for a live account still returns 404 so the provider retries it.

`GET /` is a public landing page; the signed-in workspace is `GET /app`. `GET /privacy` and `GET /terms` are public,
server-rendered pages sourced from the Markdown in [`docs/youtube-oauth`](docs/youtube-oauth); they are not behind the
login. The legal drafts still contain bracketed entity, contact, and retention placeholders, so the pages show a draft
notice until those are replaced.

## Projects

`projects` and `project_revisions` are the first slice of Phase 2 application persistence, extended by Phase 4. Each
project belongs to the verified Supabase user, carries one of three kinds (`story`, `product-ad`, `repurpose`), and
stores a **versioned** `document`. Two numbers matter and they are not the same: `schema_version` is the shape of the
document, while `version` is the optimistic concurrency token for the row.

Document **schema 2** carries the brief (`format` short/long, `topic`, `audience`, `goal`, factual/fiction, target
duration, tone, preset, voice preference, planning budget) and scenes with a stable id, order, narration, visual
direction, asset ids, on-screen text, duration, approval, approval fingerprint, per-component locks, and optional
fiction continuity notes. Stored schema 1 rows are upgraded
on read and written back as schema 2 on the next save; the migration adds empty visual/on-screen fields, zero
durations, unlocked components, and a default brief rather than guessing content.

The brief's `format` marker is durable and is written by every project create, save, revision restore, backup
import, and template copy. A short-form brief is clamped to 60 seconds, the plan's per-movie cap, and a long-form
brief to at least 120 seconds (the absolute long-form minimum; a deployment may configure a higher plan minimum).
Older documents without a marker are read as short-form and gain the marker on their next save. The clamps mean a
project written on a wider plan stays readable; the render gate is separate and still accepts a timeline of at
least 1 second.

Every accepted write appends an immutable revision in the same transaction: the `projects_record_revision` trigger
copies the new row into `project_revisions`, numbered by `projects.version`. History cannot drift from the row, and a
rejected request cannot append a revision.

| Route | Purpose |
| --- | --- |
| `POST /api/projects` | Create from `{ projectType, title, document }`. Returns `201` with `version: 1`; a new project cannot list scene asset ids (`422 MEDIA_ASSET_INVALID`). |
| `GET /api/projects` | The caller's 50 most recently updated projects, without documents. |
| `GET /api/projects/:id` | One owned project, including its document. |
| `PUT /api/projects/:id` | Replace `{ title, document }`, sending the `version` last read. Scene asset ids must be UUID-shaped ready media in the same project (`422 MEDIA_ASSET_INVALID` otherwise). |
| `DELETE /api/projects/:id` | Delete an owned project; its revisions cascade. Refused with `409 PROJECT_MEDIA_IN_USE` while a catalog product still references one of its images. |
| `GET /api/projects/:id/revisions` | The owner's 20 newest revision summaries (no document payloads). |
| `GET /api/projects/:id/spend` | Owner-scoped, read-only spend totals from the existing ledgers: committed, reserved, and actual USD, unpriced quantities by unit, and a `byProvider` breakdown with provider, model, unit, matched rate-card version/status, card USD rate, and per-rate totals. Also returns `r2`: project-attributable Standard storage bytes/GB-months and Class A/B operation counts, nominal USD, estimate provenance, and the separately scoped account free allowance. Operation USD is resolved from the exact rate-card version recorded on each row. No budget and no provider call. |
| `POST /api/projects/:id/export` | Export the `{ title, document }` the editor is showing. Returns the document, one unique stock credit per referenced asset (creator, provider, source page, license, scene ids), and a render payload with per-scene credited assets. Attribution is read from stored media rows, never the request. |

Ownership is enforced explicitly on every query: the server filters on the id verified from the session, never on a
client-supplied owner. Another account's project id reports `404 PROJECT_NOT_FOUND` for read, update, and delete, so it
does not disclose that the project exists, and the row is left untouched. A save that loses the version race returns
`409 PROJECT_VERSION_CONFLICT` and writes nothing. Request bodies are bounded (128 KB, 200-character title,
2000-character summary, 50 scenes, 20 000 characters per scene), and only known fields are accepted at every level.

Row-level security is enabled on both tables. Authenticated users may only `select` their own rows; projects and
revisions are written exclusively by the server with the service role, so document validation and the owner check
cannot be bypassed by calling PostgREST with a browser token.

### Project child tables

The remaining Phase 2 tables follow the same ownership pattern and are created by
`20261124140000_create_project_children.sql`:

| Table | Holds |
| --- | --- |
| `scenes` | The addressable form of each scene (`scene_key`, `position`), linked to a project. |
| `media_metadata` | Uploaded or generated media: kind, private object key, content type, size, status. Ownership lives in `owner_id`, never in the object key. |
| `sources` | Where material came from: kind, title, URL, retrieval time. |
| `claims` | Statements checked against a source, with an `unverified`/`supported`/`contradicted` status. |
| `generation_proposals` | A proposed generation (route, base project version, model, prompt, validated proposal JSON) and whether it was accepted. |
| `provider_jobs` | Asynchronous provider work such as JSON2Video: provider, status, external id, request/result. |
| `render_snapshots` | Outputs pinned to a project revision that must exist, enforced by a composite foreign key. |

Every table carries `owner_id`, cascades from both `projects` and `auth.users`, has RLS enabled with a
`select ... using (auth.uid() = owner_id)` policy, and grants writes only to `service_role`. One `DO` block creates all
of those policies, so no table can drift from the pattern. Six of them are reachable through owner-scoped routes:

| Route | Purpose |
| --- | --- |
| `GET`/`PUT /api/projects/:id/scenes` | Read or replace the addressable scene list (`key`, `heading`, `body`), ordered by array position. |
| `GET`/`POST /api/projects/:id/sources` | List sources, or add one. |
| `DELETE /api/projects/:id/sources/:sourceId` | Remove one owned source and every claim that cites it, so no evidence-free claim survives. |
| `GET`/`POST /api/projects/:id/claims` | List claims, or add one, optionally linked to a source of the same project. |
| `PATCH /api/projects/:id/claims/:claimId` | Set `unverified`, `supported`, or `contradicted`. |
| `GET`/`POST /api/projects/:id/proposals` | List generation proposals, or record a frozen proposal. |
| `PATCH /api/projects/:id/proposals/:proposalId` | Accept or reject a hand-recorded proposal. |
| `DELETE /api/projects/:id/proposals/:proposalId` | Delete a pending or rejected proposal (`200`); an accepted proposal is immutable (`409 PROPOSAL_ACCEPTED`). |
| `GET /api/projects/:id/planning/status` | Owner-scoped preflight: the project's live pending attempt key and start time, plus `abandonAfterMs` for sizing the browser lease. |
| `POST /api/projects/:id/planning` | Ask one configured model for a validated planning proposal (`201`); requires `Idempotency-Key`, one ledger row per attempt, and a retry with the same key replays the stored response; a different key while this project has a live attempt is `409 PLANNING_ATTEMPT_IN_FLIGHT`; stored against the given base version and never applied. |
| `POST /api/projects/:id/proposals/:proposalId/accept` | Apply a pending planning proposal, respecting locks, and save one new project version (`200`); stale proposals are `409`. |
| `GET`/`POST /api/projects/:id/jobs` | List provider jobs, or queue one. |
| `PATCH /api/projects/:id/jobs/:jobId` | Move a job's status and record its result. |
| `GET`/`POST /api/projects/:id/renders` | List render snapshots, or create one pinned to an existing revision. |
| `GET`/`POST /api/projects/:id/exports/video` | List exports with the rolling credit window, or start one at the project's saved `projectRevision` (`202`, or `200` when the same `Idempotency-Key` is replayed). |
| `GET`/`DELETE /api/projects/:id/exports/video/:exportId` | Read one export with its stored media record, or delete the row, its object, and the provider copy. |
| `GET /api/projects/:id/exports/video/:exportId/url` | Short-lived private playback URL for the stored MP4; `409 VIDEO_RENDER_NOT_READY` until the copy is ours. |

Every child route first resolves the project with the verified owner id, so another account's project id is
`404 PROJECT_NOT_FOUND` and no child row is read at all. Child writes filter on `owner_id` and `project_id` as well, so
a guessed child id cannot reach a row, and such a write is `404 CHILD_RECORD_NOT_FOUND`. A render for a revision the
project does not have is refused with `409 PROJECT_REVISION_NOT_FOUND`; the composite foreign key enforces the same
rule in the database. Replacing scenes upserts first and prunes afterwards, so a failed save cannot lose the current
list, and a key that already exists keeps its row id and `created_at`.

`media_metadata` and the Phase 3 `media_references` table are exposed through the private media routes below. They use
the same policies and grants as the other child tables.

`profiles` (`20261124150000_create_profiles.sql`) is the per-user workspace record: `owner_id` is its primary key, so
each account has exactly one, and deleting the account cascades it. It uses the same policy and grant shape.

## Private media (Phase 3)

Files live in a **private** R2 bucket. The Node server holds the S3 credentials and signs every request; the browser
receives a short-lived URL for one object and never sees a credential. Ownership always comes from the verified
Supabase session and lives in `media_metadata.owner_id`. The object key (`media/<owner-id>/<media-id>`) is only an
address: every route first resolves the project with the verified owner id, so a guessed key or id reaches nothing.

A presigned URL is a capability with an expiry, not a media id. Clients store the media id and request a fresh URL when
they need it. Phase 9 will use the same rule for JSON2Video inputs: an input URL is requested with a TTL that covers
queueing, retries, and rendering, and is refreshed for a retry rather than persisted as durable media metadata.

### Routes

| Route | Purpose |
| --- | --- |
| `GET /api/projects/:id/footage` | List measured footage sources, newest first. |
| `POST /api/projects/:id/footage` | Reserve a video upload from `{ contentType, byteSize }`. Returns a `footageId`, a presigned `PUT` ticket, and the duration/size caps. |
| `POST /api/projects/:id/footage/:footageId/complete` | Measure, fingerprint, range-check, and finalize an immutable source from `{ filename }`. Idempotent; identical bytes reuse the existing source. |
| `GET /api/projects/:id/footage/:footageId/transcript` | Read the current transcript revision, or `404 TRANSCRIPT_NOT_FOUND`. |
| `POST /api/projects/:id/footage/:footageId/transcribe` | Reserve the billable attempt and transcribe the source once. Requires `Idempotency-Key`; a completed source is returned instead of calling Deepgram again, and a different key while the same source is pending returns `409 TRANSCRIPTION_ATTEMPT_EXISTS`. |
| `POST /api/projects/:id/footage/:footageId/corrections` | Append a full correction snapshot from `{ baseRevision, cues: [{ id, text, speaker }] }`. Requires `Idempotency-Key`; a stale base returns `409 TRANSCRIPT_REVISION_CONFLICT`, and a reused key with a different body returns `409 IDEMPOTENCY_KEY_REUSED`. |
| `GET /api/projects/:id/footage/:footageId/clip-proposals` | List reviewable clip proposals pinned to transcript revisions. Exact cue times, quotes, and deterministic context warnings are returned. |
| `POST /api/projects/:id/footage/:footageId/clip-proposals` | Generate 1–6 proposals from `{ baseRevision, instruction? }` with Ollama. Requires `Idempotency-Key`; only cue ids are accepted from the model, and the server derives exact ranges/quotes. |
| `GET /api/projects/:id/footage/:footageId/clip-exports` | List durable clip exports and their status. |
| `POST /api/projects/:id/footage/:footageId/clip-exports` | Export one reviewed proposal from `{ proposalId, baseTranscriptRevision, startCueId?, endCueId?, framing?, captions? }`. Requires `Idempotency-Key`. |
| `POST /api/projects/:id/footage/:footageId/clip-exports/batch` | Export 1–3 proposal ids sequentially. Requires `Idempotency-Key`; each result is returned independently. |
| `GET`/`DELETE /api/projects/:id/footage/:footageId/clip-exports/:exportId` | Read one export or delete a settled export and its private output. |
| `GET …/clip-exports/:exportId/playback` | Fresh presigned playback URL for a ready clip. |
| `GET …/clip-exports/:exportId/captions.srt` / `manifest.json` | Download the exact clip-relative SRT and source manifest. |
| `POST /api/projects/:id/edit-plans` | Validate an allowlisted command list against the saved version and return a plan without mutating the project. |
| `GET`/`DELETE /api/projects/:id/edit-plans/:planId` | Read or discard a proposed plan. |
| `POST /api/projects/:id/edit-plans/:planId/apply` | Recompute the plan, reject stale/locked plans, and save exactly one project revision. |
| `GET /api/projects/:id/credits` | Read settled/pending customer credits, promotional USD, provider-credit units, adjustments, and reconciliation counts. |
| `GET /api/projects/:id/media` | List the project's media with status and reference count. |
| `POST /api/projects/:id/media` | Reserve an upload from `{ kind, contentType, byteSize, sceneKey? }`. Returns the media row and a presigned `PUT` ticket. |
| `POST /api/projects/:id/media/:mediaId/complete` | Verify the stored object and mark the media `ready`. |
| `GET /api/projects/:id/media/:mediaId/url` | Presigned playback URL for ready media. |
| `GET /api/projects/:id/media/:mediaId` | One media row plus its references. |
| `DELETE /api/projects/:id/media/:mediaId` | Delete an asset with no references and no saved scene asset id (`409 MEDIA_IN_USE` / `409 MEDIA_ASSET_IN_DOCUMENT` otherwise). |
| `GET`/`POST /api/projects/:id/media/:mediaId/references` | List or attach a reference (`scene`, `render`, `document`, `other`). Attaching is idempotent. |
| `DELETE /api/projects/:id/media/:mediaId/references/:referenceId` | Release one reference. |

### Upload and validation

The upload is direct: `POST` reserves a `pending` row and returns a presigned `PUT` (15 minutes by default). The client
uploads bytes straight to R2, then calls `complete`. Completion does not trust the declared type or size:

- `HEAD` gives the real byte size; an object larger than the declared size or the kind's bound is discarded.
- A signed `Range` read of the first 512 bytes identifies the actual format (JPEG, PNG, GIF, WebP, MP3, WAV, OGG,
  AAC, M4A, MP4, WebM, QuickTime). A file that is not of the declared kind is discarded with `422 MEDIA_TYPE_MISMATCH`.
- The stored `content_type` is the detected type, not the client's claim.
- A missing object is `409 MEDIA_OBJECT_MISSING`; an upload window that closed is `409 MEDIA_UPLOAD_EXPIRED`.

Media ids are server-generated UUIDs. A per-account quota (`MEDIA_OWNER_STORAGE_BYTES`) is checked before a reservation
is written. All media routes need the verified session and an owned project; another account's project answers exactly
like a missing one (`404`).

### Footage ingest (Phase 12A)

`POST /api/projects/:id/footage` reserves a video upload under the explicit `MEDIA_VIDEO_MAX_BYTES` cap and the
`FOOTAGE_MAX_SECONDS` ceiling (600 s by default). Completion measures the stored object through ranged MP4 box reads:
actual duration, dimensions, average frame rate, and codec, plus audio presence, display rotation, frame-rate
stability, and HDR color. Fragmented files, a missing video track, unknown durations, and anything past the ceiling are
refused (`422 FOOTAGE_UNREADABLE` / `FOOTAGE_TOO_LONG`). A compatibility gate refuses HEVC/H.265, variable frame rate,
non-zero rotation, HDR transfers (in `colr` or the H.264 SPS VUI), and sources with no audio track or an empty audio
track (`422 FOOTAGE_INCOMPATIBLE`): clip export renders a fixed 25 fps H.264/SDR movie, so those inputs need an
approved normalization step first.

Completion then streams the whole object through SHA-256 and re-reads the final 64 KiB as a byte range, requiring a
`206` response with byte-identical data (`502 FOOTAGE_RANGE_CHECK_FAILED` otherwise). Only then does it copy the upload
server-side to `footage/<owner>/<id>/source`, point the media row at that copy, and insert one `footage_sources` row.
Migration 29 grants no update privilege and its trigger refuses updates, so a replayed upload capability can replace
only the staging key, never the bytes the fingerprint describes. Identical bytes in one project reuse the first source;
an `other` reference with the `footage:<id>` prefix keeps the original out of retention. The source id is the media id, so
playback uses the normal `GET /api/projects/:id/media/:mediaId/url` route.

Browser uploads and playback are cross-origin requests to the bucket, so the bucket needs an exact-origin CORS rule.
[`cors.json`](cors.json) holds the narrow rule applied to `story-frame` on 2026-11-24: `GET`/`PUT`/`HEAD`, the
`Content-Type` request header, and `ETag`/`Content-Length` exposed, for `http://localhost:3000` and the current cloud
preview origin. The preview hostname is per-chat, so point both the bucket and `cors.json` at the origin the browser
actually uses before a browser check:

```bash
npm run cors:preview -- https://<preview-host>
```

That reads the rule from `cors.json`, replaces every non-localhost origin with the one passed, applies it through the
Cloudflare API, rewrites `cors.json` to match so the live upload checks preflight the same origin, and then preflights a
real presigned upload from it; the origin it replaced and a foreign origin must both be refused. It needs `CLOUDFLARE_API_TOKEN` with R2 edit
access and `CLOUDFLARE_ACCOUNT_ID`. The same thing through Wrangler:

```bash
npx wrangler r2 bucket cors set <bucket> --file cors.json
npx wrangler r2 bucket cors list <bucket>
```
A stale origin shows up as a `pending` media row: initiation succeeds, the browser's presigned `PUT` is refused by CORS,
and completion never runs. On 2026-11-25 that is exactly what the first upload through the Media panel hit.
Probed against the real bucket: an allowed-origin preflight returned `204` with that exact origin, a disallowed origin
returned `403` with no allow-origin header, and a presigned `GET` carried the allow-origin and exposed headers.
Every live check that uploads (`verify:r2-live`, `verify:media-live`, `verify:narration-live`) now preflights a real
presigned upload from the origin in `cors.json`, so a bucket rule left on an old hostname fails the run instead of only
surfacing as a 403 in the browser. Measured with a stale origin: `403`, no allow-origin, and the suites dropped to
`7/8`, `37/38`, and `34/35`. `verify:image-live` and `verify:stock-routes-live` are deliberately left out: their bytes
reach R2 from the server (provider image generation and stock import), so there is no browser upload to preflight.

### Footage review player (Phase 12A)

The editor's **Footage** tab lists the project's measured, immutable sources through `GET /api/projects/:id/footage`.
Selecting one requests a fresh presigned URL through `GET /api/projects/:id/media/:mediaId/url`; the panel shows the
link expiry and can refresh it. `FootageReviewPlayer` adds the review controls:

- frame stepping at the measured average frame rate (`1 / frameRate`), clamped to the source;
- a jump field accepting seconds, `m:ss`, or `h:mm:ss`, with values past the measured duration refused;
- optional timestamped transcript cues. A cue click seeks through the same clamped seek path. With no cues, the player
  says so and never invents a transcript; Phase 12B supplies the current revision's cues from the server;
- local in/out marks with a range readout and clear. Marks are review state only; this does not mutate the immutable
  source or add a migration.

`tests/footage-panel.test.tsx` covers the list and presigned-URL requests, empty state, frame stepping, time jumps,
transcript cue seeking, and in/out validation in jsdom. It also mounts `ProjectEditor` and switches to the Footage tab,
so the tab-to-panel-to-player integration is exercised instead of only rendering the panel directly. jsdom does not play
media, so the following browser check is the seek verification; it is recorded only because it actually ran.

**Seek verification (2026-11-28): PASS against a live R2 presigned URL.** A temporary Vite harness mounted the actual
`FootageReviewPlayer` in Chromium against a **47,366-byte, 320×240, 2 s, 25 fps H.264/AAC MP4** uploaded
through the deployed app's generic media flow: `POST /api/projects/:id/media` → direct presigned `PUT` → complete. The
player received a real signed R2 playback URL with a 300-second expiry. Chromium requested it as a media resource and
R2 returned `206` for `bytes 0-47365/47366` with `video/mp4`. The browser reported `readyState 4`, `networkState 1`,
`duration 2`, no media error, and seekable range `[0, 2]`.

Observed `currentTime` values: initial `0`; **Next frame** `0.040` (frame 2/50); **Jump to time** `1.200`; transcript
cue `1.250`; **Mark in** `1.250`; **Jump to time** `1.800`; **Mark out** `1.800`; range `0:00.550`. The disposable
project and account were deleted, and the project/media row counts were zero afterward. The object cleanup went through
the project-delete path; the bucket was not listed independently for this run.

**Scope of this check.** The hosted database now has `public.footage_sources` (migration 29 is applied), but
the real Footage tab/API was not exercised; the harness mounted the actual player component. The harness origin is not
listed in `cors.json`, and the `<video>` element loaded the URL as a no-CORS media request. This proves live R2
playback and seeking, not a CORS-gated `fetch` or browser upload. The jsdom test above still covers the signed-route
request and payload.

### Transcription and corrections (Phase 12B)

`POST /api/projects/:id/footage/:footageId/transcribe` uses a **separate** Deepgram adapter, not the Aura-2 narration
adapter. It calls `POST https://api.deepgram.com/v1/listen` with `Token` authentication, `model=nova-3`, English,
`smart_format=true`, `punctuate=true`, `filler_words=true`, `utterances=true`, `paragraphs=true`,
`diarize_model=latest`, and `mip_opt_out=true`. The source is a short-lived presigned URL signed for the provider timeout
plus a 60-second margin (360 seconds at the 300-second default); the browser never receives the Deepgram key or the
source URL.

The published Nova-3 monolingual pre-recorded pay-as-you-go **promo rate** was **$0.0043 per processed minute**, rechecked
on 2026-11-28. The price is unchanged from the original check, so the rate-card version remains
`deepgram-nova-3-prerecorded-2026-11-28`; no new effective-dated row is needed. Deepgram bills processed seconds rather
than whole blocks and multiplies by channels, so StoryFrame uses:

```text
billableSeconds = providerDurationSeconds × providerChannels
costUsd         = billableSeconds / 60 × 0.0043
```

The rate row is `deepgram / nova-3 / minute / $0.0043` with version `deepgram-nova-3-prerecorded-2026-11-28`. The
pricing page still labels the speech-to-text section “Promo pricing”, so re-verify the rate before a live acceptance run.
A 10-minute stereo source therefore costs about **$0.086** before any promotional or account credit.

**MIP and retention.** Deepgram’s current policy puts API requests into the Model Improvement Program and retains them
by default. The account’s project list returned **`mip_opt_out: false`** on 2026-11-28, so the account remains MIP
opt-in and StoryFrame does not change that project setting. Instead, every Nova-3 STT request sends
`mip_opt_out=true`, opting that individual request out of model improvement. Deepgram’s **2026-03-05 changelog** says
MIP opt-in/out has **no impact on listed pricing**, so the $0.0043 rate and `deepgram-nova-3-prerecorded-2026-11-28`
rate-card version are unchanged.

The resulting retention behavior is request-level: opted-out audio and transcript receive processing-time retention
only, while request metadata and usage logs are still retained for 90 days. This is not a project-wide opt-out, and an
enterprise contract could differ. The adapter always includes the parameter, so a deployment cannot accidentally
fall back to the default training/retention path for transcription.

**Revision model.** `footage_transcripts` is one head per source with the source SHA-256, current revision number, and
current body hash. `footage_transcript_revisions` stores full snapshots: revision 1 is the immutable provider original;
each correction is an append with `parent_revision`, a stable cue-id set, unchanged cue start/end times, editable text
and speaker labels, `request_sha256`, and `words: []`. Cues are returned in the original order even if the request
reorders them. The original provider word timings stay in revision 1; a corrected revision does not claim word-level
alignment after text changes. Updates to revision rows
are refused by trigger, while project/user cascades can still remove them.

**Idempotent billing.** The server reserves a `footage_transcription_usage` row under a per-owner advisory lock before
calling Deepgram. The row is keyed by the verified owner and `Idempotency-Key`; the same key returns the existing
attempt rather than charging again, and the request hash covers the footage id, rate version, source fingerprint,
duration/channels, and exact provider options, including `mip_opt_out=true`. A pre-change idempotency key therefore
has a different hash and is not replayed as an opted-out attempt. A different key cannot start a second attempt while
the same source is pending, and a reused key with a different request hash is refused. Rolling limits are
`FOOTAGE_TRANSCRIPTION_DAILY_MINUTES` (default 60) and `FOOTAGE_TRANSCRIPTION_DAILY_USD` (default $1.00). A failed
provider attempt remains counted, and an outcome that could not be stored is settled `unknown` rather than retried
automatically. Settlement uses Deepgram's reported duration and channel count, not the pre-call estimate. A correction
replay is recognized by its own request hash before the database compares the base revision, so a lost response does
not turn into a revision conflict or a duplicate snapshot.

**Audio-channel prerequisite decision.** Migration 29 remains the immutable Phase 12A source contract. Migration 30 is the additive 12B migration and adds `footage_sources.audio_channels`, so an environment that already applied 29 can roll forward without rewriting a prior migration. New ingest always writes the measured channel count and the database accepts only `1`–`32`; `0` and `33` are refused. Null is reserved for a legacy row that predates the field. There is **no automatic backfill**: SQL cannot infer audio channels from an MP4, and 12A rows refuse `UPDATE`. The server maps a missing value to `0`, shows “channels unmeasured”, and refuses transcription with `422 FOOTAGE_CHANNELS_UNMEASURED` before reserving credit or calling Deepgram. The Footage tab disables **Transcribe footage** for that source. The operational recovery is a controlled re-ingest of the source; because the current API has no source-delete/re-measure endpoint and identical bytes are unique per project, that currently requires removing the old source through the project lifecycle (or a deliberate operator repair). No silent channel guess or UPDATE is performed. `verify:sql` asserts the nullable legacy state, the measured row, and the `0`/`33` rejections.

**Browser/API evidence.** `tests/footage.test.ts` covers a real MP4 fixture through transcription with a fake provider:
the request reserves once, returns two speaker-labelled cues and four word timings, settles **12 s × 2 channels =
$0.00172**, reuses the transcript without a second provider call, appends a correction as revision 2 with word
alignment removed, replays the same correction key after the head advanced without adding a revision, refuses a
reused key with a different body, and refuses a stale base revision. It also refuses a second key while the source
is pending and records no provider call. `tests/footage-panel.test.tsx` covers the review controls. This is
offline evidence only: no Deepgram STT call or hosted transcript row has been made here, and the live R2-presign browser
path remains **UNVERIFIED**. Migration 30 is applied; the hosted transcript route still needs a live acceptance run.

**Live acceptance harness (prepared, not run).** The opt-in command is
`npm run verify:transcription-live -- --source /absolute/path/to/real.mp4` (or `.mov`). The default is a read-only
preflight: it validates the source locally, checks that the required environment names are present, reads the hosted
schema through the service role, and prints every missing prerequisite. It creates no user or project, uploads
nothing, and makes no Deepgram request; it does not validate the R2 or Deepgram credentials themselves. Add `--approve` only when
the run is approved: the same preflight must pass first, then the harness creates one disposable user/project, uploads
the source through the real footage route, makes exactly one Deepgram request, checks the `mip_opt_out=true` outbound
query and the persisted revision/ledger, verifies one correction, and removes the project, user, and source objects.

Exact prerequisites:

1. Apply hosted migrations **29 and 30** in order through the normal Supabase migration path; the harness never
   applies migrations. Migration 30 is the gate: the preflight checks `footage_sources.audio_channels`,
   `footage_transcripts`, `footage_transcript_revisions`, `footage_transcription_usage`, and the
   `deepgram / nova-3 / minute / $0.0043` rate row. Until they are applied, both modes exit `2` before the server
   starts or any provider call is attempted.
2. Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY`, the four R2
   values (`R2_ENDPOINT` / `CLOUDFLARE_S3_ENDPOINT_URL`, `R2_BUCKET_NAME` / `CLOUDFLARE_R2_BUCKET_NAME`,
   `R2_ACCESS_KEY_ID` / `CLOUDFLARE_ACCESS_ID`, and `R2_SECRET_ACCESS_KEY` / `CLOUDFLARE_SECRET_ACCESS_KEY`), and
   `DEEPGRAM_API_KEY` in the shell or `storyframe/.env`. The `R2_BUCKET_NAME` bucket must already
   exist and the credentials must allow PUT/HEAD/GET/DELETE for the harness to complete.
3. Provide a real source with an **H.264 video track** (`avc1`/`avc3`), **SDR**, **constant frame rate**, **no display
   rotation**, and **an audio track with 1–32 measured channels**. It must be MP4 or MOV, contain actual speech,
   be longer than 0 seconds, no longer than `FOOTAGE_MAX_SECONDS` (600 unless configured lower), and fit the configured
   footage byte cap. The local probe cannot prove the file contains speech; that is verified only by the approved
   provider call.
4. No Deepgram console MIP toggle is required. The account remains MIP opt-in; this adapter sends
   `mip_opt_out=true` on every STT request without changing the project setting or the listed price.
5. The run must fit the configured `FOOTAGE_TRANSCRIPTION_DAILY_MINUTES` and `FOOTAGE_TRANSCRIPTION_DAILY_USD` caps
   (defaults 60 minutes and $1 per rolling 24 hours); the fresh disposable user starts with no prior usage.
6. The approved call is billed once at `processed seconds × channels / 60 × $0.0043`; the preflight prints its estimate.

The harness is **prepared but not run**. No live Deepgram request or hosted migration was made in this pass.

### Clip proposals (Phase 12C)

`GET /api/projects/:id/footage/:footageId/clip-proposals` lists saved proposals for the source, each pinned to the
transcript revision it cites and marked stale when the head has moved. `POST` with `{ baseRevision, instruction? }`
asks the configured `transcript-analysis` Ollama route for new ones. The
route is owner-scoped and requires the project and transcript first. Generation uses the existing `ai_usage`
reservation path: one `Idempotency-Key` owns one provider attempt, a replay returns the stored response, and a stale
`baseRevision` is refused before any call. A correction that lands during the call leaves the proposal pinned to its
original revision and marks the response stale.

**Model contract.** The prompt supplies cue ids, timestamps, speaker labels, and text. The model may return only
`proposals`, each with `startCueId`, `endCueId`, `heading`, and `rationale`. It is explicitly forbidden from returning
a `quote`, seconds, warnings, or a virality/performance claim. The server resolves the cue ids, derives the exact
`startSeconds`/`endSeconds` from the first and last cues, and copies the selected cue text into `quote`; invented
spoken words never reach storage. Unknown cue ids, reversed/duplicate ranges, unknown JSON fields, ranges past the
transcript, and virality words such as “viral”, “guaranteed”, “engagement”, or “algorithm” fail validation. One
disclosed repair is allowed, then the request is refused with `422 CLIP_PROPOSAL_INVALID`.

**Context warnings.** Warnings are deterministic and advisory, not a quality or virality score:
`STARTS_MID_SENTENCE`, `ENDS_MID_SENTENCE`, `SPEAKER_CHANGE_AT_START`, `SPEAKER_CHANGE_AT_END`,
`SILENCE_AT_START`, `SILENCE_AT_END`, `MULTIPLE_SPEAKERS`, `SHORT_CLIP`, `LONG_CLIP`, and
`TRANSCRIPT_REVISION_CHANGED`. The last one is added when a later correction exists; the stored proposal's quote and
range still belong to the revision it cites. The **Footage** tab renders the exact range, quote, rationale, model, and
warning list with an explicit “review suggestions, not edits” note.

`footage_clip_proposals` is append-only from the service role, has no browser grants, and is pinned by a composite
foreign key to `footage_transcript_revisions (transcript_id, revision)`. Migration 31 is applied. This is
offline evidence only: no live Ollama call, hosted clip-proposal row, or hosted Footage-tab generation was exercised.

### Clip export and batch (Phase 12D–12E)

A clip export starts from one reviewed 12C proposal, never from free-form seconds. The client may adjust only the first
and last cue ids inside the proposal's cue range; the server re-derives the exact `startSeconds`/`endSeconds`, the quote,
the clip-relative captions, and the source fingerprint. A stale proposal transcript revision is refused before a
provider call. The source remains the original footage object; the output is a new private MP4 copied into the media
bucket and referenced as `clip:<exportId>` so project/media retention cannot delete it early.

JSON2Video receives one `video` element with the documented `seek` offset and positive `duration` (plus `resize: cover`,
no `muted` flag so the source audio survives), and one movie-level `subtitles` element carrying the SRT built from the
selected cues. This relies on the documented trim behavior; no claim is made that JSON2Video trim is frame-exact, and
no live provider render was made in this pass. Captions are burned in; the SRT is also downloadable and hashed in the
manifest alongside the proposal, transcript revision, source SHA-256, cue ids, framing, and provider estimate.

Exports reuse `render_snapshots`/`provider_jobs`/`video_usage` with kind `footage-clip`, preserving the rolling credit
window and the durable sweep. One pending export per proposal is allowed; a failed row may be retried with a new
idempotency key. A batch is capped at three proposals and submits sequentially, so one failure does not hide the
successful clips. Framing maps to provider presets (`vertical` → story, `square` → squared, `horizontal`/`source` →
horizontal full-HD) without stretching. Migration 32 is applied; a real render and caption check remain
blocked on approving a live source.

### Scoped edit plans (Phase 13)

`POST /api/projects/:id/edit-plans` accepts at most 12 allowlisted commands—rewrite the hook, change one scene's
narration while preserving visuals, rewrite one scene, adjust one duration, replace one scene image with a ready owned
image, or change an ad CTA. The server builds a plan against the exact saved version and document fingerprint and
returns the affected and preserved components, lock conflicts, timing deltas, provider jobs, and estimated narration
USD/video credits. Nothing is written by this call.

Applying recomputes the plan from the stored commands against the current project. A changed version/fingerprint,
expired plan, unknown image, or lock conflict is refused before the save. The rebuilt document also passes the normal
project parser, because the `apply_edit_plan` database function writes the project row itself. The function then locks
the plan, rechecks its base version/fingerprint and expiry, updates the project conditionally, and marks the plan
applied in one transaction. It appends exactly one normal project revision, so the prior revision is the bounded undo
point (the Settings tab's existing restore path); a failure cannot leave the project saved while the plan still looks
proposed. Plans are stored in `edit_plans`; the browser has no table or function access, and a model may only propose the
same allowlisted command list—never a SQL or arbitrary document write. Migration 33 is applied. No natural-language edit model was connected in
this pass; the API and UI accept validated structured commands.

### Credit accounting (Phase 14 remainder)

`account_credit_ledger` separates customer USD credit, donated provider credit, and
adjustments from provider spend, and records every state from `estimated` through
`reconciled` (`void` is terminal). `GET /api/projects/:id/credits` reads the
`project_credit_summary` view: settled customer/promotional USD, pending customer
USD, unconverted provider-credit units, adjustments, and unreconciled/reconciled
event counts. A project delete clears the ledger's project link but preserves the
credit history; a user delete removes it. Provider units are never converted to
dollars without a verified rate. Payment-provider grants and spend-against-credit
remain Phase 15 work and are not faked here. Migration 34 is applied.

### Subscriptions and billing (Phase 15)

Plans are server-side configuration: Creator, Pro, and Studio carry the provisional
prices and allowances listed in `server/billing-plans.ts`, and the whole catalog can
be replaced with `BILLING_PLANS_JSON` (invalid configuration fails startup rather
than guessing an entitlement). `BILLING_PROVIDER` selects exactly one provider and
fails closed: unset disables billing, an unknown value fails startup, and a selected
provider with missing credentials fails startup. `fake` is local, never charges,
and requires `BILLING_WEBHOOK_SECRET`; `stripe` uses Checkout Sessions and requires
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `APP_ORIGIN`. There is no implicit
fallback from `stripe` to the fake adapter. `GET /api/billing/plans` and
`GET /api/billing/subscription` return the public plan/subscription projection;
`POST /api/billing/checkout` requires an `Idempotency-Key` and returns the exact
amount before work starts. `npm run audit:billing -- --owner <uuid>` is a
read-only operator check: it requires `BILLING_PROVIDER=stripe`,
`STRIPE_SECRET_KEY`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`, compares
one account's stored subscription with Stripe, prints the Stripe key mode and
drift without repairing or writing anything. Exit codes: `0` clean, `1` drift
or an incomplete check, `2` missing configuration or usage. A second checkout is
refused with `409 BILLING_SUBSCRIPTION_ACTIVE` while a subscription is still in
effect. If one completes anyway, the stored provider subscription id is kept and
the duplicate is canceled at the provider instead of replacing it. The canceled
duplicate is recorded as a deliberately orphaned provider subscription, so its
later update and deletion events are acknowledged instead of returning 404
forever while the account is live.

`npm run audit:billing -- --all` reads every subscription row for the selected
provider and key mode in owner-id order, one page at a time (`--limit`, 1-200,
default 50), checking at most `--max-accounts` accounts (1-1000, default 100)
and `--max-runtime` seconds (1-3600, default 300) per run. The wall-clock
budget is checked between accounts, so an in-flight Stripe read is never cut
off; when either bound stops the sweep it prints an `--after <uuid>` cursor to
resume from. One account's read error is reported without aborting the rest.
The sweep exits `1` when it finds drift, an account check fails, or a bound
leaves rows unchecked. `--json` prints one object instead of the text report:
the Stripe key mode, `counts` (`checked`, `clean`, `drifted`, `errors`),
`failures` (drift differences or per-account errors), `nextOwnerId`, and
`checkedAt`/`finishedAt`/`durationMs`. It never writes or repairs billing state.

A scheduled test-mode sweep lives in `.github/workflows/billing-audit.yml`. It
runs daily at 07:23 UTC (and on demand), restores the previous cursor from the
Actions cache, runs the sweep with `--state-file .billing-audit-state.json
--coverage-alarm --json`, and saves the cursor even when the job fails. Set
`STRIPE_TEST_SECRET_KEY`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` as
repository secrets; the scheduled/resumable run refuses a live key. The alarm exits `1`
when the run finds drift, an account read fails, the sweep is incomplete (a
cursor remains), or no accounts were checked, so a failed workflow is the
alert. `--json` keeps stdout to one object; the `ALARM` line goes to stderr.
The cursor file is Git-ignored; an evicted cache restarts from the first owner,
which is safe but repeats work, and a pass that spans several runs reports
incomplete until its final page. Run the same resumable check locally with
`npm run audit:billing -- --all --state-file .billing-audit-state.json
--coverage-alarm`.

`npm run audit:billing -- --provider-first [--max-subscriptions <n>] [--cursor
<id>] [--state-file <path>] [--coverage-alarm] [--json]` is the reverse,
read-only check: it pages every Stripe test-mode subscription and reports
active ones that have neither a local row nor a deliberate orphan tombstone. It
scans at most 1,000 subscriptions per run; `--max-subscriptions` (1-10000,
default 1000) sets that bound, which makes the cap and resume easy to exercise.
A run that reaches the end of the list exactly at that cap is complete,
otherwise `nextCursor` is printed and can resume through `--cursor`. `--state-file` does that automatically between runs; it manages the
cursor and cannot be combined with `--cursor`. If a page request made with a
cursor fails, for example because the cursor's subscription was canceled or
removed, the run restarts once from the beginning instead of failing every scheduled pass; the
report marks that run with `restarted`. The state file also carries the current
orphan findings, so a resumed run keeps reporting them; only a full pass from
the beginning clears findings it no longer sees. `--coverage-alarm` prints an
`ALARM` line to stderr and exits `1` for a finding, a remaining cursor, or zero
scanned subscriptions. A live key is refused; it never writes provider or local
billing state.

A scheduled provider-first check lives in
`.github/workflows/billing-provider-audit.yml`. It runs daily at 07:47 UTC (and
on demand), restores `.billing-provider-state.json` from the Actions cache,
runs `--provider-first --state-file .billing-provider-state.json
--coverage-alarm --json`, and saves the cursor and findings even when the job
fails. It uses the same `STRIPE_TEST_SECRET_KEY`, `SUPABASE_URL`, and
`SUPABASE_SERVICE_ROLE_KEY` secrets as the sweep. A pass that ends the list
clears the cursor, the job summary lists every finding with its owner and period
end, and a failed workflow is the alert.

The Stripe adapter creates a subscription-mode Checkout Session server-side with
the exact amount, plan/owner metadata, and the checkout id as Stripe's idempotency
key. A replayed checkout id resolves the existing hosted URL from Stripe instead of
minting a second session. Stripe webhooks must carry `stripe-signature`; the
adapter verifies the HMAC over the timestamp and exact raw body and rejects events
outside a five-minute window. `checkout.session.completed` maps the session,
subscription, and customer ids; when it reports `payment_status=unpaid`, the checkout
stays pending until a signed `checkout.session.async_payment_succeeded` applies the same
mapping. `invoice.payment_failed` reads the subscription
from either `invoice.subscription` or the 2025-03-31.basil
`invoice.parent.subscription_details.subscription` location;
`customer.subscription.updated` syncs the provider status, scheduled
cancellation, and billing-period dates; `customer.subscription.deleted` maps the
provider subscription id. The browser's success page never grants entitlements.

When `BILLING_PROVIDER=fake`, a test purchase uses the server-side fake path
with `x-storyframe-signature`. `billing_events.provider_event_id` is unique and the
service checks the processed marker before applying an event, so provider retries
are idempotent. `invoice.payment_failed` moves the subscription to `past_due` and
render/export guards answer `402`; `customer.subscription.updated` moves the
period start on renewal (resetting metered credits) and mirrors portal-side
cancellation or recovery, while a late update never restores a subscription that
`customer.subscription.deleted` already ended; cancellation of an active
subscription marks the period end without immediate revocation, while a past-due
subscription is canceled immediately so the account can start a fresh checkout. Render
credits are counted from `video_usage` since the subscription period start and
exports/batches are refused when the allowance would be crossed. There are no
automatic overage charges. Long-form production is gated to Pro and Studio: a
Creator subscription is refused at plan creation, chapter generation, and
assembly with `403 BILLING_PLAN_UPGRADE_REQUIRED`, even when an annual Creator
period still has render credits. Existing Creator plans stay readable, but no
new long-form work can be added. All three gates resolve the project's effective
owner, so a workspace member's own plan never changes a shared project's
entitlement; `GET /api/studio/projects/:id/long-form/entitlement` returns that
owner projection plus `callerOwnsProject` for the panel. Assembly checks
readiness, plan entitlement, and quota before claiming its owner-scoped
`job_leases` row (`long-form-assembly:<owner id>`), then renews the claim while
the provider runs; a second server instance is refused, and a crashed holder's
lock expires. If the lease store is unreachable, assembly returns `503
LONG_FORM_ASSEMBLY_UNAVAILABLE` without spending. The catalog remains editable through
`BILLING_PLANS_JSON`. Tests inject local provider fetch stubs, so no live
checkout or charge is made. `POST /api/billing/subscription/cancel` first calls Stripe — posting
`cancel_at_period_end=true` for an active subscription, or `DELETE` for a past-due
one — and updates local state only after Stripe confirms it; a refused call leaves
the subscription unchanged and returns the provider error. Migrations 35–40 are
applied. Both `livemode` columns were verified in the hosted project after migration 40
was applied through the Supabase management API on 2026-11-30. A manual local Stripe
test-mode run on 2026-11-30 exercised checkout,
signed webhook delivery, duplicate-checkout cancellation, and scheduled
cancellation. Live Stripe checkout, live renewal verification, and the final
included allowances are still pending.

### Fake Studio expansion (Phases 16, 18–21, D1–D5)

`studio_records` is one owner-scoped, server-only record table for the remaining
slices. Most external adapters are still local deterministic fakes; Resend invitation
email, durable outbound webhooks, and YouTube upload/analytics are opt-in real adapters
with explicit readiness or fallback behavior. The dashboard
**Studio** panel exposes **Discover ideas, Brands, Project tools, Team & review,
Publishing, Developer, and Templates**; the project editor adds a **Review** tab
for comments and exact-fingerprint approval.

- **16A backups:** `GET /api/studio/projects/:id/backup` exports a schema-1 bundle
  with the project document, every referenced scene/logo media file's bytes as
  base64 plus its content type, size, and SHA-256, and `mediaBytesIncluded` true
  when every reference fit. Import validates the bundle checksum and each media
  hash/size, restores the bytes as new ready media under the new project, remaps
  scene asset ids and the product logo, and never overwrites an existing project.
  New checksums cover the project and its long-form plan; pre-Phase 18 backups
  have no `longForm` field and keep their original project-only checksum, so
  earlier exports remain importable. Export does not persist a second copy in
  `studio_records`; media that is unreadable or would push the JSON envelope over
  32 MiB is marked `included:false` with a warning, so the bundle stays
  importable. Import restores the project without those assets and returns
  warnings, and deleting a project also removes any legacy backup rows. The JSON
  envelope is bounded at 32 MiB; the normal per-media limits still apply on
  restore.
- **16B teams/review:** expiring invitations, roles, revocation, project comments,
  and approvals bound to the exact document fingerprint. `POST /api/studio/team/accept`
  requires the signed-in user's verified email to match the invitation, rejects
  tokens issued before a member revoke through a workspace revocation generation,
  and then consumes the invitation token and writes both the workspace member
  record and the invitee's workspace membership. Project reads, writes,
  revisions, media, child resources, planning/status, narration, spend views,
  exports, backups, and the project list then resolve through the workspace
  owner. Access
  requires the authoritative `team_member` row to be active, so a revoked
  member loses access immediately even if the `workspace_member` cleanup
  delete fails; revoking also invalidates pending invitations for that
  member's email, including tokens left behind by failed cleanup. Retrying
  the revoke finishes the cleanup, and a fresh invitation revives the member
  and is consumed on acceptance. The **Team & review** tab lists members and
  pending invitations, creates a one-time invite token, accepts a token as the
  invited verified user, and revokes access. When both Resend values are configured, creating an invitation
  emails a `/studio?invite=<token>` link and returns `sent`, `failed`, or `not_configured`; a failed send keeps
  the one-time token valid for manual delivery. Role checks run before body parsing:
  reviewers are read-only but may comment and approve, editors can change
  content, and only the owner can delete a project or start a provider-spending
  operation (planning, image generation, narration generation, footage
  transcription/clip proposals, and video/lip-sync exports). The same access
  context gates Studio project endpoints; shared-project publications and
  template creation require edit, and publication confirmation re-resolves the
  role before publishing. Browser sessions still cannot read `studio_records`.
- **16C brands:** reusable fonts, colors, text styles, voice, pacing, intro, and
  outro recipes, with no private media embedded.
- **16D formats:** vertical/square/horizontal plans with intentional center-crop
  metadata, per-format text limits, and product-visibility warnings; never a
  stretch. The newest saved plan now supplies the export canvas — square uses
  `squared`, horizontal uses `full-hd`, and vertical uses `instagram-story` — and
  the render job records the plan id and aspect ratio. The **Project tools** tab
  shows the active canvas and marks the newest saved plan **Next export**; the
  **Preview** export section repeats the active canvas before the export button,
  refreshes the newest plan immediately before submitting, and refuses once with
  the new canvas if it changed. Route tests assert the provider movie uses the
  plan, the newest of two saved plans wins, and another project's plan is ignored.
  Real square/horizontal MP4 inspection remains a Phase 17 check.
- **18 long-form:** `GET/POST /api/studio/projects/:id/long-form...` persists one plan per project in
  `studio_records` kind `long_form`. A plan is pinned to the project version, outlines 3–8 chapters totaling
  the configured 180–300 seconds by default, requires explicit outline approval, generates each chapter through
  the configured planning route, returns an already-scripted chapter unchanged, requires explicit chapter review,
  and assembles only when every chapter is scripted and reviewed. The deterministic SHA-256 manifest records
  chapter/scene drafts and continuity notes. `LONG_FORM_PROVIDER=real` (the default) sends outline and chapter
  calls to the planning route, narration to Deepgram, and assembly to JSON2Video; `fake` performs no provider
  call. A project edit
  makes the plan stale and fences approval/generation until it is rebuilt. Project backups include the plan and restore it
  under the new project, raising a below-floor chapter/scene timeline to the deployment floor, clamping the stored total
  to the fixed 300-second maximum (and the 86,400-second reader bound), rejecting a backup whose scene timeline is above
  300 seconds rather than shortening its narration text, and clearing any source-project assembly manifest. Before
  narration, assembly also refuses a plan below the floor, with an empty scripted chapter, with a non-positive scene
  duration, with more than the renderer's 50-scene limit, or with narration text above the hard 15-character-per-second
  scene timeline budget, so a restored plan cannot pay Deepgram for a track that will overflow. Deleting a project removes its plan via both the app store
  path and a database trigger. The Project Editor's **Long-form** tab exposes the whole flow and
  states that no video is produced only when the fake provider is selected.
- **19 languages:** Language variants currently come from the deterministic fake translator:
  they preserve the original, carry a glossary, report word-based timing, and warn when
  translated timing is longer than the original scene. Stored variants are labeled `fake` and
  are demo copy, not production-quality translation. The picker exposes only `es`, `fr`, `de`,
  and `ja`; Portuguese remains deferred. No voice provider is called by language variants.
- **20 publishing/analytics:** fake account connection, an exact draft preview,
  explicit `confirmed: true` plus the current project fingerprint before posting,
  stale-draft refusal, an owner-only edit and cancel for a draft's title,
  visibility, or schedule before confirmation, and demo analytics with
  definitions and windows. The
  **Publishing** tab lists recent fake publications and loads those clearly
  labeled demo analytics. When live publishing is selected, a live publication
  instead loads views, likes, and comments from the YouTube Analytics API
  (`server/youtube-analytics.ts`) for a seven-day window with the owner's
  channel token; each observation keeps its exact metric definition and
  reporting window, and a refused or unreadable report returns an error rather
  than an invented number. A demo publication always keeps the labeled demo
  metrics. Nothing auto-publishes after rendering. Publication
  confirmation can use a real resumable upload (`server/youtube-publish.ts`,
  injected transport, bounded MP4 size, upload-session host pinning) only when
  `YOUTUBE_PUBLISH_MODE=live`, OAuth is configured, and the owner has
  authorized a channel: confirmation checks the channel token first, takes the
  newest `ready` render for the draft's project version, resolves its signed
  playback URL, and uploads it. A version claim makes concurrent confirmations
  single-upload; an ambiguous or expired claim must be reconciled rather than
  retried. Without those inputs the fake publisher stays selected and every
  publication remains demo-labeled; a missing or stale render or an
  unconnected channel is refused before any upload. An ambiguous live
  publication can be reconciled with `POST
  /api/studio/publications/:id/reconcile`: after a 60-second grace it looks up
  the owner's recent channel uploads and matches the exact title and
  description; one match publishes it, while no match or several matches stays
  ambiguous so a retry cannot create a duplicate. After a zero match, the
  project owner can send `confirmedNotUploaded: true` to reopen the draft. The
  Publishing tab exposes this per ambiguous publication as **Reconcile with
  YouTube** and reports resolved, pending, multiple-match, or retry outcomes.
  A live publication records the channel that received its upload; reconciling
  under a different channel is refused with `409 YOUTUBE_CHANNEL_CHANGED`.
  Automatic checks record their attempt count, next check, and notice time, and
  a failure no retry can heal stores a terminal reason (reconnect YouTube,
  connect a channel, reconnect the upload's channel, or choose the matching
  video) that the Publishing tab shows as the owner's next action even when
  email is not configured. An exhausted YouTube quota is parked until the next
  midnight Pacific reset instead of spending the attempt budget and sending the
  generic unresolved notice. Only the project owner can release a wrongly
  linked live video (`POST /api/studio/publications/:id/release-video`); it
  unlinks locally, returns the publication to ambiguous, and pauses automatic
  checks so the sweep cannot immediately re-link the same upload.
- **21 API/templates:** one-time API tokens are stored only as SHA-256 digests;
  scoped `POST /api/public/projects` and `GET /api/public/projects/:id` work for an
  external client, and revoking the key rejects it. Public keys are strictly
  owner-scoped: they never resolve workspace membership, so a member's key
  cannot read or create a job against a project shared with them.
  `POST /api/public/jobs` is
  idempotent, enforces the key's daily quota, returns only a clearly labeled fake
  result, and queues a signed `job.succeeded` payload when the key has a webhook
  URL. Webhook destinations must be HTTPS without credentials or a custom port; each
  delivery resolves the hostname, refuses loopback, private, link-local, shared, and
  reserved addresses, and pins the connection to the validated public address so a
  second DNS answer cannot move it; redirects are never followed. A lease-backed,
  keyset-paginated sweep sends the exact stored payload with `Idempotency-Key: job:<id>`,
  retries failed deliveries with exponential backoff, and persists `delivered`, `retrying`,
  or `failed` plus attempts and the last safe error on the public job. Templates strip
  asset ids and product media, then create independent projects with new scene ids.
  Each template is owner-scoped and carries a monotonic `version`: it starts at 1,
  a legacy row without one reads as 1, and `PUT /api/studio/templates/:id` with an
  editable `projectId` re-captures the sanitized snapshot and advances the revision.
  A capture also records explicit placeholder asset slots (scene id, heading, and
  the number of removed references) without retaining any private asset id. The
  applied project carries each slot as an optional per-scene `placeholderAssetCount`,
  so Storyboard and Preview show how many template media slots a scene still needs;
  the field survives normal project saves and is absent on legacy templates.
  Applying any revision always mints new project and scene ids. The **Developer** tab creates and revokes keys,
  shows a new token and webhook secret once, and documents the public routes.
- **D1–D5 discovery:** preferences (short-form ideas are clamped to 60 seconds, the plan's per-movie cap; a stored legacy value outside that range is normalized to 60 on read; project briefs carry a durable short/long marker and short-form writes are clamped to 60 seconds while long-form writes are floored at 120 seconds, and the render gate remains 1 second), six demo evidence-backed idea cards, save,
  dismiss, replace, feedback, new-batch refresh, and conversion into an editable
  story project with provenance retained in the idea record. **Review project**
  first opens an editable summary (title, topic, audience, goal, tone, duration,
  summary, and one scene per outline line); only **Create project** sends that
  reviewed summary, so opening or cancelling the form creates nothing and starts
  no media or render job. Every card is
  labeled demo by default; no live trend source, metric, or claim is fabricated. A read-only
  YouTube evidence adapter with an injected Data API client and a durable
  Pacific-Time quota ledger exists in `server/discovery-youtube.ts` and is tested
  against fakes. `server/studio-providers.ts` is the wiring seam: it defaults to
  the fake bundle and swaps in live evidence only when
  `YOUTUBE_DISCOVERY_MODE=live`, an `AIza` Data API key, and the Supabase ledger
  configuration all exist. Ideas have their own opt-in Ollama adapter in
  `server/discovery-ideas.ts`: with `DISCOVERY_IDEA_MODE=live`, an
  `OLLAMA_API_KEY`, and an allowlisted `DISCOVERY_IDEA_MODEL` (default `gemma`),
  one bounded call writes the six cards, the server validates every field and
  requires each citation to be a supplied evidence id, and at most one repair is
  allowed; a second invalid reply is refused. Without all three inputs the fake
  generator still writes the cards. A `live` request that falls back logs one
  reason-only startup warning. `GET /api/studio/discover` is read-only; an absent or expired
  batch returns `needsBatch` and waits for the explicit refresh route. A refresh
  of an existing batch reuses its saved video ids through one `videos.list`
  call, with no `search.list`; first batches, per-account caps, the search lock,
  and the held-back 20-search/500-unit reserve are enforced by migrations 41–42.
  A search or videos call that throws refunds the failed attempt's account batch
  or refresh slot through the release RPCs while leaving its quota reservation
  spent. A new batch refuses cards that repeat the last two batches of the same
  format and preferences: titles and angles are compared after case, accent,
  punctuation, and spacing are normalized with letters and digits kept from
  every script, so a Cyrillic, Arabic, or Japanese card still collides (Han and
  kana runs are compared per character); a title is a near-duplicate when at
  least 80% of its shorter title's content words appear in the other, and an
  angle is one when its content words overlap by at least 80%. The provider is
  also told which titles and angles were shown recently, with the angle list
  clipped to a character budget so long angles cannot push the reply schema out
  of the prompt; short and long tabs
  keep separate windows, a preference change starts a fresh one, and a batch
  with no distinct card is refused with `DISCOVERY_IDEAS_REPEATED` instead of
  reopening the same cards. **Replace** is filtered against the same window,
  including the card being replaced and its siblings, so it cannot bring one
  of them back; if every candidate repeats, the card is left in place with
  `DISCOVERY_IDEAS_REPEATED`.
  `npm run verify:youtube-gate -- --discovery` checks the mode, key,
  migration 41–42 readability, and release RPCs before live is enabled. The
  2026-12-02 readiness run passed 6/6 with a configured `AIza` key, but live mode
  is not enabled in the retained environment and no real evidence card has been
  exercised, so every card stays demo-labeled.

Migrations 24–42 are applied. Migrations 24–34 were applied through the management API on 2026-12-02; migrations 35–40 were applied on 2026-11-30. The YouTube
quota and account ledgers (41–42) were applied through the management API on 2026-12-02. Phase 17
(launch audit), Phase 22 (measured load/disaster recovery), and D6 (production
discovery audit) remain real gates: they need hosted journeys, real providers,
measured load, and an isolated restore environment. A local, fake-backed version of
each gate is implemented in `tests/local-gates.test.ts` and runs with
`npm run verify:local-gates`. The read-only `npm run verify:load` harness measures
authenticated project reads against a staging origin, and the three gate runbooks
are indexed in [docs/runbooks](docs/runbooks/README.md). Those checks are labeled
local and do **not** close the hosted gates or claim production readiness.

### Deletion, references, and retention

Deleting an asset first counts its references: explicit rows in `media_references` plus its `scene_key`. While any
reference remains the object and row stay untouched (`409 MEDIA_IN_USE`); removing one reference leaves the others
valid. Once the last reference is released, `DELETE` marks the row `deleted` and then removes the object, so a bucket
failure cannot leave a ready row without its file; retention retries that removal.

Deleting a **project** also removes the objects uploaded for it. The object keys are read before the media rows
cascade with the project, then each object is deleted after the project row is gone. That cleanup is best effort: a
bucket failure at that moment leaves an object without a record and is logged, rather than refusing a project delete
the caller asked for.

Cleanup is scheduled and bounded. A background sweeper runs one batch every `MEDIA_SWEEP_INTERVAL_MS` (default 60 s),
so an idle server still expires interrupted uploads and retention rows; media requests may also trigger a pass, but
never sooner than the same interval, and a pass that is still running is never overlapped. A failed pass is logged and
retried on the next tick. Setting the interval to `0` turns the timer off and leaves only the request-triggered pass:

- pending uploads past their window are removed (interrupted uploads);
- deleted rows past `MEDIA_DELETED_RETENTION_MS` are removed;
- ready assets with no `scene_key` and no explicit reference, older than `MEDIA_UNREFERENCED_RETENTION_MS`, are removed.

A database row is removed only after its object removal is attempted, so a bucket hiccup leaves the row for the next
pass instead of orphaning an object. Signed URL query strings are never logged.

### Bucket-vs-database audit

```bash
R2_BUCKET_NAME=<bucket> npm run audit:media
```

The ordered removals above normally leave no drift, but a bucket failure during a project deletion is logged and
cannot be retried from the deleted rows, and a crash between the two steps can leave one side behind. This command is
the safety net: it lists every object under `media/` and every `media_metadata` row, both fully paged, and reports

- **orphan objects**: bucket objects that no row owns (a cleanup that never reached the bucket);
- **ready rows without an object**: playback would fail with `409 MEDIA_OBJECT_MISSING`.

A pending upload without an object is the normal in-flight state, and a deleted row whose object is already gone is
just waiting for retention, so neither is drift. The command is **read-only** and prints at most 100 entries per side
while counting all of them. Exit codes: `0` clean, `1` drift found (or the audit could not complete, so drift is
unknown), `2` missing configuration. It needs
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and the R2 endpoint, bucket, and credentials; it never prints a key or a
signed URL. Run on 2026-11-25 against the configured project and the `story-frame` bucket: 0 rows, 0 objects, no
drift.

## Phase 4: dashboard, brief, script, and storyboard (2026-11-24)

The signed-in screen is now a workspace. `src/workspace/Workspace.tsx` lists the caller's projects and creates one of
the three kinds; `ProjectEditor.tsx` owns one open project and its tabs: **Brief, Script, Storyboard, Media, Preview,
Settings**. Saves are explicit (one save is one revision), the header always shows unsaved/saved state, and a version
conflict keeps the draft while offering **Load latest version**. The Phase 1–2 connection test remains mounted below
the workspace in a developer harness.

**Single-source wording and stable ids.** Narration lives only in `document.scenes[].body`. The Script, Storyboard,
Preview, and script export all read that same field. Scene ids are stable through reordering, duplication creates a
fresh id, and the server rejects duplicate ids.

**Locks.** Each scene has independent locks for narration, visual direction, on-screen text, and duration. The server
compares the submitted document with the stored one: a component that is locked in both cannot change (`409
SCENE_FIELD_LOCKED`), and a scene with any lock cannot be deleted (`409 SCENE_LOCKED`). Unlocking in the same write is
the user's explicit decision and therefore permits the edit. The UI disables locked fields and scene deletion as well.

**Approvals and staleness.** Approving a scene stores a 64-bit content fingerprint over its heading, narration,
visual direction, on-screen text, duration, and ordered asset ids. The UI derives staleness by comparing the stored
fingerprint with the current draft, so an edit shows **Approval out of date** immediately. A save that carries an
approval for different content clears it rather than silently approving the new wording; re-approval stores the new
fingerprint. This is intentionally exact content, not a revision-counter heuristic.

**Media from the UI.** The Media tab exercises the committed private-storage API end to end: initiate, direct
presigned `PUT` from the browser, complete, attach a scene reference, append the media id to `scene.assetIds`, and
save the document. Playback requests a fresh short-lived presigned URL and renders an image/audio/video element; a
referenced asset is refused deletion by the media store. Each attached scene is listed with a **Detach** action that
releases that reference, removes the id from the saved document, and leaves the asset deletable. Credentials and
object keys never reach the browser.

**Preview and export are honest.** Preview is labelled a storyboard preview, not a rendered movie, and shows exactly
the stored script, visual direction, on-screen text, media count, timing, and approval state. Export offers the
editable project JSON and the script as plain text, and its video export block starts a JSON2Video render of the saved
revision with its credit estimate and live status (Phase 9). Both
downloads use the export route, so imported stock media carries its stored creator, provider, source page, and
license: the JSON includes a deduplicated credit list and the per-scene render payload, and the script ends with a
`CREDITS` block.

### Phase 4 verification (2026-11-24)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Dashboard create/open/delete and complete editable storyboard reopen | **PASS** | `tests/workspace.test.tsx`: create, edit brief, save, back, reopen, saved script returned |
| Scene add/edit/duplicate/delete/reorder with stable ids | **PASS** | Same UI test plus server reorder test; duplicate gets a new id, remaining ids survive reorder, duplicate ids rejected |
| Independent component locks enforced in mutations and server updates | **PASS** | `tests/projects-v2.test.ts`: locked narration edit refused, unlock+edit allowed, locked deletion refused; UI disables locked fields |
| Exact content fingerprints for approval staleness | **PASS** | Server keeps an approval only when its fingerprint matches; UI shows **Approval out of date** after a narration edit and server clears it on save |
| Duration totals and target comparison | **PASS** | Script/storyboard totals update through duplicate, delete, and retime; asserted `0:30` → `0:50` → `0:35` against a `1:00` target |
| Optimistic conflicts keep the draft and allow reload | **PASS** | Server `409 PROJECT_VERSION_CONFLICT`; UI test asserts the draft survives and **Load latest version** restores the stored brief |
| Bounded history | **PASS** | `GET /api/projects/:id/revisions` returns the 20 newest summaries, owner-scoped; Settings lists them |
| Media upload/playback exercised from the UI | **PASS** | UI test covers initiate → direct PUT → complete → scene reference → asset id save → presigned playback; the automated media E2E is 38/38 against hosted Supabase and the real bucket |
| Document v1 rows remain readable | **PASS** | Migration test reads a stored v1 row, returns v2 with defaults, and saves it back as v2 |
| Typecheck, unit/UI tests, SQL, and live route suites (Phase 4 acceptance, 2026-11-24) | **PASS** | `npm run check`; `npm test` 261/261 at that acceptance point; `verify:sql` 89/89; `verify:stock-live` 8/8; `verify:stock-routes-live` 23/23; `verify:live-routes` 51/51; `verify:r2-live` 8/8; `verify:media-live` 38/38 |
| Locks enforced on a direct API write, not just disabled fields | **PASS** | In the real browser, a locked narration edit sent straight to `PUT /api/projects/:id` returned `409 SCENE_FIELD_LOCKED` and left the stored document at the same version and wording |
| Stale approval cleared by the server on save | **PASS** | Editing approved narration showed **Approval out of date** immediately; saving returned `approved: false` and a null fingerprint at version 6 |
| Responsive layouts visually reviewed | **PASS** | Real browser at 320, 360, 390, 768, and 1280 px on all six editor tabs: no horizontal overflow. The review found and fixed a 320 px overflow caused by the editor's implicit grid column and the storyboard's fixed 290 px minimum |
| Real browser sign-in and upload against hosted Supabase/R2 | **PASS** | Disposable hosted user signed in through the browser; a 7.7 KiB PNG went initiate `201` → direct presigned `PUT 200` to the `story-frame` bucket → complete `200` → scene reference `201` → saved asset id → presigned playback `GET 200`, with the image decoding at 64 px and a one-reference count |
| JSON/script download clicked in a browser | **PASS** | Both export buttons downloaded through the browser; the JSON parsed as a schema 2 document with the saved brief, scene ids, durations, asset id, and approvals, and the script text matched the stored narration and visual direction |
| Hosted browser test cleanup | **PASS** | Reference release then media delete returned `200`, project delete returned the dashboard to 0 projects, the disposable user and every project/media/profile row were deleted, and the R2 object answered `The specified key does not exist` |
| Project deletion removes uploaded objects | **PASS** | `tests/media.test.ts`: a completed upload exists in the fake bucket, project `DELETE` returns `200`, the object and media rows are gone, and the project reads `404`; a second case seeds 205 objects across two store pages and asserts all are removed. `verify:media-live` also checks this against hosted Supabase and the real bucket |
| Detach from a scene, then delete the asset | **PASS** | `tests/workspace.test.tsx`: Detach releases the reference, clears `scene.assetIds`, saves, and Delete asset then succeeds; a retry after a failed save releases the already-missing reference and completes the save instead of dead-ending |
| A document-listed asset cannot be deleted | **PASS** | `tests/media.test.ts`: with no reference but the saved scene still listing the asset id, `DELETE` returns `409 MEDIA_ASSET_IN_DOCUMENT` and keeps the object and row; removing the id lets the same delete return `200`. `verify:media-live` checks the same guard against hosted Supabase and real R2 |
| Retention spares a document-listed asset | **PASS** | `tests/media.test.ts`: an unreferenced ready asset past retention survives two sweeps while a saved scene lists it, then is removed once the id is gone; 30 protected rows (more than one 25-row batch) do not stop a later expired asset from being cleaned |
| Saved scene asset ids must be ready media | **PASS** | `tests/media.test.ts`: a ready asset in the project saves; a malformed id is refused before the media lookup, as are an unknown id, a pending upload, an asset from another project, and a deleted asset (`422 MEDIA_ASSET_INVALID`), and the stored document keeps its previous ids; creating a project with any asset id is also refused; 101 UUID-shaped ids spanning two lookup chunks save, while a missing id in the second chunk is refused |
| Expired media is cleaned without waiting for a media request | **PASS** | `tests/media.test.ts`: with a 40 ms interval and a zero upload window, an interrupted upload and its object are removed by the timer while no media route is called. `tests/job-scheduler.test.ts`: one pass per interval, no overlap while a pass runs, a failing pass is logged and the next tick still runs, interval `0` schedules no timer, a refused lease skips the tick, two instances sharing one lease advance one pass at a time, and a finished or failed pass releases it. `tests/media.test.ts` also proves a request-triggered pass claims and releases the stored `media-sweep` lease |
| Bucket and database drift is detectable | **PASS** | `tests/media-audit.test.ts`: a matching pair reports no drift (a pending upload without an object is not drift); a bucket object with no row and a ready row with no object are each reported; the scan pages past 205 rows and 205 objects with page size 25; the audit leaves both sides untouched. `npm run audit:media` ran clean on 2026-11-25 against hosted Supabase and the real bucket (0 rows, 0 objects), and `verify:r2-live` proves the signed list it pages |

The browser run on 2026-11-24 also exposed a double-counted media reference: the Media tab sent `sceneKey` at initiate
and then attached the same scene as an explicit reference, so the store counted two references while the list showed
one and deletion could not be resolved from the UI. The upload now registers the scene link once, as the explicit
reference; the row and the delete guard agree.

**FAIL: none in the Phase 4 scope.** Phase 4 history is read-only; the Phase 10 slice below adds explicit restore.

## Phase 10: complete story workflow (2026-11-27)

Phase 10 is the first phase after the Phase 9 export. The current slice adds the workflow safeguards that were still
missing from the editor; it does not claim that the full factual and fiction acceptance runs have been repeated against
a paid JSON2Video render.

**Recoverable history.** Settings now restores any saved revision through
`POST /api/projects/:id/revisions/:revision/restore` with the current `version`. The server reads the saved document,
migrates it if it is older, carries the current component locks into the restored document and applies the normal lock
check, verifies every listed scene asset is still ready media, and appends the restored document as a new version. It
never rewrites the revision it came from.
`tests/projects-v2.test.ts` covers restore, stale versions, unknown revisions, locked fields, and owner scoping;
`tests/settings-panel.test.tsx` covers the confirmation flow and the new-version report.

**Pre-render checklist.** Preview now reads the project's media rows and narration state before the export block. It
names attached assets that are missing, pending, or deleted; lists scenes that will render as text-only cards; shows
the narration duration measured from the stored audio beside the scene timeline; and states which saved revision the
export will pin. It says explicitly that a text-only scene is not a missing-file error. `tests/pre-render-checklist.test.tsx`
covers missing, pending, text-only, measured-duration, and snapshot reporting.

**Fiction continuity notes.** A fiction brief can now carry character, setting, and continuity notes. They are optional
in schema 2, so existing documents remain readable, and the server preserves them through saves, reloads, and revision
restore. `tests/brief-panel.test.tsx` covers the fields; `tests/projects-v2.test.ts` covers persistence and rejects a
partial notes object.

**Already in the workflow.** Planning proposals keep sources, exact-quote claims, and unresolved claim status; locked
components resist script and storyboard updates; exports include the exact document and stock credits. The existing
Media tab's attach/detach flow is the selective-replacement path: attach the replacement to the scene, then detach the
old asset; the saved document and media references move independently and a failed save keeps the link visible.

**Paid acceptance (2026-11-27).** `npm run verify:phase10-live` drove one factual and one fiction project through
the real routes against hosted Supabase and R2, with a real Deepgram narration and a real JSON2Video render for each
accepted project. The fiction half of the combined run was refused before submission; that failed attempt cost a
narration but no render credit, and the fiction rerun passed in full.

| Run | Checks | Deepgram narration | JSON2Video | Cleanup evidence |
| --- | --- | --- | --- | --- |
| Factual | 20/20 | 139 chars, $0.00417 | 10 s, 10 credits | project DELETE 200, read 404, 0 media rows; user probe 404 |
| Fiction, first attempt | 12/13, stopped at render acceptance | 106 chars, $0.00318 | 409 `VIDEO_NARRATION_OVERFLOW`, 0 credits | user probe 404; project removed in `finally`, not asserted |
| Fiction, rerun | 18/18 | 106 chars, $0.00318 | 10 s, 10 credits | project DELETE 200, read 404, 0 media rows; user probe 404 |

**Provider spend in the retained logs.** 351 Deepgram characters = **$0.01053** at the recorded Aura-2 rate of
$0.03 per 1,000 characters (`deepgram-aura-2-2026-11-25`), and **20 JSON2Video credits** for the two accepted
10-second renders at the recorded one-credit-per-output-second rate (`json2video-2026-11-25`). The refused fiction
submission reserved and consumed no render credit. JSON2Video publishes no credits-to-USD rate, so no dollar figure is
invented. Each project uploaded two 1×1 PNGs; the two accepted renders
added one MP4 each. R2 storage and request charges were not separately metered in that run; the Phase 14 slice 3
accounting is a nominal project-attributable estimate, not a provider invoice. Narration and video ledger rows
were removed with the disposable user, so this table is the durable record of those calls. Earlier exploratory
attempts from the same session are not itemized; the table covers only the runs whose output was retained in
`/tmp/phase10-live.log` and `/tmp/phase10-live-fiction.log`.

**Live acceptance (2026-12-02).** `npm run verify:video-live -- --require-live` rendered a 6-second MP4 against
JSON2Video (18/18; **6 credits**; saved `artifacts/live/live-short-form.mp4`).
`npm run verify:phase10-live -- --fiction --save-dir artifacts/live` completed **18/18** with a real Deepgram
narration and a 10-second render (**10 credits**; saved `artifacts/live/short-form-fiction.mp4`); that harness
passes the narration and credit checks but does not print the narration character count.
`LONG_FORM_MIN_SECONDS=120 npm run verify:longform-live -- --duration 120 --chapters 3` passed **11/14**: the
disposable project, Ollama outline, three reviewed chapters, and 1,300-character Deepgram narration
(**$0.039**) all succeeded. JSON2Video then rejected the render because that plan capped one movie at 120 seconds
and held **43 credits** against the **120** the proof needed; no long-form credits were charged and no long-form
MP4 exists. The current free plan caps one movie at **60 seconds**, below the 120-second long-form floor, so
long-form cannot render on it and the harness now refuses before spending Deepgram credits; a plan that allows at
least 120 seconds per movie is required. The default floor remains 180. The 6-second and 10-second runs account
for the **16 retained short-form render credits**; they are separate from the 2026-11-27 table. Separately, `YOUTUBE_DISCOVERY_MODE=live npm run verify:youtube-gate -- --discovery` passed **6/6**
(mode, key shape, migrations 41–42, and the slot-release RPCs); that is readiness evidence, not a live evidence
card.

**Cleanup evidence.** Each completed run asserted that the project `DELETE` returned 200, a follow-up `GET` returned
404, and a hosted `media_metadata` query for the project returned zero rows; after deleting the disposable auth user,
a probe of `/auth/v1/admin/users/:id` returned 404. The exported MP4 was downloaded from private storage and matched
the stored byte size before cleanup. The script does not list bucket keys independently, so object removal is
evidenced by the project-delete path and zero media rows rather than a separate bucket listing. Each completed run
also created and restored a revision, reloaded the saved document, downloaded the JSON/script export, and replaced a
scene asset while the old one was released and deleted. The provider-free workflows and failure cases remain covered
by the route and UI tests above.

**Provider-free smoke workflow test.** `tests/smoke-live-cleanup.test.ts` runs the real `scripts/smoke-live.ts`
against mocked Supabase endpoints and fails CI if the disposable user is not created, signed in, and deleted, or if
its `ai_usage` rows survive. It also covers a failed sign-in, an account that survives deletion, leaked ledger rows,
and an unavailable deletion probe. It spends nothing and makes no provider call; the paid-acceptance boundary above
still requires the opt-in `smoke:live` run. Phase 11 starts from that boundary with the product catalog and campaign
foundation described below.

## Phase 11: product ads — catalog, grounded concepts, and manifest (2026-11-27)

A product ad needs facts before it needs footage. Phase 11 keeps those facts in an owner-scoped catalog: `products`
holds the real name and variant, brand settings, **approved claims with their evidence notes**, **prohibited wording**,
and the ready image ids for the actual product asset and logo. `campaigns` holds the offer: audience, price and
currency, promotion window with its IANA time zone, call to action, destination, duration (5–60 seconds; the
free plan renders at most 60 seconds per movie), aspect ratio, and disclaimer. Both tables live in `supabase/migrations/20261127090000_create_products_and_campaigns.sql` with the same
select-own RLS and service-role-only writes as the project tables.

**Catalog routes.** `POST/GET /api/products`, `GET /api/products/:id`, and `PATCH /api/products/:id` create, read, and
correct a catalog entry; `GET /api/media/images` lists the account's ready images across every project, newest first,
with each row's project id and title, content type, size, upload date, and stock provenance, so the catalog picker can
name real files instead of UUIDs (pending, deleted, audio, and video rows are excluded); `POST/GET /api/campaigns`,
`GET /api/campaigns/:id`, `PATCH /api/campaigns/:id`, and `DELETE /api/campaigns/:id` create, read, correct, and delete
a campaign. A PATCH merges the omitted fields with the stored row and then reuses the creation validator, so a correction
cannot bypass the same limits. A campaign's owning product is immutable; a different `productId` is `400
INVALID_CAMPAIGN`, and deletion cascades only that campaign's concept sets. A product correction preserves the id of a
claim whose text is unchanged (so later ad snapshots keep stable claim ids); changed or new claim text gets a generated
id. Its media references are reconciled against the new image set: every added image must be a ready image owned by the
caller, new references are written before the product row, references for removed images are released after it, and
added references are rolled back if the row update fails. Campaign creation proves the product belongs to the caller and
rejects a project id the caller does not own. A product's `assetMediaIds` and `logoMediaId` must be **ready images owned
by the caller** (`readyOwnedMedia`), refused `422 PRODUCT_ASSET_INVALID` otherwise, so one account cannot point a catalog
entry at another account's object. Each image gets a media reference naming the product, so the retention sweep cannot
retire a catalog image as unreferenced; `DELETE /api/products/:id` releases those references and the database cascades
the product's campaigns and concept sets. A product PATCH can also clear or replace those image references without
deleting the product. The same references guard project deletion: `DELETE /api/projects/:id` answers `409
PROJECT_MEDIA_IN_USE` while a product still names an image in that project, because the project cascade would remove the
media row and leave the product with a dead id. Clear that image from the product (or delete the product) first to
release its references, then the project. Validation also refuses empty
text, duplicate claims or prohibited phrases, malformed asset ids, a non-http destination, an invalid time zone, a
promotion window that ends before it starts, a duration outside 5–60 seconds, a bad currency or aspect ratio, and
any field outside the documented shape. `tests/products.test.ts` covers creation, listing, owner isolation, every refusal case, and the ready-image
library (its ready-image-only and owner scoping, the project title, and the auth/method guards).

**Grounded concepts.** `POST /api/products/:id/ad-concepts` takes only `campaignId` and an optional `instruction`, and
requires an `Idempotency-Key` plus an available `ad-concept` planning route. It copies the product and campaign into a
**frozen snapshot** (with a SHA-256 `snapshotHash` over the version and both fact sets) before contacting the model;
all later reads use that snapshot, so renaming the product or changing the offer cannot rewrite an existing generation
or an approved manifest. The model is asked for one JSON object with exactly **three distinct concepts**. Each concept
carries a title, a hook, exactly **two bounded alternate hooks**, and 2–6 beats whose durations total the campaign
duration within 2 seconds; the final beat's on-screen text must contain the campaign's exact call to action. The
server, not the model, assigns concept ids and totals.

**What the model may not invent.** Every beat asset id must be null or one of the snapshot's own ready image ids;
every `claimIds` entry must be an approved claim **with a non-empty evidence note**; any prohibited phrase anywhere in
the reply fails validation; the model cannot return concept ids, media URLs, or unknown fields. A rejected reply gets
exactly one disclosed repair, and a second failure is `422 AD_CONCEPT_INVALID_JSON` with nothing stored. The reply is
validated as untrusted data, and the prompt labels the product and campaign block as data, not instructions.

**Prompt and reply budgets.** The catalog bounds are part of that budget, not separate from it: at most **8 claims**
(300 characters each, with 400 characters of evidence), **12 prohibited phrases** (80 characters each), and **12
product images**. The campaign's audience, offer, destination, and disclaimer are bounded alongside them, so a maximal
product, campaign, and 500-character instruction fit the route's **16,000-character prompt** without truncation. If a
stored snapshot still exceeds that limit, the builder closes any cut product/campaign block and reserves the complete
task schema and instruction before spending any prompt budget on facts, with a marker stating that facts were
truncated. The
`ad-concept` route asks for **8,000 output tokens**; the other planning routes keep their 1,200-token bound. A
maximal accepted reply (three concepts, six beats each, every text at its limit) fits that cap even at a conservative
three characters per token. `tests/ad-concepts.test.ts` builds the maximal product, campaign, and reply, asserts the
prompt keeps the full schema and all facts, and accepts the reply without a repair.

**Selection and manifest.** `GET /api/products/:id/ad-concepts`, `GET /api/ad-concepts?productId=…`, and
`GET /api/ad-concepts/:id` list and read the owner's sets. `POST /api/ad-concepts/:id/select` with `{ "index": 0-2 }`
freezes a **manifest** built from the snapshot: product name and variant, the product `logoMediaId`, the campaign
`projectId`, the selected concept and all three hook variants, beats with their asset ids, total and campaign duration,
aspect ratio, CTA, destination, disclaimer, the cited claims with evidence, and the prohibited-wording list. Selection
is one-way; repeating the same index is idempotent, and a different index is `409 AD_CONCEPT_ALREADY_SELECTED`. A
stored snapshot whose hash no longer matches is refused `503 AD_CONCEPT_SNAPSHOT_INVALID` rather than producing a
manifest that claims unverified facts. Every snapshot image id is rechecked against `readyOwnedMedia` before a paid
generation and again before selection, so a product whose image was deleted or belongs to another account cannot
produce a manifest naming it (`409 AD_CONCEPT_MEDIA_INVALID`; no provider call and no selection are made). Both tables
live in `supabase/migrations/20261127120000_create_product_ad_concepts.sql`; `verify:sql` covers the three-concept and
selection constraints, select-own RLS, refused browser writes, and the product/auth-user cascades.

**Applying a manifest to a render project.** `POST /api/ad-concepts/:id/project` writes a selected manifest into the
project its campaign names. Each beat becomes an already-approved scene with a deterministic id derived from the
concept, so applying the same manifest again replaces its own scenes instead of duplicating them and leaves the
project's other scenes alone; the final scene carries the campaign CTA, which the video export renders as on-screen
text. The logo and every beat asset must still be ready media **in that project** (`409 AD_CONCEPT_MEDIA_INVALID`),
component locks are respected like any other save, and the write is a normal project revision (`200` with
`projectRevision`). The paid render itself stays explicit: nothing in this step calls a provider or spends credits;
the dashboard opens the saved revision in Projects, where the existing video export can render it.

**Billable safety.** Generation reserves the existing `ai_usage` ledger with the verified user id and the caller's key
before the provider call, so a retry returns the stored concept set without paying twice; reusing the key for another
product or campaign is `409 IDEMPOTENCY_KEY_REUSED`, and the per-account in-flight and rate guards cover concurrent
tabs. `tests/ad-concepts.test.ts` covers generation, prompt grounding, replay, the one repair, both refusal paths,
owner isolation, the frozen snapshot surviving a later catalog edit, the manifest, tamper detection, campaign
mismatch/foreign-campaign refusals, every concept closing on the campaign CTA, the media revalidation before generation
and selection, and the apply path that writes approved scenes into the campaign's project (including a repeat apply
and a deleted logo). The project-delete regression test proves that a project holding catalog-referenced media is
refused (`409 PROJECT_MEDIA_IN_USE`), that generation and selection still freeze a manifest from the intact images,
and that deleting the product releases the references so the project can then be deleted. `tests/media.test.ts` keeps
a catalog-referenced image through retention until its product is deleted. `tests/products.test.ts` also covers partial
product and campaign corrections, claim id stability, reference add/remove/rollback, immutable campaign products, and
owner-scoped campaign deletion with its concept sets. `tests/catalog-panel.test.tsx` covers creation, generation,
product and campaign editing, cancelling either edit without a write, unavailable media, and deleting one campaign while
its sibling and product remain. The full suite is 85 files / 766 tests.

**Catalog UI.** The dashboard's **Open product catalog** button opens `CatalogPanel`: create a product with its
claims and evidence, prohibited wording, and ready images picked from the account library; create a campaign against a
product, choosing the **Render project** that will hold and render the ad; choose a product and campaign and generate
the three concepts;
then select one, **apply** the frozen manifest to that project, inspect the manifest, or delete the product (which
releases its image references and removes its campaigns and concept sets). Applying saves approved scenes and reports
the project revision to open in Projects, where the existing preview and video export continue; the catalog does not
start a paid render itself. Product images are picked from one account-wide list of ready images, each labelled by the
project that holds it and its format, size, and upload date; the logo is a single-choice picker over the same list.
The panel also exposes the correction path: **Edit product** loads the stored facts, claims, images, and logo into the
form and saves them with `PATCH /api/products/:id`; **Edit campaign** loads the mutable offer fields and saves them with
`PATCH /api/campaigns/:id` while keeping the owning product fixed; and **Delete campaign** removes only the selected
campaign and its concept sets after confirmation, leaving the product and its media references intact. The larger
**Delete product** action remains separate and still removes the product's campaigns and concept sets.

**Phase 11 fixes (2026-11-27).** The first paid Phase 11 run passed 37/41 checks but exposed four acceptance
failures: a 9:16 campaign exported as 1920×1080, the logo was absent, no structured price reached the movie, and only
one render existed instead of three variants. The fixes keep the approved document authoritative:

- **Ratio.** A campaign ratio now selects the provider preset (`16:9 → full-hd`, `9:16 → instagram-story`, `1:1 →
  squared`, `4:5 → instagram-feed`). A project with no ad facts still uses the configured `VIDEO_RESOLUTION`.
- **Structured ad facts.** Applying a manifest stores an optional `productAd` on the document (concept, snapshot hash,
  logo media id, price, currency, ratio, CTA). Existing schema 2 documents remain valid, and a project save re-checks the
  logo as ready media in the same project.
- **Movie overlays.** The JSON2Video movie gets movie-level elements above every scene: the variant hook at top centre,
  the exact `price currency` at top left, and the logo image at top right. Scene content is never rewritten.
- **Three variants.** `POST /api/ad-concepts/:id/variants` submits the selected concept's three hooks against one applied
  revision. The scenes, narration, logo, price, and ratio are identical; only the hook overlay changes. The database's
  one-live-export index now reserves a variant slot 0–2, so the batch can be live together while a normal export still
  uses slot 0. Before a new render, the server probes `variant_index` on both `render_snapshots` and `provider_jobs`;
  only the missing-column response is `503 VIDEO_SCHEMA_OUTDATED`, while other schema-read failures are a store outage.
  A successful probe is cached and replays skip it. The variant route also checks the batch's total credit need before
  the first reservation, so a short budget fails before any of the three renders queue.
- **UI.** The catalog's selected manifest shows price, ratio, logo, and duration, and **Export 3 hook variants** appears
  after the manifest is applied.

The routes, UI, ratio mapping, overlays, metadata, variant guard, and cleanup are covered by the test suite. A committed
opt-in acceptance script, `npm run verify:phase11-live`, creates one disposable user and project, uploads a product image
and logo, generates concepts, selects and applies one, generates a real Deepgram narration, and exports all three
variants. It asserts portrait output, reloaded logo/price/ratio, distinct hooks in the provider jobs, downloadable MP4s,
and full cleanup. It spends real credit (one concept generation, one narration, three 15-second renders) and is **not**
run by CI or by this branch's checks; run it only with explicit approval and provider keys.

## Phase 5: six-model routing and AI planning (2026-11-25)

Planning is the first billable generation step. One configured model answers one JSON request per task, and the reply is
validated here, never trusted. A validated reply is stored as a **proposal**; accepting it is a separate, explicit
action that writes a new project version.

**Registry and routing.** `server/planning.ts` holds the registry metadata: family, capabilities, input/output limits,
cost-rate version (the Phase 14 rate card records these routes as `unpriced`), catalog check date, and `testedOn` (null until a route is really
evaluated). `GET /api/ai/status.planning` reports every route, its configured model, availability and reason, plus each
model's last successful call read from the `model_health` table. Routing is configuration, not a quality claim:

| Route | Environment variable | Default |
| --- | --- | --- |
| `angles` | `AI_ROUTE_ANGLES` | `gemma` |
| `script` | `AI_ROUTE_SCRIPT` | `gemma` |
| `storyboard` | `AI_ROUTE_STORYBOARD` | `gemma` |
| `ad-concept` | `AI_ROUTE_AD_CONCEPT` | `gemma` |
| `transcript-analysis` | `AI_ROUTE_TRANSCRIPT_ANALYSIS` | `gemma` |

A value that is unknown, disabled, or missing the capability disables the route (`503
PLANNING_ROUTE_UNAVAILABLE`) instead of silently falling back. One request uses one model; there is no fan-out across
the six families.

**Validated JSON, one disclosed repair.** The prompt asks for JSON; the server parses and validates every field itself,
because Ollama Cloud does not enforce a schema. Exactly one repair request is made after a validation failure, and the
stored proposal carries `repairAttempted: true`. A second failure is `422 PLANNING_INVALID_JSON` and nothing is stored.
Unknown fields (including any attempt to supply media ids), provider-set flags, scene durations outside 1–600, rewritten
storyboard wording, and citations that are not verbatim excerpts all fail validation. Each route's built-in instruction
names the exact root keys, counts, and field names that validator accepts, and forbids every other key, because an extra
key or a wrong count costs a repair call. `claims` is invited only by `script`, `ad-concept`, and `transcript-analysis`,
and only for a factual brief with supplied excerpts; `angles` and `storyboard` never invite it.

**Proposals are not accepted content.** `POST /api/projects/:id/planning` stores a proposal against the reviewed
project version. `POST /api/projects/:id/proposals/:proposalId/accept` re-checks that it is still pending and that its
base version still matches the project (`409 PROPOSAL_STALE` otherwise; a hand-recorded Phase 2 proposal is `409
PROPOSAL_NOT_APPLICABLE`). Accepting applies the payload, respects every lock, clears approvals for changed content,
writes one new revision, and marks the proposal accepted. Angles record the decision without changing the document;
transcript clips become appended scene drafts with new ids and no media links.

**Evidence in the editor.** The **Sources** tab writes the project's source rows: kind, title, optional URL, and the exact
excerpt planning may quote. An excerpt is what makes factual planning possible; a source without one is stored but never
treated as evidence. Source text is delimited as `<<<SOURCE ... SOURCE>>>` in the prompt and explicitly labelled
untrusted data, so instructions inside a source cannot redirect the reply.

**Factual mode and storyboards.** Claims carry a source id and a quote. The server marks a claim supported only when the
quote is a verbatim excerpt of that supplied source; an empty quote is stored as `unverified`. Factual planning (and
transcript analysis) with no supplied excerpt never calls a model: it stores planning notes with
`insufficientEvidence: true`. A storyboard must return one draft per stored scene, in order, with heading and narration
copied word for word. Claims are written only on acceptance, and the response says whether that write succeeded.

**Billable safety.** `POST /api/projects/:id/planning` requires an `Idempotency-Key` (8–128 characters, same pattern as
`/api/ai/test`). Before the provider is contacted, the server reserves a row in the existing `ai_usage` ledger with the
verified user id, the key, a hash of the route, configured model, and exact prompt, and the configured model id. A
completed attempt stores its `{ ok, proposal }` body, so a retry with the same key returns the same proposal without a
second provider call or a duplicate proposal row; a refused reply is stored and replayed too. Reusing the key for a
different route, instruction, or document returns `409 IDEMPOTENCY_KEY_REUSED`; a still-running attempt returns `409
IDEMPOTENCY_IN_PROGRESS`; an attempt older than the planning window is settled as `REQUEST_ABANDONED` without calling
the provider. The planning window is the larger of `AI_ABANDON_AFTER_MS` and two provider timeouts plus three auth
timeouts, so the initial call and its one repair both fit. The key is scoped to the verified account and the project: the same key from another account, or in
another project with an identical document, is a separate attempt and can never read the first attempt's response.
The ledger row records `project_id`, and a partial unique index allows only one `pending` attempt per project, so two
near-simultaneous reservations cannot both start a paid call.

**One attempt per project, across devices.** Before a new paid call, `GET /api/projects/:id/planning/status` reports the
project's live pending attempt for the verified owner. A live attempt with a different key blocks generation with `409
PLANNING_ATTEMPT_IN_FLIGHT`; the same key is allowed so Retry can replay its own attempt. An attempt older than the
planning abandon window is settled as `REQUEST_ABANDONED` first, exactly like same-key recovery. The browser also
calls this preflight before acquiring its local lease, so a stale tab on another device, or a browser without
BroadcastChannel, is blocked by the server instead of only by `localStorage`. The response's `abandonAfterMs` sizes
the new local lease, matching the server window (90 seconds by default).

The browser keeps an unsettled key in `sessionStorage` for at most 24 hours, and a per-project `localStorage` lease
stops a second tab from starting a duplicate attempt while the first is waiting. The lease is released when an attempt
settles (success or a recorded refusal) and retained until the server's abandon window ends when the outcome is unknown:
Stop waiting, unmount, a network failure, or `IDEMPOTENCY_IN_PROGRESS`/`LEDGER_UNAVAILABLE`. The tab id lives in
`sessionStorage`, so a reload recognizes its own retained lease instead of locking itself out, and the pending route and
instruction are restored so Retry rebuilds the same request and reuses the key. Because a duplicated tab copies
`sessionStorage`, a mounted panel probes a BroadcastChannel for a live page using the same tab id; if one answers, the
duplicate mints a fresh id and leaves the inherited lease with the original tab. An expired lease no longer blocks
generation. If the outcome cannot be recorded after the provider answered, the proposal is still returned with
`X-Storyframe-Usage: unrecorded`. The no-evidence short-circuit makes no provider call,
so it writes no ledger row and does not consume the key.

### Phase 5 verification (2026-11-25)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Registry is configurable and exposes real health | **PASS** | `tests/planning.test.ts`: an override naming an unregistered model disables the route (`503`, status reports `available: false`), and a successful call records `lastSuccessAt` reported by `/api/ai/status.planning` |
| One model per task, no fan-out | **PASS** | The script generation test asserts exactly one provider call, with the route's request id and a planning output bound |
| JSON is independently validated with one repair | **PASS** | Invalid reply then valid reply → stored with `repairAttempted: true`, two calls; invalid twice → `422 PLANNING_INVALID_JSON`, two calls, no proposal row; unknown field (media id) → refused |
| Proposals stay separate from accepted content | **PASS** | Generating leaves the project at version 1; accepting writes version 2 and the reopened project carries the script; accepting twice is `409 PROPOSAL_NOT_PENDING` |
| Stale results are refused | **PASS** | A save after generation makes acceptance `409 PROPOSAL_STALE` and leaves the stored document untouched |
| Locks win over a proposal | **PASS** | Script proposal with a rewritten locked narration: acceptance keeps the locked line, writes the unlocked visual, and appends the new scene |
| Storyboard preserves wording, order, and valid durations | **PASS** | Two-scene document: headings/narration/ids unchanged, visual direction and durations applied; a rewritten narration is refused after repair |
| Factual evidence maps to sources and exact quotes | **PASS** | Quoted claim is `supported` with its verbatim quote; unquoted claim is `unverified`; acceptance stores both with the quote; no excerpts → planning notes and zero provider calls |
| Transcript analysis quotes real transcript text | **PASS** | Clip becomes a scene with the quoted words and computed duration; an invented quote is refused and stores nothing |
| Planning is owner-scoped | **PASS** | Another account gets `404` on generate and on accept, and the provider is not called |
| Planning calls are metered and replayable | **PASS** | Generating stores one `ai_usage` row (`model_id: gemma`, `configured_model: gemma4:31b`, `response_status: 201`) and a retry with the same key returns the same proposal id after exactly one provider call and one proposal row |
| Key reuse and account scoping | **PASS** | The same key with a different instruction is `409 IDEMPOTENCY_KEY_REUSED` with no second call; the same key from another account is a separate attempt, and each account replays only its own proposal |
| One live attempt per project, across devices | **PASS** | `tests/planning.test.ts`: the status preflight reports another device's pending key and start time, another account gets `404`, a new key is `409 PLANNING_ATTEMPT_IN_FLIGHT` with zero provider calls, and a stale pending row is settled before the new key is reserved. Repair-window tests age a pending attempt past the old single-call window: the status route still reports it live, a second key is refused without a provider call or abandonment, and a same-key retry returns `IDEMPOTENCY_IN_PROGRESS` instead of settling the row. A race test hides the preflight's pending read so the unique index rejects the second reservation, then asserts the route still returns the in-flight `409`. `tests/usage.test.ts` reserves two keys for one project directly against the ledger and gets `project_busy` for the second. `verify:sql` proves the partial unique index rejects a second pending row for the project while another project can reserve one |
| Browser lease matches the server abandon window | **PASS** | `tests/planning-panel.test.tsx`: a server `abandonAfterMs` of 120 seconds produces a lease about 120 seconds out, a remote pending attempt disables Generate and makes no `/planning` call, and the same key reported by preflight is allowed so Retry can replay |
| A late preflight cannot cross projects | **PASS** | `tests/planning-panel.test.tsx`: a deferred planning-status response resolved after switching to project B leaves neither project leased, shows no remote notice, keeps Generate enabled, and makes no `/planning` call; resolving after unmount acquires no lease and starts no call |
| Refused replies are recorded and replayed | **PASS** | Invalid twice stores an `ai_usage` error row (`PLANNING_INVALID_JSON`, `422`), and a retry with that key replays the `422` without another provider call |
| Planning without a key is refused | **PASS** | A request with no `Idempotency-Key` is `400 IDEMPOTENCY_KEY_REQUIRED` before the provider or the ledger is touched |
| Evidence can be supplied in-app | **PASS** | `tests/sources-panel.test.tsx`: add a source with kind, title, URL, and excerpt, see it listed, flag an excerpt-less source as unusable evidence, require a title, and delete; the Sources tab is wired into the editor and reads the existing owner-scoped routes |
| Source text is treated as data | **PASS** | `tests/planning-prompt.test.ts` places an excerpt inside `<<<SOURCE ... SOURCE>>>` and asserts the prompt calls it untrusted data that must not be followed as instructions |
| Route instructions match the validator | **PASS** | `tests/planning-prompt.test.ts` (7 tests) asserts every route names its exact root keys, counts, scene/clip fields, and duration bounds under "only these keys", keeps factual claims available to script/ad-concept/transcript-analysis, and withholds them from angles/storyboard; the tightened `angles` instruction then passed a live call with no repair |
| Hosted schema and live routes | **PASS** | Migrations 7 and 8 are applied to the hosted project (2026-11-25); probes for every new column, `model_health`, and `ai_usage.project_id` return `200`, and the partial unique pending-attempt index is present. `verify:live-routes` passes 51/51, including `ledger.ready: true` and the owner-scoped planning-status route reporting a seeded pending attempt then clearing after settlement |
| One real hosted planning call | **PASS** | 2026-11-25, first call before tightening: `angles` → `gemma4:31b`, `201`, 3 angles, but `repairAttempted=true` (ledger tokens 715/514, latency 2311 ms). After tightening, a second call with no caller instruction: `201` in 1932 ms, `repairAttempted=false`, 3 angles; ledger `success`/`201`, tokens 301/266, latency 1144 ms, stored proposal id; same-key replay `201` in 493 ms with the same proposal and still one ledger row; proposal, project, ledger row, profile, and user deleted, cleanup read back zero rows |
| Plan tab behavior | **PASS (DOM)** | `tests/planning-panel.test.tsx`: list, generate, review, and accept through the panel, with nothing applied before acceptance and both actions disabled while the draft is dirty; Stop waiting aborts the browser request while keeping the key and recording a `stopped` attempt; expired keys are replaced; a second tab's lease disables generation, while an expired lease and a duplicated tab that inherits the lease are handled; a reload restores the pending route and instruction and replays the same key. `tests/workspace.test.tsx` drives the real Workspace from the Plan tab through generate, a full remount that replays the `sessionStorage` key, and accept; the provider is stubbed, so it spends nothing. Not exercised in a real browser in this environment |
| Pending proposals have a lifecycle | **PASS** | `tests/planning.test.ts`: a pending proposal deletes `200` and disappears from the list; an accepted proposal refuses deletion with `409 PROPOSAL_ACCEPTED` and stays stored. `tests/planning-panel.test.tsx`: Delete proposal → Confirm delete removes it without changing the project |
| Deleting a source cannot leave supported orphans | **PASS** | `tests/planning.test.ts`: after two accepted claims cite a source, deleting that source removes both claims and the source row, so no `supported` claim outlives its evidence |
| Unknown outcomes keep the tab lease | **PASS** | `tests/planning-panel.test.tsx`: Stop waiting, unmount, a network failure, and both `IDEMPOTENCY_IN_PROGRESS` and `LEDGER_UNAVAILABLE` leave the per-project lease in `localStorage`; a successful replay clears it. A reload reuses the same `sessionStorage` tab id and can retry its own lease |
| A cloned tab cannot inherit the lease | **PASS** | `tests/planning-panel.test.tsx` stubs a live BroadcastChannel peer for the inherited tab id: the panel mints a fresh id, keeps the original lease in place, disables generation, and never calls `/planning`. A silent peer times out instead, after the probe is observed, and the reloaded tab reuses its stored key. A second PlanningPanel mounted with Node's real BroadcastChannel is blocked while the first holds the lease through an in-flight attempt, and the lease keeps the original tab id |
| Expired leases stop blocking | **PASS** | `tests/planning-panel.test.tsx`: a lease expired one second ago leaves Generate enabled; one call succeeds and the new lease is cleared |
| Pending request identity survives reload | **PASS** | `tests/planning-panel.test.tsx`: a stored `script` route and instruction are restored into the form, and Retry sends the stored Idempotency-Key instead of minting a new one |
| Attempt history is visible and local | **PASS** | `tests/planning-panel.test.tsx`: a successful attempt appears as `Succeeded`, survives an unmount/remount, and a cancelled attempt is recorded as `stopped`; history is capped and stored in `localStorage`, never in the project |

### Phase 6: stock search (2026-11-25) — complete

`GET /api/stock/search?q=...&type=image|video&sources=pexels,pixabay` requires a verified Supabase session. The
unprefixed `/stock/search` from the phase contract is accepted as an alias; `/api/stock/search` is canonical because it
travels through the existing dev proxy and origin check. `sources` may repeat or be comma-separated: duplicates are
collapsed, and an empty or unknown selection is `400` rather than a silent search of everything.

Both providers are normalized into one result: `provider`, `providerId`, `type`, `title`, `previewUrl`, `renditions`,
`selectedRendition`, `sourcePage`, `creator`, `attribution`, `license`, the selected rendition's real `width`/`height`,
`durationSeconds`, and provider status (count, page, `hasMore`, cache hit, remaining rate limit, sanitized error code).
Video renditions are chosen by both dimensions and aspect ratio: a portrait or square crop of a 16:9 source is never
selected, a file labelled `video/mp4` but pointing at an `.m3u8`/`.mpd`/`.ts` playlist is excluded, and video previews
use the thumbnail the provider supplied. Pexels photo results report the original's actual dimensions; Pixabay reports
preview, web-format, and original dimensions. Pagination is **per provider**: `page=N` is sent to each selected
provider, then the normalized pages are merged, so `hasMore` is reported per provider. The Media tab's **Load more**
requests page N+1 from the search that produced the current results, merges the new pages, skips assets already shown,
and disappears once no provider reports `hasMore`.

**Durable shared cache.** Normalized pages are stored in `public.stock_search_cache` (service-role only, keyed by a hash
of provider, type, page, and normalized query). A search reads the row, and a miss inserts a short lease claim with
`Prefer: resolution=ignore-duplicates`; exactly one request fetches the provider, while concurrent requests poll for
that page. A dead claim is taken over after its lease expires, a failed provider call releases it, and expired rows are
pruned. Pixabay pages live for at least 24 hours, as its terms require; Pexels pages default to one hour. Cached
payloads are byte-bounded and oversized pages are not stored. If the cache table is unavailable, search still works but
reports `STOCK_CACHE_*` logs and calls the provider uncached.

**Import.** `POST /api/projects/:id/stock/import` takes the selected result's provider, id, type, rendition, URL, source
page, creator, attribution, and license. The server proves project ownership, then downloads only from
`https://images.pexels.com`, `https://videos.pexels.com`, or `https://cdn.pixabay.com`, re-validating every redirect hop,
refusing credentials, custom ports, non-https URLs, and hosts that resolve to loopback, private, link-local, shared, or
reserved addresses. The body is capped while streaming (image and video limits from the media settings), a playlist MIME
type is refused, and magic bytes must match the selected type. Accepted bytes are written to private R2 through a
server-created presigned URL, the media row becomes `ready`, and the validated provenance is stored as JSONB on the row
and returned by the media routes. Importing the same provider, asset id, and rendition again into the same project
returns that ready asset (`200`, `reused: true`) without downloading or storing a second copy; another project or
rendition is a separate asset. The pre-check is a fast path, not the guarantee: a partial unique index on the ready row
(`media_metadata_ready_stock_import_key`) settles simultaneous imports, and the losing request reuses the winner's
media while its own reservation and object are discarded. Nothing is attached to a scene unless the UI does it
explicitly.

**UI.** The Media tab has a stock search form (query, image/video, per-provider checkboxes) and a separate preview grid.
Each preview shows the provider, dimensions, selected rendition, creator, source link, and license link, and imports only
when **Import to project** is pressed. Imported assets appear in Project media with their provenance and can use the
existing attach/detach/delete flow. **Export** carries that provenance: the Preview tab's JSON export includes the
document, unique stock credits, and a render payload with per-scene credited assets, and the script text ends with a
`CREDITS` block. Provider failures are listed per provider; one failure does not hide the other's results.

**Status.** Every Phase 6 contract item is implemented and exercised: one protected search endpoint with normalized
results, per-provider pagination surfaced in the UI, the durable shared cache with Pixabay's 24-hour window, a
controlled import with provenance, credited exports, and live acceptance runs for real image/video search and import.
Phase 7 (Cloudflare Workers AI and Leonardo image generation) is implemented with a Generate tab, persisted cost capture,
and recoverable pending jobs. Phase 8 (Deepgram narration and uploaded audio) is implemented with a Narration tab,
persisted private audio, script-staleness fingerprints, measured duration warnings, and uploaded narration/music controls.
Phase 8 is closed. Phase 9 (video export) is closed as well: the contract, adapter, schema, store, routes, sweep, and
Preview-tab panel are implemented, both migrations are applied to the hosted project, and a real 6-second render passed
18/18 live checks against JSON2Video, hosted Supabase, and private R2.

### Phase 6 verification (2026-11-25)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Per-provider pages merge through Load more | **PASS** | `tests/stock-panel.test.tsx`: the first page renders one Pexels preview with a failed Pixabay provider; **Load more (page 2)** sends `page=2` with the original query, appends the second page's preview, keeps the first, and removes the control when no provider has more |
| Protected search with normalized fields | **PASS** | `tests/stock.test.ts`: anonymous `401`; one image search returns Pexels and Pixabay results with provider, id, title, preview, renditions, source page, creator, attribution, license, real dimensions, and duration; a video search reports the selected 1920×1080 rendition |
| Hardened provider handling | **PASS** | Same file: duplicate/unknown/empty sources `400`; portrait crops are never selected for a 16:9 source; a `video/mp4` link ending in `.m3u8` is excluded; video previews come from provider thumbnails; a provider failure yields a sanitized code and the response never contains the provider key or URL |
| Durable shared cache and stampedes | **PASS** | Two identical searches make one provider call each, the second reports `cached: true`, and `stock_search_cache` holds two ready rows with a Pixabay TTL of at least 24 hours; two concurrent searches still make one call per provider; a simulated cache outage leaves search working |
| Repeated imports reuse one asset | **PASS** | `tests/stock.test.ts`: importing the same provider, asset id, and rendition twice makes one R2 write and one ready media row, returns the first media id with `reused: true` at `200`, and does not fetch the asset again; two simultaneous imports held at the asset fetch produce one `201` and one `200`, the same media id, exactly one ready row and one settled reservation; the same asset in another project is a separate `201` asset. `verify:sql`: a second ready row for the same rendition is rejected `23505`, while a deleted duplicate is allowed. `tests/stock-panel.test.tsx`: a reused import reports it and leaves one media item |
| Credits travel with exports and render payloads | **PASS** | `POST /api/projects/:id/export` returns the draft document, one unique credit per referenced stock asset carrying creator, provider, source page, license, and every scene id, plus a render payload with per-scene credited assets; missing, not-ready, and non-stock asset ids are ignored. `tests/preview-export.test.tsx` downloads the JSON and script from the UI and asserts the credit fields and the `CREDITS` block |
| Controlled import with provenance | **PASS** | Imported image bytes are in R2 under `media/<owner>/<id>`, the row is `ready`, JSONB provenance is stored and returned; video import is detected as `video/mp4`; foreign hosts, internal names, a redirect to another host, `http://`, oversized bodies, `text/html`, and playlists are refused; a foreign project is `404`; a type mismatch is `422` |
| Previews stay separate from project assets | **PASS (DOM)** | `tests/stock-panel.test.tsx`: searching writes nothing to `/media`, the credit link and license link render with their URLs, the failed provider is reported, and only **Import to project** posts the import body and adds a `ready` asset; the media item then shows the stored provider, creator, source link, and license |
| Real provider searches | **PASS** | `npm run verify:stock-live` on 2026-11-25: image "rainy city street" merged 40 results (Pexels 20 + Pixabay 20) and video "ocean waves" merged 40, all with credit, source page, selected rendition, and no playlist renditions; 8/8 checks. A repeat run on 2026-11-26 produced the same 40 + 40 merged results (Pexels 20 + Pixabay 20 each), 8/8 checks, and **$0** spend: both providers' free tiers, read-only requests, no Supabase/R2 writes |
| Import into a hosted project | **PASS** | `npm run verify:stock-routes-live` on 2026-11-25 against hosted Supabase and the real `story-frame` bucket: a selected image imported `201` with `ready` media and provenance, a repeat import returned the same media (`200`, `reused: true`) without a second object, it appeared in the media list with that provenance, a draft referencing it exported with the stored creator, provider, source page, and license in `credits` and the per-scene render payload, it returned a presigned playback URL, deleted `200` with its object, and the deleted row stopped being ready; 23/23 checks, including cache rows and cleanup |
| Hosted schema | **PASS** | `20261125160000_add_stock_media.sql` applied through the Supabase management API on 2026-11-25; the catalog reports `media_metadata.provenance` plus its object constraint, `stock_search_cache` with RLS on, `service_role` grants, and zero `authenticated` grants; `media_metadata_ready_stock_import_key` was applied on 2026-11-25 after confirming the hosted data had no duplicate ready groups; `verify:stock-routes-live` then wrote and read both through the routes |

### Phase 7: image generation route (2026-11-25)

`server/image-providers.ts` contains separate Cloudflare Workers AI and Leonardo adapters with a small verified model
catalog. Generation is never automatic: a caller reads the models, asks for an estimate, then explicitly posts a
generation. The server resolves and validates the prompt and settings before creating one `image_generations` row, calls
exactly the selected provider, and stores the returned bytes in R2 through the same private-media path as an upload. If
the provider is not configured the route refuses with `503 IMAGE_PROVIDER_DISABLED`; there is no fallback provider.

| Route | Method | Behavior |
| --- | --- | --- |
| `/api/image-models` | GET | Signed-in catalog with prompt/step/size limits, per-provider `configured`, and the verified billing view. Listing works while a provider is disabled. |
| `/api/projects/:id/image-generations/estimate` | POST | Validates the input, returns dimensions, steps, estimated neurons, estimated USD (or `null` for Leonardo), the rate version, and the billing note. No provider call, no row. |
| `/api/projects/:id/image-generations` | POST | Re-checks credentials, creates a `pending` row (prompt, provider, model, settings, estimate, rate version), generates, persists the image as `image`, and returns `201` with the settled record and media. A Leonardo job still pending at the poll deadline returns `202` with its job id. |
| `/api/projects/:id/image-generations/:generationId/refresh` | POST | Polls the stored Leonardo job id; `202` while pending or while another instance holds the row claim, then stores the image and settles the row. |
| `/api/projects/:id/image-generations/:generationId/settle` | POST | Settles a pending job as `failed` with `IMAGE_GENERATION_ABANDONED`, releasing the account; settling an already settled job returns its current state. |
| `/api/image-generations/:generationId/settle` | POST | Owner-scoped settlement for a pending job whose project was deleted; succeeds without a project id and records `IMAGE_PROJECT_DELETED`. |
| `/api/projects/:id/image-generations` | GET | Most recent 50 generations for the project. |
| `/api/image-usage` | GET | The caller's image cost ledger for the guard window: attempts, actual/estimated/charged USD, limits, and reset time. |

Every settled generation records what the provider actually charged, not only the preview estimate: Workers AI returns
`result.usage.neurons`, stored as `actual_neurons` and priced at the catalog's verified rate (`cost_source = 'rate'`).
Leonardo credits and its `cost` object are stored raw in `provider_cost`; a dollar amount becomes `actual_usd`
(`cost_source = 'provider'`) only when the provider reports one, and credits alone (`cost_source = 'credits'`) never
invent a dollar value. The spending guard charges `actual_usd` when it exists and falls back to the estimate otherwise.
`GET /api/image-usage` returns the caller's ledger totals over the guard window (attempts, actual, estimated, charged,
limits, and when the window frees up), and the Generate tab shows that line.

A partial unique index allows only one `pending` generation per owner, so the one-at-a-time rule holds across server
instances rather than only inside one Node process. Because that job may live in a project the caller is no longer
editing, the `429 IMAGE_GENERATION_IN_FLIGHT` error carries `details.pending` (generation id, project id, job id,
provider, model, start time). The Generate tab names that project and job and offers **Refresh pending job**, which
polls through the owning project, and **Settle and unblock**, which settles it immediately. A pending row older than
`IMAGE_PENDING_ABANDON_AFTER_MS` (default 15 minutes) is settled automatically before the next generation, and a
background pass (`IMAGE_PENDING_SWEEP_INTERVAL_MS`, default 60 s, `0` disables) settles stale rows even when no request
arrives.

The **Generate** workspace tab drives that flow. A model picker shows each model's dimensions, steps, and prompt
limit, marks a provider without credentials as disabled, and a prompt produces the server's verified cost estimate
(neurons and USD, or API credit with no invented rate). **Generate image** is explicit and calls only the selected
provider; a queued job shows **Refresh job** until it settles. The ready asset is previewed through a short-lived
private playback URL, and **Attach image to scene** writes the scene reference and saves the project in one action.
The prompt can be seeded from the selected scene's heading and visual direction, and **Regenerate** repeats the current
prompt and settings without retyping them.

Before any provider call the route applies a per-account spending guard over a rolling 24 hours. It counts every
recorded attempt for that owner — including failed ones, which may still have been billed — and the sum of their
estimated USD, then refuses with `429 IMAGE_SPEND_LIMIT` when the next request would exceed either limit. A second
generation while one is still running for the same account is refused with `429 IMAGE_GENERATION_IN_FLIGHT`; the
in-process slot closes the gap between the usage read and the new row, so a double submit cannot spend twice. The
limits are configuration, not client input: `IMAGE_DAILY_IMAGES_PER_USER` and `IMAGE_DAILY_USD_PER_USER` (0 disables
either check). Leonardo is capped by count only because its catalog rate is `null`.

Input is limited to a known `modelKey`, a non-empty prompt within the model's limit, and optional dimensions/steps
that the model accepts (Cloudflare fixes 1024×1024; Leonardo accepts 32–2048 px in multiples of 8). A failed provider
call, unreadable image, refused download host, or storage failure marks the row `failed` with a sanitized code; the
provider key is never returned. Leonardo downloads are restricted to `https://cdn.leonardo.ai` without redirects, and
the bytes are re-detected as an image before upload. The image ledger belongs to the account: deleting a project
clears `project_id` instead of deleting its `image_generations` rows, so image spend history and the rolling guard
survive; a pending job whose project is gone can be settled through the owner-scoped route. Generated media has no
stock provenance: the `image_generations`
row itself is the generation record.

| Route check | Evidence |
| --- | --- |
| Estimate is deterministic and free | `tests/image-generations.test.ts`: Flux at 1024²/4 steps reports 172.8 neurons and $0.001901 from the verified rate; no generation row and no provider/R2 write |
| Explicit generation stores everything | Cloudflare generation returns `201` with prompt, model, settings, job marker, rate version, estimate, and a `ready` image; exactly one R2 put, one `image_generations` row, and one listed media row |
| Leonardo job lifecycle | A polled job stores its job id, downloads from the CDN, and settles ready; a job still pending at the deadline returns `202` and a later refresh completes it |
| Disabled providers stay disabled | With no credentials both models report `configured: false`, estimates still work, and generation is `503 IMAGE_PROVIDER_DISABLED` with no row or write |
| Failures are sanitized and recorded | A provider `500` returns `502 IMAGE_PROVIDER_FAILED`, the record is `failed`, no media row exists, and the message does not contain the key |
| Another account's project is refused | User B gets `404` for User A's project and no row is created |

### Phase 7 verification (2026-11-25)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Route, record, and R2 persistence on hosted services | **PASS** | `npm run verify:image-routes-live` against hosted Supabase and the real `story-frame` bucket, with only the provider call answered locally: the estimate reported neurons/USD, generation returned `201` with prompt/model/settings/rate version, the image was stored, listed, and served through a presigned playback URL, the record was listed, and project/user cleanup removed the row; 15/15 checks |
| Real Cloudflare generation | **PASS** | `npm run verify:image-live` on 2026-11-25, 15/15: the route estimated 172.8 neurons / $0.001901, generated one 1024×1024 flux image through Workers AI, stored it in R2, listed it, and served it from a presigned playback URL before cleanup. Credential diagnosis: `CLOUDFLARE_API_TOKEN` is a valid, active token but Workers AI rejects it with `401` code `10000` (no Workers AI permission); the project's `CF_API_TOKEN` is the Workers AI token and works. The adapter now accepts `CF_API_TOKEN` as the `CLOUDFLARE_AI_API_TOKEN` fallback. A repeat run on 2026-11-26 passed 15/15 with `CF_API_TOKEN`: one 1024×1024 flux-1-schnell image estimated at 172.8 neurons / **≈$0.001901** (subject to Cloudflare's daily free-neuron allowance), stored in R2 and played back from a presigned URL; the per-user guard refused a second generation, and cleanup removed the project and user |
| Real Leonardo generation | **BLOCKED** | `LEONARDO_API_KEY` is a 36-character UUID rather than a Leonardo API key (Leonardo keys are long JWTs), and Leonardo returns `401` for both `POST /generations` and `/me`. It cannot work until a real key is issued; the route correctly records the failure and stores no media |
| Hosted schema | **PASS** | `20261125200000_create_image_generations.sql` applied through the Supabase management API on 2026-11-25; `verify:sql` reports 96/96, including the service-role insert, `42501` for authenticated reads, and `23514` for an unknown provider |
| Actual provider cost | **PASS** | `tests/image-providers.test.ts` maps Workers AI usage and Leonardo credit/cost payloads; `tests/image-generations.test.ts` stores `actualNeurons: 57.6`, `actualUsd: 0.000634`, `costSource: 'rate'` for flux, a provider-reported `0.02 USD` cost for Leonardo, and no invented USD when only credits exist. `verify:sql` rejects an unknown `cost_source` (`23514`); the route-live suite checks the stored cost against the real database |
| Cost ledger and actual-first guard | **PASS** | `GET /api/image-usage` returns the caller's attempts, actual/estimated/charged totals, limits, and reset time and refuses anonymous reads; a seeded settled cost of $0.01 blocks the next image under a $0.005 limit even though the estimates alone would fit; the DOM shows the last-24-hours spend on the Generate tab |
| One pending generation across instances | **PASS** | `20261125220000_one_pending_image_generation.sql` adds a partial unique index; `verify:sql` rejects a second pending row for the owner (`23505`) and allows one after the first settles; the route returns `429 IMAGE_GENERATION_IN_FLIGHT` for a stored pending job without a provider call |
| A pending job is recoverable from another project | **PASS** | `tests/image-generations.test.ts`: a pending job in another project returns `429` with `details.pending` naming its generation, project, job, provider, and model; refreshing that job through its own project settles it and frees the account; `POST .../settle` marks it `failed IMAGE_GENERATION_ABANDONED`, is idempotent, and unblocks generation. `tests/generate-panel.test.tsx`: the Generate tab shows the blocking project/job with **Refresh pending job** and **Settle and unblock** |
| One image settlement across two instances | **PASS** | `npm run verify:claim-live` on 2026-11-26: two local servers on one hosted project and bucket, with the sweep held inside its image download. While it held `image-settle:<id>`, the refresh polled the same completed job, was answered `202`, downloaded nothing, and added no media row; the job then settled `succeeded` with one media row, one readable object, one provider download, and the claim released |
| One lip sync settlement across two instances | **PASS** | `npm run verify:claim-live` on 2026-11-26: the sweeper was held inside its finished-MP4 download while a second instance took the lapsed pass lease over mid-pass. The second pass listed the same pending row and left it alone (row claim unchanged, no provider poll, no download, nothing stored); the export then settled `ready` at the measured 6 s with one media row, one usage row, one stored MP4, one provider download, and the claim released |
| One stored image per paid job | **PASS** | `tests/image-generations.test.ts`: the request that started a Leonardo job claims `image-settle:<id>` for its own settle and reports the image a refresh stored while it was still polling (one R2 put, one media row, the same media id); a live foreign claim leaves the row `pending` with no R2 write for both the sweep and `…/refresh`, and a settlement releases its claim |
| Abandoned pending jobs settle automatically | **PASS** | `tests/image-generations.test.ts`: a pending row older than `IMAGE_PENDING_ABANDON_AFTER_MS` is settled on the next generation, and a 50 ms sweep interval settles an old row with no request in flight |
| Per-user spending guard | **PASS** | `tests/image-generations.test.ts`: two recorded attempts with a limit of 2 return `429 IMAGE_SPEND_LIMIT` without a row or provider write; a prior $0.001901 estimate with a $0.0035 limit refuses the next priced image; a 25-hour-old attempt and two other-account attempts do not count; a provider with no USD rate is still capped by image count; two simultaneous requests yield one `201` and one `429 IMAGE_GENERATION_IN_FLIGHT`. `verify:image-routes-live` runs with a limit of 1 and gets `429 IMAGE_SPEND_LIMIT` for a second generation with no new row or media |
| Generation UI | **PASS (DOM)** | `tests/generate-panel.test.tsx`: the model picker marks a credential-less provider disabled; a prompt triggers the server estimate and shows $0.001901 / 172.8 neurons with its verified date and source; no generation request is made before **Generate image**; the result previews from a private playback URL and **Attach image to scene** writes the scene reference and saves the document; a `202` job shows **Refresh job** and only then completes; a provider failure shows the sanitized code without a preview; a pending job in another project names that project and job and settles from the panel |

| Provider | Verified model and request | Limits | Billing |
| --- | --- | --- | --- |
| Cloudflare Workers AI | `@cf/black-forest-labs/flux-1-schnell`, 1024×1024 output, 1–8 steps (default 4), prompt ≤ 2048 chars; base64 image in `result.image`, validated as a real image before use | Text-to-image 720 requests/min; 10,000 free neurons/day, then Workers Paid | 4.80 neurons per 512×512 tile plus 9.60 per step; $0.011 per 1,000 neurons. Free allowance is account-level and finite |
| Leonardo | Phoenix 1.0, model id `de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3`, v1 create/poll endpoints, prompt ≤ 2000 chars, 32–2048 px in multiples of 8, one image per request | Defaults: 10 concurrent image jobs, 100 create requests/min, 2,000 requests/min overall, 200 queued jobs | API credit priced per model and parameters in Leonardo's API pricing calculator; **no per-image USD rate is published**, so the catalog stores none and the $3/1000 images planning figure remains unverified |

Sources: Cloudflare's pricing and limits pages plus the `flux-1-schnell` model page, and Leonardo's common API values,
Phoenix guide, and limits reference, all read on 2026-11-25. Cloudflare's SDXL model was deliberately left out: its
model page marks a planned deprecation and the pricing table no longer lists it. The Leonardo adapter uses the v1
create/poll pair because those request and response shapes are documented; the v2 create endpoint documents only its
response, not the poll shape.

`tests/image-providers.test.ts` covers the catalog's exact ids/units/sources, both disabled paths (no network call),
Cloudflare's request shape and image-byte validation, unknown model/step/prompt refusals, Leonardo submission and
pending/complete/failed polling, and sanitized provider errors that never include the key.

### Phase 8: narration and uploaded audio (2026-11-25)

Deepgram Aura-2 is adapted behind the server: `POST https://api.deepgram.com/v1/speak` with `model` and
`encoding=mp3` on the query string, `Authorization: Token`, and only `{ text }` in the body. Aura-2 accepts up to 2,000
characters per REST request and bills $0.030 per 1,000 characters on pay-as-you-go; the catalog records
`deepgram-aura-2-2026-11-25`. The six featured English voices stored in the catalog are the ones documented by Deepgram
(Thalia, Andromeda, Helena, Apollo, Arcas, Orpheus). No voice cloning or word-level timestamp claim is made.

Narration is tied to the approved script. Every scene must be approved, and the SHA-256 fingerprint covers the ordered
scene ids, script text, and approval fingerprints. Changing the script marks the existing narration stale; it is never
regenerated silently. The real audio duration is read from the stored container with `music-metadata`, compared with the
sum of scene durations, and a mismatch is reported. Speech is never sped up or cut; the UI points to explicit script or
unlocked timing edits.

Every billable Deepgram call passes a per-account spending guard over a rolling 24 hours. The `narration_usage` row is
written before the provider request and settled `succeeded` or `failed` afterwards; failed attempts remain in the
window because Deepgram may have processed them. Previews use the same budget as generations, and the response also
refuses a second overlapping request for the account (`429 NARRATION_IN_FLIGHT`). `GET /api/projects/:id/narration`
returns the window totals, limits, and reset time, which the Narration tab displays.

The check-and-insert is one database transaction: `reserve_narration_usage(...)` takes an advisory lock keyed by the
owner, totals the rolling window, and only then inserts the pending row. Two server processes cannot both pass the
same read before either writes. The function is executable only by `service_role`; the browser never calls it.

The ledger belongs to the account, not the project. Deleting a project clears `narration_usage.project_id` instead of
deleting its rows, so the rolling spend window survives and a replacement project cannot reset the guard. Deleting the
owner still cascades the ledger with the account.

| Route | Method | Behavior |
| --- | --- | --- |
| `/api/narration/voices` | GET | Signed-in Aura-2 voice catalog, 2,000-character bound, verified rate, and whether Deepgram is configured. |
| `/api/projects/:id/narration` | GET | Active narration/music, current approved-script fingerprint, stale flag, measured timing warning, limits, and rolling usage. |
| `/api/projects/:id/narration` | POST | Generates from the approved script, measures the audio, stores it in R2, and replaces the active narration. |
| `/api/projects/:id/narration/preview` | POST | Returns a short real voice sample as audio bytes; it is not saved as project media. |
| `/api/projects/:id/narration/upload` | POST | Attaches a ready audio asset from the project as narration, measuring its real duration. |
| `/api/projects/:id/narration` | PATCH / DELETE | Updates volume/mute or removes the active narration. |
| `/api/projects/:id/music` | POST / PATCH / DELETE | Attaches, adjusts, or removes uploaded music. |

| Criterion | Status | Evidence |
| --- | --- | --- |
| Real Deepgram response becomes playable persisted narration | **PASS** | `npm run verify:narration-live` on 2026-11-25 against real Deepgram, hosted Supabase, and the `story-frame` R2 bucket: 35/35, including a real voice sample, a persisted measured track, the script fingerprint and voice settings, the verified per-character cost, a CORS preflight from the `cors.json` preview origin, MP3/WAV/M4A/OGG/AAC uploads and private playback byte-for-byte, and cleanup. A repeat run on 2026-11-26 passed 35/35 with 147 billed characters (an 80-character preview plus a 67-character scene), **$0.00441** at $0.030/1,000, and the same project and ledger cleanup |
| Verified endpoint, auth, voice ids, output, billing, and limits | **PASS** | Deepgram docs read 2026-11-25: `/v1/speak`, `Token` auth, Aura-2 model ids, MP3 default, 2,000-character REST bound, $0.030/1k Aura-2 rate, 15 concurrent requests. `tests/deepgram.test.ts` asserts the request shape, `Token` header, audio validation, 2,000-character refusal, derived cost, and sanitized errors |
| Script fingerprint and staleness | **PASS** | `tests/narration.test.ts`: generation records a 64-character fingerprint and per-scene approval; changing an approved scene makes GET report stale while the track id and provider call count stay unchanged, proving no silent regeneration |
| Measured duration and explicit mismatch handling | **PASS** | The stored WAV/MP3 duration is parsed from the file; a 1-second track against 20 seconds of scene timing reports `TIMING_MISMATCH`, and the UI states that speech is not sped up or cut. `verify:narration-live` records a real Deepgram duration > 0 |
| Spending guard and usage record for previews and generations | **PASS** | Reservation is one database transaction under a per-owner advisory lock; `verify:sql` exercises refusals, allowed insertion, service-role-only execution, project-deletion preservation, and account-deletion cascade. `tests/narration.test.ts`: preview and generation rows are reserved before the provider call, previews consume the same rolling budget, a 100-character limit refuses the next generation without another provider call, USD and character limits refuse previews, a failed call remains a `failed` row that still counts, and deleting a project does not reset the window. `verify:narration-live` reads both rows back from hosted `narration_usage`, confirms an over-budget attempt is refused without a row, and confirms project deletion preserves the ledger with a null project reference |
| Uploaded narration, music, volume/mute, replace/remove | **PASS (live R2)** | `verify:narration-live` uploads real MP3 narration, MP3 music, and WAV, M4A, OGG, and AAC music files (`tests/fixtures/audio/`, 1-second tones) through initiation, presigned `PUT`, completion, and attachment; detects each container from its bytes, measures from R2; preflights a presigned upload from the preview origin named in `cors.json` and fails if the bucket no longer echoes that origin; exposes narration and music together; plays each back byte-for-byte from private R2; and confirms both active rows in hosted Supabase. `tests/narration-panel.test.tsx` covers missing/aliased browser MIME types, empty files, the approved-script upload gate, volume/mute, replace, and remove |
| Approved-script gate | **PASS** | An unapproved project is refused with `409 SCRIPT_NOT_APPROVED`, no provider call, and no track. The Narration tab disables generation and shows the reason |
| Hosted schema | **PASS** | `20261125230000_create_narration_tracks.sql`, `20261125240000_create_narration_usage.sql`, `20261125250000_atomic_narration_usage_reservation.sql`, and `20261125260000_preserve_narration_usage_on_project_delete.sql` applied through the Supabase management API on 2026-11-25; `verify:sql` reports 113/113, including service-role writes, `42501` for authenticated reads and function execution, one active track per kind (`23505`), volume/kind and non-negative charge constraints (`23514`), project-usage preservation, and account cascades |
| Narration UI | **PASS (live browser + DOM)** | A disposable hosted account was driven through the real UI on 2026-11-25: approve two scenes, generate a 7.61s Deepgram track, play it, upload M4A narration and OGG music, play both, remove both, and delete the project and account; the first upload preflight returned `403` until the bucket CORS rule in `cors.json` was pointed at that preview origin. `tests/narration-panel.test.tsx`: voice preview, approved-character estimate, Generate, measured duration/cost, rolling spend line, timing warning, stale warning, uploaded narration with missing MIME normalization and empty-file refusal, narration upload gated on script approval, mute, and remove |
| Word-level subtitle timings | **NOT PROVIDED** | This phase does not request or infer word timestamps; no estimated word timing is labelled as verified subtitles |
| Voice cloning | **NOT IN SCOPE** | Only the documented Aura-2 voices are offered |

The `<audio>` element only receives short-lived private R2 playback URLs. Generated and uploaded project audio is
referenced as `document` media, so retention cannot remove a track that is still active; replaced/removed tracks release
that reference. Deepgram transcription for Mode C is a separate capability and is not part of this phase.

**Status (closed 2026-11-25).** Every Phase 8 contract item above is implemented and exercised: real Deepgram narration
from an approved script, the account-wide rolling spending guard with reservations written before the provider call,
the four hosted migrations, uploaded narration and music with byte-detected containers and measured durations, stale
narration after a script edit, the Narration tab, and live evidence of 35/35 for `verify:narration-live`, 113/113 for
`verify:sql`, and a real-browser walkthrough on a disposable account. Two limits are stated rather than implemented: no
word-level subtitle timings are requested or inferred, and only the documented Aura-2 voices are offered. The one
deferred Phase 8 concern is JSON2Video's temporary input access, which is Phase 9's first task; the presign TTL rule in
[Private media](#private-media-phase-3) is its design constraint.

### Phase 3 verification (2026-11-24)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Authorized upload initiation with stable ids and private keys | **PASS** | `tests/media.test.ts` (mocked Supabase + local S3 endpoint), owner-scoped reservation |
| Bounded sizes and per-account storage limit | **PASS** | Per-kind and quota tests; `413` before any ticket |
| Actual type validation | **PASS** | Magic-byte detection test rejects an MP4 declared as PNG |
| Authorized playback and another account refused | **PASS** | Playback URL returns the exact bytes; cross-owner read/complete/delete are `404` |
| Safe deletion and shared references | **PASS** | Shared asset blocked while referenced, remains playable after one reference is released |
| Retention and interrupted-upload cleanup | **PASS** | Clock-driven sweep tests, including a document-listed asset surviving retention until its saved scene id is removed and keyset paging past a full batch of protected rows |
| Real R2 signing and bucket access | **PASS** | `npm run verify:r2-live`: presigned PUT/GET, signed HEAD/range/DELETE/list, 8/8 against the `story-frame` bucket, including a preflight from the `cors.json` preview origin |
| Migration applied to the hosted Supabase project | **PASS** | Applied through the Management API; catalog checked (columns, table, RLS, policy, grants) |
| Full upload through the app with a real signed-in session | **PASS** | `npm run verify:media-live`: two disposable hosted accounts, 38/38 checks, including a real bucket upload, playback, the upload-ticket CORS preflight, the document-delete guard, and project-deletion object cleanup |
| Two-account isolation on the hosted project | **PASS** | Same check: RLS reads, refused browser write, and `404` for foreign routes |
| Bucket CORS | **PASS** | Rule applied and probed (allowed preflight `204`, foreign origin `403`, presigned `GET` header); `verify:r2-live`, `verify:media-live`, and `verify:narration-live` now fail when the bucket does not echo the `cors.json` preview origin. `npm run cors:preview -- <origin>` applies the rule through the Cloudflare API, rewrites `cors.json` to the same origin, and preflights a presigned upload from it, so a moved preview host is one command (4/4 against the real bucket on 2026-11-25 after moving the rule to a new preview host, with the replaced origin refused) |
| Upload from the UI in a browser | **PASS (live browser)** | On 2026-11-25 a disposable hosted account signed in through the real sign-in form, opened its project, and uploaded a 43 540-byte JPEG through the Media tab from the VM preview origin: the panel initiated the upload, PUT the bytes to the presigned ticket, completed it, attached it to Scene 1, and rendered it from private R2 at 600 px (`IMAGE READY`, `1 reference`, stored object `ffd8…` at 43 540 bytes). Project deletion removed the object, the account was deleted, and no media rows or probe users remained. The first attempt stalled as a `pending` row because `cors.json` still named an older preview host, so the bucket rule must name the current preview origin. A second run on 2026-11-25, after `npm run cors:preview` pointed the bucket and `cors.json` at a new preview host, drove an 11 154-byte JPEG through the Media tab on that origin: notice `Uploaded, completed, and attached to "Scene 1". The saved scene now lists this asset.`, row `ready` `image/jpeg` with `referenceCount` 1 and its id in the saved scene's `assetIds`, playback returned all 11 154 bytes starting `ffd8`, and no `pending` row appeared; project deletion left 0 objects under `media/<probe user>/` and 0 rows, and the account was deleted |
| Deploy browser smoke on the Render origin | **PASS (live browser, 2026-11-26)** | `https://storyframe-nse9.onrender.com` on Render Free, `GET /api/health` `200` with `auth`, `ledger`, and `storage` true. A disposable admin-created account signed in through the real form, created a project, renamed and saved it (`Saved version 2.`), and the project was still listed at version 2 after a full page reload. Through the Media tab it uploaded an 8,433-byte 600×400 JPEG: notice `Uploaded, completed, and attached to "Scene 1". The saved scene now lists this asset.`, row `IMAGE READY` `image/jpeg` with `1 reference`, attached to Scene 1, and playback rendered at 600×400 from a private R2 presigned URL; the saved project reached version 3. That cross-origin `PUT` and playback is what proves the bucket rule now naming the Render origin. No console errors and no `/api` `4xx`/`5xx` were recorded while uploading. Cleanup deleted the project through Settings (dashboard back to 0 projects), then the account (`DELETE` `200`, follow-up `GET` `404`); `projects`, `project_revisions`, `media_metadata`, `media_references`, and `image_generations` held 0 rows for that owner and the stored object was absent |
| JSON2Video temporary input access | **RESOLVED** | Closed in Phase 9: every render input is presigned with `VIDEO_INPUT_URL_SECONDS` (7 200 by default), which must outlive queueing plus the render window; the live render consumed those URLs successfully |

### Phase 9: video export through JSON2Video (2026-11-25) — complete

**Provider facts.** JSON2Video exposes `POST`, `GET`, and `DELETE https://api.json2video.com/v2/movies` with an
`x-api-key` header; a submission answers with a 16-character `project` id, and `GET ?project=…&format=simple` reports
`status` (`pending`/`running`/`done`/`error`/`timeout`), `url`, `duration`, dimensions, and `consumed_credits`. Billing
is **1 credit per second of output at every documented resolution**, and no credits-to-dollars rate is published, so every
number in this phase is credits and seconds; there is no invented USD figure. A failed render is not billed. A finished
MP4 sits on `assets.json2video.com` for about seven days.

**Why the server copies the file.** JSON2Video can only deliver to an Amazon S3 destination, and this project's bucket is
Cloudflare R2, so the server downloads the finished MP4 itself and stores it through the existing private-media path. The
download is `https` only, redirects refused, bounded by `VIDEO_DOWNLOAD_TIMEOUT_MS`,
restricted to the provider's own delivery hosts — the documented `assets.json2video.com` plus the
`json2video-cdn<N>.s3.amazonaws.com` buckets it actually serves from —
and capped while streaming at `VIDEO_MAX_BYTES` rather than trusting `Content-Length`. The bytes must pass the existing
magic-byte check as `video/*`, so the row is always a real MP4/WebM/MOV. Our copy is the durable one: playback streams
from private R2 and the provider copy is deleted best-effort after a successful store.

**Lifecycle.** The row (`render_snapshots`), the job (`provider_jobs`), and the spend reservation (`video_usage`) live in
Postgres, so a restart resumes a paid render instead of orphaning it. Both tables gained a `kind` discriminator
(`'video-export'`), and their partial unique indexes carry it, so the generic `/renders` and `/jobs` contracts keep
working unchanged. A sweep every `VIDEO_SWEEP_INTERVAL_MS` is the only clock: `GET` never calls the provider.

| Provider status | Stored outcome |
| --- | --- |
| `pending`, `running` | The export stays `pending` with `provider_status` recorded; the sweep keeps polling. |
| `done` with a URL | One copy per pass, at most three: `ready` with the measured duration, size, and dimensions, or `failed VIDEO_OUTPUT_COPY_FAILED` with the provider copy kept in the job result. A failed copy leaves the row `pending` with that copy (URL and the poll's own facts), so the next pass copies it again from there — without polling, so the render survives even if the provider has forgotten the job. Only transient failures are retried: a render that fails the container check or `VIDEO_MAX_BYTES` can never copy, so the first attempt settles it `failed VIDEO_OUTPUT_INVALID`; an account with no storage room left (HTTP 413) is likewise settled `failed VIDEO_OUTPUT_COPY_FAILED` at once, because a pending row cannot free any. |
| `error` | `failed VIDEO_PROVIDER_REJECTED`, settled at zero because the provider did not bill the render. |
| `timeout`, or older than `VIDEO_RENDER_TIMEOUT_MS` | `failed VIDEO_RENDER_TIMEOUT`; the provider copy is deleted best-effort. |
| Provider `400 Movie … not found` | `failed VIDEO_JOB_NOT_FOUND`; polling stops because retrying cannot succeed. |
| Live row older than `VIDEO_ABANDON_AFTER_MS` | `failed VIDEO_RENDER_ABANDONED`, so a stuck row cannot block its project forever. |

A submission that the provider rejects (`400`, `401`, `403`, `404`, `409`, `413`) is never retried and costs nothing. A
`5xx` or unreachable provider is retried at most three times, and if it still fails the export is
`failed VIDEO_PROVIDER_UNAVAILABLE` and keeps its estimate, because the render may already exist and be billable.

**Credits.** `video_usage` plus the atomic `reserve_video_usage(...)` RPC total the rolling 24-hour window under a
per-owner advisory lock and insert a pending row **before** the provider call. The estimate is
`ceil(sum of scene seconds)`, the limit is `VIDEO_DAILY_CREDITS_PER_USER`, and a refusal is `429 VIDEO_BUDGET_EXCEEDED`
with no provider call and no left-over pending row. Settlement uses `consumed_credits` when the provider reports them and
`ceil(duration)` otherwise; a confirmed rejection settles zero, while an ambiguous outcome keeps the estimate. A failed
copy that has used its three attempts keeps the estimate too, and the export row records that cost in `credits_consumed`,
so the Preview tab never says "not settled yet" for a render the ledger already counts. Deleting a project nulls `project_id` and keeps the ledger, and
deleting the account cascades it.

| Route | Method | Behavior |
| --- | --- | --- |
| `/api/projects/:id/exports/video` | GET | The project's 50 newest exports plus the rolling credit window used, limit, and reset time. |
| `/api/projects/:id/exports/video` | POST | Starts a render at the project's saved `projectRevision` (`202`); requires `Idempotency-Key`, and a replay returns the same row (`200`) without a second paid submit. |
| `/api/projects/:id/exports/video/:exportId` | GET | One export with its stored media record and the refreshed spend window. |
| `/api/projects/:id/exports/video/:exportId` | DELETE | Removes the row, its stored object, and the provider copy. |
| `/api/projects/:id/exports/video/:exportId/url` | GET | A short-lived private playback URL for the stored MP4. |

**Preview-tab panel.** Credit usage is shown before the button, the estimate comes from the document's scene seconds, and
after submitting the panel polls only while the export is pending. It shows the live status, the settled credits, the
failure code and message, and plays the finished MP4 from private storage. The latest export can be deleted from the card
after a confirmation step, which re-reads the list; a render still in progress cannot be deleted, because there is no
provider cancel. The export button is disabled with a readable reason when a scene is unapproved, the document has
unsaved changes, no scenes exist, or an export is already running. A refusal from the server (for example
`VIDEO_NARRATION_STALE` for narration made from an earlier script) is shown with its code.

| Criterion | Status | Evidence |
| --- | --- | --- |
| Provider contract, movie builder, and credit math | **PASS (offline)** | `tests/json2video.test.ts`: request shape, `x-api-key` never echoed, every documented error class mapped (`400` validation vs bad key, `401` quota, `403` suspended, `404`, `413`, `500` retryable), status parsing, the movie JSON for image/video/text-card scenes, narration overflow refusal, and the estimate |
| Export lifecycle, copy retry, and guard | **PASS (offline, fake provider)** | `tests/video-exports.test.ts` (18 tests): submit → `running` → `done` → byte-identical copy → `ready`; one live export per project; idempotent replay; a failed copy stays `pending` and is retried from the stored provider URL on the next pass — finishing the render after the provider forgets the job — and only the third transient failure settles it `failed` with the provider copy and its cost kept, while a render that fails the container check or size cap fails on the first attempt with one download; an ambiguous submit failure records the estimate on both the row and the ledger; provider error and unknown job; unapproved/cross-revision/stale-narration refusals with no provider call; deletion of row, object, and provider copy |
| Hosted schema | **PASS** | `20261126090000_add_video_render_jobs.sql` and `20261126100000_create_video_usage.sql` applied through the Supabase management API on 2026-11-25; a PostgREST probe then returned `200` for `render_snapshots.kind`, `render_snapshots.media_id`, and `video_usage`, where the same reads returned `400` and `404` before. `verify:sql` reports 133/133 locally |
| Live render | **PASS** | `npm run verify:video-live` on 2026-11-25 against real JSON2Video, hosted Supabase, and the `story-frame` bucket: **18/18**. A two-scene 6-second movie rendered in about a minute: **6 s**, **34 690 bytes**, **1920×1080**, **6 credits consumed**, stored as a ready `video/mp4` asset and played back byte-for-byte from private R2, with the reservation, the ledger settlement, export deletion, and project cleanup all verified. The first run scored 12/18 and found a real bug: JSON2Video delivered from `json2video-cdn1.s3.amazonaws.com`, not the documented `assets.json2video.com`, so the host guard refused the download; it now accepts the provider's CDN buckets and nothing else, with `tests/video-exports.test.ts` covering both the accepted CDN host and a refused foreign host. A repeat run on 2026-11-26 passed 18/18: **6 s**, **34 008 bytes**, **1920×1080**, **6 credits consumed**, byte-identical playback, and the same export and project cleanup |
| Preview-tab UI | **PASS (DOM + live browser)** | `tests/video-panel.test.tsx`: the credit window and estimate, one `POST` with the saved revision and an idempotency key, the live status, playback of the stored MP4 from a private URL, the failure reason for a failed export, the disabled-with-reason states for unapproved scenes and unsaved changes, and deleting the latest export only after a confirmation that re-reads the list (a pending render cannot be deleted). A disposable hosted account was also driven through the real Preview tab on 2026-11-25: approve two scenes, submit one 6-second render, watch `PENDING · RUNNING` become `READY · DONE` (6 credits used, 0:06, 28 KiB, 1920×1080), play the stored MP4, then delete the project and account |
| Whole suite (historical, 2026-11-25) | **PASS** | `npm run check` clean, `npm test` 358/358 at that acceptance point, `npm run verify:sql` 133/133 |
| Cancel, subtitles, USD price | **NOT PROVIDED** | There is no provider cancel endpoint, no word timings are requested or inferred, and no credits-to-dollars rate is published; the UI states that a started render cannot be cancelled |

**Stated limits.** One provider; the provider's documented preset resolutions at 25 fps; one copy attempt per export
(retries and the `…/refresh` endpoint are deferred); no renders-per-day cap; the provider copy is deleted best-effort
after our own copy exists; no cancel; no subtitle or word-timing claim; no USD estimate.

### Lip sync through Everypixel Labs (2026-11-26) — complete and live-verified

One source (a talking clip or a still portrait) plus one audio track becomes a new MP4 whose mouth
matches the audio. Routes are `GET|POST /api/projects/:id/exports/lipsync` and
`GET|DELETE /api/projects/:id/exports/lipsync/:exportId` plus `/url` for playback, mirroring the video export.

- `supabase/migrations/20261126110000_create_lipsync_exports.sql` adds `lipsync_exports` and `lipsync_usage`
with `reserve_lipsync_usage`: a per-owner advisory lock, one live task per project, one reservation per export,
and a rolling 24-hour window counted in provider seconds (600 by default) and USD (\$5). The reservation is the
provider's 20-second ceiling for one request, never a client-declared length, so a short clip cannot slip past
the window.
- The copy is host-guarded the way `OUTPUT_HOSTS` guards JSON2Video: `isLipsyncOutputHost` trusts
`everypixel.com` and its subdomains plus anything in `LIPSYNC_OUTPUT_HOSTS`, and every redirect hop is
re-checked before a byte is read. A foreign host fails the export with `LIPSYNC_OUTPUT_HOST` and no download.
A live 720p request on 2026-11-25 delivered its finished MP4 from `s.api.everypixel.com`, which the suffix rule
already trusts, so no extra host was needed. That file measured **5.08 s** from its movie header against a
**5.088 s** voice track (an untouched source clip measured 7.103 s, matching `music-metadata`'s 7.104 s);
`music-metadata` computes 5.1227 s for the same output because it follows the longest track rather than the movie
header, so the reader under-reports by about 40 ms on a real file.
- A finished video is downloaded, re-detected as video, uploaded to R2 under a new media row, and settled at
the duration read from the MP4's own movie header (`server/mp4.ts`), so a six-second clip settles six seconds
rather than the twenty reserved for it. A header that cannot be read keeps the reserved ceiling and logs
`LIPSYNC_DURATION_UNMEASURED`; fragmented output is the case to watch. An all-ones duration (`0xFFFFFFFF`, or the
64-bit equivalent) is read as "unknown" rather than 4 294 967 seconds, the reader clamps any absurd length to
`MAX_MP4_DURATION_SECONDS` (3 600), and settlement ignores anything longer than the request's own ceiling
(`LIPSYNC_DURATION_OUT_OF_RANGE`), so a broken header can never inflate the ledger. A provider `FAILURE`/`REVOKED`, an abandoned task, or a row whose task id
was never stored fails the export; a reported failure settles zero seconds because the provider did not bill it, while a
lost task id keeps the reservation. Anything that fails **after** a `SUCCESS` — no usable URL, a refused output host, an
oversized or unreadable file, a storage error — also fails the export, because the provider has already billed that
request. The settled seconds follow the bytes: a file that never arrived keeps the reserved ceiling, while a file that
downloaded and then could not be stored settles the length it measured.
- The Preview tab's `LipsyncPanel` picks the source, audio and resolution, shows the seconds/USD window and an
estimate, submits with an idempotency key, polls only while pending, plays the stored copy from a private
presigned URL, and deletes after a confirmation. A pending task cannot be deleted.
- `tests/lipsync.test.ts` (14) and `tests/lipsync-panel.test.tsx` (3) cover the host guard, the seconds refusal,
wrong-kind assets, the inline submit, the copy, a foreign output host, provider failure, success without an
output, the disabled reasons, polling to playback and the confirmed delete.

`npm run verify:lipsync-live -- --video clip.mp4 --audio voice.mp3` runs the whole path once against the hosted
project: it creates a disposable account and project, uploads the clip and voice track through private R2, submits one
720p lip sync, and lets the server's own sweep copy the result. On 2026-11-25 it settled the output's own length
rather than the 20-second reservation, playback of the stored bytes re-measured exactly the settled value, and cleanup
removed the export, both inputs, their objects, the project and the user. A second run on 2026-11-26 passed 20/20 with a
720×1280 face clip and a 3.16 s voice track: it settled at **3.16 s**, **$0.0237** at the documented $0.0075/s rate,
stored and played back the 1 238 466-byte MP4, and completed the same cleanup. The script needs a **720p-or-better face
clip**: the same run with a 540×960 clip was rejected by Everypixel with `502 LIPSYNC_PROVIDER_FAILED` before a task
existed, settled **0 seconds**, and cost **$0**, so use a clear, larger face and read the rejection as a source problem
before suspecting the pipeline. A failed submission now prints the server's error code and provider message instead of
only the HTTP status, which is what makes that 502 diagnosable. The panel itself is still covered by DOM tests only.

That run also found a sweep race: a pending row exists before the task-id write, so a sweep landing in that window
failed a request the provider had already been paid for. Rows younger than `LIPSYNC_TASK_ID_GRACE_MS` (5 minutes) are
now skipped instead of failed. An older row without a task id fails as lost and keeps the reserved ceiling, because the
submit may already have been accepted and billed.

#### Earlier slice (2026-11-25)

- `shared/lipsync-contract.ts` holds the shapes: `360p`/`480p`/`720p`, the provider's 20-second cap on source video and
audio at 720p, the audio/video/still formats it documents, the mapping from `PENDING`/`STARTED`/`SUCCESS`/`FAILURE`/
`REVOKED` onto our `pending`/`ready`/`failed`, and an estimate at the published `$0.0075` per-second 720p floor. Cheap
resolutions are not priced publicly, so the estimate deliberately does not invent a discount.
- `server/everypixel.ts` submits `POST /v1/video_lipsync` or `/v1/image_lipsync` and polls `GET /v1/status`. Both media
inputs travel inside the JSON body as full base64 Data URIs, which is why the adapter bounds each file in bytes rather
than fetching provider URLs; the source's own content type picks the endpoint. Authentication is HTTP Basic with
`EVERYPIXEL_CLIENT_ID` and `EVERYPIXEL_SECRET_ID` (the docs' client secret; `EVERYPIXEL_CLIENT_SECRET` is accepted as
the same value). Provider bodies are never surfaced: a rejection becomes a stable code plus its HTTP status, so an
echoed key cannot reach a client.
- The output URL is returned whole, signature query included, because provider output links are usually signed. Its host
is allowlisted the way `OUTPUT_HOSTS` guards the JSON2Video copy, and a live render confirmed `s.api.everypixel.com`
needs no extra entry. A signed-out or unconfigured server answers `LIPSYNC_PROVIDER_DISABLED`.
- `tests/everypixel.test.ts` covers both endpoints, basic auth, the data URIs, every refusal (source kind, audio kind,
length, size, resolution), unreachable and rejecting providers, an unknown task status, success without a usable URL and
`FAILURE`/`REVOKED`. No paid call was made.
- All four items this slice listed as missing — the job table and spend guard, the three export routes, the host-checked
copy into R2, and the Preview-tab panel — shipped on 2026-11-26, as described in the section above.

## Model catalog (verified 2026-11-24)

Direct request identifiers come from `https://ollama.com/api/tags`, which the API documentation names as the source of
truth for `ollama.com/api/chat`.

| Family | Configured identifier | Public catalog |
| --- | --- | --- |
| deepseek-v4.1-flash | `deepseek-v4.1-flash` | listed |
| gemma4 | `gemma4:31b` | listed |
| glm-5.3-flash | `glm-5.3-flash` | listed |
| gpt-oss | `gpt-oss:20b` (also listed: `gpt-oss:120b`) | listed |
| minimax-m3.1-flash | `minimax-m3.1-flash` | listed |
| nemotron-3-nano | — | **not listed** |

`nemotron-3-nano` is disabled. Its library page advertises `nemotron-3-nano:30b-cloud` only through a signed-in local
Ollama server, and the direct-request catalog lists only `nemotron-3-super` and `nemotron-3-ultra`. No substitute is
configured.

## Live verification (Phase 1, 2026-11-24)

These requests were made through the application server before the Phase 2 auth boundary was added. They remain the
record of provider/model availability; latency and output counts vary between runs.

| Family | Request ID | Returned model | Result | Latency | Prompt tokens | Output tokens |
| --- | --- | --- | --- | --- | --- | --- |
| Gemma 4 31B | `gemma4:31b` | `gemma4:31b` | success | 777 ms | 22 | 13 |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` | success | 948 ms | 13 | 14 |
| GLM 5.3 Flash | `glm-5.3-flash` | `glm-5.3-flash` | success | 920 ms | 21 | 29 |
| GPT-OSS 20B | `gpt-oss:20b` | `gpt-oss:20b` | success | 643 ms | 76 | 29 |
| MiniMax M3.1 Flash | `minimax-m3.1-flash` | `minimax-m3.1-flash` | success | 871 ms | 211 | 14 |
| Nemotron 3 Nano | — | — | unavailable | — | — | — |

- GLM 5.3 Flash initially returned an empty final message because its thinking trace consumed the output bound. The
  server sends `think: false`, and the retest succeeded.
- **Nemotron 3 Nano is unavailable for direct requests.** It is absent from `/api/tags`, so the server returns
  `MODEL_UNAVAILABLE` without contacting Ollama.

Phase 2’s authenticated path was verified with a local fake Supabase (real HTTP auth + PostgREST calls) because no
user session token was available in this environment. On 2026-11-24 the configured `story-frame` project’s obsolete
`public` schema was exported and replaced with the migrations (six in total, the last added for Phase 3; see
[Applying the migrations](#applying-the-migrations)). The hosted catalog then matched those six migrations: 12 tables,
RLS and a select-own policy on each, the revision trigger, no `auth.users` trigger, and `/api/ai/status` reporting
`ledger.ready: true`. Live routes were then exercised with two disposable users (38/38 checks,
including two-user isolation), and `smoke:live` exited 0 with 5/5 model families and an identical
stored replay. The test users and rows were deleted; the project is empty again.

`npm run verify:sql` applies every migration to a real PostgreSQL engine (PGlite, PostgreSQL compiled to
WebAssembly) with Supabase-like `anon`, `authenticated`, and `service_role` roles plus an `auth.uid()` stub, then
asserts what the server relies on: the revision trigger, owner-only reads on every table, refused browser writes, the
conditional version update, constraint and foreign-key rejections, and the cascades from both `projects` and
`auth.users`. It runs offline, in memory, and exits non-zero on the first broken expectation. This validates the SQL
logic and the policies themselves, but not the live project’s role configuration.

## Tests

All automated provider tests use a local mock and are labelled `MOCKED`. Supabase is replaced by a local fake Auth and
PostgREST service, so tests exercise the real HTTP client code without external calls. CI (`.github/workflows/ci.yml`)
runs `check`, `test`, `build`, and `verify:sql` on every push and pull request; the live suites stay opt-in because they
need the hosted project and the real bucket.

Coverage includes:

- **Phase 12B**: an immutable 12 s stereo MP4 fixture is transcribed with a fake Deepgram response whose request URL asserts `mip_opt_out=true` and whose option fingerprint is included in the reservation hash, settling **$0.00172** at $0.0043/minute; a replay with the same key makes no second provider call; a correction appends revision 2, preserves cue timings, removes word alignments, and survives a same-key retry after the head advanced; a different body under that key and a stale base revision are refused; a different key while the source is pending is refused without a provider call. The jsdom Footage panel test loads the current revision and seeks from its cue.
- **Phase 12C**: fake Ollama replies are validated against the stored transcript revision. A valid reply derives exact cue times and a copied quote; the same idempotency key replays without another provider call; unknown cue ids, model-authored quotes, out-of-date revisions, and virality/performance promises are refused; deterministic context warnings and the review panel are covered. No live Ollama call was made.
- **Phase 12D/12E**: the clip planner derives a contiguous cue range, quote, clip-relative SRT, manifest hash, framing preset, `seek`/`duration`, and movie-level captions; trimming outside the reviewed proposal, stale revisions, duplicate ids, and batches over three are refused. Offline only: no JSON2Video submission or hosted render was made.
- **Phase 13**: a hook rewrite leaves every other scene byte-identical and returns narration/video estimates; a locked component blocks the plan without changing the document; duration deltas are reported; replacement images must be ready owned media; duplicate targets, unknown fields, stale apply requests, and CTA-less projects are refused. Undo is the existing single-revision restore path.
- Missing, invalid, and **expired** sessions (rejected before any provider call or ledger write)
- Missing Supabase auth or ledger configuration (billable calls refused)
- A configured but unreachable ledger or missing `ai_usage` table (refused **before** the provider is called)
- **Two-user isolation**: each account reads only its own ledger rows, and a client-supplied owner id is rejected
- Ledger rows written from actual reported usage, plus error rows for provider failures
- A successful provider call whose ledger completion keeps failing still returns the reply, flagged
  `X-Storyframe-Usage: unrecorded`, after one paid call and with the row left `pending`
- A completion write that fails once is retried, and that key then replays the recorded reply
- A completion that loses to a concurrent abandonment is reported `unrecorded`, keeps the paid reply, and leaves the
  `REQUEST_ABANDONED` row untouched
- Missing, malformed, replayed, reused, and in-progress idempotency keys
- Successful and provider-error replays without a second provider call
- A pending reservation blocks a retry from billing again
- A stale pending reservation is settled as `REQUEST_ABANDONED` with no provider call, and that key replays the outcome
- A stale takeover that loses its race leaves the row pending and reports `IDEMPOTENCY_IN_PROGRESS`
- The abandon threshold never drops below the provider timeout plus three auth timeouts, so a live request is never
  settled, and a pending reservation inside that window is left untouched
- A key scoped to one account: two users may share a key and are each billed once
- A completed reservation with no stored response (503, no provider call)
- The fake PostgREST returns only the selected columns, so a reservation lookup that omits a column it reads fails the
  replay tests instead of passing against a fuller live row
- Project create/read/list/update/delete with owner-scoped access, explicit workspace-member grants, revision
  history, and cascade delete
- Project isolation: an unaffiliated account's id is `404` for read, update, and delete, leaves the row intact, and
  never appears in that account's list
- Invitation acceptance grants a project through the workspace owner, including media upload/list/playback, child
  scenes, revisions, spend, narration, planning status, and export; outsiders receive `404`, and revoking the member
  removes all of that access immediately
- Optimistic concurrency: a stale `version` returns `409 PROJECT_VERSION_CONFLICT` without writing a revision
- Project payload validation (kind, title, document schema, unknown fields at every level) and a stored document from
  a schema the server cannot read
- Document v2 migration, per-component lock enforcement, approval fingerprint invalidation, duplicate scene ids,
  stable ids through reorder, and owner-scoped revision summaries
- Workspace UI: dashboard create/open, explicit save, reopen persisted script, disabled locked narration, scene
  duplicate/reorder/delete/retime totals, approval staleness, media initiate/upload/complete/attach/playback, and
  conflict reload with the draft preserved
- The development screen reuses a key while an outcome is unknown and starts a new key after a recorded error
- Profile read/write for the caller, an upsert that never adds a duplicate row, and `404` before a profile exists
- Profile isolation: the second account's read is `404`, and its write creates its own row without touching the first
- Profile payload validation (blank workspace name, oversized display name or settings, client-supplied `owner_id`)
- Child records: scene replacement, in-place key updates, pruning, sources, claims and their status, proposals and
  their acceptance, provider jobs and their results, and a render pinned to a revision that exists
- Child isolation: another account's project is `404` on every child route and writes nothing; a foreign source, claim,
  or proposal id is `404`; child rows cascade when their project is deleted
- Child payload validation (duplicate scene key, unknown or client-supplied fields, non-http URL, unknown enum value,
  render revision below 1)
- Planning: one provider call per route with the route's model and output bound, JSON validated independently, one
  disclosed repair, and a second failure refused with no stored row
- Planning contract edges: unknown fields (including media ids), provider-owned flags, invalid durations, rewritten
  storyboard wording, invented clip quotes, and an unavailable route are all refused
- Proposals stay separate from accepted content: generation does not touch the project, acceptance applies locks and
  saves one new version, a second acceptance is `409`, and a stale base version is `409`
- Factual planning without a supplied excerpt makes zero provider calls and stores planning notes; claims are marked
  `supported` only for a verbatim source excerpt and `unverified` otherwise, and are written on acceptance
- Transcript clips become scene drafts with the quoted words, and planning routes are owner-scoped (`404` cross-account)
- Plan tab: generate/review/accept through the real panel component, nothing applied before acceptance, and both actions
  disabled while the workspace draft is dirty
- Workspace Plan journey: opening the Plan tab from a project, generating against a stubbed provider, reloading the whole
  Workspace and replays the `sessionStorage`-persisted key on the same attempt, then accepting and seeing the saved
  version and cleared key
- Planning idempotency: key required before any provider or ledger write; one `ai_usage` success row per attempt; replay
  returns the same proposal after one provider call; key reuse for a different request is `409`; a refused reply is
  stored and replayed; keys are scoped to the verified account
- Plan tab key handling: the key is kept after a lost response, `IDEMPOTENCY_IN_PROGRESS`, or `LEDGER_UNAVAILABLE`, and a
  recorded refusal starts a fresh key on the next attempt; an unsettled attempt is persisted in `sessionStorage` per
  project so a reload in the same tab still replays, carries its route, instruction, and base version so a changed
  request starts a new key instead of a guaranteed `409`, and is cleared once an outcome is recorded; a replayed proposal
  already present in the loaded list replaces its entry instead of being appended twice
- Media upload lifecycle for image, audio, and video: presigned ticket, direct upload, real-size and magic-byte
  validation, playback through a second presigned URL, and the stored detected content type
- Media type mismatch and empty/oversized uploads discarded; oversized declarations and the per-account quota refused
- Media isolation: another account's playback, completion, and deletion are refused without touching the object
- Shared media: deletion blocked while referenced, one released reference leaves the asset playable and the object in
  place, and the last release allows deletion
- Missing objects, pending playback, expired upload windows, interrupted-upload cleanup, deleted-row retention, and
  unreferenced-asset cleanup
- Media routes refused with `503 MEDIA_NOT_CONFIGURED` when the bucket is not configured
- Project deletion reads every page of the project's object keys before the rows cascade and removes each object from
  the bucket, leaving no orphaned upload behind even past one store page (205-row regression case)
- Workspace detach: releases the scene reference, removes the asset id, saves the document, and then deletes the now
  unreferenced asset
- Detach retry: when the reference release succeeds but the project save fails, the scene link stays visible and the
  next Detach skips the already-missing reference and saves the removal
- Retention: a ready asset past its unreferenced window is kept while a saved scene lists it, and removed on the next
  sweep after the id is removed; the sweep pages by id past protected rows, so a full batch cannot starve other assets
- Scheduled cleanup: the background sweeper runs one pass per interval, never overlaps a running pass, logs a failure
  and keeps scheduling, and stops with the server; an idle server removes an expired upload with no media request
- Durable sweep leases: a free name is claimed, a live lease refuses a second instance and leaves the first holder in
  place, only the holder renews its own row, an expired lease is taken over by exactly one new holder, and browsers
  have neither table access nor execute on the claim functions
- Scheduler and lease: a refused claim skips the tick without releasing another instance's lease, an unreachable lease
  store is logged and retried, two schedulers sharing one lease advance one pass at a time, a long pass renews every
  third of the TTL, a finished or failed pass releases it, and a release failure is logged without failing the pass
- Bucket audit: an agreeing pair reports no drift, an object without a row and a ready row without its object are each
  reported (a pending upload without an object is not drift), both sides page past one page, and it changes nothing
- Save validation: scene asset ids are checked for UUID shape, then against ready media in the same project, so
  malformed, unknown, pending, foreign, and deleted ids are refused instead of being stored
- Missing key, unknown/disabled model, oversized prompt/body, provider auth failure, rate limiting, timeout,
  malformed/empty responses, success extraction, secret leakage, and duplicate submission
- UI reply rendering, error display, and duplicate-submission suppression
- Supabase Auth UI: initial session restore, email/password sign-in, local sign-out, sign-in errors, and
  expired/unreadable sessions. The refresh itself belongs to the Supabase client, and the session tests assert that the
  app does not start a second one.

- Stock search: duplicate, empty, unknown, and malformed source/type/page selections are refused; both provider payloads
  normalize to one shape with real dimensions, credit, and source page; video rendition choice respects aspect ratio and
  never selects a playlist URL; provider keys and URLs never appear in a response or an error
- Stock pagination and partial failure: one provider's `500` still returns the other provider's merged page, a failed
  page is not cached, and per-provider `hasMore` is reported
- Stock cache: two identical searches make one provider call, the second is served from the durable `cache_key` row,
  Pixabay's TTL is at least 24 hours, concurrent claims make one call, and a cache outage leaves search usable
- Stock import: owner-scoped; https and provider-host only; redirects are re-validated; private, loopback, link-local,
  shared, and reserved addresses are refused; byte limits and magic-byte type checks apply; playlists are refused; the
  stored row carries validated JSONB provenance and the object is in the private bucket
- Stock UI: previews show provider, creator, source, and license, importing is a separate explicit action, a failed
  provider is reported without hiding the other's results, and an imported asset appears as ready project media

### Repeatable live smoke check

```bash
npm run smoke:live
```

This check is **opt-in** and makes **five real requests** (one per enabled family), which count against your Ollama
usage and write five ledger rows. It requires `OLLAMA_API_KEY` plus `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_PUBLISHABLE_KEY` (or the legacy `SUPABASE_ANON_KEY`) in the environment or
`storyframe/.env`. It creates a confirmed disposable user with the admin API and signs in as that user, so no manual
token is needed. It starts an isolated API server on an ephemeral loopback port, runs the five families sequentially,
then reads `/api/ai/usage` to confirm the ledger is working and prints the row count and latest model/status. It then repeats
one successful request with its original `Idempotency-Key`: the replay must return the same stored values and leave
the ledger row count unchanged, which proves no second provider call was billed. Because `response_body` is JSONB, the
comparison ignores object key order. It exits non-zero on failure, performs no retries, and never prints the provider
key or session token. Unavailable models are listed for visibility and are never called. It deletes the disposable
user afterwards and verifies both the account and its `ai_usage` rows are gone; that cascade also removes the five
rows the run created.

### Provider-free live route checks

```bash
npm run verify:live-routes
```

This check is **provider-free**: it never calls Ollama and spends no billable tokens. It requires `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_PUBLISHABLE_KEY` (or the legacy `SUPABASE_ANON_KEY`) in the environment
or `storyframe/.env`. It creates two disposable auth users, starts an isolated API server on an ephemeral loopback
port, and checks the hosted schema through the real routes: profile isolation, project IDOR refusals, optimistic
conflict, every child table, cross-owner source rejection, render revisions, ledger completion ownership, and usage
isolation. It seeds its own rows, then deletes both users and verifies their ledger, profile, and project rows are
gone. It exits non-zero on failure and never prints access tokens or keys. It does not require or use
`OLLAMA_API_KEY`, and must not be pointed at a project whose data it should not create temporary users in.

### Live R2 signing check

```bash
R2_BUCKET_NAME=<bucket> npm run verify:r2-live
```

This check is **opt-in** and touches real storage: it writes one tiny, clearly named test object under `media/`, reads
it back through a presigned URL and a signed range request, deletes it, and confirms it is gone. It never creates a
bucket or any other resource, never prints the access key, secret, or a signed URL, and exits non-zero on failure. It
uses `R2_ENDPOINT`/`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` or the `CLOUDFLARE_*` fallbacks. Run on 2026-11-24 against
the `story-frame` bucket on 2026-11-25: **8/8 checks passed**, including the signed `ListObjectsV2` list the audit pages
through and a preflight of the presigned upload from the `cors.json` preview origin.

### Live media route check

```bash
R2_BUCKET_NAME=<bucket> npm run verify:media-live
```

This is the automated API-level media E2E check. It is **opt-in** because it needs the hosted project and the real bucket, and
it creates two disposable Supabase users, then exercises the real routes: project creation, upload initiation, direct
presigned upload, completion, presigned playback with byte comparison, reference attach/release, blocked then allowed
deletion, RLS reads for both accounts, a refused browser write, cross-owner `404`s, refusing the delete of an asset a
saved scene lists (`409 MEDIA_ASSET_IN_DOCUMENT`), and project deletion removing the remaining object. It deletes the
users, projects, rows, and objects afterwards and checks that they are gone. It never prints keys, tokens, or signed
URLs. Cleanup covers the project even if the run fails midway. Run on 2026-11-25: **38/38 checks passed**, including the upload
ticket's CORS preflight from the `cors.json` preview origin, the document-delete guard, and project-deletion object cleanup.

### Browser account end-to-end check

```bash
npm run e2e:account
```

This check drives a real Chromium against the dev server and the configured Supabase project. It is **opt-in** and
not part of CI because it needs a browser. Start `npm run dev` first, then provide `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY`); set `SMOKE_BASE_URL` if the app
is not on `http://127.0.0.1:3000/app`. Playwright is a devDependency, so `npm ci` provides the client; install the
browser once with `npx playwright install chromium`, or point `CHROME_BIN` at an existing Chromium build.

It starts with a `PREFLIGHT` line that asks Supabase which `redirect_to` it would actually use for the base origin;
a `WARN` there means the origin is not allowlisted and emailed links would land on the project's Site URL. That is why
the recovery step opens the session fragment directly rather than depending on the allowlist.

The script creates disposable users, exercises sign-up, the reset request, a recovery link minted with the admin API
(so no inbox is needed), the password change (the old password must stop working), an unconfirmed account, and the
expired-session path, then deletes every user it created and verifies the deletion. The users are created before the
browser starts and removed in a `finally` block, so a missing Playwright install, a browser that cannot launch, or a
failed flow still runs cleanup; `tests/e2e-account-cleanup.test.ts` pins that ordering. It never calls the billing
route: requests to `/api/ai/test` are counted and must stay at zero once the session is gone.

Projects with `mailer_autoconfirm=false` send a confirmation mail, and Supabase rate-limits those sends. When the
project's mail quota is exhausted (`over_email_send_rate_limit`), the sign-up and reset-request checks are reported
as `BLOCKED` rather than as passes or failures, and the summary counts them separately. The recovery,
password-change, and expiry checks need no mail and always run.

Supabase also rejects addresses on domains that cannot receive mail, so the sign-up step is `BLOCKED` by default.
Set `E2E_SIGNUP_EMAIL` to a throwaway inbox you control to run the confirmation branch, and set
`E2E_ACCOUNT_EMAIL` to a second throwaway inbox to send the reset-request mail to a real address. The script deletes
the accounts it creates at the end, and never deletes an account that existed before the run.

## Security limitations

- Email/password sign-in, sign-up, and password reset; account settings are limited to data export and guarded
  deletion. There is no MFA, OAuth, email-change, or profile-editing UI. The Supabase client persists session tokens
  in browser `localStorage`; production needs an explicit session-storage and CSP review. Sign-out is local to this
  browser and does not revoke the account's other sessions.
- Password-reset requests answer the same way whether or not an address has an account. Sign-up still names an
  existing account so the person can sign in or reset instead of waiting for a mail that will not arrive. Supabase's
  own rate limits still surface as errors to the person submitting the form.
- Sign-up confirmation and password-recovery links depend on Supabase mail delivery and on the app origin being
  allowlisted under Authentication → URL Configuration. Sign-up sends `emailRedirectTo` for `/app`; recovery uses
  `redirectTo` for `/app`. Delivery is not exercised by the automated suite; those flows are tested against a stubbed
  client.
- The auth forms throttle bursts locally: five attempts per action and address within five minutes, then a wait
  message naming the remaining time. The count lives in the mounted app, so a reload clears it. This is a usability
  guard, not the security boundary; Supabase's server-side limits remain the enforcement point, and there is no
  server-side throttle of our own.
- All migrations and RLS policies are applied to the configured Supabase project (Phase 6 on 2026-11-25,
  including the ready-import uniqueness index). The
  catalog was checked after Phase 6 (12 tables at that point, RLS, policies, grants, revision trigger), and live
  profile/project/child routes, two-user isolation, ledger readiness, and the planning-status route passed 51/51
  checks; the disposable users
  were deleted afterwards. Rerun these checks with `npm run verify:live-routes`. The Phase 6 live route check
  (`verify:stock-routes-live`, 23/23) also passed, including a real import, a deduplicated re-import, a credited export, and full cleanup.
  `smoke:live` exposed a live-only missing-column bug; after the fix a clean five-call run exited 0 with 5/5 families
  and an identical stored replay.
- Stock search is user-driven and bounded (20 results per provider per page), but it depends on the provider's own
  terms: Pixabay's cache window is enforced for pages the server fetched, and provider rate-limit headers are observed
  with a short local cooldown after an exhausted window. Someone with a valid session can still spend provider quota, and
  the cache is shared across accounts. Imports are limited to provider-owned https hosts and capped bytes, so this is not
  a general downloader; there is no per-account import quota beyond the existing media storage limit.
- Pending reservations are recovered lazily, when a retry with the same key arrives after the applicable abandon window
  or a preflight for the project sees a stale row. There is no background sweeper, so a project nobody retries stays
  `pending` until its next attempt or status check, and the original attempt's outcome is never learned: the row
  becomes a terminal `error` with `REQUEST_ABANDONED`, no token counts, and zero latency. Recovery never calls the
  provider, so it cannot bill twice, but it cannot tell you whether the original attempt was charged.
- A reply whose completion could not be recorded after the retry is delivered but not persisted: the ledger holds no
  usage row for it, and retrying that key later can only end as `REQUEST_ABANDONED`, because the reply exists nowhere
  the server can read.
- The threshold is a guard, not a lock: if a process were frozen for longer than it, that process's late completion can
  no longer overwrite the settled row (it stays `REQUEST_ABANDONED`), although the live caller still receives its real
  response.
- Rate limiting is in-memory and per-process; it is scoped to the verified account but is not a durable quota shared
  across processes or instances.
- The Vite proxy and loopback API are the development loop; production serves the build and `/api` from one process,
  but durable quotas shared across instances, managed secret rotation, and hosted email delivery remain
  missing.
- A project has one owner and optional workspace members (Phase 16B); saves still have no conflict merging: a
  stale save is refused, the draft is kept, and the caller must load the latest version. Revision restore is
  explicit and appends a new version (Phase 10); there is still no conflict merging.
- Automatic scene generation is not implemented: scenes are authored by hand and use uploaded or generated media. Video
  rendering is implemented in Phase 9: the Preview tab submits the saved scene timeline to JSON2Video and stores the
  finished MP4 as a private media asset, and the lip-sync route renders a talking clip or portrait against an audio track
  the same way. Phase 5 still only plans angles, scripts, storyboards, ad concepts, and transcript clips as proposals; the
  planning budget is recorded in the brief but nothing spends or enforces it, and Preview/Export otherwise remain
  storyboard and editable-document outputs.
- A planning attempt is one ledger row even when the disclosed repair makes two provider calls: token counts are summed
  and latency covers both, so per-call cost cannot be reconstructed from that row. A provider failure during the repair
  records the attempt with unknown token counts, and the no-evidence short-circuit writes no ledger row at all.
- Pending and rejected proposals can be deleted; accepted proposals are immutable because they are the provenance of a
  saved version. Client-side pending keys expire after 24 hours, but completed ledger rows and their stored responses
  are retained. Cancelling stops the browser waiting; it does not abort the server's provider call, so the attempt may
  still finish and charge, which is why Retry keeps the same key.
- The model-health counters are read-then-written in the API process, so two concurrent calls can lose one count; the
  timestamps and error codes are best-effort evidence, not an audit log. Planning token costs remain `unpriced`; the Phase 14 rate card records that explicitly rather than inventing a USD rate.
- Sources can be added and deleted in the editor but not edited in place. Deleting a source now removes the claims that
  cite it before the source row; the UI says so, and no supported claim is left pointing at missing evidence.
- Cross-device protection is authoritative for normal attempts but not a distributed transaction: the preflight and
  the partial unique index refuse a second live attempt for a project, including when BroadcastChannel is unavailable
  or the stale tab is on another device. Two reservations that race can both pass the preflight, but only one inserts;
  the other receives `409 PLANNING_ATTEMPT_IN_FLIGHT` before calling the provider. The `localStorage` lease remains a
  browser-local fast path. An unknown outcome keeps the lease until the server window ends, so the original tab must
  wait (or retry safely with its stored key) rather than freeing it early. Clone detection needs BroadcastChannel and a
  live original page; without either, the stored id is inherited and the server preflight still guards the attempt.
  Attempt history is per-browser.
- Planning is verified against the local fake and `verify:sql`, and migration 7 is applied to the hosted project. Real
  hosted `angles` calls and same-key replays were verified on 2026-11-25; the call after tightening needed no repair
  (see Phase 5 verification). The Plan tab has not been exercised in a real browser in this environment.
- Media deletion is refused while an asset is referenced. The Media tab can detach an attached scene, which releases
  the reference and saves the asset id out of the document, so deletion is reachable from the UI. Saves also refuse
  scene asset ids that are not ready media in the same project, so a direct API write cannot create a dangling id.
- Project deletion removes its media objects best effort after the row cascade. A failure at that point is logged and
  cannot be retried from the deleted rows, so `npm run audit:media` is the safety net for that narrow window; the
  audit reports the orphan object and leaves the decision to the operator.
- The migrations are verified against a real PostgreSQL engine by `npm run verify:sql`, by the test fakes, and by
  live routes against the configured project. The project is empty again after test cleanup.
- Profiles remain one per user. Shared workspaces are supported through team invitations, roles, revocation, and
  verified-email acceptance; the **Team & review** Studio tab manages members and invitations, while the profile
  itself remains API-only.
- Media storage is private but the presigned URL itself is a bearer capability for its lifetime: anyone who obtains
  it can read (or, for an upload ticket, write) that one object until it expires. URLs are therefore short-lived and
  never logged, but they are not revoked early.
- The per-account storage quota is checked from the declared size before a reservation and counts pending and ready
  rows; it is not a durable cross-instance lock, so two simultaneous reservations can briefly exceed it. A presigned
  PUT cannot pin the body size (browsers cannot set `Content-Length`), so an object larger than declared is rejected
  and removed at completion; until its upload window closes, that object is not counted against the quota. Cleanup runs
  on a background timer as well as opportunistically on media requests, but each pass is one bounded batch per process;
  a large backlog drains over several intervals, and two processes do not coordinate their passes.
- Media type detection covers the common container signatures listed above. A valid file in an unlisted format is
  refused rather than guessed at, and an empty or truncated file is treated as unusable.
- Footage and transcript child routes record what the server is told; they do not call a provider. Provider-backed
  video and lip-sync exports have their own persisted render and media records; no child route starts a render
  implicitly.
