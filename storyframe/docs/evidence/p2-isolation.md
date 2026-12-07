# P2 — Hosted two-account isolation and session lifecycle

**Status:** PASS
**Environment:** hosted
**Application release:** `ed1f65c0203e355714e77c50ce06d486025c745e`
**Live `/api/version`:** `1e326f0e7e01caed1b40f15c82f899ab2813a64e`, built `2026-12-07T18:54:22.987Z`
**Date:** 2026-12-07
**Owner:** Eugene
**Origin:** `https://storyframe-nse9.onrender.com`

## Method

Two disposable hosted Supabase users (A and B) were created through the auth
admin API, email-confirmed, and signed in with the password grant. Every probe
then went through the hosted app with the user's access token (or a StoryFrame
API key for the public API); no local server or mock store was used. The run
asserted 74 checks and exited 0.

Data created for the run: one profile per user, one project per user, one
uploaded PNG for A, discovery preferences and a demo discovery batch for A, one
StoryFrame API key per user, one public render job for A, and one owner-scoped
billing subscription for A. All owner-visible rows were removed through the
app's own delete routes, the seeded billing row was removed, and both auth
users were deleted through the admin API. Service-role queries then confirmed
zero remaining rows for both users in `profiles`, `projects`,
`media_metadata`, `studio_records`, `billing_subscriptions`, and
`billing_checkout_sessions`; both admin user lookups returned 404.

No credential, access token, refresh token, or signed URL is recorded here.

## Cross-account isolation

| Area | Probe | Result |
| --- | --- | --- |
| Projects | B read / update / delete / scenes / source-attach on A project | 404 on every route |
| Projects | A and B `GET /api/projects` | each list contained only its owner's project |
| Media | A initiate → presigned `PUT` → complete | 201 → 200 → 200; status `ready` |
| Media | A list and playback URL | 200 / 200 |
| Media | B list / complete / playback URL / delete / initiate on A project | 404 on every route |
| Studio | A saves preferences; A discovery | 200; A niche returned, `needsPreferences:false` |
| Studio | B discovery while A has a batch | 200; no A niche, zero ideas |
| Studio | B API-key list and revoke of A key | A key absent; revoke returned 404 |
| Billing | A and B subscription reads before any fixture | both 200, both `subscription:null` |
| Billing | One seeded A subscription; A and B reads | A read its own `creator` subscription; B stayed `null` |
| Billing | B cancel of A's subscription | 404 |
| Public jobs | A API key creates and reads a job on A project | 201 / 200 |
| Public jobs | B API key reads A job or creates on A project | 404 / 404 |
| Public jobs | No key; A key after revocation | 401 / 401 |

The hosted billing provider is Stripe (`fakeProvider:false`), so no checkout
session was created: doing so would write to the payment provider. Billing
isolation was instead proved with one owner-scoped subscription row and the
cross-account read/cancel refusals above.

## Session lifecycle

| Probe | Result |
| --- | --- |
| Unsigned and invalid-token `/api/profile` | 401 / 401 |
| A and B save separate profiles; A reloads after B writes | A profile preserved |
| Refresh A's session | 200; returned a new access token that worked |
| Refresh rotation | returned a different refresh token |
| Old refresh token reuse after rotation | still 200 at 0 s, 12 s, and 70 s (see limitation) |
| Sign out A | 204 |
| Refresh after sign-out | 400 |
| Access token after sign-out | 401 |
| Sign in again and reload | saved A profile returned |

## Cleanup

| Check | Result |
| --- | --- |
| A and B auth users deleted | 200 / 200; subsequent admin lookups 404 |
| Rows left for A or B | 0 in all six queried tables |
| A media and both projects deleted through owner routes | 200 on each |
| Both API keys revoked through owner routes | 200 on each |

## Limitations

- The hosted billing provider is Stripe, so checkout isolation was not
  exercised; creating a provider session was out of scope for this gate.
  Subscription reads and cancellation were owner-scoped against a seeded row.
- Rotation returned a new refresh token, but the previous refresh token
  remained accepted for at least 70 s on this hosted Supabase project. Sign-out
  revoked both the refresh token and the access token, so the app session
  lifecycle holds; rotation alone did not invalidate the prior token during the
  probe.
- The media check confirms route-level scoping and the presigned upload path.
  Byte-level R2 retention and shared-reference deletion belong to P3.

## Result

P2 passes on the current build: two hosted accounts cannot read, write, or
delete each other's projects, media, studio state, billing subscription, or
public jobs; unsigned and signed-out requests are refused; and a re-sign-in
reloads the same saved data.
