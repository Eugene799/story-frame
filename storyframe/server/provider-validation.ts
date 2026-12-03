/**
 * Live credential checks shared by the deploy sync and provider readiness.
 *
 * Each check calls a provider account endpoint that spends no generation
 * credits. It returns only a status: the key is never logged, put in an error,
 * or returned, so a provider failure cannot leak a secret.
 *
 * Only providers with such an endpoint are listed here. Everything else stays
 * "unverified", which the deploy sync skips rather than guessing.
 */

export type LiveKeyStatus = "working" | "invalid" | "unknown";
/** `unverified` means no cheap live check exists, so callers must fail closed. */
export type ProviderValidationStatus = LiveKeyStatus | "unverified";

export interface ProviderValidationOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Base URL override for tests. */
  apiBase?: string;
  /** Project settings, so paired checks can read a sibling value. */
  env?: NodeJS.ProcessEnv;
}

const LEONARDO_API_BASE = "https://cloud.leonardo.ai/api/rest/v1";
const OLLAMA_API_BASE = "https://ollama.com";
const DEEPGRAM_API_BASE = "https://api.deepgram.com";
const JSON2VIDEO_API_BASE = "https://api.json2video.com";
const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
const ELEVENLABS_API_BASE = "https://api.elevenlabs.io";
const RESEND_API_BASE = "https://api.resend.com";
const PEXELS_API_BASE = "https://api.pexels.com";
const PIXABAY_API_BASE = "https://pixabay.com/api";

const REJECTED = new Set([401, 403]);
/** A 403 is often a scope or IP restriction, not a bad credential. */
const INVALID_KEY = new Set([401]);
const JSON2VIDEO_REJECTED = new Set([400, 403]);
const PIXABAY_REJECTED = new Set([400, 401, 403]);
const DEFAULT_TIMEOUT_MS = 10_000;

function request(
  url: string,
  init: RequestInit,
  options: ProviderValidationOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  return fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
}

/** A provider rejection is invalid; any other non-2xx answer is inconclusive. */
function classify(response: Response, rejected: ReadonlySet<number> = REJECTED): LiveKeyStatus {
  if (rejected.has(response.status)) return "invalid";
  return response.ok ? "working" : "unknown";
}

function checkEndpoint(
  options: ProviderValidationOptions,
  base: string,
  path: string,
  headers: Record<string, string>,
  rejected: ReadonlySet<number> = REJECTED,
): Promise<LiveKeyStatus> {
  return request(
    `${options.apiBase ?? base}${path}`,
    { headers: { Accept: "application/json", ...headers } },
    options,
  ).then((response) => classify(response, rejected));
}

/** The balance endpoint takes no parameters and costs no inference credits. */
function validateOllamaKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(
    options,
    OLLAMA_API_BASE,
    "/api/balance",
    { Authorization: `Bearer ${key}` },
    INVALID_KEY,
  );
}

/** Deepgram documents /auth/token as the way to test whether a key is valid. */
function validateDeepgramKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(
    options,
    DEEPGRAM_API_BASE,
    "/v1/auth/token",
    { Authorization: `Token ${key}` },
    INVALID_KEY,
  );
}

function validateJson2VideoKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(
    options,
    JSON2VIDEO_API_BASE,
    "/v2/movies",
    { "x-api-key": key },
    JSON2VIDEO_REJECTED,
  );
}

/** The models list needs no capability, so a scoped TTS key still passes. */
function validateElevenLabsKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(
    options,
    ELEVENLABS_API_BASE,
    "/v1/models",
    { "xi-api-key": key },
    INVALID_KEY,
  );
}

/** Leonardo's account endpoint is the cheapest way to prove a key is accepted. */
function validateLeonardoKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(options, LEONARDO_API_BASE, "/me", {
    Authorization: `Bearer ${key}`,
  });
}

function validatePexelsKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  return checkEndpoint(
    options,
    PEXELS_API_BASE,
    "/v1/curated?per_page=1",
    { Authorization: key },
    INVALID_KEY,
  );
}

function validatePixabayKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  // Pixabay takes its key as a query parameter; the URL is never logged.
  const query = new URLSearchParams({
    key,
    q: "test",
    per_page: "3",
    safesearch: "true",
  });
  return checkEndpoint(options, PIXABAY_API_BASE, `/?${query.toString()}`, {}, PIXABAY_REJECTED);
}

async function validateResendKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  const response = await request(
    `${options.apiBase ?? RESEND_API_BASE}/domains`,
    { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } },
    options,
  );
  if (response.ok) return "working";
  if (response.status !== 401 && response.status !== 403) return "unknown";

  // Resend rejects a send-only key for account reads but still accepts it for
  // sending, which is all this app uses. The error name distinguishes it from
  // a deleted or revoked key; the body is read only for that name.
  let name: unknown;
  try {
    name = ((await response.json()) as { name?: unknown }).name;
  } catch {
    return "unknown";
  }
  return name === "restricted_api_key" ? "working" : "invalid";
}

/**
 * Cloudflare has user-owned and account-owned tokens. Ask the user endpoint and,
 * when an account id is present, the account endpoint at the same time: either
 * acceptance proves the token works. Only two definitive rejections are invalid.
 */
async function validateCloudflareToken(
  token: string,
  accountId: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  const base = options.apiBase ?? CLOUDFLARE_API_BASE;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const requests: Promise<Response>[] = [
    request(`${base}/user/tokens/verify`, { headers }, options),
  ];
  if (accountId) {
    requests.push(
      request(
        `${base}/accounts/${encodeURIComponent(accountId)}/tokens/verify`,
        { headers },
        options,
      ),
    );
  }

  const results = await Promise.allSettled(requests);
  const responses = results.map((result) =>
    result.status === "fulfilled" ? result.value : null,
  );
  const user = responses[0] ?? null;
  const account = responses[1] ?? null;
  if (user?.ok || account?.ok) return "working";

  const userRejected = user !== null && REJECTED.has(user.status);
  const accountRejected =
    account !== null && (REJECTED.has(account.status) || account.status === 404);
  if (userRejected && (account === null || accountRejected)) return "invalid";
  return "unknown";
}

function validateCloudflareKey(
  key: string,
  options: ProviderValidationOptions,
): Promise<LiveKeyStatus> {
  const accountId = options.env?.CLOUDFLARE_ACCOUNT_ID?.trim() || "";
  return validateCloudflareToken(key, accountId, options);
}

/**
 * The account id is only provable against the account endpoint. A user-owned
 * token can be valid while that probe is not, so a non-2xx stays unverified
 * instead of claiming the id is rejected.
 */
async function validateCloudflareAccountId(
  key: string,
  options: ProviderValidationOptions,
): Promise<ProviderValidationStatus> {
  const token =
    options.env?.CLOUDFLARE_AI_API_TOKEN?.trim() || options.env?.CF_API_TOKEN?.trim() || "";
  if (!token) return "unverified";

  const base = options.apiBase ?? CLOUDFLARE_API_BASE;
  const response = await request(
    `${base}/accounts/${encodeURIComponent(key)}/tokens/verify`,
    { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } },
    options,
  );
  return response.ok ? "working" : "unverified";
}

/** Every credential with a cheap account check, keyed by its project setting. */
const CHECKS: Record<
  string,
  (key: string, options: ProviderValidationOptions) => Promise<ProviderValidationStatus>
> = {
  OLLAMA_API_KEY: validateOllamaKey,
  DEEPGRAM_API_KEY: validateDeepgramKey,
  JSON2VIDEO_API_KEY: validateJson2VideoKey,
  LEONARDO_API_KEY: validateLeonardoKey,
  CLOUDFLARE_ACCOUNT_ID: validateCloudflareAccountId,
  CLOUDFLARE_AI_API_TOKEN: validateCloudflareKey,
  ELEVENLABS_API_KEY: validateElevenLabsKey,
  RESEND_API_KEY: validateResendKey,
  PEXELS_API_KEY: validatePexelsKey,
  PIXABAY_API_KEY: validatePixabayKey,
};

/**
 * The status of one project setting. `unverified` covers providers with no cheap
 * account endpoint and a paired setting whose sibling is absent, so the caller
 * leaves the working deployed value alone. A network failure is inconclusive.
 */
export async function validateProviderKey(
  key: string,
  value: string,
  options: ProviderValidationOptions = {},
): Promise<ProviderValidationStatus> {
  const trimmed = value.trim();
  if (!trimmed) return "unverified";
  const check = CHECKS[key];
  if (!check) return "unverified";
  try {
    return await check(trimmed, options);
  } catch {
    return "unknown";
  }
}
