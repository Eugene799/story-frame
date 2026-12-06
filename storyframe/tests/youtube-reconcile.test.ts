import { describe, expect, it } from "vitest";
import { withCorrelationToken } from "../server/publication-token";
import {
  YOUTUBE_CHANNELS_URL,
  YOUTUBE_PLAYLIST_ITEMS_URL,
  YouTubeReconcileError,
  createYouTubeReconciler,
  youTubeVideoId,
} from "../server/youtube-reconcile";

const ATTEMPTED_AT = "2026-12-05T12:00:00.000Z";

interface UploadFixture {
  id: string;
  title: string;
  description: string;
  publishedAt: string;
}

function item(upload: UploadFixture) {
  return {
    snippet: {
      title: upload.title,
      description: upload.description,
      publishedAt: upload.publishedAt,
      resourceId: { videoId: upload.id },
    },
    contentDetails: { videoId: upload.id },
  };
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function reconcilerFor(uploads: UploadFixture[], status = 200) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      url: url.toString(),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    if (url.pathname === "/youtube/v3/channels") {
      if (status !== 200) return json({ error: { message: "denied" } }, status);
      return json({
        items: [{ contentDetails: { relatedPlaylists: { uploads: "UU_test_channel" } } }],
      });
    }
    if (url.pathname === "/youtube/v3/playlistItems") {
      return json({ items: uploads.map(item) });
    }
    throw new Error(`unexpected request ${url.toString()}`);
  }) as typeof fetch;
  const reconciler = createYouTubeReconciler({ fetchImpl });
  return {
    calls,
    reconcile: reconciler.reconcile,
    recentUploads: reconciler.recentUploads,
  };
}

describe("YouTube upload reconciliation", () => {
  it("lists recent uploads with watch URLs for candidate selection", async () => {
    const client = reconcilerFor([
      {
        id: "video-123",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
    ]);

    const uploads = await client.recentUploads({ accessToken: "channel-token" });

    expect(uploads).toEqual([
      {
        postId: "video-123",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
        url: "https://www.youtube.com/watch?v=video-123",
      },
    ]);
  });

  it("parses a raw video id and the common watch URLs", () => {
    expect(youTubeVideoId("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(youTubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeVideoId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youTubeVideoId("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youTubeVideoId("not a video")).toBeNull();
  });

  it("finds the one recent upload with the exact title and description", async () => {
    const client = reconcilerFor([
      {
        id: "video-123",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
      {
        id: "video-old",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-01T10:00:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
    });

    expect(outcome).toEqual({
      status: "published",
      postId: "video-123",
      url: "https://www.youtube.com/watch?v=video-123",
    });
    expect(client.calls).toHaveLength(2);
    expect(client.calls[0]!.url).toBe(YOUTUBE_CHANNELS_URL);
    expect(client.calls[0]!.authorization).toBe("Bearer channel-token");
    const playlist = new URL(client.calls[1]!.url);
    expect(playlist.origin + playlist.pathname).toBe(YOUTUBE_PLAYLIST_ITEMS_URL);
    expect(playlist.searchParams.get("playlistId")).toBe("UU_test_channel");
    expect(playlist.searchParams.get("maxResults")).toBe("50");
    expect(playlist.searchParams.get("part")).toBe("snippet,contentDetails");
  });

  it("matches a scheduled upload whose listing time is in the future", async () => {
    const client = reconcilerFor([
      {
        id: "video-scheduled",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2027-01-01T12:00:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
    });

    expect(outcome).toEqual({
      status: "published",
      postId: "video-scheduled",
      url: "https://www.youtube.com/watch?v=video-scheduled",
    });
  });

  it("reports no match when only older or differently described uploads exist", async () => {
    const client = reconcilerFor([
      {
        id: "video-old",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T11:00:00.000Z",
      },
      {
        id: "video-other",
        title: "A live upload",
        description: "A different description.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
    });

    expect(outcome).toEqual({ status: "not-found" });
  });

  it("reports multiple matches instead of choosing one", async () => {
    const client = reconcilerFor([
      {
        id: "video-a",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
      {
        id: "video-b",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:02:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
    });

    expect(outcome).toEqual({ status: "multiple" });
  });

  it("matches by correlation token even when the title and listing time differ", async () => {
    const client = reconcilerFor([
      {
        id: "video-edited",
        title: "Title edited in YouTube Studio",
        description: withCorrelationToken("Uploaded through the adapter.", "token-abc"),
        publishedAt: "2026-11-01T00:00:00.000Z",
      },
      {
        id: "video-title-only",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
      correlationToken: "token-abc",
    });

    expect(outcome).toEqual({
      status: "published",
      postId: "video-edited",
      url: "https://www.youtube.com/watch?v=video-edited",
    });
  });

  it("reports multiple when several uploads carry the same token", async () => {
    const token = "token-dup";
    const client = reconcilerFor([
      {
        id: "video-a",
        title: "First copy",
        description: withCorrelationToken("first", token),
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
      {
        id: "video-b",
        title: "Second copy",
        description: withCorrelationToken("second", token),
        publishedAt: "2026-12-05T12:02:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "",
      attemptedAt: ATTEMPTED_AT,
      correlationToken: token,
    });

    expect(outcome).toEqual({ status: "multiple" });
  });

  it("does not fall back to the title when the token finds nothing", async () => {
    const client = reconcilerFor([
      {
        id: "video-same-title",
        title: "A live upload",
        description: "Uploaded through the adapter.",
        publishedAt: "2026-12-05T12:01:00.000Z",
      },
    ]);

    const outcome = await client.reconcile({
      accessToken: "channel-token",
      title: "A live upload",
      description: "Uploaded through the adapter.",
      attemptedAt: ATTEMPTED_AT,
      correlationToken: "token-missing",
    });

    expect(outcome).toEqual({ status: "not-found" });
  });

  it("reports an expired channel token as auth", async () => {
    const client = reconcilerFor([], 401);

    await expect(
      client.reconcile({
        accessToken: "stale-token",
        title: "A live upload",
        description: "",
        attemptedAt: ATTEMPTED_AT,
      }),
    ).rejects.toMatchObject({ code: "auth", status: 401 });
  });

  it("fails closed when the channel has no uploads playlist", async () => {
    const fetchImpl = (async () =>
      json({ items: [{ contentDetails: { relatedPlaylists: {} } }] })) as typeof fetch;
    const reconcile = createYouTubeReconciler({ fetchImpl }).reconcile;

    await expect(
      reconcile({
        accessToken: "channel-token",
        title: "A live upload",
        description: "",
        attemptedAt: ATTEMPTED_AT,
      }),
    ).rejects.toBeInstanceOf(YouTubeReconcileError);
  });
});
