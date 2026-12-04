# StoryFrame phase-completion audit

**Audit date:** 2026-12-04. **Scope:** P0–P22 and D1–D6. The original audit changed no application code, deployment, hosted account, provider call, or external configuration. **Follow-up 2026-12-04:** the P16D format-plan export gap and the Preview pre-submit refresh guard were fixed and shipped in production commit `b33235086a2e4ac01c11342bd5b7ca62b4f554ca` (squash merge of PR #49). The P16D row and related notes were updated, but P16D remains **PARTIAL** until real square and horizontal MP4s are rendered and visually inspected.

## Audited build

| Field | Value |
| --- | --- |
| Application path | `storyframe/` (Vite/React client, Node HTTP server, Supabase, R2 adapters) |
| Specifications | Root prompt files `Phase 0 — …` through `Phase 22 — …`, `Phase D1 — …` through `Phase D6 — …`, `Master build contract`, `Configuration inventory`, `Add-on master prompt`, `Optional expansion prompts …` |
| Branch / HEAD | Local candidate `release/p16d-production` / `6ffc035…` (pre-squash); deployed `story-frame` / `b332350…` |
| Default branch | `origin/story-frame` / `b33235086a2e4ac01c11342bd5b7ca62b4f554ca` |
| Difference from default | None in application code; this audit/runbook evidence update is uncommitted documentation |
| P16D commit | Includes the export service, store contract, Studio UI, tests, README/roadmap, and this audit; squash-merged as `b332350…` and live. Remaining untracked: `artifacts/`, `storyframe/.claude/`, `storyframe/skills-lock.json` |
| Local build | Original audit: `npm run build` exit 0 at `2026-12-04T08:02:32Z`. After the P16D follow-up and full local suite: exit 0 at `2026-12-04T09:30:04Z`; metadata was generated from the pre-commit tree. The production build `b332350` reports `builtAt` `2026-12-04T10:36:23.038Z`. |
| Deployed origin | `https://storyframe-nse9.onrender.com` |
| Deployed commit | `/api/version` = `b33235086a2e4ac01c11342bd5b7ca62b4f554ca`, built `2026-12-04T10:36:23.038Z` |
| Deployed health | `/api/health` HTTP 200, `ok:true`, `ready.auth/ledger/storage:true` |
| Deployed preflight | Post-deploy `preflight:deploy` on `b332350` 34/34, exit 0, with `APP_ORIGIN=https://storyframe-nse9.onrender.com`. The earlier pre-release baseline was 32/33 because only local `APP_ORIGIN` was missing in the audit shell. |

The deployed app code is the P16D change set squash-merged as `b332350`; the local audit/runbook edits are documentation-only and are not part of that deploy. Evidence from the deployed service is read-only and does not substitute for a signed-in journey.

No secret value, session token, or signed URL was printed.

## Source of truth and conflicts

Used as source of truth:

- Root phase prompts P0–P22 and D1–D6 (all 29 present; no separate specification repository; the only remote is `Eugene799/story-frame`).
- `Master build contract` for modes, providers, model families, and global rules.
- `Configuration inventory` and `storyframe/.env.example` for configuration names and defaults.
- `storyframe/ROADMAP.md`, `storyframe/README.md`, and the Phase 17/22/D6 runbooks for claimed status and gate procedure.

Conflicts and stale sources:

- **Root `ROADMAP.md` is stale.** It names branch `phase-11-fixes`, commit `b7c27f4`, and deployed `961f26c`; the audited tree is `c807651` and the deployed build is `b332350`. It must not guide release decisions.
- **Root `README.md` is older than `storyframe/ROADMAP.md`.** It says “Phases 1–11 implemented” and treats later phases differently from the app roadmap. The app roadmap is the better status source, but its claims are still not acceptance evidence.
- **Optional-phase ordering conflicts.** The root `Optional expansion prompts` says P18–P22 follow launch. The app roadmap’s “minimum-launch scope” includes billing, invitation email, YouTube evidence and publishing/analytics, text translation, webhook delivery, and the Phase 17/22/D6 gates. The owner must resolve whether P19–P22 are launch scope or optional.
- **The app roadmap also conflicts with itself on P19:** its phase row says live translation is outside launch scope, while its minimum-launch narrative lists `es/fr/de/ja` translation.
- **No Phase 0 plan deliverable was found.** The prompt exists, but there is no consolidated Phase 0 provider matrix, database/entity plan, cost-rate schema, or resource/deployment proposal file. The README contains architecture material, not the Phase 0 plan.
- **P18’s specification lives inside the combined `Optional expansion prompts … Phase 18 — Long-form videos` file**, not a separate `Phase 18` file. It requires chapter-based 3–5-minute production, not merely 120 seconds.
- **`storyframe/PHASE-9-PLAN.md` predates the current 60-second provider cap** and is historical.
- No full phase specification was missing, so no criterion is marked SPEC MISSING. The missing Phase 0 artifact is an unmet deliverable, not a missing specification.

## Status counts (29 main phases)

| Status | Count | Phases |
| --- | --- | --- |
| COMPLETE | 0 | — |
| PARTIAL | 24 | P0–P16, P20, P21, D1–D5 |
| BLOCKED | 4 | P17, P18, P22, D6 |
| FAILING | 0 | P7 has a failing Leonardo sub-check, but no whole phase is FAILING |
| DEFERRED | 1 | P19 |
| NOT STARTED | 0 | — |

A main status is the dominant state. A phase marked PARTIAL can also contain a failed or blocked sub-check; those are listed in its row. P20 is PARTIAL because implementation exists, while its live acceptance is blocked on a real publishing adapter and an authorized channel.

No phase is COMPLETE on the audited build. Every phase has at least one required current-build live, hosted, browser, or exported-file check that was not executed, or a verified defect.

**Core release verdict: NOT READY.**

Reasons: no current-build live provider journey; P17 is an open gate; the live legal pages contain 35 and 21 bracketed placeholder tokens; the 90-second Mode A test is blocked by the 60-second render ceiling; saved plans now set the render canvas, but no real square/horizontal MP4 has been inspected; hosted tenancy, billing, invitation email, and discovery remain unverified or disabled.

**Earliest unmet prerequisite:** P1 — a real Ollama Cloud reply through the app on the audited build. The app has five enabled model IDs and the deployed status endpoint reports all five available. The README records five successful live requests on 2026-11-24 (before the Phase 2 auth boundary), but no current-build test or captured final reply exists in this checkout, and Nemotron has no direct-cloud ID.

**Exact unblock:** with owner approval and one disposable hosted account, send authenticated `POST /api/ai/test` requests through `https://storyframe-nse9.onrender.com` with an `Idempotency-Key`, sequentially for the five enabled families. Use the prompt “Write one short welcome sentence for StoryFrame.”, at most 500 prompt characters and 120 output tokens, at most 6 requests/minute and 30 s provider timeout. Maximum six calls total; record the final message, returned model, latency, and usage fields. Do not call Nemotron; record it unavailable. If no disposable account exists, creating two disposable hosted accounts is the immediate operational prerequisite (the second is needed for P2).

## P1 six-family coverage

The README’s historical table (2026-11-24) is the only per-family evidence. Its requests were made through the application server before auth was added; the table records latency and token counts, not the final reply text, and it is not evidence for `c807651`/`8cea877`.

| Family | Tested request ID | Historical result | Current build |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | success; 948 ms; 13 prompt / 14 output tokens | available in status; not retested |
| Gemma 4 31B | `gemma4:31b` | success; 777 ms; 22 / 13 | available; not retested |
| GLM 5.3 Flash | `glm-5.3-flash` | success; 920 ms; 21 / 29 | available; not retested |
| GPT-OSS 20B | `gpt-oss:20b` | success; 643 ms; 76 / 29 | available; not retested |
| MiniMax M3.1 Flash | `minimax-m3.1-flash` | success; 871 ms; 211 / 14 | available; not retested |
| Nemotron 3 Nano | — | unavailable; absent from `/api/tags` | disabled; `requestId:null`, no substitute |

App connectivity and six-family coverage are separate gates. Historical five-family success does **not** prove the current build displays a real reply or that all six are tested. Nemotron is honestly unavailable and must remain disabled unless account-level access is verified.

## Phase table

Evidence key: **T** = current `npm test` (112 files, 1,146 tests passed); **C** = code inspection; **L** = current deployed read-only probe; **H** = `/api/health`; **S** = `/api/ai/status`; **A** = unsigned request returned 401; **P** = deployed preflight; **M** = historical MP4 file inspection; **D** = app status docs/historical record; **R** = runbook.

| Phase | Status | Verified behavior | Missing / failed / blocked checks | Evidence | Exact next action |
| --- | --- | --- | --- | --- | --- |
| P0 Inspection and integration plan | PARTIAL | Architecture, environment inventory, dependency/roadmap material exist in the README and configuration inventory. | No consolidated Phase 0 plan deliverable: no provider matrix with configured/missing/verified/unsupported/unknown states, no database/entity plan, cost-rate schema, or resource/deployment proposal. | C `storyframe/README.md`, `Configuration inventory`, `storyframe/ROADMAP.md`; no Phase 0 plan file found | Write the one-page provider matrix and deployment proposal from the actual Render key list. |
| P1 Ollama connection and six families | PARTIAL | Protected `/api/ai/test`; server-side allowlist; five enabled IDs; deployed status reports five available; historical README records five successes and Nemotron unavailable. | No current-build real reply or UI capture; none of the six was retested on this build; Nemotron unavailable. | C `server/models.ts`, `server/ollama.ts`, `server/app.ts:2046`; S; D `README.md:2520–2536`; T `provider.test.ts`, `status.test.ts`, `config.test.ts` | Approved authenticated `/api/ai/test` per enabled family; record replies and Nemotron unavailability. |
| P2 Supabase auth and project data | PARTIAL | Session boundary, owner-scoped projects, RLS/migrations tests; unsigned `/api/projects` = 401; README claims historical two-user isolation (38/38). | No current hosted sign-in/sign-out, save/reload, conflict, deletion, or two-account read/write test; historical claim not rerun. | C `server/supabase-auth.ts`, `server/projects.ts`; T `auth.test.ts`, `session.test.ts`, `projects.test.ts`, `migrations.test.ts`; A; D | Two disposable accounts: create fixtures, attempt cross-account read/write, sign out and reload. |
| P3 Private R2 media | PARTIAL | Private R2 adapter, presigned URL bounds, deletion/reference rules, media audit code; storage ready. | No current hosted upload/playback/download, expiry, shared-reference deletion, or JSON2Video input-access check. | C `server/r2.ts`, `server/media.ts`, `server/media-audit.ts`; T `media.test.ts`, `media-audit.test.ts`, `r2-usage.test.ts`; H | Upload image/audio/video with one disposable account; reload, second-account refusal, delete one shared reference. |
| P4 Workspace, brief, script, storyboard | PARTIAL | Workspace/UI tests for brief, script, storyboard, locks, stable IDs, save/conflict, preview labels. | No browser create/edit/lock/reload/reopen with real auth and data; no responsive/mobile check. | T `workspace.test.tsx`, `brief-panel.test.tsx`, `ui.test.tsx`; C `src/workspace/*` | Browser: create, edit, lock, save, reload, reopen with a disposable hosted account. |
| P5 Ollama routing and planning | PARTIAL | Model registry, one-model-per-task routes, validated JSON proposals, lock/stale rejection, factual/fiction prompt logic. | No real Ollama planning call; no review/accept/reopen of real output. | C `server/planning.ts`, `server/models.ts`; T `planning.test.ts`, `planning-prompt.test.ts`, `planning-panel.test.tsx` | After P1, run angles/script/storyboard and transcript-clip requests through the app. |
| P6 Pexels/Pixabay stock | PARTIAL | Protected normalized search, cache, attribution, SSRF-safe import code; health reports both keys working. | No real image/video search, provider-failure run, or selected-asset import into R2. | C `server/stock.ts`; T `stock.test.ts`, `stock-panel.test.tsx`; H | One image and one video search, then import one selected asset into a disposable project. |
| P7 Cloudflare/Leonardo images | PARTIAL | Separate adapters, private persistence path, prompt/attach UI and tests; Cloudflare reported working. | No current generated image or scene attachment; live health reports **Leonardo “invalid”**. | C `server/image-providers.ts`, `server/image-generations.ts`; T `image-providers.test.ts`, `image-generations.test.ts`; H | Follow [Leonardo 401 remediation](#leonardo-401-remediation-p7) to rotate the production key, then generate and explicitly attach one image per provider. |
| P8 Deepgram narration/uploaded audio | PARTIAL | TTS adapter, uploaded-audio path, script fingerprint, measured-duration warning and tests; Deepgram reported working. | No current real TTS audio, playback, R2 persistence, or uploaded-audio fallback. | C `server/deepgram.ts`, `server/narration.ts`; T `deepgram.test.ts`, `narration.test.ts`, `narration-panel.test.tsx`; H | One short TTS call through the app; inspect audio bytes/duration; change the script to prove staleness. |
| P9 JSON2Video rendering | PARTIAL | Render adapter, job rows, bounded polling/sweep, output-copy code; historical 6 s, 10 s, and 60 s MP4s are real and readable. | No render on the audited build; no submission → completion → R2 → playback/download inspection. P9 requires a 90 s project, and the deployed `VIDEO_MAX_SECONDS` ceiling is 60 s. | C `server/json2video.ts`, `server/video-exports.ts:1728`; T `json2video.test.ts`, `video-exports.test.ts`, `video-render.test.ts`; M `storyframe/artifacts/live` = 6/10/60/60/60 s, Dec 2–3 | Approved 30 s render through the app; inspect stored MP4 and download; upgrade the plan before attempting P9’s 90 s test. |
| P10 Mode A stories/explainers | PARTIAL | Phase 10 workflow, revisions, checklist, continuity notes, save/lock/staleness tests; historical 2026-12-02 6 s/10 s live renders. | No current factual or fiction project through review, media, narration, and export. | T `phase10-workflow.test.ts`, `pre-render-checklist.test.tsx`; D `README.md` historical 18/18 runs | After P1/P8/P9, run one factual and one fiction project end to end; inspect both MP4s. |
| P11 Mode B product ads | PARTIAL | Product/campaign catalog, grounded concepts, frozen manifest, three hook variants, budget refusal. | No real product asset → approved concept → ad → three variants → export; planning is stubbed in tests. | T `products.test.ts`, `ad-concepts.test.ts`, `catalog-panel.test.tsx`; C `server/ad-concepts.ts` | Run one real ad with three controlled variants and inspect the exports. |
| P12 Mode C footage | PARTIAL | 12A ingest, 12B transcript, 12C proposals, 12D/12E exports and batches exist as local slices. | No live STT, live Ollama clip analysis, or actual captioned export. | See 12A–12E rows | Approve one real recording and run the sequence. |
| 12A Ingest | PARTIAL | MP4 probe, SHA-256, immutable copy, byte-range read, review-player tests. | No current hosted upload/seek/reload on the audited build. | T `footage.test.ts`, `footage-panel.test.tsx`; C `server/footage.ts` | Upload a disposable real MP4; verify seek, reload, and replacement refusal. |
| 12B Deepgram STT | PARTIAL | Separate Nova-3 adapter, reservation/settlement, cue normalization, append-only corrections; no double start. | No current real transcription or timestamp/audio-preservation check. | C `server/deepgram-stt.ts`, `server/footage-transcript.ts`; T `footage.test.ts` | Approved 30–60 s recording transcription; verify timestamps and correction immutability. |
| 12C Clip proposals | PARTIAL | Exact cue-derived ranges/quotes, context warnings, stale-revision refusal, owner scoping. | No real Ollama transcript analysis or review acceptance. | T `clip-proposals.test.ts`; C `server/footage-clip-proposals.ts` | After 12B/P1, propose clips for one real transcript and review ranges against the audio. |
| 12D Clip export | PARTIAL | Contiguous cue range, clip-relative SRT, trim/revision gating, caption bounds, framing without stretching. | No current JSON2Video clip render, caption burn-in inspection, or source traceability check. | T `clip-export.test.ts`, `clip-export-routes.test.ts` | Render one reviewed 10–30 s range; inspect MP4, captions, SRT, and source range. |
| 12E Batch export | PARTIAL | Bounded batch, duplicate-proposal rejection, independent per-clip failure/retry tests. | No real multi-clip batch, per-clip retry, subtitle files, or source-range manifest. | T `clip-export.test.ts`, `clip-export-routes.test.ts`; C `server/clip-exports.ts` | Render a three-clip batch with one forced failure; inspect retry and all artifacts. |
| P13 Scoped AI editing | PARTIAL | Allowlisted structured commands, lock/cost/timing preview, stale-base refusal, fingerprint recheck, atomic apply, one-revision undo. | No current live apply/undo or preservation-of-unrelated-content check. Natural-language edit is not wired; structured commands are the disclosed interface. | T `edit-plans.test.ts`, `edit-plan-routes.test.ts`; C `server/edit-plans.ts` | Apply a validated edit to a disposable project, undo, and diff unrelated scenes/assets. |
| P14 Cost ledger/rate matching | PARTIAL | Effective-dated rate fields, estimates vs actuals, unknown-rate handling, atomic reservations, project breakdown with R2 storage/operations. | No completed real project reconciled to provider usage/invoices across providers. | T `usage.test.ts`, `project-spend.test.ts`, `r2-usage.test.ts`; C `server/spend.ts`, `server/usage-ledger.ts` | After one real render, export the spend view and reconcile each provider line. |
| P15 Subscriptions/billing | PARTIAL | Plan catalog marked provisional, fake + Stripe adapters, idempotent checkout/webhooks, entitlements, quotas, cancellation tests; historical local Stripe test-mode pass 2026-11-30. | No hosted test-mode checkout/webhook/cancel/entitlement update; no live charge attempted (correct). | T `billing*.test.ts`, `billing-stripe.test.ts`; D `storyframe/ROADMAP.md`; live billing routes require auth | Hosted Stripe test mode with a test card and signed webhook; then owner approval for live keys. |
| P16 Backups, teams, brands, formats | PARTIAL | 16A bundle/restore, 16B roles/invitations/comments/approvals, 16C brands, and 16D crop plans exist locally; 16D now supplies the render canvas from the newest saved plan. | See subrows: email sender missing; no large hosted restore; no real square/horizontal MP4 inspected; the fix is live in `b332350`, but P16D remains PARTIAL until both real MP4s are inspected. | T `studio.test.ts`, `longform.test.ts`, `local-gates.test.ts`, `resend.test.ts`; P16D test below; L; P | Run each substep against hosted resources; inspect real format exports. |
| 16A Backup/import | PARTIAL | Versioned bundle, media bytes, checksum, ID remapping, tamper refusal, media-exclusion warning; tests. | No large hosted bundle or isolated restore (Phase 22 gate). | T `studio.test.ts` (“includes referenced media bytes…”, “excludes media that would exceed…”); `local-gates.test.ts` | Export/import a media-heavy project into an isolated target; verify new IDs and media. |
| 16B Teams | BLOCKED | Roles, expiring invitations, verified-email acceptance, revocation fencing, owner-only billing/API keys, reviewer read-only, fingerprint approvals; local doubles. | `RESEND_FROM_EMAIL` is absent from the Render env; no delivered invitation or signed-in acceptance. | Render env key list (presence only); T `studio.test.ts`, `resend.test.ts` | Set `RESEND_FROM_EMAIL` on a verified sender; send one invitation, accept signed in, then revoke. |
| 16C Brand recipes | PARTIAL | Reusable colors/fonts/pacing without private media; persistence and scoping tests. | No brand recipe applied to a real rendered export. | T `studio.test.ts` | Apply a brand to a disposable project and inspect typography/colors in the MP4. |
| 16D Formats | PARTIAL | **Fixed and live in production `b332350…`:** the export service reads the newest valid saved plan and uses its aspect ratio for the JSON2Video canvas — square → `squared`, horizontal → `full-hd`, vertical → `instagram-story`. The job request records `formatPlanId`, `format`, and `aspectRatio`; plan creation is unchanged. **Project tools** shows the active canvas and marks the newest saved plan **Next export**, moving the marker when a new plan is created; the **Preview** export section repeats the active canvas, refreshes the newest plan on window focus and immediately before submitting, shares a latest-request guard across both refreshes so an older response cannot overwrite the canvas, and refuses once with the updated canvas if it changed. | No real square/horizontal MP4 or visual inspection yet; plan text limits/product visibility remain advisory. The deployment and post-deploy preflight are verified, but P16D remains PARTIAL until both real MP4s are inspected. | C `server/video-exports.ts` `currentFormatPlan`, `resolutionForAspectRatio`, and `submit`; `server/studio-store.ts` newest-first `list` contract; `server/app.ts` wiring; `src/workspace/StudioPanel.tsx` active-plan summary/badge; `src/workspace/VideoExportSection.tsx` active-plan hint and pre-submit refresh; T `tests/video-exports.test.ts` “uses a saved square or horizontal format plan…”, “uses the newest of two saved format plans…”, and “does not apply a format plan saved on another project” (project A saves square; project B exports at the configured `sd` fallback, and its job has no `formatPlanId`, `format`, or `aspectRatio`), plus `tests/studio-panel.test.tsx` “marks the newest saved format plan…”, `tests/video-panel.test.tsx` “shows the newest saved format plan…”, “refreshes the active plan when the window regains focus”, “does not let an older initial plan response overwrite a focus refresh”, “does not let an older focus refresh overwrite the pre-submit plan check”, “shows the still-refreshing notice when focus starts after the pre-submit check”, and “refreshes the active plan and does not submit when the newest plan changed” (all format-plan export tests set `VIDEO_RESOLUTION=sd`, so a no-plan export would fail; the same-project test pins both rows’ timestamps so newest selection is deterministic and would keep the first plan if it regressed); `tests/fake-supabase.ts` mirrors the production `updated_at.desc` order; R [P16D square/horizontal MP4 verification](../runbooks/p16d-format-mp4-verification.md) | Run the linked [P16D runbook](../runbooks/p16d-format-mp4-verification.md) to render and inspect both real MP4s; record the job resolution, `ffprobe` dimensions, text/product visibility, and audio. |
| P17 Release readiness | BLOCKED | Local launch gates 6/6; unsigned project/stock/AI routes 401; post-deploy preflight 34/34; runbook exists. | No real Mode A/B/C journeys, hosted security/tenancy review, provider terms, backup policy, rollback approval, or legal completion. Runbook and every evidence row are open; live legal pages have 35/21 placeholders. | T `local-gates.test.ts`; P; A; L `/privacy`, `/terms`; R `docs/runbooks/phase-17-launch-audit.md` | Close the runbook after P1–P16 live checks; finalize legal copy; record approval. |
| P18 Long-form | BLOCKED | Chapter plan, outline approval, per-chapter generation, continuity, assembly lease, backup/import; historical 2026-12-02 outline/chapter/narration run (120 s proof, 11/14) is real. | No real multi-chapter MP4. The deployed ceiling and current plan cap one movie at 60 s; the phase requires 3–5 minutes (default floor 180 s, minimum 120 s). | T `longform.test.ts`, `longform-real.test.ts`; D `README.md`; C `server/config.ts:208`, `.env.example` | Upgrade JSON2Video to ≥180 s per movie (and sufficient credits), then rerun `verify:longform-live -- --duration 180 --chapters 3` with approval. |
| P19 Localized variants | DEFERRED | Deterministic fake translation preserves the original; glossary and timing warnings tested. | No real translation adapter, localized narration, or rendered output; narration voices are English-only. | C `server/studio-providers.ts` fake translator; D `storyframe/ROADMAP.md` | Keep demo-labeled and defer live translation, or add a real adapter plus non-English voices and a localized export. |
| P20 Publishing/analytics | PARTIAL | YouTube OAuth callback, PKCE/secret flow, signed state, encrypted tokens, connect/status/disconnect; publishing/analytics contracts remain `demo: true`. | No real upload adapter, app-authorized channel, approved publication, or real metrics. Live acceptance is blocked. | T `youtube-oauth.test.ts`, `youtube-oauth-routes.test.ts`, `youtube-gate.test.ts`; C `server/studio.ts` | Implement upload/analytics adapters, authorize a test channel, publish one approved test video, read real metrics. |
| P21 Public API and templates | PARTIAL | A: hashed scoped keys, idempotent public jobs, quotas, signed webhook delivery with SSRF checks, retries; B: sanitized templates. | No external client, live webhook delivery, or independent template project in a hosted account; public job result is fake. | T `studio.test.ts`, `webhook-delivery.test.ts`, `webhook-transport.test.ts`, `idempotency.test.ts`; C | Use an external client for one real job and a public webhook; apply a template in a second account. |
| 21A API credentials/jobs/webhooks | PARTIAL | Keys, quotas, signed delivery, retry sweeps, failure records; local tests. | `POST /api/public/jobs` writes `status: "succeeded"`, `demo: true`; no real job kind, external client, or live webhook. | C `server/studio.ts`; T `studio.test.ts`, `webhook-*`, `idempotency.test.ts` | Implement one real job kind; verify key revocation, quota, signed delivery, and retry to a public endpoint. |
| 21B Templates | PARTIAL | Sanitized reusable templates, asset IDs stripped, new project/scene IDs; local test. | No template version field or placeholder assets; no hosted second-account application. | T `studio.test.ts`; C `shared/studio-contract.ts` | Add template versioning and placeholder assets; apply from a second authorized account. |
| P22 Load/DR | BLOCKED | Read-only load harness with `--approve` gate, local p50/p95/p99 test, backup import into a fresh fake instance. | No hosted load window, multi-instance behavior, isolated restore, or measured RPO/RTO. Runbook open. | T `load-harness.test.ts`, `verify-load-cli.test.ts`, `local-gates.test.ts`; R `docs/runbooks/phase-22-load-and-dr.md` | Provision staging Supabase/R2 plus an approved window; run `verify:load --approve`; restore into an isolated target. |
| D1 Discovery preferences/UI | PARTIAL | Preferences, short/long tabs, save/dismiss/replace, demo labels, account isolation tests. | Live discovery off; no filter controls for niche/duration/region/language/goal/evidence type; cards omit audience fit/prompt/evidence status; no browser/mobile/keyboard audit. | T `studio.test.ts`, `studio-panel.test.tsx`, `ui.test.tsx`; C `StudioPanel.tsx` | Add the missing filters/card fields/actions; enable live after D2/D3. |
| D2 Trend evidence | PARTIAL | YouTube Data adapter, snippet/statistics mapping, 30-day expiry, Pacific-time quota/account ledger, atomic reservations, refunds, fail-closed gate. | `YOUTUBE_DISCOVERY_MODE` is absent from the Render env; no real evidence card. Default is demo. | C `server/youtube-data.ts`, `server/discovery-youtube.ts`, `server/discovery-quota.ts`; T `discovery-youtube.test.ts`, `discovery-quota.test.ts`; Render keys | Record a product decision; set `YOUTUBE_DISCOVERY_MODE=live` with an `AIza` key; run one niche and one region/category query. |
| D3 Ollama ideas | PARTIAL | Six idea cards per batch with title/hook/angle/audience fit/duration/goal/prompt/outline/evidence IDs/limitations and demo labels. | Ideas come only from the deterministic fake provider; no Ollama idea adapter, JSON repair, or evidence-grounded live batch. | T `studio.test.ts`, `studio-panel.test.tsx`; C `server/fake-studio.ts`, `server/studio-providers.ts` | Wire an Ollama idea adapter with bounded repair and evidence-ID validation; run short and long batches. |
| D4 Refresh/dedupe | PARTIAL | New batch, saved-ID evidence reuse, replacement, feedback, stale batches, saved retention, rate limits. | Only one refresh action (“Generate new ideas”), not distinct New Ideas and Update Trend Data; the UI says “same evidence” while a saved-batch refresh calls `refreshEvidence`; dedupe is exact lowercase/title only. | T `studio-refresh.test.ts`, `studio-discovery-expiry.test.ts`; C `server/studio.ts` | Split the two operations, make the freshness label match, add normalized dedupe and recently shown angles. |
| D5 Idea → project | PARTIAL | Server creates an editable story project from an idea, preserves outline/evidence provenance, links `projectId`, clamps duration, starts no media/render jobs. | UI creates immediately from the card; no editable project-creation summary or explicit acceptance; no live short idea → real export; long-form limit unverified in browser. | T `studio.test.ts`, `studio-panel.test.tsx`; C `server/studio.ts` | Add the confirmation/edit summary; complete one short idea → project → script/storyboard → real export; verify no paid job starts on create. |
| D6 Discovery production audit | BLOCKED | Local gate checks demo labels, evidence-ID resolution, limitations, and conversion provenance. | No real evidence, freshness labels, quota failure, cost observation, event tracking, mobile/keyboard audit, or approval; runbook open. | T `local-gates.test.ts`; R `docs/runbooks/d6-discovery-audit.md` | Complete D2–D5 live, then execute every D6 runbook row. |

## Release blockers in dependency order

1. **P1 — current-build live Ollama reply and six-family coverage.** Historical 5/6 success is not current evidence; Nemotron is unavailable. This blocks P5, P10, P11, P12C, P18, and D3–D6.
2. **P2 — hosted two-account isolation and session lifecycle.** The boundary rejects unsigned requests, but no current two-account read/write, reload, conflict, or deletion test exists.
3. **P3 — hosted private R2 media.** Upload, playback, expiry, shared-reference deletion, and render-provider input access are unverified.
4. **P9 — real render and 90-second export.** No MP4 was produced on this build; the 60-second ceiling is below P9’s required 90-second project. P8 live narration and P12B live STT are also unverified.
5. **P6/P7 — live stock and images.** No current search/import or generated image; Leonardo is reported invalid.
6. **P10/P11 — real end-to-end exports.** Mode A and Mode B have local workflow tests only.
7. **P14/P15 — real cost and hosted billing.** No traceable real project breakdown; hosted Stripe test-mode checkout and webhook not run.
8. **P16 — email, restore, and format output.** `RESEND_FROM_EMAIL` is absent; no large hosted restore; saved plans now set the render canvas, but no real square/horizontal MP4 has been inspected.
9. **Legal content and P17 approval.** `/privacy` and `/terms` contain 35 and 21 placeholders; the runbook has no completed evidence rows or approval.
10. **P20/P21/P22/D6 if they remain launch scope.** Publishing is demo-only; public jobs are fake; load/restore and discovery gates are open.

## Critical security, data-loss, billing, or export defects

- **Legal pages are not launch-ready:** live `/privacy` and `/terms` contain 35 and 21 bracketed placeholder tokens. This is a P17 blocker.
- **90-second Mode A cannot export:** `Master build contract` and `Phase 9` require 30–90-second tests; `server/config.ts:300` defaults `VIDEO_MAX_SECONDS` to 60, `.env.example` documents the free-plan 60-second cap, and the deployed `VIDEO_MAX_SECONDS` was confirmed to be 60. The 90-second case is refused before submission.
- **Leonardo is configured but unusable:** live `/api/health` reports `leonardo: "invalid"`; P7’s real image acceptance path cannot pass until the Production API key is rotated. See [Leonardo 401 remediation](#leonardo-401-remediation-p7).
- **Invitations cannot be delivered:** `RESEND_FROM_EMAIL` is absent from the Render env, so P16B/P17 email paths are blocked even though `RESEND_API_KEY` is present.
- **Live discovery is off:** `YOUTUBE_DISCOVERY_MODE` is absent, so D1–D6 remain demo-only. This is correct labeling, not production evidence.
- **Nemotron is unavailable:** `/api/ai/status` returns `requestId:null` and `available:false`; no substitute is configured. The other five are available but not current-build tested.
- **Long-form cannot render:** the current 60-second plan is below P18’s 3–5-minute requirement (default floor 180 s; minimum 120 s). The historical 120-second proof passed planning/narration but produced no MP4.
- **Public API jobs are fake:** `POST /api/public/jobs` records `status: "succeeded"`, `demo: true`; P21A’s external-client acceptance is not possible until a real job kind exists.
- **Publishing/analytics are demo-only:** P20 has OAuth/token plumbing but no real upload or analytics adapter; P20 acceptance is unmet.
- **No current-build exported video:** the inspected MP4s are 6/10/60/60/60 seconds, dated 2026-12-02/03, and predate the audited build. They are historical evidence only.
- **Hosted tenancy and billing are unverified:** no confirmed security defect, but cross-user isolation, billing idempotency, and quotas were not exercised on current hosted data.
- **Stale root roadmap:** root `ROADMAP.md` names the wrong branch, commit, and deployment; it should not guide release decisions.

## Leonardo 401 remediation (P7)

**Diagnosis (2026-12-04).** Production `/api/health` at `b33235086a2e4ac01c11342bd5b7ca62b4f554ca` reports `leonardo: "invalid"` while the other checked providers report `working`/`present`. `LEONARDO_API_KEY` is present; readiness would report `missing` if it were absent. The check calls `GET https://cloud.leonardo.ai/api/rest/v1/me` with `Authorization: Bearer <key>` and maps HTTP 401/403 to `invalid` (`server/provider-validation.ts`, `validateLeonardoKey`). The recorded live probe for this key was HTTP **401** with `{"error":"Authentication hook unauthorized this request","code":"access-denied"}` (`docs/youtube-oauth/README.md`). This is a rejected credential, not a plan or credit-balance result: the probe reads `/me` and never starts a generation or checks credits. A 403 would also surface as `invalid` and can indicate an account/key restriction; the recorded evidence is 401.

**Exact Production API key rotation (owner action; no code change):**

1. Sign in to the Leonardo web app and open [API Access](https://app.leonardo.ai/api-access). Confirm the account has API access and API credits. API access and credits are separate from web-app subscription plans; credits are needed for generations, but buying credits does not fix a 401.
2. Open [API Keys](https://app.leonardo.ai/api-access/api-keys) and create a new **Production API key**. Leonardo API keys use UUID format; do not reuse a revoked key or an obsolete User API key.
3. Copy only the key value. Do not include `Bearer `, quotes, or surrounding whitespace; the server trims the value and adds the Bearer prefix itself.
4. In the Render dashboard for the `storyframe` service, open **Environment**, replace `LEONARDO_API_KEY` with the new value, and save. Never commit the key, paste it into chat or logs, or put it in the repository. Revoke the old key in Leonardo after the replacement works.
5. Restart or redeploy the service so it reads the new environment value. The readiness check caches per key for five minutes; a new key has a new cache entry, and a restart clears the cache.
6. Verify the credential directly, then verify readiness:

   ```bash
   curl -fsS -H "Authorization: Bearer $LEONARDO_API_KEY" \
     https://cloud.leonardo.ai/api/rest/v1/me
   curl -fsS https://storyframe-nse9.onrender.com/api/health
   ```

   Expect HTTP 200 from `/me` and `"leonardo":"working"` from `/api/health`. Actual image generation still requires API credits; `/me` succeeding does not prove a generation balance.
7. If a newly created key still returns 401, confirm it is an active Production key in UUID format and that the account has not reached the 10-key limit. If it returns 403, check account/key restrictions with Leonardo support rather than buying a plan; a plan change does not address an authentication rejection.

## Waiting-on-owner items

| Item | Exact configuration or approval |
| --- | --- |
| Live-test approval and budget | Approve six Ollama calls maximum (five enabled families; Nemotron omitted), with the P1 limits above; record the final replies. Separately approve one short Deepgram TTS, one 30–60 s STT, one Pexels image, one Pixabay video, one Cloudflare image, one 30 s JSON2Video render, and one 90 s render after a plan upgrade. No live charge. |
| Disposable hosted accounts | Two accounts with disposable fixtures for P2 and every live journey; no customer data. |
| Stripe | Hosted test-mode restricted key, `STRIPE_WEBHOOK_SECRET`, `BILLING_PROVIDER=stripe`, public webhook endpoint; no live charge. |
| Resend | Verified sending domain and `RESEND_FROM_EMAIL`. |
| Leonardo | Rotate `LEONARDO_API_KEY` to a new Production API key using [Leonardo 401 remediation](#leonardo-401-remediation-p7); live health currently says invalid. |
| JSON2Video | Plan that permits ≥90 s for P9 and ≥180 s (3–5 min) for P18, with sufficient credits; record the maximum credit spend before each render. |
| YouTube | OAuth verification, app-authorized test channel, real publishing/analytics adapters, and a product decision for `YOUTUBE_DISCOVERY_MODE=live`. |
| Legal | Legal entity name, address, effective dates, retention, cancellation/refund, liability, DMCA, and privacy contacts. |
| Phase 22 | Staging Supabase project, staging R2 bucket, isolated restore target, and an approved load window. |
| Scope decision | Resolve whether P19–P22 are optional (root prompts) or minimum launch (app roadmap), including the P19 translation conflict. |

## Deferred features that should not delay the release

- P19 live translation, localized narration, and localized export (fake-only today; English-only voices). **Conflict:** the app roadmap’s minimum-launch narrative lists four languages; the owner must decide.
- P18 long-form beyond the current 60-second plan (and beyond 3–5 minutes until the plan is upgraded).
- P21B template marketplace, template versioning, and placeholder-asset polish.
- P20 analytics depth and automated publishing, if manual/export publishing is accepted for launch.
- Full P22 capacity testing beyond the read-only smoke profile, if the owner accepts a documented launch-scope exception; the app roadmap currently treats P22 as a gate.
- Enterprise SSO/SCIM, SerpApi trends, ElevenLabs Portuguese narration, and additional provider depth.

## Retest checklist for P1

1. With owner approval, create/sign in to a disposable hosted account and confirm `/api/ai/status` reports the five enabled IDs; record Nemotron as unavailable.
2. Send `POST /api/ai/test` with `Idempotency-Key` and model `gemma`; prompt “Write one short welcome sentence for StoryFrame.” Capture the final message, returned model, latency, usage fields, and sanitized error.
3. Repeat sequentially for `deepseek-v4.1-flash`, `glm-5.3-flash`, `gpt-oss:20b`, and `minimax-m3.1-flash`; stay within six calls, 500 prompt characters, 120 output tokens, and 6 requests/minute.
4. Do not call Nemotron or substitute another family; record its unavailable status.
5. Verify the `ai_usage` rows settle and the UI displays the final reply; confirm no key or upstream URL leaks into the response or client.
6. Record the evidence in the Phase 17 matrix, then proceed to P2 two-account isolation.

## Production release evidence (2026-12-04)

| Item | Result |
| --- | --- |
| Release pull request | [#49](https://github.com/Eugene799/story-frame/pull/49), squash-merged to `story-frame` |
| Merge commit | `b33235086a2e4ac01c11342bd5b7ca62b4f554ca` |
| Render deploy | `dep-dc99f368bjmc738klao0`, trigger `new_commit`; created `2026-12-04T10:35:56Z`, finished `2026-12-04T10:37:02Z`, status `live` |
| Live `GET /api/version` | 200; `{"commit":"b33235086a2e4ac01c11342bd5b7ca62b4f554ca","builtAt":"2026-12-04T10:36:23.038Z"}` |
| Post-deploy preflight | 34/34, exit 0, with `APP_ORIGIN=https://storyframe-nse9.onrender.com` |
| P16D status | **PARTIAL**; deployment verified, but no real square or horizontal MP4 has been rendered and visually inspected |

## Commands and evidence executed (current build)

| Check | Result |
| --- | --- |
| `npm run check` | exit 0 |
| `npm test -- --reporter=dot` | 112 files, 1,146 tests passed; 80.24 s; exit 0 (after the P16D follow-up, refresh guard, and focus/submit race tests) |
| `npm run build` | exit 0 at `2026-12-04T09:30:04Z`; metadata generated from the pre-commit tree, after the P16D follow-up |
| `npm run verify:sql` | 250/250 checks passed |
| `npm run verify:local-gates` | 6/6 tests passed |
| `npm run check:migrations -- --base 8cea877… --head HEAD` | PASS; no applied migration modified/deleted/renamed/retyped; 42 files in base |
| `preflight:deploy https://storyframe-nse9.onrender.com` (pre-release baseline) | 32/33; only local `APP_ORIGIN` missing in the audit shell; Render key list contains `APP_ORIGIN` |
| `APP_ORIGIN=https://storyframe-nse9.onrender.com npm run preflight:deploy -- https://storyframe-nse9.onrender.com` (post-deploy) | 34/34, exit 0 |
| MP4 duration reader on `storyframe/artifacts/live/*.mp4` | 6, 10, 60, 60, 60 s; files dated Dec 2–3 (historical, not this build) |
| Live `GET /api/version` | 200; commit `b33235086a2e4ac01c11342bd5b7ca62b4f554ca`, built `2026-12-04T10:36:23.038Z` |
| Live `GET /api/health` | 200; `ok:true`; `leonardo:invalid`; other listed providers “working”/“present” |
| Live `GET /api/ai/status` | 200; five models available; Nemotron unavailable with reason |
| Live unsigned `GET /api/projects` | 401 `UNAUTHORIZED` |
| Live `GET /privacy`, `/terms` | 200; 35 and 21 bracketed placeholder tokens |
| Render env key list | Names only, no values; `RESEND_FROM_EMAIL` and `YOUTUBE_DISCOVERY_MODE` absent; `APP_ORIGIN` present; the deployed video ceiling was confirmed to be 60 s |

**P16D follow-up checks (working tree, after the fix):**

| Check | Result |
| --- | --- |
| `npm run check` | exit 0 |
| `npx vitest run tests/video-exports.test.ts tests/video-render.test.ts tests/studio.test.ts` | 3 files, 79 tests passed |
| `npx vitest run tests/video-exports.test.ts -t "format plan"` | 3 passed, 21 skipped |
| `npx vitest run tests/video-exports.test.ts -t "does not apply a format plan saved on another project"` | 1 passed, 23 skipped; exit 0 |
| `npx vitest run` | 112 files, 1,146 tests passed; 80.24 s |
| `npx vitest run tests/studio-panel.test.tsx tests/video-panel.test.tsx` | 2 files, 25 tests passed |
| `npm run build` | exit 0 at `2026-12-04T09:30:04Z`; metadata generated from the pre-commit tree |
| `npm run verify:sql` | 250/250 checks passed |
| `npm run verify:local-gates` | 6/6 tests passed |

The full suite, build, SQL, local-gate, and migration checks were rerun after the refresh guard and tests. No provider call or configuration change was performed by those local checks. The separately authorized production release then deployed `b332350`; its evidence is recorded above.

Evidence types used: code inspection; current mocked/offline tests; historical live README records; current deployed read-only probes; historical exported-MP4 inspection; post-deploy preflight. No current live provider generation, browser interaction, hosted account creation, or configuration change was performed; the only deployment is the authorized `b332350` release recorded above. A passing build does not prove a workflow; a mocked test does not prove a provider connection; a “working” health status does not prove generation; historical MP4s do not prove this build; a deployed page does not prove P17 acceptance.
