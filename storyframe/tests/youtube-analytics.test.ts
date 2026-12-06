import { describe, expect, it } from "vitest";
import {
  YOUTUBE_ANALYTICS_URL,
  YouTubeAnalyticsError,
  createYouTubeAnalytics,
} from "../server/youtube-analytics";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function reportResponse(rows: unknown, headers = ["views", "likes", "comments"]): Response {
  return new Response(JSON.stringify({ columnHeaders: headers.map((name) => ({ name })), rows }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("YouTube Analytics adapter", () => {
  it("requests the metric report for one video and preserves definitions and windows", async () => {
    const requested: URL[] = [];
    let authorization: string | null = null;
    const client = createYouTubeAnalytics({
      now: () => NOW,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        requested.push(new URL(String(input)));
        authorization = new Headers(init?.headers).get("Authorization");
        return reportResponse([[120, 7, 3]]);
      }) as typeof fetch,
    });

    const observations = await client.query({
      accessToken: " channel-token ",
      videoId: "dQw4w9WgXcQ",
      startDate: "2026-11-30",
      endDate: "2026-12-06",
    });

    expect(requested).toHaveLength(1);
    expect(requested[0].origin + requested[0].pathname).toBe(YOUTUBE_ANALYTICS_URL);
    expect(requested[0].searchParams.get("ids")).toBe("channel==MINE");
    expect(requested[0].searchParams.get("metrics")).toBe("views,likes,comments");
    expect(requested[0].searchParams.get("filters")).toBe("video==dQw4w9WgXcQ");
    expect(requested[0].searchParams.get("startDate")).toBe("2026-11-30");
    expect(requested[0].searchParams.get("endDate")).toBe("2026-12-06");
    expect(requested[0].searchParams.get("access_token")).toBeNull();
    expect(authorization).toBe("Bearer channel-token");

    expect(observations.map((observation) => [observation.metric, observation.value])).toEqual([
      ["views", 120],
      ["likes", 7],
      ["comments", 3],
    ]);
    for (const observation of observations) {
      expect(observation).toMatchObject({
        demo: false,
        windowStart: "2026-11-30T00:00:00.000Z",
        windowEnd: "2026-12-06T23:59:59.999Z",
        observedAt: "2026-12-06T12:00:00.000Z",
      });
      expect(observation.definition).toContain("YouTube Analytics");
      expect(observation.definition).toContain("requested window");
    }
  });

  it("rejects malformed input before any request", async () => {
    let calls = 0;
    const client = createYouTubeAnalytics({
      fetchImpl: (async () => {
        calls += 1;
        return reportResponse([[1, 1, 1]]);
      }) as typeof fetch,
    });

    for (const query of [
      { accessToken: " ", videoId: "dQw4w9WgXcQ", startDate: "2026-11-30", endDate: "2026-12-06" },
      { accessToken: "token", videoId: "short", startDate: "2026-11-30", endDate: "2026-12-06" },
      { accessToken: "token", videoId: "dQw4w9WgXcQ", startDate: "2026-12-06", endDate: "2026-11-30" },
      { accessToken: "token", videoId: "dQw4w9WgXcQ", startDate: "yesterday", endDate: "2026-12-06" },
    ]) {
      await expect(client.query(query)).rejects.toMatchObject({
        code: "invalid_request",
      });
    }
    expect(calls).toBe(0);
  });

  it("classifies authentication, permission, and provider failures", async () => {
    for (const [status, code] of [
      [401, "auth"],
      [403, "quota"],
      [500, "provider"],
    ] as const) {
      const client = createYouTubeAnalytics({
        fetchImpl: (async () => new Response("{}", { status })) as typeof fetch,
      });
      const failure = await client
        .query({
          accessToken: "token",
          videoId: "dQw4w9WgXcQ",
          startDate: "2026-11-30",
          endDate: "2026-12-06",
        })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(YouTubeAnalyticsError);
      expect(failure).toMatchObject({ code, status });
    }
  });

  it("refuses a report without a row or without every requested metric", async () => {
    const base = {
      accessToken: "token",
      videoId: "dQw4w9WgXcQ",
      startDate: "2026-11-30",
      endDate: "2026-12-06",
    };
    const empty = createYouTubeAnalytics({
      fetchImpl: (async () => reportResponse([])) as typeof fetch,
    });
    await expect(empty.query(base)).rejects.toMatchObject({ code: "provider" });

    const partial = createYouTubeAnalytics({
      fetchImpl: (async () => reportResponse([[1, 2]], ["views", "likes"])) as typeof fetch,
    });
    await expect(partial.query(base)).rejects.toMatchObject({ code: "provider" });

    const malformed = createYouTubeAnalytics({
      fetchImpl: (async () => reportResponse([["many", 2, 3]])) as typeof fetch,
    });
    await expect(malformed.query(base)).rejects.toMatchObject({ code: "provider" });
  });

  it("treats a transport failure as a provider failure", async () => {
    const client = createYouTubeAnalytics({
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
    });
    await expect(
      client.query({
        accessToken: "token",
        videoId: "dQw4w9WgXcQ",
        startDate: "2026-11-30",
        endDate: "2026-12-06",
      }),
    ).rejects.toMatchObject({ code: "provider", status: null });
  });
});
