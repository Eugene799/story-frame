# Credential rotation — Cloudflare tokens and R2 keys

Use this after a scan finding, a suspected exposure, or a scheduled rotation.
Three stores must agree: the local `storyframe/.env`, the Render `storyframe`
service, and the connected Cloudflare integration.

Never paste a credential into this repository, a pull request, an issue, a
terminal transcript, or a chat message; enter it in the provider and hosting
dashboards. Revoke the old value after the new one is verified — deleting a file
does not revoke a token.

## Where each value lives

| Credential | `storyframe/.env` | Render `storyframe` | Connected integration |
| --- | --- | --- | --- |
| Cloudflare API token (R2 CORS script) | `CLOUDFLARE_API_TOKEN` | not set | reconnect if this token backs it |
| Workers AI token | `CF_API_TOKEN` | `CLOUDFLARE_AI_API_TOKEN` | reconnect if this token backs it |
| R2 access key | `CLOUDFLARE_ACCESS_ID` | `R2_ACCESS_KEY_ID` | not stored |
| R2 secret key | `CLOUDFLARE_SECRET_ACCESS_KEY` | `R2_SECRET_ACCESS_KEY` | not stored |

`CLOUDFLARE_ACCOUNT_ID`, `R2_BUCKET_NAME`, and `R2_ENDPOINT` identify the
account, bucket, and endpoint; they are not secrets and do not change.
`scripts/sync-deploy-env.ts` maps `CF_API_TOKEN` to `CLOUDFLARE_AI_API_TOKEN`;
update Render explicitly rather than relying on a local sync. GitHub Actions
holds only `RENDER_API_KEY`, so there is no repository secret to replace.

## Rotate a Cloudflare API token

1. **Identify it.** Cloudflare dashboard → **My Profile** → **API Tokens**.
   Permissions tell the two apart: R2 edit for the CORS token, Workers AI for
   `CF_API_TOKEN`. The value cannot be read after creation.
2. **Create the replacement first**, with the same permissions and account
   scope, so the old token keeps working while consumers are updated. Use
   **Roll** instead only if a brief outage is acceptable.
3. **Local.** Update `storyframe/.env`: `CLOUDFLARE_API_TOKEN=` for the CORS
   token, `CF_API_TOKEN=` for the Workers AI token.
4. **Render.** **storyframe** → **Environment**: replace
   `CLOUDFLARE_AI_API_TOKEN`, save, then **Manual Deploy → Deploy latest
   commit**; Render does not apply an environment change by itself.
   `CLOUDFLARE_API_TOKEN` is not set there and should not be added.
5. **Integration.** Freebuff → **Settings** → **Integrations** → **Cloudflare**:
   disconnect and reconnect only if the rotated token is the one behind it.
6. **Verify.** From `storyframe`:
   ```bash
   npm run preflight:deploy
   npm run verify:image-live      # Workers AI token
   curl -fsS https://storyframe-nse9.onrender.com/api/health
   ```
   Generate one image through the app while the old token is still valid.
7. **Revoke.** Delete the old token under **API Tokens** (or finish the roll),
   then call `https://api.cloudflare.com/client/v4/user/tokens/verify` with it
   and confirm `success: false`.

## Rotate an R2 access-key pair

1. **Create the replacement.** Cloudflare dashboard → **R2** → **Manage R2 API
   Tokens** → create an access key with the same bucket permissions.
2. **Local.** Replace both values together in `storyframe/.env`:
   `CLOUDFLARE_ACCESS_ID=` and `CLOUDFLARE_SECRET_ACCESS_KEY=`.
3. **Render.** Replace `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` on
   `storyframe`, then deploy the latest commit.
4. **Verify.** From `storyframe`, run `npm run verify:r2-live` and confirm an
   upload and a download still work. The CORS script uses
   `CLOUDFLARE_API_TOKEN`, not this pair, so rotate that token separately.
5. **Revoke.** Delete the old pair under **Manage R2 API Tokens**.

## After a leak

Rotate every credential the exposed value could reach, not only the one in the
finding: a chat paste or workspace checkpoint can retain a value after the file
is cleaned. Then remove it from the working tree and re-run
`npm run preflight:deploy`. If it was committed, it stays in history; treat it
as compromised and rotate it, and never add it to `.gitleaksignore`, which is
only for reviewed fake values. CI scans full history with gitleaks; the same
scan runs from the repository root:

```bash
gitleaks git --config .gitleaks.toml --redact --no-banner --exit-code 1 --verbose
```
