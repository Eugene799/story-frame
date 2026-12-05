import { describe, expect, it } from "vitest";
import {
  YOUTUBE_UPLOAD_URL,
  YouTubePublishError,
  createYouTubePublisher,
  type YouTubeUploadInput,
} from "../server/youtube-publish";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const VIDEO_URL = "https://media.example.invalid/render.mp4?sig=abc";
const SESSION =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-1";
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

function uploadInput(overrides: Partial<YouTubeUploadInput> = {}): YouTubeUploadInput {
  return {
    accessToken: "channel-token",
    videoUrl: VIDEO_URL,
    title: "A rendered story",
    description: "A description of the rendered story.",
    visibility: "public",
    scheduledAt: "2026-12-05T11:00:00.000Z",
    ...overrides,
  };
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

type Reply = Response | (() => Promise<Response>);

function stub(replies: Reply[]) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    const reply = replies.shift();
    if (!reply) throw new Error("unexpected request");
    return typeof reply === "function" ? reply() : reply;
  }) as typeof fetch;
  const publisher = createYouTubePublisher({ fetchImpl, now: () => NOW });
  return { calls, upload: publisher.upload };
}

function videoReply(bytes = MP4, headers: Record<string, string> = {}): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(bytes.byteLength),
      ...headers,
    },
  });
}

function jsonReply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function failure(promise: Promise<unknown>): Promise<YouTubePublishError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof YouTubePublishError) return error;
    throw error;
  }
  throw new Error("expected the upload to fail");
}

describe("YouTube upload adapter", () => {
  it("uploads a rendered MP4 through a resumable session", async () => {
    const client = stub([
      videoReply(),
      jsonReply(200, {}, { Location: SESSION }),
      jsonReply(200, { id: "video-123" }),
    ]);

    const result = await client.upload(uploadInput());

    expect(result).toEqual({
      postId: "video-123",
      url: "https://www.youtube.com/watch?v=video-123",
    });
    expect(client.calls).toHaveLength(3);
    expect(client.calls[0]).toMatchObject({ url: VIDEO_URL, method: "GET" });

    const initiate = client.calls[1]!;
    expect(initiate.url).toBe(YOUTUBE_UPLOAD_URL);
    expect(initiate.method).toBe("POST");
    expect(initiate.headers.get("authorization")).toBe("Bearer channel-token");
    expect(initiate.headers.get("x-upload-content-type")).toBe("video/mp4");
    expect(initiate.headers.get("x-upload-content-length")).toBe(String(MP4.byteLength));
    expect(JSON.parse(String(initiate.body))).toEqual({
      snippet: { title: "A rendered story", description: "A description of the rendered story." },
      // scheduledAt is in the past relative to the injected clock.
      status: { privacyStatus: "public" },
    });

    const upload = client.calls[2]!;
    expect(upload).toMatchObject({ url: SESSION, method: "PUT" });
    expect(upload.headers.get("content-type")).toBe("video/mp4");
    expect(upload.headers.get("content-length")).toBe(String(MP4.byteLength));
    expect(upload.body).toEqual(MP4);
  });

  it("schedules a future time as a private publishAt", async () => {
    const client = stub([
      videoReply(),
      jsonReply(200, {}, { Location: SESSION }),
      jsonReply(200, { id: "video-9" }),
    ]);

    await client.upload(
      uploadInput({ visibility: "unlisted", scheduledAt: "2026-12-05T13:30:00.000Z" }),
    );

    expect(JSON.parse(String(client.calls[1]!.body))).toMatchObject({
      status: { privacyStatus: "private", publishAt: "2026-12-05T13:30:00.000Z" },
    });
  });

  it("validates the request before any network call", async () => {
    const cases: Partial<YouTubeUploadInput>[] = [
      { accessToken: "  " },
      { title: "" },
      { title: "x".repeat(101) },
      { description: "x".repeat(5001) },
      { visibility: "friends" } as unknown as Partial<YouTubeUploadInput>,
      { scheduledAt: "not a date" },
      { videoUrl: "http://media.example.invalid/render.mp4" },
      { videoUrl: "https://user:secret@media.example.invalid/render.mp4" },
    ];

    for (const overrides of cases) {
      const client = stub([]);
      const error = await failure(client.upload(uploadInput(overrides)));
      expect(error.code).toBe("invalid_request");
      expect(client.calls).toHaveLength(0);
    }
  });

  it("refuses an unreadable, non-video, oversized, or empty render", async () => {
    const missing = stub([new Response("missing", { status: 404 })]);
    expect(await failure(missing.upload(uploadInput()))).toMatchObject({
      code: "provider",
      status: 404,
    });
    expect(missing.calls).toHaveLength(1);

    const notVideo = stub([videoReply(MP4, { "Content-Type": "text/html" })]);
    expect((await failure(notVideo.upload(uploadInput()))).code).toBe("invalid_request");
    expect(notVideo.calls).toHaveLength(1);

    const oversized = stub([videoReply(MP4, { "Content-Length": String(128 * 1024 * 1024 + 1) })]);
    expect((await failure(oversized.upload(uploadInput()))).code).toBe("invalid_request");
    expect(oversized.calls).toHaveLength(1);

    const empty = stub([videoReply(new Uint8Array())]);
    expect((await failure(empty.upload(uploadInput()))).code).toBe("invalid_request");
    expect(empty.calls).toHaveLength(1);
  });

  it("reports a rejected channel token before sending bytes", async () => {
    const client = stub([
      videoReply(),
      jsonReply(401, { error: { message: "invalid credentials" } }),
    ]);

    const error = await failure(client.upload(uploadInput()));

    expect(error).toMatchObject({ code: "auth", status: 401 });
    expect(client.calls).toHaveLength(2);
  });

  it("refuses an upload session on another host", async () => {
    const client = stub([
      videoReply(),
      jsonReply(200, {}, { Location: "https://evil.example/upload" }),
    ]);

    const error = await failure(client.upload(uploadInput()));

    expect(error.code).toBe("provider");
    expect(client.calls).toHaveLength(2);
  });

  it("reports a lost upload reply as ambiguous and does not retry", async () => {
    const client = stub([
      videoReply(),
      jsonReply(200, {}, { Location: SESSION }),
      new Response("unavailable", { status: 503 }),
    ]);

    const error = await failure(client.upload(uploadInput()));

    expect(error).toMatchObject({ code: "ambiguous", status: 503 });
    expect(client.calls).toHaveLength(3);
  });

  it("treats a 200 without a video id as ambiguous", async () => {
    const client = stub([
      videoReply(),
      jsonReply(200, {}, { Location: SESSION }),
      jsonReply(200, {}),
    ]);

    const error = await failure(client.upload(uploadInput()));

    expect(error.code).toBe("ambiguous");
    expect(client.calls).toHaveLength(3);
  });
});
