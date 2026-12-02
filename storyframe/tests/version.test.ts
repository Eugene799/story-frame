import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveVersion } from "../server/version";
import { startTestServer, type TestApp } from "./server-helpers";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BUILT_AT = "2026-12-02T07:00:00Z";

describe("version resolution", () => {
  it("prefers the deploy environment over build metadata", () => {
    expect(
      resolveVersion(
        { RENDER_GIT_COMMIT: COMMIT, BUILD_TIME: BUILT_AT },
        { commit: "abcdef1", builtAt: "2026-01-01T00:00:00Z" },
      ),
    ).toEqual({ commit: COMMIT, builtAt: "2026-12-02T07:00:00.000Z" });
  });

  it("falls back to the metadata written by the build", () => {
    expect(resolveVersion({}, { commit: "abcdef1", builtAt: BUILT_AT })).toEqual({
      commit: "abcdef1",
      builtAt: "2026-12-02T07:00:00.000Z",
    });
  });

  it("ignores environment text that is not a commit id", () => {
    expect(resolveVersion({ RENDER_GIT_COMMIT: "not-a-sha" }, null)).toEqual({
      commit: "unknown",
      builtAt: null,
    });
    expect(
      resolveVersion({ RENDER_GIT_COMMIT: "not-a-sha" }, { commit: "abcdef1", builtAt: BUILT_AT }),
    ).toEqual({ commit: "abcdef1", builtAt: "2026-12-02T07:00:00.000Z" });
  });

  it("rejects a build time that cannot be parsed", () => {
    expect(resolveVersion({}, { commit: COMMIT, builtAt: "yesterday" })).toEqual({
      commit: COMMIT,
      builtAt: null,
    });
  });
});

describe("GET /api/version", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestServer({
      env: { RENDER_GIT_COMMIT: COMMIT, BUILD_TIME: BUILT_AT },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it("reports the deployed commit and build time without caching", async () => {
    const response = await fetch(`${app.url}/api/version`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({
      commit: COMMIT,
      builtAt: "2026-12-02T07:00:00.000Z",
    });
  });

  it("answers HEAD without a body", async () => {
    const response = await fetch(`${app.url}/api/version`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("rejects a write method", async () => {
    const response = await fetch(`${app.url}/api/version`, { method: "POST" });
    expect(response.status).toBe(405);
  });
});
