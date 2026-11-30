import { afterEach, describe, expect, it } from "vitest";
import {
  YOUTUBE_OAUTH_SCOPES,
} from "../server/youtube-oauth";
import { USER_A_TOKEN, apiRequest, startTestServer, type TestApp } from "./server-helpers";

const CLIENT_ID = "route-test.apps.googleusercontent.com";
const KEY = Buffer.alloc(32, 9).toString("base64");
const APP_ORIGIN = "https://storyframe.test";

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function googleFetch(state: { tokenCalls: number; revokeCalls: number; tokenStatus?: number; revokeStatus?: number }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      state.tokenCalls += 1;
      if (state.tokenStatus && state.tokenStatus !== 200) {
        return json({ error: "invalid_grant" }, state.tokenStatus);
      }
      return json({
        access_token: "route-access-token",
        refresh_token: "route-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: YOUTUBE_OAUTH_SCOPES.join(" "),
      });
    }
    if (url.includes("www.googleapis.com/youtube/v3/channels")) {
      return json({ items: [{ id: "route-channel", snippet: { title: "Route Test Channel" } }] });
    }
    if (url.includes("oauth2.googleapis.com/revoke")) {
      state.revokeCalls += 1;
      return new Response(null, { status: state.revokeStatus ?? 200 });
    }
    return json({ error: "unexpected upstream" }, 500);
  }) as typeof fetch;
}

async function startApp(overrides: Record<string, string> = {}): Promise<{ app: TestApp; google: { tokenCalls: number; revokeCalls: number; tokenStatus?: number; revokeStatus?: number } }> {
  const google = { tokenCalls: 0, revokeCalls: 0 };
  const app = await startTestServer({
    env: {
      APP_ORIGIN,
      YOUTUBE_DATA_CLIENT_ID: CLIENT_ID,
      YOUTUBE_DATA_CLIENT_SECRET: "route-test-secret",
      YOUTUBE_OAUTH_FLOW: "secret",
      YOUTUBE_OAUTH_REDIRECT_URI: `${APP_ORIGIN}/api/oauth/google/callback`,
      YOUTUBE_TOKEN_ENCRYPTION_KEY: KEY,
      ...overrides,
    },
    fetchImpl: googleFetch(google),
  });
  return { app, google };
}

function cookieFrom(response: Response): string {
  const raw = response.headers.get("set-cookie") ?? "";
  return raw.split(";")[0] ?? "";
}

describe("YouTube OAuth routes", () => {
  let app: TestApp | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("starts, completes, reports, and disconnects a connection", async () => {
    const started = await startApp();
    app = started.app;

    const start = await apiRequest(app.url, "/api/youtube/oauth/start", {
      method: "POST",
      headers: { Origin: APP_ORIGIN },
    });
    expect(start.status).toBe(200);
    const startedBody = (await start.json()) as { authorizationUrl: string };
    const cookie = cookieFrom(start);
    expect(cookie).toContain("storyframe_youtube_oauth=");

    const state = new URL(startedBody.authorizationUrl).searchParams.get("state") ?? "";
    const callback = await fetch(
      `${app.url}/api/oauth/google/callback?code=route-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: cookie }, redirect: "manual" },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${APP_ORIGIN}/studio?youtube=connected`);
    expect(started.google.tokenCalls).toBe(1);

    const status = await apiRequest(app.url, "/api/youtube/oauth/status");
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as Record<string, unknown>;
    expect(statusBody).toMatchObject({
      ok: true,
      connected: true,
      channel: { id: "route-channel", title: "Route Test Channel" },
    });
    expect(JSON.stringify(statusBody)).not.toContain("route-refresh-token");
    expect(JSON.stringify(statusBody)).not.toContain("route-access-token");

    const disconnect = await apiRequest(app.url, "/api/youtube/oauth/disconnect", {
      method: "POST",
      headers: { Origin: APP_ORIGIN },
    });
    expect(disconnect.status).toBe(200);
    expect(started.google.revokeCalls).toBe(1);

    const after = await apiRequest(app.url, "/api/youtube/oauth/status");
    expect((await after.json()) as Record<string, unknown>).toMatchObject({ connected: false });
  });

  it("rejects a callback with a mismatched browser cookie and stores nothing", async () => {
    const started = await startApp();
    app = started.app;
    const start = await apiRequest(app.url, "/api/youtube/oauth/start", {
      method: "POST",
      headers: { Origin: APP_ORIGIN },
    });
    const body = (await start.json()) as { authorizationUrl: string };
    const state = new URL(body.authorizationUrl).searchParams.get("state") ?? "";

    const callback = await fetch(
      `${app.url}/api/oauth/google/callback?code=route-code&state=${encodeURIComponent(state)}`,
      {
        headers: { Cookie: "storyframe_youtube_oauth=not-the-right-cookie" },
        redirect: "manual",
      },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toContain("youtube=error");
    expect(callback.headers.get("location")).toContain("YOUTUBE_OAUTH_COOKIE_MISSING");

    const status = await apiRequest(app.url, "/api/youtube/oauth/status");
    expect((await status.json()) as Record<string, unknown>).toMatchObject({ connected: false });
  });

  it("requires auth for start and same-origin for mutations", async () => {
    const started = await startApp();
    app = started.app;

    const anonymous = await apiRequest(app.url, "/api/youtube/oauth/start", { method: "POST" }, null);
    expect(anonymous.status).toBe(401);

    const foreign = await apiRequest(app.url, "/api/youtube/oauth/start", {
      method: "POST",
      headers: { Origin: "https://elsewhere.test" },
    });
    expect(foreign.status).toBe(403);
  });

  it("reports disabled when the client secret is missing", async () => {
    const started = await startApp({ YOUTUBE_DATA_CLIENT_SECRET: "" });
    app = started.app;
    const start = await apiRequest(app.url, "/api/youtube/oauth/start", {
      method: "POST",
      headers: { Origin: APP_ORIGIN },
    });
    expect(start.status).toBe(503);
    const body = (await start.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("YOUTUBE_OAUTH_DISABLED");
  });
});
