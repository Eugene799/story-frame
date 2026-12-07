/**
 * Environment precedence for the YouTube gate preflight.
 *
 * `--discovery` checks live infrastructure, so a stale .env must never shadow
 * an explicit hosted value. Only the local OAuth client inputs may be
 * overridden by .env, which lets a rotated local value beat a stale inherited
 * one. Every other key keeps normal precedence: the environment wins and .env
 * fills only unset values. An empty .env placeholder never overrides.
 */

const LOCAL_OAUTH_KEYS = [
  "YOUTUBE_DATA_CLIENT_ID",
  "YOUTUBE_DATA_CLIENT_SECRET",
  "YOUTUBE_OAUTH_FLOW",
  "YOUTUBE_OAUTH_REDIRECT_URI",
  "YOUTUBE_TOKEN_ENCRYPTION_KEY",
] as const;

export function buildGateEnv(
  fileEnv: NodeJS.ProcessEnv,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const gateEnv: NodeJS.ProcessEnv = { ...fileEnv, ...env };
  for (const key of LOCAL_OAUTH_KEYS) {
    const value = fileEnv[key];
    // An empty placeholder from a copied .env must not erase a real value.
    if (value?.trim()) gateEnv[key] = value;
  }
  return gateEnv;
}
