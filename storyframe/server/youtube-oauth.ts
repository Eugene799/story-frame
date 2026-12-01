import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { YouTubeConnectionStatus } from "../shared/studio-contract";
import { ApiError } from "./api-error";
import type { StudioStore } from "./studio-store";

/**
 * YouTube OAuth 2.0 for a confidential web client, with an encrypted token
 * store and no publishing adapter attached yet.
 *
 * Google is only reached through `fetchImpl`, so route and unit tests use a
 * local double and never create or touch a Google resource. Tokens are
 * encrypted with AES-256-GCM before they enter the studio store; provider
 * bodies and token values are never included in an ApiError message.
 */

export const YOUTUBE_OAUTH_CALLBACK_PATH = "/api/oauth/google/callback";
export const YOUTUBE_OAUTH_COOKIE = "storyframe_youtube_oauth";
export const YOUTUBE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const YOUTUBE_TOKEN_RECORD_KEY = "default";
export const YOUTUBE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
] as const;

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
const CLIENT_ID_SUFFIX = ".apps.googleusercontent.com";
const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface YouTubeOAuthSettings {
  clientId: string;
  clientSecret: string | null;
  flow: "secret" | "pkce";
  redirectUri: string;
  appOrigin: string;
  tokenKey: Buffer;
}

export interface YouTubeOAuthConfigResult {
  settings: YouTubeOAuthSettings | null;
  missing: string[];
}

export interface EncryptedSecret {
  v: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface StoredYouTubeToken {
  v: 1;
  channelId: string;
  channelTitle: string;
  scopes: string[];
  tokenType: string;
  accessToken: EncryptedSecret;
  refreshToken: EncryptedSecret | null;
  expiresAt: string;
  connectedAt: string;
  updatedAt: string;
  revocationPending: boolean;
}

export interface YouTubeTokenStore {
  get(ownerId: string): Promise<StoredYouTubeToken | null>;
  put(ownerId: string, token: StoredYouTubeToken): Promise<void>;
  delete(ownerId: string): Promise<void>;
}

export interface YouTubeOAuthStart {
  authorizationUrl: string;
  cookieValue: string;
  expiresAt: string;
}

export interface YouTubeOAuthConnection {
  ownerId: string;
  channelId: string;
  channelTitle: string;
}

export interface YouTubeOAuthService {
  readonly appOrigin: string;
  start(ownerId: string): YouTubeOAuthStart;
  finish(input: { state: string; cookieValue: string | null; code: string }): Promise<YouTubeOAuthConnection>;
  status(ownerId: string): Promise<YouTubeConnectionStatus>;
  accessToken(ownerId: string): Promise<string>;
  disconnect(ownerId: string): Promise<{ revoked: boolean }>;
}

interface OAuthStatePayload {
  v: 1;
  ownerId: string;
  nonce: string;
  exp: number;
  flow: "secret" | "pkce";
}

interface OAuthCookiePayload {
  nonce: string;
  verifier?: string;
}

interface GoogleTokenResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  scopes: string[];
  tokenType: string;
}

interface GoogleChannel {
  id: string;
  title: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}

function fromBase64Url(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

function parseOrigin(raw: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/") return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return url.origin;
}

function parseRedirectUri(raw: string, appOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.search || url.hash || url.username || url.password) return null;
  if (url.pathname !== YOUTUBE_OAUTH_CALLBACK_PATH) return null;
  if (url.origin !== appOrigin) return null;
  return url.href;
}

export function loadYouTubeOAuthSettings(env: NodeJS.ProcessEnv): YouTubeOAuthConfigResult {
  const missing: string[] = [];
  const appOrigin = parseOrigin(env.APP_ORIGIN?.trim() ?? "");
  if (!appOrigin) {
    missing.push("APP_ORIGIN must be an exact HTTPS origin (HTTP is allowed only for localhost).");
  }

  const clientId = (env.YOUTUBE_DATA_CLIENT_ID ?? "").trim();
  if (!clientId) {
    missing.push("YOUTUBE_DATA_CLIENT_ID is required.");
  } else if (!clientId.endsWith(CLIENT_ID_SUFFIX)) {
    missing.push(`YOUTUBE_DATA_CLIENT_ID must end with ${CLIENT_ID_SUFFIX}.`);
  }

  const flowRaw = (env.YOUTUBE_OAUTH_FLOW ?? "secret").trim().toLowerCase();
  const flow = flowRaw === "pkce" ? "pkce" : flowRaw === "secret" ? "secret" : null;
  if (!flow) {
    missing.push('YOUTUBE_OAUTH_FLOW must be "secret" or "pkce".');
  }

  const clientSecret = (env.YOUTUBE_DATA_CLIENT_SECRET ?? "").trim() || null;
  if (flow === "secret" && !clientSecret) {
    // A Google OAuth client secret starts with GOCSPX-, while a Data API key
    // starts with AIza. Naming the mislabeled variable without echoing it turns
    // a silent "routes disabled" into an actionable fix.
    const mislabelled = (env.YOUTUBE_DATA_API_KEY ?? "").trim().startsWith("GOCSPX-");
    missing.push(
      mislabelled
        ? "YOUTUBE_DATA_CLIENT_SECRET is required when YOUTUBE_OAUTH_FLOW=secret; the value stored under YOUTUBE_DATA_API_KEY looks like a client secret and must be renamed."
        : "YOUTUBE_DATA_CLIENT_SECRET is required when YOUTUBE_OAUTH_FLOW=secret.",
    );
  }

  const redirectRaw =
    env.YOUTUBE_OAUTH_REDIRECT_URI?.trim() ||
    (appOrigin ? `${appOrigin}${YOUTUBE_OAUTH_CALLBACK_PATH}` : "");
  const redirectUri = appOrigin ? parseRedirectUri(redirectRaw, appOrigin) : null;
  if (!redirectUri) {
    missing.push(
      `YOUTUBE_OAUTH_REDIRECT_URI must be ${YOUTUBE_OAUTH_CALLBACK_PATH} on APP_ORIGIN, with no query, fragment, or wildcard.`,
    );
  }

  const keyRaw = env.YOUTUBE_TOKEN_ENCRYPTION_KEY?.trim() ?? "";
  let tokenKey: Buffer | null = null;
  if (!keyRaw) {
    missing.push("YOUTUBE_TOKEN_ENCRYPTION_KEY is required (base64 of 32 random bytes).");
  } else {
    tokenKey = Buffer.from(keyRaw, "base64");
    if (tokenKey.length !== 32) {
      missing.push("YOUTUBE_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.");
      tokenKey = null;
    }
  }

  if (missing.length > 0 || !appOrigin || !flow || !redirectUri || !tokenKey) {
    return { settings: null, missing };
  }

  return {
    settings: {
      clientId,
      clientSecret: flow === "secret" ? clientSecret : null,
      flow,
      redirectUri,
      appOrigin,
      tokenKey,
    },
    missing: [],
  };
}

export function encryptSecret(plaintext: string, key: Buffer): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    v: 1,
    iv: base64Url(iv),
    tag: base64Url(cipher.getAuthTag()),
    ciphertext: base64Url(ciphertext),
  };
}

export function decryptSecret(secret: EncryptedSecret, key: Buffer): string {
  try {
    if (secret.v !== 1) throw new Error("unsupported version");
    const iv = fromBase64Url(secret.iv);
    const tag = fromBase64Url(secret.tag);
    const ciphertext = fromBase64Url(secret.ciphertext);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) throw new Error("bad shape");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new ApiError(503, "YOUTUBE_TOKEN_UNREADABLE", "The stored YouTube token could not be decrypted.");
  }
}

function isEncryptedSecret(value: unknown): value is EncryptedSecret {
  return (
    isRecord(value) &&
    value.v === 1 &&
    typeof value.iv === "string" &&
    typeof value.tag === "string" &&
    typeof value.ciphertext === "string"
  );
}

function parseStoredToken(value: unknown): StoredYouTubeToken | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const scopes = Array.isArray(value.scopes) ? value.scopes.filter((scope): scope is string => typeof scope === "string") : [];
  if (
    typeof value.channelId !== "string" ||
    typeof value.channelTitle !== "string" ||
    typeof value.tokenType !== "string" ||
    typeof value.expiresAt !== "string" ||
    typeof value.connectedAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    typeof value.revocationPending !== "boolean" ||
    !isEncryptedSecret(value.accessToken) ||
    !(value.refreshToken === null || isEncryptedSecret(value.refreshToken)) ||
    scopes.length === 0
  ) {
    return null;
  }
  return {
    v: 1,
    channelId: value.channelId,
    channelTitle: value.channelTitle,
    scopes,
    tokenType: value.tokenType,
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    expiresAt: value.expiresAt,
    connectedAt: value.connectedAt,
    updatedAt: value.updatedAt,
    revocationPending: value.revocationPending,
  };
}

function stateKey(tokenKey: Buffer): Buffer {
  return createHash("sha256").update(tokenKey).update(":youtube-oauth-state").digest();
}

export function signOAuthState(payload: OAuthStatePayload, tokenKey: Buffer): string {
  const body = base64Url(Buffer.from(JSON.stringify(payload), "utf8"));
  const signature = createHmac("sha256", stateKey(tokenKey)).update(body).digest();
  return `${body}.${base64Url(signature)}`;
}

export function verifyOAuthState(state: string, tokenKey: Buffer, now: number): OAuthStatePayload {
  const [body, signature] = state.split(".");
  if (!body || !signature) {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_INVALID", "The OAuth state is missing or malformed. Start the connection again.");
  }
  const expected = createHmac("sha256", stateKey(tokenKey)).update(body).digest();
  let supplied: Buffer;
  try {
    supplied = fromBase64Url(signature);
  } catch {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_INVALID", "The OAuth state is malformed. Start the connection again.");
  }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_INVALID", "The OAuth state could not be verified. Start the connection again.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(body).toString("utf8"));
  } catch {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_INVALID", "The OAuth state is unreadable. Start the connection again.");
  }
  if (
    !isRecord(parsed) ||
    parsed.v !== 1 ||
    typeof parsed.ownerId !== "string" ||
    !USER_ID_PATTERN.test(parsed.ownerId) ||
    typeof parsed.nonce !== "string" ||
    parsed.nonce.length < 16 ||
    typeof parsed.exp !== "number" ||
    (parsed.flow !== "secret" && parsed.flow !== "pkce")
  ) {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_INVALID", "The OAuth state is invalid. Start the connection again.");
  }
  if (parsed.exp <= now) {
    throw new ApiError(400, "YOUTUBE_OAUTH_STATE_EXPIRED", "The OAuth state has expired. Start the connection again.");
  }
  return {
    v: 1,
    ownerId: parsed.ownerId,
    nonce: parsed.nonce,
    exp: parsed.exp,
    flow: parsed.flow,
  };
}

export function encodeOAuthCookie(payload: OAuthCookiePayload): string {
  return base64Url(Buffer.from(JSON.stringify(payload), "utf8"));
}

export function decodeOAuthCookie(value: string | null): OAuthCookiePayload | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(value).toString("utf8"));
    if (!isRecord(parsed) || typeof parsed.nonce !== "string" || parsed.nonce.length < 16) return null;
    if (parsed.verifier !== undefined && typeof parsed.verifier !== "string") return null;
    return { nonce: parsed.nonce, ...(parsed.verifier ? { verifier: parsed.verifier } : {}) };
  } catch {
    return null;
  }
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function readGoogleJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function requestGoogleToken(input: {
  settings: YouTubeOAuthSettings;
  body: URLSearchParams;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
  now: number;
  kind: "exchange" | "refresh";
}): Promise<GoogleTokenResult> {
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: input.body.toString(),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new ApiError(502, "YOUTUBE_OAUTH_UNAVAILABLE", "Google's OAuth token endpoint could not be reached.");
  }

  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined);
    if (input.kind === "refresh" && response.status === 400) {
      throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "Google no longer accepts this connection. Connect the channel again.");
    }
    throw new ApiError(
      502,
      input.kind === "exchange" ? "YOUTUBE_OAUTH_EXCHANGE_FAILED" : "YOUTUBE_OAUTH_REFRESH_FAILED",
      `Google rejected the ${input.kind === "exchange" ? "authorization code" : "token refresh"} (HTTP ${response.status}).`,
    );
  }

  const payload = await readGoogleJson(response);
  const record = isRecord(payload) ? payload : null;
  const accessToken = typeof record?.access_token === "string" ? record.access_token.trim() : "";
  if (!accessToken) {
    throw new ApiError(502, "YOUTUBE_OAUTH_RESPONSE_INVALID", "Google returned no usable access token.");
  }
  const expiresIn =
    typeof record?.expires_in === "number" && Number.isFinite(record.expires_in) && record.expires_in > 0
      ? record.expires_in
      : 3600;
  const refreshToken =
    typeof record?.refresh_token === "string" && record.refresh_token.trim().length > 0
      ? record.refresh_token.trim()
      : null;
  const scopes =
    typeof record?.scope === "string"
      ? record.scope.split(/\s+/).filter((scope) => scope.length > 0)
      : [];
  return {
    accessToken,
    refreshToken,
    expiresAt: new Date(input.now + expiresIn * 1000).toISOString(),
    scopes: scopes.length > 0 ? scopes : [...YOUTUBE_OAUTH_SCOPES],
    tokenType: typeof record?.token_type === "string" && record.token_type.trim() ? record.token_type.trim() : "Bearer",
  };
}

async function exchangeAuthorizationCode(input: {
  settings: YouTubeOAuthSettings;
  code: string;
  verifier?: string;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
  now: number;
}): Promise<GoogleTokenResult> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.settings.clientId,
    redirect_uri: input.settings.redirectUri,
    grant_type: "authorization_code",
  });
  if (input.settings.flow === "secret" && input.settings.clientSecret) {
    body.set("client_secret", input.settings.clientSecret);
  }
  if (input.settings.flow === "pkce" && input.verifier) {
    body.set("code_verifier", input.verifier);
  }
  return requestGoogleToken({ ...input, body, kind: "exchange" });
}

async function refreshAccessToken(input: {
  settings: YouTubeOAuthSettings;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
  now: number;
}): Promise<GoogleTokenResult> {
  const body = new URLSearchParams({
    refresh_token: input.refreshToken,
    client_id: input.settings.clientId,
    grant_type: "refresh_token",
  });
  if (input.settings.flow === "secret" && input.settings.clientSecret) {
    body.set("client_secret", input.settings.clientSecret);
  }
  return requestGoogleToken({ ...input, body, kind: "refresh" });
}

async function fetchChannel(input: {
  accessToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
}): Promise<GoogleChannel | null> {
  let response: Response;
  try {
    const url = new URL(GOOGLE_CHANNELS_URL);
    url.searchParams.set("part", "snippet");
    url.searchParams.set("mine", "true");
    response = await (input.fetchImpl ?? fetch)(url, {
      headers: { Authorization: `Bearer ${input.accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new ApiError(502, "YOUTUBE_CHANNEL_LOOKUP_FAILED", "Google's channel endpoint could not be reached.");
  }

  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined);
    if (response.status === 401) {
      throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "Google rejected the new access token. Connect the channel again.");
    }
    throw new ApiError(502, "YOUTUBE_CHANNEL_LOOKUP_FAILED", `Google rejected the channel lookup (HTTP ${response.status}).`);
  }

  const payload = await readGoogleJson(response);
  const items = isRecord(payload) && Array.isArray(payload.items) ? payload.items : [];
  const first = isRecord(items[0]) ? items[0] : null;
  const snippet = first && isRecord(first.snippet) ? first.snippet : null;
  const id = typeof first?.id === "string" ? first.id.trim() : "";
  if (!id) return null;
  const title = typeof snippet?.title === "string" && snippet.title.trim() ? snippet.title.trim() : "YouTube channel";
  return { id, title };
}

async function revokeGoogleToken(input: {
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
}): Promise<void> {
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: input.token }).toString(),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new ApiError(502, "YOUTUBE_REVOKE_FAILED", "Google's revocation endpoint could not be reached. Retry disconnect.");
  }
  if (!response.ok && response.status !== 400) {
    await response.arrayBuffer().catch(() => undefined);
    throw new ApiError(502, "YOUTUBE_REVOKE_FAILED", `Google did not confirm revocation (HTTP ${response.status}). Retry disconnect.`);
  }
}

export function createStudioYouTubeTokenStore(store: StudioStore): YouTubeTokenStore {
  return {
    async get(ownerId) {
      const row = await store.findByKey(ownerId, "youtube_oauth", YOUTUBE_TOKEN_RECORD_KEY);
      if (!row) return null;
      const parsed = parseStoredToken(row.data);
      if (!parsed) {
        throw new ApiError(503, "YOUTUBE_TOKEN_UNREADABLE", "The stored YouTube token record is malformed.");
      }
      return parsed;
    },

    async put(ownerId, token) {
      const data = token as unknown as Record<string, unknown>;
      const existing = await store.findByKey(ownerId, "youtube_oauth", YOUTUBE_TOKEN_RECORD_KEY);
      if (!existing) {
        try {
          await store.create(ownerId, "youtube_oauth", YOUTUBE_TOKEN_RECORD_KEY, data);
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== "STUDIO_STORE_CONFLICT") throw error;
        }
      }
      const current = existing ?? (await store.findByKey(ownerId, "youtube_oauth", YOUTUBE_TOKEN_RECORD_KEY));
      if (!current) {
        throw new ApiError(503, "YOUTUBE_TOKEN_STORE_UNAVAILABLE", "The YouTube token record disappeared before it could be saved.");
      }
      await store.update(ownerId, "youtube_oauth", current.id, data, current.version);
    },

    async delete(ownerId) {
      const existing = await store.findByKey(ownerId, "youtube_oauth", YOUTUBE_TOKEN_RECORD_KEY);
      if (existing) await store.remove(ownerId, "youtube_oauth", existing.id);
    },
  };
}

export function createMemoryYouTubeTokenStore(): YouTubeTokenStore {
  const records = new Map<string, StoredYouTubeToken>();
  return {
    async get(ownerId) {
      const token = records.get(ownerId);
      return token ? structuredClone(token) : null;
    },
    async put(ownerId, token) {
      records.set(ownerId, structuredClone(token));
    },
    async delete(ownerId) {
      records.delete(ownerId);
    },
  };
}

export function createYouTubeOAuthService(input: {
  settings: YouTubeOAuthSettings;
  store: YouTubeTokenStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): YouTubeOAuthService {
  const now = input.now ?? (() => Date.now());
  const timeoutMs = input.timeoutMs ?? 15_000;

  return {
    appOrigin: input.settings.appOrigin,

    start(ownerId) {
      const issuedAt = now();
      const nonce = base64Url(randomBytes(18));
      const pkce = input.settings.flow === "pkce" ? createPkcePair() : null;
      const state = signOAuthState(
        {
          v: 1,
          ownerId,
          nonce,
          exp: issuedAt + YOUTUBE_OAUTH_STATE_TTL_MS,
          flow: input.settings.flow,
        },
        input.settings.tokenKey,
      );
      const url = new URL(GOOGLE_AUTH_URL);
      url.searchParams.set("client_id", input.settings.clientId);
      url.searchParams.set("redirect_uri", input.settings.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", YOUTUBE_OAUTH_SCOPES.join(" "));
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("state", state);
      if (pkce) {
        url.searchParams.set("code_challenge", pkce.challenge);
        url.searchParams.set("code_challenge_method", "S256");
      }
      return {
        authorizationUrl: url.href,
        cookieValue: encodeOAuthCookie({ nonce, ...(pkce ? { verifier: pkce.verifier } : {}) }),
        expiresAt: new Date(issuedAt + YOUTUBE_OAUTH_STATE_TTL_MS).toISOString(),
      };
    },

    async finish({ state, cookieValue, code }) {
      const issuedAt = now();
      const parsed = verifyOAuthState(state, input.settings.tokenKey, issuedAt);
      const cookie = decodeOAuthCookie(cookieValue);
      if (!cookie) {
        throw new ApiError(400, "YOUTUBE_OAUTH_COOKIE_MISSING", "The OAuth browser cookie is missing. Start the connection again.");
      }
      if (cookie.nonce !== parsed.nonce) {
        throw new ApiError(400, "YOUTUBE_OAUTH_STATE_MISMATCH", "The OAuth state does not match this browser. Start the connection again.");
      }
      if (parsed.flow !== input.settings.flow) {
        throw new ApiError(400, "YOUTUBE_OAUTH_FLOW_CHANGED", "The OAuth flow changed during consent. Start the connection again.");
      }
      if (input.settings.flow === "pkce" && !cookie.verifier) {
        throw new ApiError(400, "YOUTUBE_OAUTH_PKCE_MISSING", "The PKCE verifier is missing. Start the connection again.");
      }
      if (!code.trim()) {
        throw new ApiError(400, "YOUTUBE_OAUTH_CODE_MISSING", "Google returned no authorization code.");
      }

      const token = await exchangeAuthorizationCode({
        settings: input.settings,
        code,
        verifier: cookie.verifier,
        fetchImpl: input.fetchImpl,
        timeoutMs,
        now: issuedAt,
      });

      try {
        if (!token.refreshToken) {
          throw new ApiError(
            502,
            "YOUTUBE_OAUTH_REFRESH_TOKEN_MISSING",
            "Google did not return a refresh token. Remove the app's access in your Google Account, then connect again.",
          );
        }

        const channel = await fetchChannel({
          accessToken: token.accessToken,
          fetchImpl: input.fetchImpl,
          timeoutMs,
        });
        if (!channel) {
          throw new ApiError(409, "YOUTUBE_CHANNEL_NOT_FOUND", "This Google account has no YouTube channel to connect.");
        }

        const stamp = new Date(issuedAt).toISOString();
        await input.store.put(parsed.ownerId, {
          v: 1,
          channelId: channel.id,
          channelTitle: channel.title,
          scopes: token.scopes,
          tokenType: token.tokenType,
          accessToken: encryptSecret(token.accessToken, input.settings.tokenKey),
          refreshToken: encryptSecret(token.refreshToken, input.settings.tokenKey),
          expiresAt: token.expiresAt,
          connectedAt: stamp,
          updatedAt: stamp,
          revocationPending: false,
        });

        return { ownerId: parsed.ownerId, channelId: channel.id, channelTitle: channel.title };
      } catch (error) {
        // The user granted access but no usable connection was saved. Do not
        // leave an orphaned grant behind; the original error is still returned
        // if this cleanup cannot reach Google.
        await revokeGoogleToken({
          token: token.refreshToken ?? token.accessToken,
          fetchImpl: input.fetchImpl,
          timeoutMs,
        }).catch(() => undefined);
        throw error;
      }
    },

    async status(ownerId) {
      const token = await input.store.get(ownerId);
      if (!token || token.revocationPending) {
        return {
          connected: false,
          channel: null,
          scopes: [],
          expiresAt: null,
          needsReauth: false,
          revocationPending: token?.revocationPending ?? false,
        };
      }
      const expiresAt = Date.parse(token.expiresAt);
      return {
        connected: true,
        channel: { id: token.channelId, title: token.channelTitle },
        scopes: token.scopes,
        expiresAt: token.expiresAt,
        needsReauth: !token.refreshToken && (!Number.isFinite(expiresAt) || expiresAt <= now() + 60_000),
        revocationPending: false,
      };
    },

    async accessToken(ownerId) {
      const token = await input.store.get(ownerId);
      if (!token || token.revocationPending) {
        throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before publishing or reading analytics.");
      }
      const expiresAt = Date.parse(token.expiresAt);
      if (Number.isFinite(expiresAt) && expiresAt > now() + 60_000) {
        return decryptSecret(token.accessToken, input.settings.tokenKey);
      }
      if (!token.refreshToken) {
        throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "The YouTube connection expired. Connect the channel again.");
      }

      const refreshed = await refreshAccessToken({
        settings: input.settings,
        refreshToken: decryptSecret(token.refreshToken, input.settings.tokenKey),
        fetchImpl: input.fetchImpl,
        timeoutMs,
        now: now(),
      });
      const stamp = new Date(now()).toISOString();
      await input.store.put(ownerId, {
        ...token,
        scopes: refreshed.scopes,
        tokenType: refreshed.tokenType,
        accessToken: encryptSecret(refreshed.accessToken, input.settings.tokenKey),
        refreshToken: refreshed.refreshToken
          ? encryptSecret(refreshed.refreshToken, input.settings.tokenKey)
          : token.refreshToken,
        expiresAt: refreshed.expiresAt,
        updatedAt: stamp,
      });
      return refreshed.accessToken;
    },

    async disconnect(ownerId) {
      const token = await input.store.get(ownerId);
      if (!token) return { revoked: true };
      const encrypted = token.refreshToken ?? token.accessToken;
      try {
        await revokeGoogleToken({
          token: decryptSecret(encrypted, input.settings.tokenKey),
          fetchImpl: input.fetchImpl,
          timeoutMs,
        });
      } catch (error) {
        if (error instanceof ApiError) {
          await input.store.put(ownerId, {
            ...token,
            revocationPending: true,
            updatedAt: new Date(now()).toISOString(),
          });
        }
        throw error;
      }
      await input.store.delete(ownerId);
      return { revoked: true };
    },
  };
}
