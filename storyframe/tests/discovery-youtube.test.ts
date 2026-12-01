import { describe, expect, it } from "vitest";
import type { DiscoveryPreferences } from "../shared/studio-contract";
import {
  createYouTubeDiscoveryEvidence,
  DISCOVERY_EVIDENCE_TTL_MS,
} from "../server/discovery-youtube";
import {
  createYouTubeDataClient,
  isYouTubeDataApiKey,
  YouTubeDataError,
  type YouTubeDataClient,
  type YouTubeSearchInput,
  type YouTubeVideo,
  type YouTubeVideosInput,
} from "../server/youtube-data";
import { createMemoryDiscoveryQuotaLedger } from "./fake-discovery-quota";

const KEY = "AIzaFakeKeyForTestsOnly1234567890abcdef";
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const DAY = "2026-12-01";

const PREFS: DiscoveryPreferences = {
  niche: "film sound",
  subniches: ["dialogue", "foley", "music"],
  audience: "filmmakers",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 45,
  longFormDurationSeconds: 600,
  avoidTopics: [],
};

function video(id: string, overrides: Partial<YouTubeVideo> = {}): YouTubeVideo {
  return {
    id,
    title: `Live video ${id}`,
    publishedAt: "2026-11-30T00:00:00.000Z",
    url: `https://www.youtube.com/watch?v=${id}`,
    metrics: { views: 1200, likes: 30 },
    ...overrides,
  };
}

function fakeClient(
  options: {
    search?: string[];
    videos?: YouTubeVideo[];
    searchError?: Error;
    videosError?: Error;
  } = {},
) {
  const calls: { search: YouTubeSearchInput[]; videos: YouTubeVideosInput[] } = {
    search: [],
    videos: [],
  };
  const client: YouTubeDataClient = {
    async search(input) {
      calls.search.push(input);
      if (options.searchError) throw options.searchError;
      return options.search ?? (options.videos ?? []).map((item) => item.id);
    },
    async videos(input) {
      calls.videos.push(input);
      if (options.videosError) throw options.videosError;
      return options.videos ?? [];
    },
  };
  return { client, calls };
}

describe("YouTube discovery evidence", () => {
  it("maps public videos to non-demo evidence with a 30-day expiry", async () => {
    const { client, calls } = fakeClient({
      videos: [video("video-1"), video("video-2", { metrics: {} })],
    });
    const memory = createMemoryDiscoveryQuotaLedger();
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    const evidence = await provider.evidence(PREFS, NOW);

    expect(evidence).toHaveLength(2);
    expect(evidence[0]).toEqual({
      id: "youtube-video-1",
      provider: "youtube-data",
      sourceUrl: "https://www.youtube.com/watch?v=video-1",
      sourceId: "video-1",
      title: "Live video video-1",
      publishedAt: "2026-11-30T00:00:00.000Z",
      retrievedAt: "2026-12-01T12:00:00.000Z",
      region: "US",
      language: "en",
      metrics: { views: 1200, likes: 30 },
      metricObservedAt: "2026-12-01T12:00:00.000Z",
      expiresAt: "2026-12-31T12:00:00.000Z",
      demo: false,
    });
    // A video without public statistics must not fabricate a metric window.
    expect(evidence[1]).toMatchObject({ id: "youtube-video-2", metrics: {}, metricObservedAt: null });
    expect(evidence[0]?.expiresAt).toBe(new Date(NOW + DISCOVERY_EVIDENCE_TTL_MS).toISOString());

    // Three subniches are reduced to two so the query stays bounded.
    expect(calls.search).toEqual([
      {
        query: "film sound dialogue foley",
        regionCode: "US",
        language: "en",
        maxResults: 6,
      },
    ]);
    expect(calls.videos).toEqual([
      { ids: ["video-1", "video-2"], regionCode: "US", language: "en" },
    ]);
    expect(memory.used(DAY, "search")).toBe(1);
    expect(memory.used(DAY, "units")).toBe(101);
  });

  it("keeps search relevance order and drops ids videos.list did not return", async () => {
    const first = video("video-1");
    const second = video("video-2");
    const { client } = fakeClient({
      search: ["video-2", "video-1", "missing"],
      videos: [first, second],
    });
    const memory = createMemoryDiscoveryQuotaLedger();
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    const evidence = await provider.evidence(PREFS, NOW);
    expect(evidence.map((item) => item.sourceId)).toEqual(["video-2", "video-1"]);
  });

  it("caps one batch at six evidence items", async () => {
    const videos = Array.from({ length: 7 }, (_, index) => video(`video-${index + 1}`));
    const { client, calls } = fakeClient({ videos });
    const provider = createYouTubeDiscoveryEvidence({
      client,
      ledger: createMemoryDiscoveryQuotaLedger().ledger,
    });

    const evidence = await provider.evidence(PREFS, NOW);
    expect(evidence).toHaveLength(6);
    expect(calls.search[0]?.maxResults).toBe(6);
  });

  it("reserves the next day separately", async () => {
    const { client } = fakeClient({ videos: [video("video-1")] });
    const memory = createMemoryDiscoveryQuotaLedger();
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    await provider.evidence(PREFS, NOW);
    await provider.evidence(PREFS, NOW + 24 * 60 * 60 * 1000);

    expect(memory.used(DAY, "search")).toBe(1);
    expect(memory.used("2026-12-02", "search")).toBe(1);
    expect(memory.used(DAY, "units")).toBe(101);
    expect(memory.used("2026-12-02", "units")).toBe(101);
  });

  it("refuses before any provider call when the search bucket is exhausted", async () => {
    const { client, calls } = fakeClient({ videos: [video("video-1")] });
    const memory = createMemoryDiscoveryQuotaLedger({ [`${DAY}:search`]: 100 });
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    await expect(provider.evidence(PREFS, NOW)).rejects.toMatchObject({
      code: "DISCOVERY_QUOTA_EXCEEDED",
    });
    expect(calls.search).toHaveLength(0);
    expect(calls.videos).toHaveLength(0);
    // The units bucket is not touched after the search reservation is refused.
    expect(memory.reservations.map((item) => item.bucket)).toEqual(["search"]);
  });

  it("refuses before any provider call when the data-unit bucket is exhausted", async () => {
    const { client, calls } = fakeClient({ videos: [video("video-1")] });
    const memory = createMemoryDiscoveryQuotaLedger({ [`${DAY}:units`]: 9_950 });
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    await expect(provider.evidence(PREFS, NOW)).rejects.toMatchObject({
      code: "DISCOVERY_QUOTA_EXCEEDED",
    });
    expect(calls.search).toHaveLength(0);
    // The search reservation is deliberately taken first, so it is spent even
    // though the units reservation refused. Losing one call is cheaper than
    // losing the 100 units a search costs.
    expect(memory.used(DAY, "search")).toBe(1);
    expect(memory.used(DAY, "units")).toBe(9_950);
  });

  it("surfaces a provider quota refusal without inventing evidence", async () => {
    const { client } = fakeClient({
      searchError: new YouTubeDataError("QUOTA_EXCEEDED", "provider quota"),
    });
    const memory = createMemoryDiscoveryQuotaLedger();
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    await expect(provider.evidence(PREFS, NOW)).rejects.toMatchObject({
      code: "QUOTA_EXCEEDED",
    });
    // A refused provider call still consumed its reserved quota.
    expect(memory.used(DAY, "search")).toBe(1);
    expect(memory.used(DAY, "units")).toBe(101);
  });

  it("does not reserve quota without a usable niche", async () => {
    const { client, calls } = fakeClient({ videos: [video("video-1")] });
    const memory = createMemoryDiscoveryQuotaLedger();
    const provider = createYouTubeDiscoveryEvidence({ client, ledger: memory.ledger });

    const evidence = await provider.evidence({ ...PREFS, niche: "   " }, NOW);
    expect(evidence).toEqual([]);
    expect(calls.search).toHaveLength(0);
    expect(memory.reservations).toEqual([]);
  });

  it("reports usage and a refusal before the next batch would fail", async () => {
    const memory = createMemoryDiscoveryQuotaLedger({
      [`${DAY}:search`]: 99,
      [`${DAY}:units`]: 9_900,
    });
    const provider = createYouTubeDiscoveryEvidence({
      client: fakeClient().client,
      ledger: memory.ledger,
    });

    const quota = await provider.quota(NOW);
    expect(quota).toMatchObject({
      status: "ok",
      day: DAY,
      canRefresh: false,
      reason: "insufficient-units",
      batchCost: { search: 1, units: 101 },
    });
    expect(quota.buckets).toEqual([
      { bucket: "search", used: 99, limit: 100, remaining: 1, exhausted: false },
      { bucket: "units", used: 9_900, limit: 10_000, remaining: 100, exhausted: false },
    ]);
  });

  it("marks an exhausted search bucket and allows a fully available day", async () => {
    const exhausted = createMemoryDiscoveryQuotaLedger({ [`${DAY}:search`]: 100 });
    const blocked = createYouTubeDiscoveryEvidence({
      client: fakeClient().client,
      ledger: exhausted.ledger,
    });
    expect(await blocked.quota(NOW)).toMatchObject({
      canRefresh: false,
      reason: "search-exhausted",
    });

    const exact = createMemoryDiscoveryQuotaLedger({
      [`${DAY}:search`]: 99,
      [`${DAY}:units`]: 9_899,
    });
    const enough = createYouTubeDiscoveryEvidence({
      client: fakeClient().client,
      ledger: exact.ledger,
    });
    expect(await enough.quota(NOW)).toMatchObject({
      status: "ok",
      canRefresh: true,
      reason: null,
    });

    const fresh = createMemoryDiscoveryQuotaLedger();
    const ready = createYouTubeDiscoveryEvidence({
      client: fakeClient().client,
      ledger: fresh.ledger,
    });
    expect(await ready.quota(NOW)).toMatchObject({
      status: "ok",
      canRefresh: true,
      reason: null,
    });
  });
});

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("YouTube Data API client", () => {
  it("rejects placeholders and an OAuth client secret as a key", () => {
    expect(isYouTubeDataApiKey(` ${KEY} `)).toBe(true);
    expect(isYouTubeDataApiKey("AIza")).toBe(false);
    expect(isYouTubeDataApiKey("AIzaFakeKey")).toBe(false);
    expect(isYouTubeDataApiKey("GOCSPX-fake-secret")).toBe(false);
    expect(isYouTubeDataApiKey(`${KEY}x`)).toBe(false);
    expect(() => createYouTubeDataClient({ apiKey: "GOCSPX-fake-secret" })).toThrow(
      YouTubeDataError,
    );
    try {
      createYouTubeDataClient({ apiKey: "GOCSPX-fake-secret" });
    } catch (error) {
      expect((error as YouTubeDataError).code).toBe("INVALID_KEY");
      expect((error as Error).message).not.toContain("GOCSPX");
    }
  });

  it("calls only search.list with bounded parameters and returns unique ids", async () => {
    const requests: string[] = [];
    const client = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async (input: RequestInfo | URL) => {
        requests.push(String(input));
        return json({
          items: [
            { id: { videoId: "abc" } },
            { id: { videoId: "abc" } },
            { id: {} },
            { snippet: {} },
          ],
        });
      }) as typeof fetch,
    });

    expect(
      await client.search({
        query: "film sound",
        regionCode: "US",
        language: "en",
        maxResults: 99,
      }),
    ).toEqual(["abc"]);

    const url = new URL(requests[0] ?? "");
    expect(url.origin).toBe("https://www.googleapis.com");
    expect(url.pathname).toBe("/youtube/v3/search");
    expect(url.searchParams.get("part")).toBe("snippet");
    expect(url.searchParams.get("type")).toBe("video");
    expect(url.searchParams.get("q")).toBe("film sound");
    expect(url.searchParams.get("maxResults")).toBe("50");
    expect(url.searchParams.get("regionCode")).toBe("US");
    expect(url.searchParams.get("relevanceLanguage")).toBe("en");
    expect(url.searchParams.get("key")).toBe(KEY);
  });

  it("parses videos.list statistics, asks for every id, and omits malformed items", async () => {
    const requests: string[] = [];
    const client = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async (input: RequestInfo | URL) => {
        requests.push(String(input));
        return json({
          items: [
            {
              id: "v1",
              snippet: { title: "Title" },
              statistics: { viewCount: "123", likeCount: "4", commentCount: "unknown" },
            },
            { id: "", snippet: { title: "No id" } },
          ],
        });
      }) as typeof fetch,
    });

    const videos = await client.videos({ ids: ["v1", "v1"], regionCode: "US", language: "en" });
    const url = new URL(requests[0] ?? "");
    expect(url.searchParams.get("id")).toBe("v1");
    // The default page is 5; the call must ask for the ids it was given.
    expect(url.searchParams.get("maxResults")).toBe("1");
    expect(videos).toEqual([
      {
        id: "v1",
        title: "Title",
        publishedAt: null,
        url: "https://www.youtube.com/watch?v=v1",
        metrics: { views: 123, likes: 4 },
      },
    ]);
  });

  it("maps provider failures to sanitized codes", async () => {
    const quota = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async () =>
        json({ error: { errors: [{ reason: "quotaExceeded" }] } }, 403)) as typeof fetch,
    });
    await expect(
      quota.search({ query: "x", regionCode: "US", language: "en", maxResults: 1 }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });

    const invalid = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async () =>
        json({ error: { errors: [{ reason: "keyInvalid" }] } }, 400)) as typeof fetch,
    });
    await expect(
      invalid.videos({ ids: ["v1"], regionCode: "US", language: "en" }),
    ).rejects.toMatchObject({ code: "INVALID_KEY" });

    const offline = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async () => {
        throw new Error(`connection failed for ${KEY}`);
      }) as typeof fetch,
    });
    await expect(
      offline.search({ query: "x", regionCode: "US", language: "en", maxResults: 1 }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    try {
      await offline.search({ query: "x", regionCode: "US", language: "en", maxResults: 1 });
    } catch (error) {
      expect((error as Error).message).not.toContain(KEY);
    }
  });

  it("rejects an empty query and an empty id list without a request", async () => {
    let calls = 0;
    const client = createYouTubeDataClient({
      apiKey: KEY,
      fetchImpl: (async () => {
        calls += 1;
        return json({});
      }) as typeof fetch,
    });
    await expect(
      client.search({ query: "  ", regionCode: "US", language: "en", maxResults: 1 }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await client.videos({ ids: [], regionCode: "US", language: "en" })).toEqual([]);
    expect(calls).toBe(0);
  });
});
