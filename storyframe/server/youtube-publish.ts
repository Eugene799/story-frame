/**
 * P20: real YouTube upload adapter.
 *
 * One resumable upload: read the rendered MP4, open an upload session, then PUT
 * the bytes. There is no OAuth flow, retry, or route wiring here; the caller
 * supplies a fresh channel access token and a video URL. No route selects this
 * adapter until a channel is authorized, so publishing stays demo.
 *
 * The adapter never resumes a partial upload. A lost reply to the PUT is
 * reported as `ambiguous` because YouTube may already have created the video;
 * reconciling before a retry is the caller's job.
 */

export const YOUTUBE_UPLOAD_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
export const YOUTUBE_WATCH_URL = "https://www.youtube.com/watch?v=";

export type YouTubePublishFailure =
  | "invalid_request"
  | "auth"
  | "quota"
  | "provider"
  | "ambiguous";

export class YouTubePublishError extends Error {
  readonly code: YouTubePublishFailure;
  readonly status: number | null;

  constructor(code: YouTubePublishFailure, message: string, status: number | null = null) {
    super(message);
    this.name = "YouTubePublishError";
    this.code = code;
    this.status = status;
  }
}

export interface YouTubeUploadInput {
  /** A fresh OAuth access token with the youtube.upload scope. */
  accessToken: string;
  /** An https URL for the rendered MP4, such as a signed private playback URL. */
  videoUrl: string;
  title: string;
  description: string;
  visibility: "private" | "unlisted" | "public";
  /** ISO timestamp; a future time becomes YouTube's publishAt. */
  scheduledAt: string;
}

export interface YouTubeUploadResult {
  postId: string;
  url: string;
}

export interface YouTubePublisher {
  upload(input: YouTubeUploadInput): Promise<YouTubeUploadResult>;
}

export interface YouTubePublisherOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** The video is read into memory once, so the bound is deliberately modest. */
  maxVideoBytes?: number;
}

const TITLE_MAX = 100;
const DESCRIPTION_MAX = 5000;
const VISIBILITIES = ["private", "unlisted", "public"] as const;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_VIDEO_BYTES = 128 * 1024 * 1024;
/** YouTube's publishAt must be in the future; a nearer timestamp is immediate. */
const MIN_SCHEDULE_LEAD_MS = 60_000;

function invalid(message: string): never {
  throw new YouTubePublishError("invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failureFor(status: number): YouTubePublishFailure {
  if (status === 401) return "auth";
  if (status === 403) return "quota";
  return "provider";
}

function failureMessage(status: number): string {
  if (status === 401) return "YouTube rejected the channel token. Reconnect the channel.";
  if (status === 403) {
    return "YouTube refused the upload; the API quota or channel permission is exhausted.";
  }
  return `YouTube refused the request (HTTP ${status}).`;
}

interface NormalizedUpload {
  accessToken: string;
  video: URL;
  title: string;
  description: string;
  visibility: (typeof VISIBILITIES)[number];
  scheduledAt: number;
}

function normalize(input: YouTubeUploadInput): NormalizedUpload {
  const accessToken = input.accessToken.trim();
  if (accessToken.length === 0) invalid("A channel access token is required.");
  const title = input.title.trim();
  if (title.length === 0 || title.length > TITLE_MAX) {
    invalid(`A title is required and must be at most ${TITLE_MAX} characters.`);
  }
  const description = input.description.trim();
  if (description.length > DESCRIPTION_MAX) {
    invalid(`A description must be at most ${DESCRIPTION_MAX} characters.`);
  }
  if (!VISIBILITIES.includes(input.visibility)) {
    invalid("visibility must be private, unlisted, or public.");
  }
  const scheduledAt = Date.parse(input.scheduledAt);
  if (!Number.isFinite(scheduledAt)) invalid("scheduledAt must be an ISO timestamp.");
  let video: URL;
  try {
    video = new URL(input.videoUrl);
  } catch {
    return invalid("videoUrl must be an https URL.");
  }
  if (video.protocol !== "https:" || video.username || video.password) {
    invalid("videoUrl must be an https URL without credentials.");
  }
  return { accessToken, video, title, description, visibility: input.visibility, scheduledAt };
}

export function createYouTubePublisher(
  options: YouTubePublisherOptions = {},
): YouTubePublisher {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxVideoBytes = options.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES;

  async function request(
    url: URL | string,
    init: RequestInit,
    phase: "video" | "initiate" | "upload",
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "AbortError";
      // A lost reply to the PUT may still have created the video; anything
      // before the PUT cannot have.
      throw new YouTubePublishError(
        phase === "upload" ? "ambiguous" : "provider",
        timedOut
          ? "YouTube did not answer before the upload deadline."
          : "YouTube could not be reached.",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function readVideo(source: URL): Promise<Uint8Array> {
    const response = await request(source, { method: "GET", headers: { Accept: "video/mp4" } }, "video");
    if (!response.ok) {
      throw new YouTubePublishError(
        "provider",
        `The rendered video could not be read (HTTP ${response.status}).`,
        response.status,
      );
    }
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.startsWith("video/")) invalid("The rendered file is not a video.");
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > maxVideoBytes) {
      invalid(`The video is larger than the ${maxVideoBytes} byte upload bound.`);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new YouTubePublishError("provider", "The rendered video could not be read.");
    }
    if (bytes.byteLength === 0) invalid("The rendered video is empty.");
    if (bytes.byteLength > maxVideoBytes) {
      invalid(`The video is larger than the ${maxVideoBytes} byte upload bound.`);
    }
    return bytes;
  }

  async function openSession(input: NormalizedUpload, bytes: Uint8Array): Promise<URL> {
    const scheduled = input.scheduledAt > now() + MIN_SCHEDULE_LEAD_MS;
    const status = scheduled
      ? { privacyStatus: "private", publishAt: new Date(input.scheduledAt).toISOString() }
      : { privacyStatus: input.visibility };
    const response = await request(
      YOUTUBE_UPLOAD_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "video/mp4",
          "X-Upload-Content-Length": String(bytes.byteLength),
        },
        body: JSON.stringify({
          snippet: { title: input.title, description: input.description },
          status,
        }),
      },
      "initiate",
    );
    if (!response.ok) {
      throw new YouTubePublishError(
        failureFor(response.status),
        failureMessage(response.status),
        response.status,
      );
    }
    const location = response.headers.get("location");
    if (!location) {
      throw new YouTubePublishError("provider", "YouTube did not return an upload session.");
    }
    let session: URL;
    try {
      session = new URL(location);
    } catch {
      throw new YouTubePublishError("provider", "YouTube returned an unreadable upload session.");
    }
    // The session URL is followed with the bytes, so pin it to Google rather
    // than trusting an arbitrary host.
    if (
      session.protocol !== "https:" ||
      !(session.hostname === "googleapis.com" || session.hostname.endsWith(".googleapis.com"))
    ) {
      throw new YouTubePublishError(
        "provider",
        "YouTube returned an upload session on an unexpected host.",
      );
    }
    return session;
  }

  async function sendVideo(session: URL, bytes: Uint8Array): Promise<string> {
    const response = await request(
      session,
      {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(bytes.byteLength),
        },
        // undici accepts a Uint8Array; the DOM BodyInit union does not name
        // the generic typed-array case.
        body: bytes as unknown as BodyInit,
      },
      "upload",
    );
    if (!response.ok) {
      if (response.status === 401) {
        throw new YouTubePublishError("auth", failureMessage(401), 401);
      }
      if (response.status === 403) {
        throw new YouTubePublishError("quota", failureMessage(403), 403);
      }
      if (response.status === 308 || response.status >= 500) {
        throw new YouTubePublishError(
          "ambiguous",
          "YouTube did not confirm the upload; reconcile before retrying.",
          response.status,
        );
      }
      throw new YouTubePublishError(
        failureFor(response.status),
        failureMessage(response.status),
        response.status,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new YouTubePublishError(
        "ambiguous",
        "YouTube accepted the upload but returned no readable result; reconcile before retrying.",
        response.status,
      );
    }
    const postId = isRecord(payload) && typeof payload.id === "string" ? payload.id.trim() : "";
    if (postId.length === 0) {
      throw new YouTubePublishError(
        "ambiguous",
        "YouTube accepted the upload but returned no video id; reconcile before retrying.",
        response.status,
      );
    }
    return postId;
  }

  return {
    async upload(input) {
      const normalized = normalize(input);
      const bytes = await readVideo(normalized.video);
      const session = await openSession(normalized, bytes);
      const postId = await sendVideo(session, bytes);
      return { postId, url: `${YOUTUBE_WATCH_URL}${encodeURIComponent(postId)}` };
    },
  };
}
