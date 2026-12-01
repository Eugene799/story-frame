import { describe, expect, it } from "vitest";
import { ApiError } from "../server/api-error";
import {
  YOUTUBE_OAUTH_SCOPES,
  YOUTUBE_OAUTH_STATE_TTL_MS,
  createMemoryYouTubeTokenStore,
  createYouTubeOAuthService,
  decryptSecret,
  encodeOAuthCookie,
  encryptSecret,
  loadYouTubeOAuthSettings,
  type StoredYouTubeToken,
  type YouTubeOAuthSettings,
} from "../server/youtube-oauth";

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-11-29T22:00:00.000Z");
const KEY = Buffer.alloc(32, 7);
const CLIENT_ID = "test-client.apps.googleusercontent.com";

const SETTINGS: YouTubeOAuthSettings = {
  clientId: CLIENT_ID,
  clientSecret: "test-secret",
  flow: "secret",
  redirectUri: "https://storyframe.test/api/oauth/google/callback",
  appOrigin: "https://storyframe.test",
  tokenKey: KEY,
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function tokenPayload(overrides: Record<string, unknown> = {}): Response {
  return json({
    access_token: "access-token-value",
    refresh_token: "refresh-token-value",
    expires_in: 3600,
    token_type: "Bearer",
    scope: YOUTUBE_OAUTH_SCOPES.join(" "),
    ...overrides,
  });
}

function channelPayload(): Response {
  return json({
    items: [{ id: "channel-1", snippet: { title: "StoryFrame Test Channel" } }],
  });
}

function googleFetch(options: { token?: () => Response; channel?: () => Response; revoke?: () => Response } = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) return (options.token ?? tokenPayload)();
    if (url.includes("www.googleapis.com/youtube/v3/channels")) return (options.channel ?? channelPayload)();
    if (url.includes("oauth2.googleapis.com/revoke")) return (options.revoke ?? (() => new Response(null, { status: 200 })))();
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  }) as typeof fetch;
}

function storedToken(overrides: Partial<StoredYouTubeToken> = {}): StoredYouTubeToken {
  return {
    v: 1,
    channelId: "channel-1",
    channelTitle: "StoryFrame Test Channel",
    scopes: [...YOUTUBE_OAUTH_SCOPES],
    tokenType: "Bearer",
    accessToken: encryptSecret("access-token-value", KEY),
    refreshToken: encryptSecret("refresh-token-value", KEY),
    expiresAt: new Date(NOW + 3600_000).toISOString(),
    connectedAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    revocationPending: false,
    ...overrides,
  };
}

describe("YouTube OAuth settings", () => {
  it("accepts a complete confidential client configuration", () => {
    const result = loadYouTubeOAuthSettings({
      APP_ORIGIN: "https://storyframe.test",
      YOUTUBE_DATA_CLIENT_ID: CLIENT_ID,
      YOUTUBE_DATA_CLIENT_SECRET: "test-secret",
      YOUTUBE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"),
    });
    expect(result.settings).toMatchObject({
      clientId: CLIENT_ID,
      clientSecret: "test-secret",
      flow: "secret",
      redirectUri: "https://storyframe.test/api/oauth/google/callback",
      appOrigin: "https://storyframe.test",
    });
    expect(result.missing).toEqual([]);
  });

  it("accepts PKCE without a client secret", () => {
    const result = loadYouTubeOAuthSettings({
      APP_ORIGIN: "https://storyframe.test",
      YOUTUBE_DATA_CLIENT_ID: CLIENT_ID,
      YOUTUBE_OAUTH_FLOW: "pkce",
      YOUTUBE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"),
    });
    expect(result.settings?.flow).toBe("pkce");
    expect(result.settings?.clientSecret).toBeNull();
  });

  it("names a client secret stored under the Data API key name without echoing it", () => {
    const secret = "GOCSPX-integration-value";
    const result = loadYouTubeOAuthSettings({
      APP_ORIGIN: "https://storyframe.test",
      YOUTUBE_DATA_CLIENT_ID: CLIENT_ID,
      YOUTUBE_DATA_API_KEY: secret,
      YOUTUBE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"),
    });
    expect(result.settings).toBeNull();
    expect(result.missing.join(" ")).toContain("must be renamed");
    expect(result.missing.join(" ")).not.toContain(secret);
  });

  it("fails closed on missing or unsafe inputs", () => {
    const result = loadYouTubeOAuthSettings({
      APP_ORIGIN: "https://storyframe.test/app",
      YOUTUBE_DATA_CLIENT_ID: "not-a-google-client",
      YOUTUBE_DATA_CLIENT_SECRET: "",
      YOUTUBE_OAUTH_REDIRECT_URI: "https://other.test/api/oauth/google/callback",
      YOUTUBE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(31).toString("base64"),
    });
    expect(result.settings).toBeNull();
    expect(result.missing.join(" ")).toContain("APP_ORIGIN");
    expect(result.missing.join(" ")).toContain("YOUTUBE_DATA_CLIENT_ID");
    expect(result.missing.join(" ")).toContain("YOUTUBE_DATA_CLIENT_SECRET");
    expect(result.missing.join(" ")).toContain("YOUTUBE_OAUTH_REDIRECT_URI");
    expect(result.missing.join(" ")).toContain("32 bytes");
  });
});

describe("YouTube token encryption", () => {
  it("round-trips a token without storing plaintext", () => {
    const encrypted = encryptSecret("refresh-token-value", KEY);
    expect(JSON.stringify(encrypted)).not.toContain("refresh-token-value");
    expect(decryptSecret(encrypted, KEY)).toBe("refresh-token-value");
  });

  it("rejects tampered ciphertext with a sanitized error", () => {
    const encrypted = encryptSecret("refresh-token-value", KEY);
    const tampered = { ...encrypted, ciphertext: Buffer.from("tampered").toString("base64url") };
    expect(() => decryptSecret(tampered, KEY)).toThrowError(ApiError);
    try {
      decryptSecret(tampered, KEY);
    } catch (error) {
      expect((error as ApiError).code).toBe("YOUTUBE_TOKEN_UNREADABLE");
      expect((error as ApiError).message).not.toContain("refresh-token-value");
    }
  });
});

describe("YouTube OAuth service", () => {
  it("builds an offline authorization URL and a nonce-bound cookie", () => {
    const store = createMemoryYouTubeTokenStore();
    const service = createYouTubeOAuthService({ settings: SETTINGS, store, now: () => NOW });
    const started = service.start(OWNER);
    const url = new URL(started.authorizationUrl);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(SETTINGS.redirectUri);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([...YOUTUBE_OAUTH_SCOPES]);
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(started.cookieValue).toBeTruthy();
  });

  it("adds a PKCE challenge and verifier when configured", () => {
    const store = createMemoryYouTubeTokenStore();
    const settings: YouTubeOAuthSettings = { ...SETTINGS, clientSecret: null, flow: "pkce" };
    const service = createYouTubeOAuthService({ settings, store, now: () => NOW });
    const started = service.start(OWNER);
    const url = new URL(started.authorizationUrl);
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("exchanges a code, looks up the channel, and stores only ciphertext", async () => {
    const store = createMemoryYouTubeTokenStore();
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      fetchImpl: googleFetch(),
      now: () => NOW,
    });
    const started = service.start(OWNER);
    const state = new URL(started.authorizationUrl).searchParams.get("state") ?? "";
    const connection = await service.finish({ state, cookieValue: started.cookieValue, code: "test-code" });

    expect(connection).toEqual({
      ownerId: OWNER,
      channelId: "channel-1",
      channelTitle: "StoryFrame Test Channel",
    });
    const stored = await store.get(OWNER);
    expect(stored).not.toBeNull();
    expect(JSON.stringify(stored)).not.toContain("access-token-value");
    expect(JSON.stringify(stored)).not.toContain("refresh-token-value");
    expect(decryptSecret(stored!.refreshToken!, KEY)).toBe("refresh-token-value");

    const status = await service.status(OWNER);
    expect(status).toMatchObject({
      connected: true,
      channel: { id: "channel-1", title: "StoryFrame Test Channel" },
    });
  });

  it("revokes a new grant when the channel lookup fails", async () => {
    const store = createMemoryYouTubeTokenStore();
    let revocations = 0;
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      now: () => NOW,
      fetchImpl: googleFetch({
        channel: () => json({ items: [] }),
        revoke: () => {
          revocations += 1;
          return new Response(null, { status: 200 });
        },
      }),
    });
    const started = service.start(OWNER);
    const state = new URL(started.authorizationUrl).searchParams.get("state") ?? "";

    await expect(service.finish({ state, cookieValue: started.cookieValue, code: "test-code" })).rejects.toMatchObject({
      code: "YOUTUBE_CHANNEL_NOT_FOUND",
    });
    expect(revocations).toBe(1);
    expect(await store.get(OWNER)).toBeNull();
  });

  it("rejects a callback whose cookie does not match the signed state", async () => {
    const store = createMemoryYouTubeTokenStore();
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      fetchImpl: googleFetch(),
      now: () => NOW,
    });
    const started = service.start(OWNER);
    const state = new URL(started.authorizationUrl).searchParams.get("state") ?? "";
    const wrongCookie = encodeOAuthCookie({ nonce: "another-nonce-value-123" });
    await expect(service.finish({ state, cookieValue: wrongCookie, code: "test-code" })).rejects.toMatchObject({
      code: "YOUTUBE_OAUTH_STATE_MISMATCH",
    });
    expect(await store.get(OWNER)).toBeNull();
  });

  it("refuses an expired state", async () => {
    const store = createMemoryYouTubeTokenStore();
    let clock = NOW;
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      fetchImpl: googleFetch(),
      now: () => clock,
    });
    const started = service.start(OWNER);
    const state = new URL(started.authorizationUrl).searchParams.get("state") ?? "";
    clock += YOUTUBE_OAUTH_STATE_TTL_MS + 1;
    await expect(service.finish({ state, cookieValue: started.cookieValue, code: "test-code" })).rejects.toMatchObject({
      code: "YOUTUBE_OAUTH_STATE_EXPIRED",
    });
  });

  it("refreshes an expired access token and keeps the refresh token", async () => {
    const store = createMemoryYouTubeTokenStore();
    await store.put(OWNER, storedToken({ expiresAt: new Date(NOW - 1000).toISOString() }));
    const calls: string[] = [];
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      now: () => NOW,
      fetchImpl: googleFetch({
        token: () => {
          calls.push("token");
          return tokenPayload({ access_token: "replacement-access", refresh_token: undefined });
        },
      }),
    });

    await expect(service.accessToken(OWNER)).resolves.toBe("replacement-access");
    expect(calls).toEqual(["token"]);
    const stored = await store.get(OWNER);
    expect(decryptSecret(stored!.accessToken, KEY)).toBe("replacement-access");
    expect(decryptSecret(stored!.refreshToken!, KEY)).toBe("refresh-token-value");
  });

  it("revokes before deleting a disconnected token", async () => {
    const store = createMemoryYouTubeTokenStore();
    await store.put(OWNER, storedToken());
    const calls: string[] = [];
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      now: () => NOW,
      fetchImpl: googleFetch({
        revoke: () => {
          calls.push("revoke");
          return new Response(null, { status: 200 });
        },
      }),
    });

    await expect(service.disconnect(OWNER)).resolves.toEqual({ revoked: true });
    expect(calls).toEqual(["revoke"]);
    expect(await store.get(OWNER)).toBeNull();
  });

  it("keeps a pending revocation when Google fails, without exposing the token", async () => {
    const store = createMemoryYouTubeTokenStore();
    await store.put(OWNER, storedToken());
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store,
      now: () => NOW,
      fetchImpl: googleFetch({ revoke: () => new Response("provider detail", { status: 500 }) }),
    });

    await expect(service.disconnect(OWNER)).rejects.toMatchObject({ code: "YOUTUBE_REVOKE_FAILED" });
    const stored = await store.get(OWNER);
    expect(stored?.revocationPending).toBe(true);
    const status = await service.status(OWNER);
    expect(status.connected).toBe(false);
    expect(status.revocationPending).toBe(true);
  });

  it("refuses to mint an access token when no channel is connected", async () => {
    const service = createYouTubeOAuthService({
      settings: SETTINGS,
      store: createMemoryYouTubeTokenStore(),
      now: () => NOW,
    });
    await expect(service.accessToken(OWNER)).rejects.toMatchObject({ code: "YOUTUBE_NOT_CONNECTED" });
  });
});
