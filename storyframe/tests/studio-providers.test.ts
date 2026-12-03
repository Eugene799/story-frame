import { describe, expect, it } from "vitest";
import type { DiscoveryPreferences } from "../shared/studio-contract";
import {
  discoveryStartupWarning,
  selectStudioProviders,
  type DiscoveryEvidenceDemoReason,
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
