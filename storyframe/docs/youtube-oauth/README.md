# YouTube OAuth verification packet — legal drafts

**Status:** Prepared 2026-11-29; credential status corrected 2026-12-02. Documentation only.
Not legal advice. Not published.
The app now serves public `/privacy` and `/terms` routes rendered from these drafts, plus a
public landing page at `/`. The copy still contains bracketed entity, contact, and retention
placeholders and must be finalized before publication. The OAuth credentials are present and
correctly named: `YOUTUBE_DATA_CLIENT_ID` is the Google OAuth Web client ID,
`YOUTUBE_DATA_CLIENT_SECRET` holds the client secret, and `YOUTUBE_DATA_API_KEY` holds a real
39-character `AIza` Data API key for discovery. The Render service has an exact `APP_ORIGIN`
and a 32-byte `YOUTUBE_TOKEN_ENCRYPTION_KEY`. `YOUTUBE_ANALYTIC_CLIENT_ID` is also present but
is not read by the app; all three scopes use `YOUTUBE_DATA_CLIENT_ID`. There is still no app-authorized channel and no
real publishing or Analytics adapter. The callback and encrypted token lifecycle are
implemented and tested against local test doubles; `npm run verify:youtube-gate` checks the
local gate and every recorded submission fact. A YouTube channel is connected to Freebuff
integrations, but that is an account link, not an app authorization: it gives the server no
token and no channel. The client type, project ownership, API restrictions, and OAuth
consent-screen state were not inspected. The client ID is separate from OAuth verification and
does not satisfy it: it authorizes no channel and grants no upload or Analytics scope. The
Gemini project IDs identify a Google Cloud project configured for Gemini; their relationship to
the YouTube client was not inspected, and a Gemini key or project ID cannot authorize YouTube.

These are the two public pages Google's OAuth review requires. They are written for the
launch state, not for the current fake-backed build. Read **Claims to reconcile before
publishing** before either page goes live; a policy that describes a feature the
production app does not have is a rejection risk and a misrepresentation.

## Files

- [PRIVACY_POLICY.md](PRIVACY_POLICY.md)
- [TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md)

## Publication requirements

1. Publish both pages at public HTTPS URLs on the same verified domain as the home page:
   `https://[PRODUCTION DOMAIN]/privacy` and `https://[PRODUCTION DOMAIN]/terms`.
   No login, paywall, region block, or `noindex`.
2. Link both from the public home page footer and link the privacy policy from the Google
   consent screen.
3. Replace every `[BRACKETED]` value and remove the draft-status block. Rewrite the
   relative privacy link in the terms to `/privacy`.
4. Reconcile the provider table and retention table with production.
5. Have counsel review the final copy, especially the liability, arbitration, refund, and
   privacy-rights sections.
6. After publishing, record the URL, date, and reviewer in the OAuth packet in
   [`../../ROADMAP.md`](../../ROADMAP.md).

## Facts to supply

| ID | Fact | Needed for | Current repository fact |
| --- | --- | --- | --- |
| F1 | Legal entity name, entity type, registration number, registered address, country | Both | Not in the repository. |
| F2 | Production domain and exact product name | Both | App name is StoryFrame; `APP_ORIGIN` is unset, so no production origin is configured. |
| F3 | Privacy, support, legal-notice, and security email addresses; mailing address | Both | None exist in the repository. |
| F4 | Effective date and last-updated date | Both | Draft date only (2026-11-29). |
| F5 | Minimum user age and whether the service is directed to children | Both | Not set. YouTube requires the local minimum age; 13+ in the United States. |
| F6 | Governing law, venue, arbitration/class-action position | Terms | Not set. |
| F7 | Liability cap and non-waivable carve-outs | Terms | Not set. |
| F8 | Subscription renewal, cancellation, refund, tax, and credit terms | Terms | Plan catalog exists; legal billing terms do not. |
| F9 | Retention periods for accounts, projects, media, YouTube tokens, publications/analytics, billing, support, logs, and backups | Both | Media defaults: deleted media 24 hours, unreferenced media 7 days. Invitations 7 days. Discovery evidence is designed for a 30-day maximum. Other periods are unset. |
| F10 | Account-deletion window and backup exception | Both | `POST /api/account/delete` now revokes YouTube access, cancels an active subscription, cascades owner-scoped rows from `auth.users`, and deletes private objects before the auth user, aborting retryably if storage is unreachable. The policy still needs the final deletion window and backup exception. |
| F11 | EU/UK representative and DPO, if required | Privacy | Not set. |
| F12 | International-transfer mechanism and provider data locations | Privacy | Not set. |
| F13 | Subprocessor list, DPAs, and no-training commitments | Both | Provider list below is from code and deployment docs; contracts are not in the repository. |
| F14 | Cookie/analytics tools and consent approach | Privacy | Supabase session uses browser storage. No advertising or third-party analytics script was found. |
| F15 | Whether Gemini will process user content | Privacy | No Gemini code path. `GEMINI_API_KEY` is present but the API is blocked; not a current provider. |
| F16 | Whether any human reads YouTube API Data | Privacy | No process exists. The policy states no human review except security, abuse, law, or consent. |
| F17 | OAuth callback, scopes, token encryption, and token storage | Both | Callback and encrypted token lifecycle implemented. Callback: `/api/oauth/google/callback`; scopes are upload, readonly, and analytics readonly; tokens are AES-256-GCM ciphertext in `studio_records`. Tested against local Google doubles only; no live client secret, channel, or adapter. See **YouTube OAuth client inputs to supply** below. |
| F18 | Account-deletion path and verification process | Both | No route. The drafts use an email request placeholder. |
| F19 | CCPA/CPRA applicability and required notices | Privacy | Not assessed. |
| F20 | DMCA agent and legal-notice address | Terms | Not set. |
| F21 | Legal review completed | Both | Not done. |

## YouTube OAuth client inputs to supply

These four inputs define the OAuth client. The credential and redirect inputs are supplied;
project ownership and consent-screen state still need confirmation. Do not create or change
Google resources on this packet's behalf. Put a client secret in Settings → Project settings →
Secrets, never in this file or chat.

| Field | What to supply | Current state | Recommendation |
| --- | --- | --- | --- |
| Client type | Confirm that the existing `YOUTUBE_DATA_CLIENT_ID` is a **Web application** OAuth client, or supply a new Web application client ID. Desktop, Android, iOS, Chrome-extension, and TV/Limited-input clients use a different authorization flow. | Client ID present; its type was not inspected. | Web application. It is the type that fits a hosted server-side HTTPS callback and refresh-token storage. |
| Credential flow | Choose a confidential Web application client with a client secret, or a public client with PKCE. Supply the secret only through project settings. | `YOUTUBE_DATA_CLIENT_SECRET` is present and correctly named; the client secret is no longer stored under `YOUTUBE_DATA_API_KEY`. | Confidential client with `YOUTUBE_DATA_CLIENT_SECRET`. For a Web application client, PKCE does not replace the secret. |
| Redirect URI | Exact production and local callback URLs, plus `APP_ORIGIN`. No wildcard, query string, fragment, or trailing-slash ambiguity. | `APP_ORIGIN` is set on the Render service to `https://storyframe-nse9.onrender.com`; the callback resolves to `https://storyframe-nse9.onrender.com/api/oauth/google/callback`. | That production callback and `http://localhost:8787/api/oauth/google/callback`. |
| Project ownership | Project ID and number; whether `YOUTUBE_DATA_CLIENT_ID` belongs to it; confirmation that it is the intended production project; consent-screen and YouTube API enablement state. | Ownership, consent state, and API enablement were not inspected. | One production project owning both credentials, with YouTube Data API v3 and YouTube Analytics API enabled. |

## Executable submission gate

Run `npm run verify:youtube-gate` from `storyframe/`. The command makes no Google call and
prints no secret. It checks the four client inputs plus the local callback and token
implementation, then reads [`gate-facts.json`](gate-facts.json) for the Google-side project,
channel, legal, compliance, and lifecycle facts. `--discovery` runs a separate live
discovery readiness check, which reads the Supabase ledger tables (migrations 41–42) and
probes the failed-call release RPCs without changing a row; `--technical` remains offline.
The manifest groups related checks under
`confirmed`; each gate line names the prerequisites covered by its group. It exits `1` until
every group is confirmed; `--technical` limits the run to the executable OAuth checks and does
not read the manifest. `--json` prints the machine-readable result. Fill the manifest
only with facts verified in Google Cloud, on the authorized channel, or on the published
pages; a client secret never belongs in it.

## Providers reflected in the drafts

| Provider | Purpose | Data category | Current status |
| --- | --- | --- | --- |
| Supabase | Authentication and database | Account, profile, project, studio, usage, billing records | Live code path. |
| Cloudflare R2 | Private media storage | Uploaded media, audio, renders | Live code path; R2 credentials were not live-tested in this audit. |
| Render | Application hosting | Request and security logs | Production target per the application README. |
| Ollama Cloud | AI planning and generation | Prompts, project text, model output | Live code path. |
| Deepgram | Narration and transcription | Narration text, audio, transcripts | Live code path; transcription requests opt out of Deepgram's Model Improvement Program. |
| JSON2Video | Video rendering | Media URLs, narration, text, render output | Live code path. |
| Everypixel Labs | Lip sync | Video and audio inputs | Live code path. |
| Pexels / Pixabay | Stock media search | Search queries and selected media | Live code path. |
| Cloudflare Workers AI / Leonardo | Image generation | Image prompts and generated images | Live code path. |
| Stripe | Checkout, subscriptions, webhooks | Billing contact, subscription, invoice, payment status | Adapter exists; migrations 35–40 are applied, and a local test-mode run on 2026-11-30 verified checkout, signed webhook delivery, duplicate-checkout cancellation, and scheduled cancellation. Hosted and live checkout remain unverified. |
| Resend | Transactional invitation email | Recipient email, invitation link | Adapter exists and is tested against a local double; `RESEND_FROM_EMAIL` is missing, so no live send has been verified. |
| Google / YouTube | OAuth, uploads, status, analytics | Channel identity, video metadata, OAuth tokens, analytics | OAuth callback, token storage, refresh, revoke, and a Publishing-tab connection UI exist and are tested against doubles; publishing/analytics adapters, a client secret, and channel authorization are still missing. A read-only Data API key exists for public reads. |
| ElevenLabs | Localized narration | Narration text and audio | Deferred; SDK and server-only client module installed. Read-only voices/subscription check passed 2026-11-29; no narration wiring or synthesis. |
| Gemini | None | None | Credential present but blocked; no code path. Do not list it unless a feature ships. |
| SerpApi | Trend data | Search queries | Deferred; no code path. |

## Claims to reconcile before publishing

| Claim in the drafts | Current reality | Required before publication |
| --- | --- | --- |
| Resend sends invitation email | The route now sends a token link when Resend is configured and otherwise returns the one-time token; tested against a local double, not a live send. | Verify a real invitation after setting a verified `RESEND_FROM_EMAIL`, or remove the claim. |
| OAuth refresh tokens are stored server-side and not returned to the browser | Implemented with AES-256-GCM ciphertext in `studio_records`, server-only routes, and tests against local doubles; not verified against a live channel. | Complete a live channel authorization and access-control review before publishing. |
| Disconnecting or revoking deletes the token within the stated window | Implemented: revoke at Google, then delete; a failed revoke leaves a pending marker. Tested against doubles, not live. | Complete a live revocation and deletion check before publishing. |
| Stored YouTube evidence expires within 30 days | Fake evidence expires in 6 hours; no real adapter or expiry sweep exists. | Implement the real adapter and expiry enforcement. |
| Analytics come from the YouTube Analytics API | The fake provider returns zeroed demo observations; no Analytics adapter exists. | Implement the real Analytics adapter and complete a live query. |
| Stripe subscriptions are live | Adapter exists, migrations 35–40 are applied, and a local Stripe test-mode run on 2026-11-30 verified checkout, signed webhook delivery, duplicate-checkout cancellation, and scheduled cancellation; hosted and live checkout are unverified. | Register the hosted test-mode endpoint and run a hosted checkout, then switch to live keys. |
| Account deletion by request is available | No route exists; only database cascades. | Add a documented deletion process and an operator runbook. |
| We do not sell data or use it for advertising | Design intent; no ad code was found. | Confirm no ads, data brokers, or sale arrangements exist. |
| No human reads YouTube API Data | No review process exists. | Confirm access controls and written policy; document exceptions. |

## Credential readiness (2026-11-29)

Values were not printed. Presence was checked by environment-variable name; connected
accounts were checked read-only through their integration tools. No Google Cloud console
inspection was performed, so client type, project ownership, key restrictions, and OAuth
consent state remain unverified.

| Credential or account | Result | Meaning for this gate |
| --- | --- | --- |
| `GEMINI_API_KEY` | Present; `ListModels` returned HTTP 403 `PERMISSION_DENIED` ("blocked"). | Not usable as-is. The key may be restricted, the Generative Language API may be disabled, or the project may be suspended. A Gemini key cannot create YouTube OAuth credentials. |
| `GEMINI_PROJECT_ID`, `GEMINI_PROJECT_NUMBER` | Present. | Identify a Google Cloud project configured for Gemini. Its YouTube API enablement and relationship to the YouTube key/client ID were not inspected; it is not a service account or OAuth client, and a Gemini key or project ID cannot authorize YouTube. |
| `YOUTUBE_DATA_CLIENT_ID`, `YOUTUBE_DATA_CLIENT_SECRET`, `YOUTUBE_DATA_API_KEY` | All three are present and correctly named: the client ID is a Google OAuth Web client ID, the secret starts `GOCSPX-`, and the Data API key is a 39-character `AIza` key. Values were not printed. | The OAuth routes can load once the service is deployed. Remaining work is the app-authorized channel, the real publishing/Analytics adapters, legal copy, and Google verification. The client type, project ownership, and API restrictions were not inspected. A channel is connected to Freebuff integrations, but that is not an app authorization. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_API_KEY` (legacy names) | Unset. No service-account JSON, no `gcloud` ADC file. | The repository does not read these legacy names. The `YOUTUBE_DATA_*` OAuth names are documented in `.env.example` and read by `server/youtube-oauth.ts`. |
| `APP_ORIGIN`, `YOUTUBE_TOKEN_ENCRYPTION_KEY` | Set on the Render service: `APP_ORIGIN=https://storyframe-nse9.onrender.com` and a 32-byte base64 token-encryption key. Values were not printed. | The required public policy URL and redirect URI are defined, and the OAuth token store can encrypt. Confirm the same key is stored in project settings before the next env sync. |
| Resend integration | Connected. Domain listing returned HTTP 401: "This API key is restricted to only send emails." `RESEND_API_KEY` is present in project settings. | The sending key is valid for sending but cannot read domains. The adapter and route are implemented and read `RESEND_API_KEY` plus `RESEND_FROM_EMAIL`; no from-address is set, so no live invitation has been sent. |
| ElevenLabs integration | `ELEVENLABS_API_KEY` is present in project settings. Live read-only check on 2026-11-29 through `server/elevenlabs.ts`: `client.voices.search()` returned a 10-voice page and `client.user.subscription.get()` returned active Starter with **0 of 40,000** characters used. No synthesis call was made. | The credential, SDK, and server module work end to end for read-only workspace access. TTS, narration wiring, a rate/quota guard, and a live synthesis/error-path check remain. |
| Stripe integration | Connected; live balance returned in USD; no `STRIPE_SECRET_KEY` visible to this shell. | Account is connected; test mode is usable and the billing schema is applied through migration 40, but live charges are not enabled and no hosted test-mode or live checkout is verified. |
| Cloudflare API token | Token verification returned HTTP 200; account listing returned an empty result; account ID and R2 S3-style keys are present. | Token is valid but may lack account-read scope. R2 was not live-tested here. |
| Ollama | Key present; `GET /api/tags` returned HTTP 200. | Reaches the provider; no generation call was made. |
| Deepgram | Key present; `GET /v1/projects` returned HTTP 200. | Reaches the provider; no paid transcription or narration call was made. |
| Leonardo | Key present; `GET /rest/v1/me` returned HTTP 401 `access-denied` ("Authentication hook unauthorized this request"). | Not usable as-is. Reissue or fix the key before image generation is in scope. |
| Pexels, Pixabay, JSON2Video, Everypixel | Variable names present. | Presence only; calls were skipped to avoid quota or paid usage. |
| Supabase | `SUPABASE_URL` and the service-role key are present; `/auth/v1/health` and `/rest/v1/` returned HTTP 200 with the service key. The publishable/browser key was not visible under the checked server names. | Server-side connection works; confirm the `VITE_*` browser auth values before a live run. |
| R2 | `R2_*` names are unset, but the `CLOUDFLARE_*` aliases and bucket name are present. | The server accepts the aliases; a live presign/read was not run. |
| YouTube OAuth, Google OAuth | The OAuth credentials are present and correctly named (`YOUTUBE_DATA_CLIENT_ID`, `YOUTUBE_DATA_CLIENT_SECRET`, `YOUTUBE_DATA_API_KEY`), and the Render service has `APP_ORIGIN` plus a 32-byte `YOUTUBE_TOKEN_ENCRYPTION_KEY`. The OAuth callback/token lifecycle exists and is tested against doubles. There is no app-authorized channel or publishing/Analytics adapter; a channel is connected to Freebuff integrations, not to the app. | Still blocked on the app-authorized channel and the real publishing/analytics adapters, plus legal copy and Google verification. The Resend adapter exists but no live sender has been verified; ElevenLabs is deferred. |

## Mapping to the OAuth checklist

| Checklist requirement | Where it is covered |
| --- | --- |
| Uses YouTube API Services | Privacy policy, Section 6. |
| Links to YouTube Terms of Service | Privacy policy, Sections 1 and 6; Terms, Section 5. |
| Links to Google Privacy Policy | Privacy policy, Section 6. |
| Explains API Data access, use, storage, sharing | Privacy policy, Sections 3, 6, 7, and 9. |
| Explains retention, deletion, disconnect, and revoke | Privacy policy, Sections 6 and 9. |
| Gives a contact | Privacy policy, Section 16; Terms, Section 20. |
| Terms state agreement to YouTube ToS | Terms, Sections 1 and 5. |
| Public, same domain, no login | `/`, `/privacy`, and `/terms` are public routes on the app origin. Final legal copy is still pending. |

## Known blockers

- Public `/`, `/privacy`, and `/terms` routes exist. The legal pages still contain bracketed
  entity, contact, and retention placeholders, so they display a draft notice.
- No custom production domain is configured; the deployed service origin is
  `https://storyframe-nse9.onrender.com`.
- No app-authorized channel is configured. The OAuth credentials are present and correctly
  named, and the Render service has `APP_ORIGIN` and `YOUTUBE_TOKEN_ENCRYPTION_KEY`; the
  callback/token lifecycle is implemented and tested against doubles. The publishing and
  Analytics adapters remain. `YOUTUBE_DATA_CLIENT_ID` is present (Google OAuth Web client ID);
  its type and project ownership were not inspected. A YouTube channel is connected to Freebuff
  integrations, but that account link gives the app no token. Live discovery is not enabled, so
  no real evidence card has been exercised. The Gemini project IDs belong to a project
  configured for Gemini; their relationship to the YouTube credentials was not inspected. A
  Gemini key or project ID cannot authorize YouTube.
- The OAuth callback and encrypted token store exist, but a live Google exchange and channel
  authorization are still blocked.
- Account deletion is implemented at `POST /api/account/delete` and account export at
  `GET /api/account/export`; both are tested against local doubles, not a hosted account.
- Publishing, analytics, and discovery remain fake-backed. Translation uses only the
  deterministic fake translator; invitation email has an opt-in Resend adapter, but no live
  sender has verified it here.
  Outbound webhook delivery is implemented and tested locally with HTTPS/SSRF destination
  checks pinned to the validated address; no external endpoint has accepted a delivery yet.
