# YouTube OAuth verification packet — legal drafts

**Status:** Prepared 2026-11-29. Documentation only. Not legal advice. Not published.
The repository still has no `/privacy` or `/terms` route and no working YouTube OAuth
configuration for publishing or Analytics: no client secret, authorized channel, OAuth
callback, or adapter. A `YOUTUBE_DATA_API_KEY` and `YOUTUBE_DATA_CLIENT_ID` are present in
project settings; the only verified fact is that the key returned HTTP 200 for a public
`videos.list` read. The client type, the key's owning project and API restrictions, and the
OAuth consent-screen state were not inspected. The read-only key and client ID are separate
from OAuth verification and do not satisfy it: they authorize no channel and grant no upload
or Analytics scope. The Gemini project IDs identify a Google Cloud project configured for
Gemini; its relationship to the YouTube key was not inspected, and a Gemini key or project ID
cannot authorize YouTube.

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
| F10 | Account-deletion window and backup exception | Both | No account-deletion route exists. Database rows cascade from `auth.users`, but there is no user-facing process. |
| F11 | EU/UK representative and DPO, if required | Privacy | Not set. |
| F12 | International-transfer mechanism and provider data locations | Privacy | Not set. |
| F13 | Subprocessor list, DPAs, and no-training commitments | Both | Provider list below is from code and deployment docs; contracts are not in the repository. |
| F14 | Cookie/analytics tools and consent approach | Privacy | Supabase session uses browser storage. No advertising or third-party analytics script was found. |
| F15 | Whether Gemini will process user content | Privacy | No Gemini code path. `GEMINI_API_KEY` is present but the API is blocked; not a current provider. |
| F16 | Whether any human reads YouTube API Data | Privacy | No process exists. The policy states no human review except security, abuse, law, or consent. |
| F17 | OAuth callback, scopes, token encryption, and token storage | Both | No OAuth code. Proposed callback: `/api/oauth/google/callback`. Proposed scopes are upload, readonly, and analytics readonly. See **YouTube OAuth client inputs to supply** below. |
| F18 | Account-deletion path and verification process | Both | No route. The drafts use an email request placeholder. |
| F19 | CCPA/CPRA applicability and required notices | Privacy | Not assessed. |
| F20 | DMCA agent and legal-notice address | Terms | Not set. |
| F21 | Legal review completed | Both | Not done. |

## YouTube OAuth client inputs to supply

These four inputs block OAuth client setup. They are the blocking subset of F2, F17, and F18.
Supply the decisions and values; do not create or change Google resources on this packet's
behalf. Put a client secret in Settings → Project settings → Secrets, never in this file or chat.

| Field | What to supply | Current state | Recommendation |
| --- | --- | --- | --- |
| Client type | Confirm that the existing `YOUTUBE_DATA_CLIENT_ID` is a **Web application** OAuth client, or supply a new Web application client ID. Desktop, Android, iOS, Chrome-extension, and TV/Limited-input clients use a different authorization flow. | Client ID present; its type was not inspected. | Web application. It is the type that fits a hosted server-side HTTPS callback and refresh-token storage. |
| Credential flow | Choose a confidential Web application client with a client secret, or a public client with PKCE. Supply the secret only through project settings. | No `YOUTUBE_DATA_CLIENT_SECRET` is configured. | Confidential client with `YOUTUBE_DATA_CLIENT_SECRET`. For a Web application client, PKCE does not replace the secret. |
| Redirect URI | Exact production and local callback URLs, plus `APP_ORIGIN`. No wildcard, query string, fragment, or trailing-slash ambiguity. | `APP_ORIGIN` is unset and no callback route exists. | `https://PRODUCTION_DOMAIN/api/oauth/google/callback` and `http://localhost:8787/api/oauth/google/callback`. |
| Project ownership | Project ID and number; whether `YOUTUBE_DATA_CLIENT_ID` and `YOUTUBE_DATA_API_KEY` belong to it; confirmation that it is the intended production project; consent-screen and YouTube API enablement state. | Ownership, consent state, and API enablement were not inspected. | One production project owning both credentials, with YouTube Data API v3 and YouTube Analytics API enabled. |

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
| Stripe | Checkout, subscriptions, webhooks | Billing contact, subscription, invoice, payment status | Adapter exists; migrations 35–37 are local/unapplied and no checkout has been verified. |
| Resend | Transactional invitation email | Recipient email, invitation link | Planned; no code path. |
| Google / YouTube | OAuth, uploads, status, analytics | Channel identity, video metadata, OAuth tokens, analytics | Planned; no adapter, client secret, or channel authorization. A read-only Data API key exists for public reads. |
| DeepL | Text translation | Project text and glossary | Planned; no code path. |
| ElevenLabs | Localized narration | Narration text and audio | Deferred; SDK and server-only client module installed. Read-only voices/subscription check passed 2026-11-29; no narration wiring or synthesis. |
| Gemini | None | None | Credential present but blocked; no code path. Do not list it unless a feature ships. |
| SerpApi | Trend data | Search queries | Deferred; no code path. |

## Claims to reconcile before publishing

| Claim in the drafts | Current reality | Required before publication |
| --- | --- | --- |
| Resend sends invitation email | The invitation route returns a token; no Resend adapter exists. | Implement Resend and verify a real invitation, or remove the claim. |
| OAuth refresh tokens are stored server-side and not returned to the browser | No OAuth code exists. | Implement server-side token storage, access controls, and revocation, then verify. |
| Disconnecting or revoking deletes the token within the stated window | No disconnect route exists. | Implement disconnect, Google revocation, and the deletion job. |
| Stored YouTube evidence expires within 30 days | Fake evidence expires in 6 hours; no real adapter or expiry sweep exists. | Implement the real adapter and expiry enforcement. |
| Analytics come from the YouTube Analytics API | The fake provider returns zeroed demo observations. | Implement the real Analytics adapter and complete a live query. |
| DeepL provides translations | Translation is fake. | Implement DeepL or remove the claim. |
| Stripe subscriptions are live | Adapter exists, but migrations 35–37 are unapplied and checkout is unverified. | Apply migrations and complete Stripe test-mode acceptance first. |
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
| `YOUTUBE_DATA_API_KEY`, `YOUTUBE_DATA_CLIENT_ID` | Present in project settings (values not printed). The only verified fact is that the key returned HTTP 200 from YouTube Data API v3 `videos.list` for a public video. No client secret, OAuth callback, or channel authorization exists. No repository code path reads either name. The client type, the key's owning project, and the key's API restrictions were not inspected. | The key covers public read-only evidence; it cannot upload or query Analytics. A web OAuth client would need a matching secret and registered callback; a public client would use PKCE. Neither is configured here, so the client ID does not satisfy OAuth verification. Add a YouTube OAuth client only when authorized. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_API_KEY` (legacy names) | Unset. No service-account JSON, no `gcloud` ADC file. | The repository reads none of these names; the configured `YOUTUBE_DATA_*` names are not in `.env.example` or code. |
| `APP_ORIGIN` | Unset. | No exact production origin is configured, so the required public policy URL and redirect URI are not defined. |
| Resend integration | Connected. Domain listing returned HTTP 401: "This API key is restricted to only send emails." `RESEND_API_KEY` is present in project settings. | The sending key is valid for sending but cannot read domains. No `RESEND_FROM_EMAIL` or Resend code path exists, so invitations still cannot send. |
| ElevenLabs integration | `ELEVENLABS_API_KEY` is present in project settings. Live read-only check on 2026-11-29 through `server/elevenlabs.ts`: `client.voices.search()` returned a 10-voice page and `client.user.subscription.get()` returned active Starter with **0 of 40,000** characters used. No synthesis call was made. | The credential, SDK, and server module work end to end for read-only workspace access. TTS, narration wiring, a rate/quota guard, and a live synthesis/error-path check remain. |
| Stripe integration | Connected; live balance returned in USD; no `STRIPE_SECRET_KEY` visible to this shell. | Account is valid, but the repository adapter is fake-backed and the billing migrations are unapplied. |
| Cloudflare API token | Token verification returned HTTP 200; account listing returned an empty result; account ID and R2 S3-style keys are present. | Token is valid but may lack account-read scope. R2 was not live-tested here. |
| Ollama | Key present; `GET /api/tags` returned HTTP 200. | Reaches the provider; no generation call was made. |
| Deepgram | Key present; `GET /v1/projects` returned HTTP 200. | Reaches the provider; no paid transcription or narration call was made. |
| Leonardo | Key present; `GET /rest/v1/me` returned HTTP 401 `access-denied` ("Authentication hook unauthorized this request"). | Not usable as-is. Reissue or fix the key before image generation is in scope. |
| Pexels, Pixabay, JSON2Video, Everypixel | Variable names present. | Presence only; calls were skipped to avoid quota or paid usage. |
| Supabase | `SUPABASE_URL` and the service-role key are present; `/auth/v1/health` and `/rest/v1/` returned HTTP 200 with the service key. The publishable/browser key was not visible under the checked server names. | Server-side connection works; confirm the `VITE_*` browser auth values before a live run. |
| R2 | `R2_*` names are unset, but the `CLOUDFLARE_*` aliases and bucket name are present. | The server accepts the aliases; a live presign/read was not run. |
| DeepL, YouTube OAuth, Google OAuth | No client secret, channel authorization, or adapter. A read-only `YOUTUBE_DATA_API_KEY` is present. | Still blocked on OAuth credentials and adapter work. The Resend and ElevenLabs keys are present but have no adapter. |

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
| Public, same domain, no login | Publication requirements above; not yet implemented. |

## Known blockers

- No public home page, privacy route, or terms route exists.
- No production domain is configured.
- No YouTube OAuth client secret, authorized channel, OAuth callback, or publishing/Analytics
  adapter is configured. A read-only `YOUTUBE_DATA_API_KEY` and a `YOUTUBE_DATA_CLIENT_ID` are
  present but support public reads only; the client type and key ownership/restrictions were
  not inspected. The Gemini project IDs belong to a project configured for Gemini; their
  relationship to the YouTube credentials was not inspected. A Gemini key or project ID cannot
  authorize YouTube.
- No OAuth callback or encrypted token store exists.
- No account-deletion path exists.
- The current publishing, analytics, discovery, translation, and invitation paths are
  fake-backed.
