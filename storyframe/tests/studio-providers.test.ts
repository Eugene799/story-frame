import { describe, expect, it } from "vitest";
import type { DiscoveryPreferences } from "../shared/studio-contract";
import {
  discoveryStartupWarning,
  selectStudioProviders,
  type DiscoveryEvidenceDemoReason,
  type IdeaDemoReason,
} from "../server/studio-providers";
import { startTestServer } from "./server-helpers";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = "11111111-1111-4111-8111-111111111111";
const KEY = "AIzaTestOnlyDiscoveryKey1234567890abcde";
const SUPABASE_URL = "https://supabase.test";
const SERVICE_ROLE_KEY = "test-service-role";

const PREFS: DiscoveryPreferences = {
  niche: "film sound",
  subniches: [],
  audience: "filmmakers",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 60,
  longFormDurationSeconds: 600,
  avoidTopics: [],
};

const DEMO_CASES: Array<{
  name: string;
  env: NodeJS.ProcessEnv;
  supabaseUrl: string | null;
  serviceRoleKey: string | null;
  reason: DiscoveryEvidenceDemoReason;
}> = [
  {
    name: "no mode",
    env: {},
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "disabled",
  },
  {
    name: "explicit demo",
    env: { YOUTUBE_DISCOVERY_MODE: "demo" },
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "disabled",
  },
  {
    name: "unknown mode",
    env: { YOUTUBE_DISCOVERY_MODE: "sometimes" },
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "invalid-mode",
  },
  {
    name: "live without a key",
    env: { YOUTUBE_DISCOVERY_MODE: "live" },
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "missing-data-key",
  },
  {
    name: "live with the OAuth client secret",
    env: { YOUTUBE_DISCOVERY_MODE: "live", YOUTUBE_DATA_API_KEY: "GOCSPX-not-a-data-key" },
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "not-a-data-key",
  },
  {
    name: "live with the bare AIza prefix",
    env: { YOUTUBE_DISCOVERY_MODE: "live", YOUTUBE_DATA_API_KEY: "AIza" },
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    reason: "not-a-data-key",
  },
  {
    name: "live without the quota ledger",
    env: { YOUTUBE_DISCOVERY_MODE: "live", YOUTUBE_DATA_API_KEY: KEY },
    supabaseUrl: null,
    serviceRoleKey: null,
    reason: "missing-ledger",
  },
];

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("selectStudioProviders", () => {
  it.each(DEMO_CASES)("stays demo with no provider call: $name", async ({ env, supabaseUrl, serviceRoleKey, reason }) => {
    let calls = 0;
    const selection = selectStudioProviders({
      env,
      supabaseUrl,
      supabaseServiceRoleKey: serviceRoleKey,
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("a demo selection must not call the network");
      }) as typeof fetch,
    });

    expect(selection.discovery).toEqual({ mode: "demo", reason });
    const evidence = await selection.providers.evidence(OWNER, PREFS, NOW);
    expect(evidence).toHaveLength(6);
    expect(evidence.every((item) => item.demo)).toBe(true);
    expect(await selection.providers.discoveryQuota(NOW)).toMatchObject({
      status: "demo",
      canRefresh: true,
      reason: "demo",
    });
    expect(calls).toBe(0);
  });

  it("selects live evidence lazily while every other provider stays fake", async () => {
    const calls: string[] = [];
    const selection = selectStudioProviders({
      env: { YOUTUBE_DISCOVERY_MODE: " Live ", YOUTUBE_DATA_API_KEY: KEY },
      supabaseUrl: SUPABASE_URL,
      supabaseServiceRoleKey: SERVICE_ROLE_KEY,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (url.pathname === "/rest/v1/rpc/reserve_youtube_discovery_batch") return json(true);
        if (url.pathname === "/rest/v1/rpc/reserve_youtube_discovery_refresh") return json(true);
        if (url.pathname === "/rest/v1/rpc/release_youtube_discovery_search") return json(null);
        if (url.pathname === "/rest/v1/youtube_discovery_account_ledger") {
          return json([
            {
              batches: 1,
              refreshes: 0,
              last_batch_at: "2026-12-01T11:55:00Z",
              search_holder: null,
              search_expires_at: null,
            },
          ]);
        }
        if (url.pathname === "/rest/v1/rpc/reserve_youtube_quota") return json(1);
        if (url.pathname === "/rest/v1/youtube_quota_ledger") return json([{ used: 0 }]);
        if (url.pathname === "/youtube/v3/search") {
          return json({
            items: [{ id: { videoId: "live-1" } }, { id: { videoId: "live-2" } }],
          });
        }
        if (url.pathname === "/youtube/v3/videos") {
          return json({
            items: [
              {
                id: "live-1",
                snippet: { title: "Live one", publishedAt: "2026-11-30T00:00:00.000Z" },
                statistics: { viewCount: "42", likeCount: "7" },
              },
              { id: "live-2", snippet: { title: "Live two" }, statistics: {} },
            ],
          });
        }
        throw new Error(`unexpected request ${url.href}`);
      }) as typeof fetch,
    });

    expect(selection.discovery).toEqual({ mode: "youtube" });
    // Constructing the selection must not spend quota; the provider is lazy.
    expect(calls).toEqual([]);

    const evidence = await selection.providers.evidence(OWNER, PREFS, NOW);
    expect(evidence.map((item) => item.id)).toEqual(["youtube-live-1", "youtube-live-2"]);
    expect(evidence[0]).toMatchObject({
      provider: "youtube-data",
      demo: false,
      metrics: { views: 42, likes: 7 },
    });
    expect(evidence[1]?.metricObservedAt).toBeNull();

    expect(calls).toEqual([
      "POST /rest/v1/rpc/reserve_youtube_discovery_batch",
      "POST /rest/v1/rpc/reserve_youtube_quota",
      "POST /rest/v1/rpc/reserve_youtube_quota",
      "GET /youtube/v3/search",
      "GET /youtube/v3/videos",
      "POST /rest/v1/rpc/release_youtube_discovery_search",
    ]);

    const quota = await selection.providers.discoveryQuota(NOW);
    expect(quota).toMatchObject({
      status: "ok",
      day: "2026-12-01",
      canRefresh: true,
      reason: null,
      batchCost: { search: 1, units: 1 },
      refreshCost: { search: 0, units: 1 },
      canRefreshSaved: true,
    });
    expect(quota.buckets.map((bucket) => bucket.bucket)).toEqual(["search", "units"]);

    // The live bundle must install the saved-id refresh too, not the fake one.
    const refreshed = await selection.providers.refreshEvidence(
      OWNER,
      ["youtube-live-1"],
      PREFS,
      NOW + 1_000,
    );
    expect(refreshed.map((item) => item.id)).toEqual(["youtube-live-1"]);
    expect(calls).toContain("POST /rest/v1/rpc/reserve_youtube_discovery_refresh");
    expect(calls.filter((call) => call === "GET /youtube/v3/search")).toHaveLength(1);
    expect(await selection.providers.discoveryAccount(OWNER, NOW)).toMatchObject({
      batchesUsed: 1,
      batchesLimit: 4,
      refreshesUsed: 0,
      refreshesLimit: 1,
      nextBatchAt: "2026-12-01T12:05:00.000Z",
      searchInFlight: false,
    });

    // Live evidence does not make the generated ideas live.
    const ideas = await selection.providers.ideas({
      preferences: PREFS,
      evidence,
      format: "short",
      count: 2,
      avoid: [],
      avoidAngles: [],
    });
    expect(ideas).toHaveLength(2);
    expect(ideas.every((idea) => idea.evidenceClass === "demo")).toBe(true);
    expect(selection.providers.translator).toBe("fake");
    expect(discoveryStartupWarning(
      { YOUTUBE_DISCOVERY_MODE: "live", YOUTUBE_DATA_API_KEY: KEY },
      selection.discovery,
    )).toBeNull();
  });
});

describe("studio idea provider selection", () => {
  function ideaPayload(evidenceIds: string[]) {
    return {
      ideas: Array.from({ length: 6 }, (_, index) => ({
        title: `Original angle ${index + 1}`,
        hook: `Hook ${index + 1}`,
        angle: `Angle ${index + 1}`,
        audienceFit: "Independent filmmakers",
        durationSeconds: 45,
        contentGoal: "educate",
        prompt: `Prompt ${index + 1}`,
        outline: ["Open", "Test", "Close"],
        evidenceIds,
        limitations: ["Model limitation."],
      })),
    };
  }

  it.each<[string, NodeJS.ProcessEnv, IdeaDemoReason]>([
    ["no mode", {}, "disabled"],
    ["explicit demo", { DISCOVERY_IDEA_MODE: "demo" }, "disabled"],
    ["unknown mode", { DISCOVERY_IDEA_MODE: "sometimes" }, "invalid-mode"],
    ["live without a key", { DISCOVERY_IDEA_MODE: "live", OLLAMA_API_KEY: "" }, "missing-key"],
    [
      "live with an unknown model",
      { DISCOVERY_IDEA_MODE: "live", OLLAMA_API_KEY: "k", DISCOVERY_IDEA_MODEL: "not-a-model" },
      "model-unavailable",
    ],
  ])("keeps the deterministic ideas when live is unavailable: %s", (_name, env, reason) => {
    const selection = selectStudioProviders({
      env,
      supabaseUrl: null,
      supabaseServiceRoleKey: null,
    });

    expect(selection.ideas).toEqual({ mode: "demo", reason });
    expect(selection.providers.ideaMode).toBe("demo");
  });

  it("writes cards with the selected Ollama model while the rest of the bundle stays fake", async () => {
    let cited: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const selection = selectStudioProviders({
      env: {
        DISCOVERY_IDEA_MODE: " Live ",
        OLLAMA_API_KEY: "test-ollama-key",
        DISCOVERY_IDEA_MODEL: "glm",
      },
      supabaseUrl: null,
      supabaseServiceRoleKey: null,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== "https://ollama.com/api/chat") {
          throw new Error(`unexpected request ${String(input)}`);
        }
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return json({
          message: { content: JSON.stringify(ideaPayload(cited)) },
          model: "glm-5.3-flash",
        });
      }) as typeof fetch,
    });

    expect(selection.ideas).toEqual({ mode: "ollama", modelId: "glm" });
    expect(selection.discovery).toEqual({ mode: "demo", reason: "disabled" });
    expect(selection.providers.ideaMode).toBe("ollama");
    expect(selection.providers.translator).toBe("fake");
    expect(selection.providers.evidenceMode).toBe("demo");

    // The deterministic demo evidence still drives the cards, and the model
    // may only cite its ids.
    const evidence = await selection.providers.evidence(OWNER, PREFS, NOW);
    cited = evidence.slice(0, 2).map((item) => item.id);
    const ideas = await selection.providers.ideas({
      preferences: PREFS,
      evidence,
      format: "short",
      count: 6,
      avoid: [],
      avoidAngles: [],
    });

    expect(ideas).toHaveLength(6);
    expect(ideas.every((idea) => idea.demo && idea.evidenceClass === "demo")).toBe(true);
    expect(ideas[0].evidenceIds).toEqual(cited);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: "glm-5.3-flash", stream: false, think: false });
    const prompt = (bodies[0].messages as Array<{ content: string }>)[0].content;
    expect(prompt).toContain(cited[0]);
    expect(prompt).toContain(PREFS.niche);
  });

  it("logs one reason-only warning when live ideas are requested without a key", async () => {
    const warnings: string[] = [];
    const app = await startTestServer({
      env: { DISCOVERY_IDEA_MODE: "live", OLLAMA_API_KEY: "" },
      logger: {
        error: () => undefined,
        warn: (message) => warnings.push(message),
      },
    });
    try {
      expect(warnings).toEqual([
        "[studio] Live idea generation requested but stayed demo (missing-key); no Ollama request was made.",
      ]);
    } finally {
      await app.close();
    }
  });
});

describe("live discovery startup warning", () => {
  it("logs one reason-only warning when live falls back to demo", async () => {
    const warnings: string[] = [];
    const secret = "GOCSPX-test-only-client-secret";
    const app = await startTestServer({
      env: { YOUTUBE_DISCOVERY_MODE: "live", YOUTUBE_DATA_API_KEY: secret },
      logger: {
        error: () => undefined,
        warn: (message) => warnings.push(message),
      },
    });
    try {
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toBe(
        "[studio] YouTube discovery requested live but stayed demo (not-a-data-key); no YouTube request was made.",
      );
      expect(warnings[0]).not.toContain(secret);
      expect(warnings[0]).not.toContain("GOCSPX");
    } finally {
      await app.close();
    }
  });

  it("does not warn when discovery stays in its default demo mode", async () => {
    const warnings: string[] = [];
    const app = await startTestServer({
      logger: {
        error: () => undefined,
        warn: (message) => warnings.push(message),
      },
    });
    try {
      expect(warnings).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

describe("live publishing selection", () => {
  it("stays demo unless live mode and both publication dependencies are configured", () => {
    const disabled = selectStudioProviders({ env: {}, publishReady: true });
    expect(disabled.publish).toEqual({ mode: "demo", reason: "disabled" });
    expect(disabled.providers.publishMode).toBe("demo");

    const invalid = selectStudioProviders({
      env: { YOUTUBE_PUBLISH_MODE: "sometimes" },
      publishReady: true,
    });
    expect(invalid.publish).toEqual({ mode: "demo", reason: "invalid-mode" });
    expect(invalid.providers.publishMode).toBe("demo");

    const unconfigured = selectStudioProviders({
      env: { YOUTUBE_PUBLISH_MODE: "live" },
      publishReady: false,
    });
    expect(unconfigured.publish).toEqual({ mode: "demo", reason: "not-configured" });
    expect(unconfigured.providers.publishMode).toBe("demo");
  });

  it("selects the YouTube analytics reader with the same live gate", async () => {
    const demo = selectStudioProviders({ env: {}, publishReady: true });
    expect(demo.providers.analyticsMode).toBe("demo");
    expect(demo.providers.liveAnalytics).toBeUndefined();

    const requested: URL[] = [];
    const selection = selectStudioProviders({
      env: { YOUTUBE_PUBLISH_MODE: "live" },
      publishReady: true,
      fetchImpl: (async (input: RequestInfo | URL) => {
        requested.push(new URL(String(input)));
        return new Response(
          JSON.stringify({
            columnHeaders: [{ name: "views" }, { name: "likes" }, { name: "comments" }],
            rows: [[5, 1, 0]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });
    expect(selection.providers.analyticsMode).toBe("youtube");

    const observations = await selection.providers.liveAnalytics!({
      accessToken: "channel-token",
      postId: "dQw4w9WgXcQ",
      now: Date.parse("2026-12-06T12:00:00.000Z"),
    });
    expect(requested[0].searchParams.get("filters")).toBe("video==dQw4w9WgXcQ");
    expect(requested[0].searchParams.get("startDate")).toBe("2026-11-30");
    expect(requested[0].searchParams.get("endDate")).toBe("2026-12-06");
    expect(observations.map((observation) => observation.value)).toEqual([5, 1, 0]);
    expect(observations.every((observation) => observation.demo === false)).toBe(true);
  });

  it("uploads through the selected adapter with an injected transport", async () => {
    const requests: string[] = [];
    const selection = selectStudioProviders({
      env: { YOUTUBE_PUBLISH_MODE: " Live " },
      publishReady: true,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        requests.push(`${method} ${url.host}${url.pathname}`);
        if (url.host === "media.example.invalid") {
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "Content-Type": "video/mp4", "Content-Length": "3" },
          });
        }
        if (method === "POST") {
          return new Response("{}", {
            status: 200,
            headers: {
              Location:
                "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=test",
            },
          });
        }
        if (method === "PUT") {
          return new Response(JSON.stringify({ id: "yt_1" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new Error(`unexpected request ${method} ${url.href}`);
      }) as typeof fetch,
    });

    expect(selection.publish).toEqual({ mode: "youtube" });
    expect(selection.providers.publishMode).toBe("youtube");
    const published = await selection.providers.publish({
      accountRef: "fake_account_test",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      visibility: "private",
      scheduledAt: "2027-01-01T12:00:00.000Z",
      timezone: "UTC",
      fingerprint: "f".repeat(64),
      videoUrl: "https://media.example.invalid/render.mp4?sig=test",
      accessToken: "channel-token",
    });

    expect(published).toEqual({
      postId: "yt_1",
      url: "https://www.youtube.com/watch?v=yt_1",
    });
    expect(requests).toEqual([
      "GET media.example.invalid/render.mp4",
      "POST www.googleapis.com/upload/youtube/v3/videos",
      "PUT www.googleapis.com/upload/youtube/v3/videos",
    ]);

    await expect(
      selection.providers.publish({
        accountRef: "fake_account_test",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        visibility: "private",
        scheduledAt: "2027-01-01T12:00:00.000Z",
        timezone: "UTC",
        fingerprint: "f".repeat(64),
        videoUrl: null,
        accessToken: "channel-token",
      }),
    ).rejects.toMatchObject({ code: "PUBLICATION_RENDER_REQUIRED" });
  });

  it("warns when live publishing has no OAuth or render wiring", async () => {
    const warnings: string[] = [];
    const app = await startTestServer({
      env: { YOUTUBE_PUBLISH_MODE: "live" },
      logger: {
        error: () => undefined,
        warn: (message) => warnings.push(message),
      },
    });
    try {
      expect(warnings).toEqual([
        "[studio] YouTube publishing requested live but stayed demo (not-configured); no upload will be attempted.",
      ]);
    } finally {
      await app.close();
    }
  });
});
