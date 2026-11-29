# StoryFrame Privacy Policy

> **Draft status — remove before publishing.** Prepared 2026-11-29 for YouTube OAuth
> verification. This is not legal advice and is not published. Replace every
> `[BRACKETED]` value and reconcile the provider and retention tables with production
> before publishing. The final page must be public at
> `https://[PRODUCTION DOMAIN]/privacy`, linked from the public home page and the Google
> consent screen, and must not be behind login, a paywall, or a region block.

**Effective date:** [EFFECTIVE DATE]
**Last updated:** [LAST UPDATED DATE]

## 1. Who we are

StoryFrame ("StoryFrame," "we," "us," or "our") is operated by
[LEGAL ENTITY NAME], a [ENTITY TYPE] registered in [COUNTRY] under registration number
[REGISTRATION NUMBER], with its registered address at [REGISTERED ADDRESS].

StoryFrame is a video planning, production, publishing, and analytics workspace. This
policy explains how we collect, use, store, share, and delete personal data when you use
our website, application, API, and related services (together, the "Service").

For the purposes of the EU/UK GDPR, [LEGAL ENTITY NAME] is the controller of the personal
data described in this policy, except where we process workspace content on behalf of a
workspace owner, in which case the owner is the controller and we are the processor.

**Contact:** [PRIVACY EMAIL]
**Mailing address:** [MAILING ADDRESS]
**EU/UK representative:** [EU/UK REPRESENTATIVE, IF REQUIRED]

If you use a workspace owned by another person or organization, that workspace owner
controls the workspace content and team data. We process that content on the owner's
behalf. Contact the owner first for access or deletion requests; we will assist the owner
as required.

## 2. Scope

This policy covers the Service and the choices we offer. It does not cover:

- YouTube, Google, Stripe, or any other third-party service you use directly. Their own
  privacy policies apply to their handling of your data.
- Content or websites linked from the Service.
- Data you send to a third-party endpoint that you configure, such as a webhook.

## 3. Data we collect

We collect the following categories of data.

| Category | Examples | Source | Why we collect it |
| --- | --- | --- | --- |
| Account and workspace | Email address, password hash, display name, workspace name, role, settings, invitation email, sign-in and session metadata | You, your workspace owner, Supabase Auth | Create and secure your account, authenticate sessions, operate workspaces and roles. We never receive your plaintext password. |
| Project and collaboration content | Project titles, briefs, scripts, storyboards, product and campaign details, comments, approvals, brand recipes, format and language plans, backups, API key labels | You and your workspace | Provide the editing, review, backup, and export features you request. |
| Media | Uploaded footage, images, audio, narration, generated images, renders, thumbnails, and related metadata such as size, type, duration, and checksum | You and the Service | Store, process, preview, render, and export your media. |
| AI and provider inputs | Prompts, project text, transcripts, model route and output, usage counts, and estimated cost | You and the Service | Generate planning, scripts, images, narration, transcripts, renders, and lip sync; meter usage and prevent abuse. |
| Billing | Stripe customer and subscription identifiers, plan, term, status, invoice and payment events, billing email | You and Stripe | Process subscriptions, payments, cancellations, and entitlements. We do not receive or store full card numbers. |
| YouTube API Data | Google OAuth access and refresh tokens, channel identifier and title, video identifiers and metadata, publication drafts, upload status, and analytics observations | You, through Google OAuth, and YouTube API Services | Connect your channel, publish drafts you confirm, read upload status, and show analytics for your channel. |
| Public discovery data | Search queries, public video identifiers, snippets, statistics, region, language, retrieval time, and expiry | YouTube API Services | Suggest evidence-backed video ideas and refresh public statistics. This path does not require your YouTube account. |
| Support and communications | Emails, messages, attachments, and the information you choose to include | You | Answer support, privacy, security, and legal requests. |
| Technical and security data | IP address, user agent, request path, timestamp, error code, rate-limit and usage records | Your browser and our hosting infrastructure | Operate, secure, and troubleshoot the Service; enforce quotas and prevent abuse. |
| Browser storage | Supabase session tokens, workspace tab locks, and unsaved planning-attempt state | Your browser | Keep you signed in and preserve in-progress work. See Section 13. |

We do not ask for government identifiers, health data, financial account numbers, precise
location, or other sensitive categories. Do not upload them to project content or prompts.

## 4. How we use data

We use personal data to:

- Provide, operate, and maintain the Service.
- Authenticate you and enforce owner, member, and reviewer permissions.
- Store, process, preview, render, and export your projects and media.
- Generate planning, scripts, images, narration, transcripts, renders, and lip sync.
- Publish a draft to YouTube only after you explicitly confirm it.
- Read upload status and show analytics for a channel you connected.
- Suggest ideas from public YouTube data and refresh public statistics.
- Process subscriptions, payments, cancellations, and plan entitlements.
- Send transactional email, including workspace invitations and service notices.
- Provide support and respond to privacy, security, and legal requests.
- Protect the Service, enforce quotas, prevent fraud and abuse, and comply with law.
- Maintain records needed for accounting, tax, dispute resolution, and legal compliance.

We do not use your project content to train our own models. Third-party AI providers
process the inputs we send them under their own terms and privacy policies. We do not
sell personal data, and we do not use Google user data for advertising.

## 5. Legal bases

Where the EU or UK GDPR applies, we rely on:

- **Contract:** to provide the Service and the features you request.
- **Legitimate interests:** to secure the Service, prevent abuse, troubleshoot, and
  improve reliability, balanced against your rights.
- **Consent:** to connect your YouTube account and to process data where we ask for
  consent. You can withdraw consent at any time; this does not affect processing that
  already occurred.
- **Legal obligation:** to keep records, respond to lawful requests, and comply with tax
  and accounting law.

Where another law applies, we process data as permitted by that law.

## 6. YouTube API Services and Google user data

StoryFrame uses **YouTube API Services**. This section explains how we handle data we
receive through those services.

### 6.1 Your agreement to YouTube's terms

By connecting a YouTube account or using a YouTube feature, you agree to be bound by the
[YouTube Terms of Service](https://www.youtube.com/t/terms). The
[Google Privacy Policy](https://policies.google.com/privacy) applies to Google's handling
of your data. Our use of YouTube API Services is also subject to the
[YouTube API Services Terms of Service](https://developers.google.com/youtube/terms/api-services-terms-of-service)
and the [YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies).

### 6.2 What we access

We access YouTube API Data only after you grant permission through Google OAuth, and only
for the scopes you approve:

| Scope | What it lets us do |
| --- | --- |
| `https://www.googleapis.com/auth/youtube.upload` | Create a video on your channel when you confirm a publication draft. |
| `https://www.googleapis.com/auth/youtube.readonly` | Read your channel identity, the status and metadata of videos you uploaded through StoryFrame, and public video data. This scope is also required for the Analytics API alongside the analytics scope. |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Read views, likes, and comments for your channel through the YouTube Analytics API. |

We request offline access so the connection survives beyond the current session. We store
the resulting refresh token server-side and do not return it to your browser. StoryFrame
sign-in is separate from Google sign-in; we do not request Google profile or email scopes
for authentication.

We do not access your YouTube password, private viewer data, watch history, or the private
analytics of channels you do not control. We do not download or store YouTube media,
transcripts, or comments.

### 6.3 How we use and share API Data

We use YouTube API Data only to provide the features you request:

- Connect your channel and show which channel is connected.
- Preview the exact draft and publish it only after your explicit confirmation.
- Read the resulting video's status and URL.
- Show views, likes, and comments for your channel.
- Suggest ideas from public YouTube search results and public video statistics.

We do not sell or rent Google user data. We do not use it for advertising, ad targeting,
or building advertising profiles. We do not use it to determine creditworthiness or for
lending. We do not use it to train our own models.

We do not allow humans to read Google user data except:

- with your affirmative consent for a specific support request;
- when necessary for security, abuse investigation, or fraud prevention;
- to comply with law or a valid legal process; or
- when the data has been aggregated and de-identified so it no longer identifies you.

We share Google user data only with service providers that host or store it for us, as
described in Section 7, or when required by law, to protect rights and safety, or as part
of a merger, acquisition, or sale of assets with notice where required. Those providers
are bound to use it only to provide services to us.

### 6.4 Retention and deletion

We keep YouTube API Data only as long as needed for the features you use:

- Public discovery evidence and cached public statistics expire within **30 days**.
- Publication records, video identifiers, and analytics snapshots are kept while your
  account is active so you can see your history, and are deleted within
  **[DELETION WINDOW]** after you delete your account, unless law requires longer.
- OAuth access tokens are short-lived. Refresh tokens are kept until you disconnect,
  revoke access, or delete your account, and are then deleted within
  **[DELETION WINDOW]**, except for records we must keep by law or in backups for
  **[BACKUP RETENTION]**.

### 6.5 Disconnect and revoke

You can disconnect StoryFrame in the app's Publishing settings. You can also revoke
StoryFrame's access at any time in your
[Google Security Settings](https://myaccount.google.com/permissions). Revoking access
invalidates our authorization; we will stop accessing YouTube API Data and delete the
stored token as described above.

To request deletion of YouTube data we already stored, email [PRIVACY EMAIL]. We may need
to verify that you control the account before acting.

## 7. How we share data

We share personal data with:

- **Workspace owners and members.** If you join a workspace, its owner and authorized
  members can see the workspace content and your role. Owners control membership.
- **Service providers.** Providers that host, store, process, or support the Service,
  listed below. They process data for us and are not permitted to use it for their own
  advertising.
- **Payment processors.** Stripe processes payments and subscriptions. We receive
  identifiers, plan and status data, and payment events, not full card numbers.
- **Legal and safety recipients.** Law enforcement, courts, regulators, or other parties
  when we believe disclosure is required by law or necessary to protect rights, safety,
  or the integrity of the Service.
- **Business transfers.** A successor or acquirer in a merger, acquisition, financing, or
  sale of assets, with notice where required.
- **Your direction.** Anyone else you ask us to share with, including a webhook endpoint
  you configure.

We do not sell personal data. We do not share personal data for cross-context behavioral
advertising. If that changes, we will update this policy and provide any required choice.

### Service providers

| Provider | Purpose | Data category |
| --- | --- | --- |
| Supabase | Authentication, database, and access control | Account, profile, project, studio, usage, and billing records |
| Cloudflare R2 | Private media storage | Uploaded and generated media, audio, and renders |
| Render | Application hosting and logs | Request, security, and error data |
| Ollama Cloud | AI planning and text generation | Prompts, project text, and model output |
| Deepgram | Narration and speech-to-text | Narration text, audio, and transcripts |
| JSON2Video | Video rendering | Media URLs, narration, text, and render output |
| Everypixel Labs | Lip sync | Video and audio inputs |
| Pexels and Pixabay | Stock media search | Search queries and selected media |
| Cloudflare Workers AI and Leonardo | Image generation | Image prompts and generated images |
| Stripe | Checkout, subscriptions, and payment events | Billing contact, subscription, invoice, and payment status |
| Resend | Transactional invitation email | Recipient email and invitation link |
| Google and YouTube | OAuth, publishing, status, and analytics | Channel identity, video metadata, tokens, and analytics |
| DeepL | Text translation | Project text and glossary |

ElevenLabs is not used in the current launch scope. If we enable localized narration with
ElevenLabs, we will update this table before it goes live.

## 8. International transfers

Our providers may process data in the United States and other countries. Where law
requires a transfer mechanism, we will use an approved mechanism such as the Standard
Contractual Clauses or the UK International Data Transfer Addendum, together with
additional safeguards where appropriate.

## 9. Retention

We keep personal data only as long as needed for the purposes described in this policy,
unless law requires or permits a longer period.

| Data | Retention |
| --- | --- |
| Account, profile, and workspace membership | While your account is active, then up to **[DELETION WINDOW]** after deletion. |
| Projects, project content, and collaboration records | Until you delete them or your account is deleted, then up to **[DELETION WINDOW]**. |
| Uploaded and generated media | Until you delete it; deleted objects are cleaned up within **24 hours** by default; unreferenced media is cleaned up within **7 days** by default. |
| YouTube OAuth tokens | Until disconnect, revocation, or account deletion, then up to **[DELETION WINDOW]**. |
| YouTube discovery evidence and cached public statistics | Expire within **30 days**; statistics cache for up to **24 hours**. |
| Publication records and analytics snapshots | While your account is active, then up to **[DELETION WINDOW]**. |
| Billing and tax records | **[BILLING RETENTION]**, as required by law. |
| Support and communications | **[SUPPORT RETENTION]**. |
| Technical and security logs | **[LOG RETENTION]**. |
| Backups | **[BACKUP RETENTION]**. |
| Workspace invitations | **7 days** after issue, unless accepted or revoked. |
| Revoked API key records | Retained as a digest for audit and abuse prevention for **[API KEY RETENTION]**. |

If a retention period is not fixed, we determine it by the amount, nature, and sensitivity
of the data, the risk of harm, the purpose of processing, and legal requirements.

## 10. Security

We use technical and organizational measures designed to protect personal data, including:

- HTTPS/TLS for data in transit.
- Server-side storage of provider secrets; secrets are not sent to the browser.
- Hashing of API keys and invitation tokens before storage.
- Private media storage with short-lived presigned URLs.
- Owner, member, and reviewer access checks on every project route.
- Rate limits, quotas, and audit records for abuse prevention.
- Access controls and logging for production systems.

No method of transmission or storage is completely secure. We cannot guarantee absolute
security. If you believe your account or data is compromised, contact
[SECURITY EMAIL] immediately.

## 11. Your rights

Depending on where you live, you may have the right to:

- Access the personal data we hold about you.
- Correct inaccurate data.
- Delete your data.
- Receive a portable copy of data you provided.
- Restrict or object to certain processing.
- Withdraw consent.
- Appeal a decision we make about your request.
- Complain to a supervisory authority.

To exercise these rights, email [PRIVACY EMAIL]. We may need to verify your identity. If
you are a workspace member, contact the workspace owner first; we will assist the owner.
You can authorize an agent to act for you where law allows.

If you are a California resident, you may have the right to know what personal information
we collect, use, and disclose; to delete it; to correct it; and to opt out of its sale or
sharing. We do not sell personal information or share it for cross-context behavioral
advertising. We will not discriminate against you for exercising your rights.

If we cannot resolve a concern, you may complain to [SUPERVISORY AUTHORITY] or your local
data-protection authority.

## 12. Children

The Service is not directed to children under [MINIMUM AGE]. You must be at least
[MINIMUM AGE] to use the Service, and you must meet the minimum age required by YouTube
and Google in your country to connect a YouTube account. Do not connect a child's YouTube
account or upload content featuring a child without the consent required by law.

If we learn that we collected personal data from a child below the applicable age, we will
delete it. Contact [PRIVACY EMAIL] if you believe this happened.

## 13. Cookies and browser storage

We use browser storage that is necessary to operate the Service:

- **Supabase session storage:** stores your session and refresh token so you stay signed in.
- **Local and session storage:** stores workspace tab locks and unsaved planning-attempt
  state so a refresh or duplicate tab does not lose work.

We do not use advertising cookies or third-party behavioral analytics scripts. If we add
analytics or other non-essential cookies, we will update this policy and provide any
required consent mechanism.

You can clear browser storage through your browser settings. Clearing it signs you out and
may discard unsaved local state.

## 14. Third-party links and services

The Service links to and integrates with third-party services, including YouTube, Google,
Stripe, and stock media providers. Their privacy policies govern their handling of your
data. We are not responsible for their practices.

## 15. Changes to this policy

We may update this policy. We will post the new version with a new "Last updated" date. If
a change is material, we will provide notice by email or in the Service before it takes
effect, and we will obtain consent where required.

## 16. Contact

Questions, requests, and complaints:

**Privacy:** [PRIVACY EMAIL]
**Security:** [SECURITY EMAIL]
**Mail:** [MAILING ADDRESS]
**EU/UK representative:** [EU/UK REPRESENTATIVE, IF REQUIRED]

If you are in the EU or UK and are not satisfied with our response, you may contact
[SUPERVISORY AUTHORITY].
