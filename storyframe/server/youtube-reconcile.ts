/**
 * P20: reconcile an ambiguous YouTube upload by looking for it in the
 * authorized channel's recent uploads.
 *
 * A resumable upload has no idempotency key and its session URL is not stored,
 * so the only safe lookup is the channel itself. A publication created with a
 * correlation token matches the token in the uploaded description, so an
 * edited title, a delayed listing, or another draft's upload cannot hide or
 * multiply the result. Older publications without a token fall back to an
 * exact title and description no earlier than the attempt; a future listing
 * time still matches because a scheduled video can report its publishAt.
 * Zero matches leaves the publication ambiguous (never retryable); more than
 * one means a human must choose. The adapter never retries an upload.
 */

import { hasCorrelationToken } from "./publication-token";

export const YOUTUBE_CHANNELS_URL =
  "https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true";
export const YOUTUBE_PLAYLIST_ITEMS_URL = "https://www.googleapis.com/youtube/v3/playlistItems";

export type YouTubeReconcileFailure = "invalid_request" | "auth" | "quota" | "provider";

export class YouTubeReconcileError extends Error {
  readonly code: YouTubeReconcileFailure;
  readonly status: number | null;

  constructor(code: YouTubeReconcileFailure, message: string, status: number | null = null) {
    super(message);
    this.name = "YouTubeReconcileError";
    this.code = code;
    this.status = status;
  }
}

export interface YouTubeReconcileInput {
  accessToken: string;
  title: string;
  description: string;
  /** When the upload attempt began; a match older than this is not ours. */
  attemptedAt: string;
  /**
   * Marker written into the uploaded description. Present for publications
   * drafted after correlation tokens landed; older rows match heuristically.
   */
  correlationToken?: string | null;
}

export type YouTubeReconcileOutcome =
  | { status: "published"; postId: string; url: string }
  | { status: "not-found" }
  | { status: "multiple" };

export interface YouTubeUpload {
  postId: string;
  title: string;
  description: string;
  publishedAt: string;
  url: string;
}

export interface YouTubeReconciler {
  reconcile(input: YouTubeReconcileInput): Promise<YouTubeReconcileOutcome>;
  /** The channel's recent uploads, used to offer candidates and attach a choice. */
  recentUploads(input: { accessToken: string }): Promise<YouTubeUpload[]>;
}

export interface YouTubeReconcilerOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_UPLOADS = 50;
/** YouTube may list an upload slightly before the local attempt clock. */
const CLOCK_TOLERANCE_MS = 5 * 60_000;
const WATCH_URL = "https://www.youtube.com/watch?v=";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Accepts a raw 11-character id or a common YouTube watch/short URL. */
export function youTubeVideoId(value: string): string | null {
  const trimmed = value.trim();
  if (VIDEO_ID.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/")[1] ?? "";
    return VIDEO_ID.test(id) ? id : null;
  }
  if (host === "youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") {
      const id = url.searchParams.get("v") ?? "";
      return VIDEO_ID.test(id) ? id : null;
    }
    const match = /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(url.pathname);
    return match ? match[1]! : null;
  }
  return null;
}

/** The same match rule reconcile uses, exposed so candidates cannot drift. */
export function matchesReconcileInput(
  input: YouTubeReconcileInput,
  upload: YouTubeUpload,
): boolean {
  const correlationToken = input.correlationToken?.trim() ?? "";
  if (correlationToken) return hasCorrelationToken(upload.description, correlationToken);
  const attemptedAt = Date.parse(input.attemptedAt);
  const publishedAt = Date.parse(upload.publishedAt);
  return (
    upload.title.trim() === input.title.trim() &&
    upload.description.trim() === input.description.trim() &&
    Number.isFinite(publishedAt) &&
    Number.isFinite(attemptedAt) &&
    publishedAt >= attemptedAt - CLOCK_TOLERANCE_MS
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new YouTubeReconcileError("invalid_request", message);
}

function failureFor(status: number): YouTubeReconcileFailure {
  if (status === 401) return "auth";
  if (status === 403) return "quota";
  return "provider";
}

function failureMessage(status: number): string {
  if (status === 401) return "YouTube rejected the channel token. Reconnect the channel.";
  if (status === 403) return "YouTube refused the lookup; the API quota or channel permission is exhausted.";
  return `YouTube refused the lookup (HTTP ${status}).`;
}

export function createYouTubeReconciler(options: YouTubeReconcilerOptions = {}): YouTubeReconciler {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function getJson(url: string, accessToken: string, action: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new YouTubeReconcileError("provider", `YouTube was unreachable during ${action}.`);
    }
    if (!response.ok) {
      throw new YouTubeReconcileError(
        failureFor(response.status),
        failureMessage(response.status),
        response.status,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new YouTubeReconcileError("provider", `YouTube returned an unreadable ${action} response.`);
    }
  }

  async function fetchRecentUploads(accessToken: string): Promise<YouTubeUpload[]> {
    const channels = await getJson(YOUTUBE_CHANNELS_URL, accessToken, "the channel lookup");
    const channelItems = isRecord(channels) && Array.isArray(channels.items) ? channels.items : [];
    let uploadsPlaylist: string | null = null;
    for (const raw of channelItems) {
      if (!isRecord(raw) || !isRecord(raw.contentDetails)) continue;
      const related = raw.contentDetails.relatedPlaylists;
      if (isRecord(related) && typeof related.uploads === "string" && related.uploads.trim()) {
        uploadsPlaylist = related.uploads.trim();
        break;
      }
    }
    if (!uploadsPlaylist) {
      throw new YouTubeReconcileError("provider", "The authorized channel has no uploads playlist.");
    }

    const url = new URL(YOUTUBE_PLAYLIST_ITEMS_URL);
    url.searchParams.set("part", "snippet,contentDetails");
    url.searchParams.set("playlistId", uploadsPlaylist);
    url.searchParams.set("maxResults", String(MAX_UPLOADS));
    const listing = await getJson(url.toString(), accessToken, "the uploads lookup");
    const items = isRecord(listing) && Array.isArray(listing.items) ? listing.items : [];
    const uploads: YouTubeUpload[] = [];
    for (const raw of items) {
      if (!isRecord(raw)) continue;
      const snippet = isRecord(raw.snippet) ? raw.snippet : null;
      const content = isRecord(raw.contentDetails) ? raw.contentDetails : null;
      const resource = snippet && isRecord(snippet.resourceId) ? snippet.resourceId : null;
      const postId =
        (content && typeof content.videoId === "string" ? content.videoId : null) ??
        (resource && typeof resource.videoId === "string" ? resource.videoId : null);
      if (
        !postId ||
        !snippet ||
        typeof snippet.title !== "string" ||
        typeof snippet.description !== "string" ||
        typeof snippet.publishedAt !== "string"
      ) {
        continue;
      }
      uploads.push({
        postId,
        title: snippet.title,
        description: snippet.description,
        publishedAt: snippet.publishedAt,
        url: `${WATCH_URL}${postId}`,
      });
    }
    return uploads;
  }

  return {
    async recentUploads(input) {
      const accessToken = input.accessToken.trim();
      if (!accessToken) invalid("A channel access token is required.");
      return fetchRecentUploads(accessToken);
    },

    async reconcile(input) {
      const accessToken = input.accessToken.trim();
      if (!accessToken) invalid("A channel access token is required.");
      const title = input.title.trim();
      if (!title) invalid("A title is required.");
      const attemptedAt = Date.parse(input.attemptedAt);
      if (!Number.isFinite(attemptedAt)) invalid("attemptedAt must be an ISO timestamp.");

      const uploads = await fetchRecentUploads(accessToken);
      const matches = uploads.filter((upload) => matchesReconcileInput(input, upload));

      if (matches.length === 1) {
        return {
          status: "published",
          postId: matches[0]!.postId,
          url: `${WATCH_URL}${matches[0]!.postId}`,
        };
      }
      if (matches.length === 0) return { status: "not-found" };
      return { status: "multiple" };
    },
  };
}
