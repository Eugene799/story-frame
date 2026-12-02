import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HSTS_VALUE,
  REFERRER_POLICY_VALUE,
  buildSecurityHeaders,
  contentSecurityPolicy,
} from "../server/security-headers";
import { startTestServer, type TestApp } from "./server-helpers";

function expectSecurityHeaders(response: Response): void {
  const csp = response.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).not.toContain("unsafe-eval");
  expect(response.headers.get("strict-transport-security")).toBe(HSTS_VALUE);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe(REFERRER_POLICY_VALUE);
  expect(response.headers.get("x-frame-options")).toBe("DENY");
}

describe("security header policy", () => {
  it("allows the Supabase project and the private R2 endpoint to be connected to", () => {
    const headers = buildSecurityHeaders({
      supabaseUrl: "https://abcdefghijklmnopqrst.supabase.co/",
      r2Endpoint: "https://acct.r2.cloudflarestorage.com",
    });
    const csp = headers["Content-Security-Policy"] ?? "";
    expect(csp).toContain(
      "connect-src 'self' https://abcdefghijklmnopqrst.supabase.co wss://abcdefghijklmnopqrst.supabase.co https://acct.r2.cloudflarestorage.com",
    );
    expect(headers["Strict-Transport-Security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
  });

  it("stays at 'self' when no external origin is configured", () => {
    expect(contentSecurityPolicy()).toContain("connect-src 'self'");
    expect(contentSecurityPolicy({ supabaseUrl: "not a url" })).toContain(
      "connect-src 'self'",
    );
  });

  it("does not add a websocket origin for an http Supabase URL", () => {
    expect(contentSecurityPolicy({ supabaseUrl: "http://127.0.0.1:54321" })).toContain(
      "connect-src 'self' http://127.0.0.1:54321",
    );
    expect(contentSecurityPolicy({ supabaseUrl: "http://127.0.0.1:54321" })).not.toContain(
      "wss://",
    );
  });
});

describe("security headers on every response", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("adds the headers to JSON API responses", async () => {
    const response = await fetch(`${app.url}/api/health`);
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
  });

  it("adds the headers to a JSON error", async () => {
    const response = await fetch(`${app.url}/api/health`, { method: "POST" });
    expect(response.status).toBe(405);
    expectSecurityHeaders(response);
  });

  it("adds the headers to a server-rendered legal page", async () => {
    const response = await fetch(`${app.url}/privacy`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expectSecurityHeaders(response);
  });

  it("adds the headers to the static client, present or missing", async () => {
    const response = await fetch(`${app.url}/`);
    expect([200, 503]).toContain(response.status);
    expectSecurityHeaders(response);
  });

  it("names the test Supabase and R2 origins in connect-src", async () => {
    const response = await fetch(`${app.url}/api/health`);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(new URL(app.supabase.url).origin);
    expect(csp).toContain(new URL(app.r2.url).origin);
  });
});
