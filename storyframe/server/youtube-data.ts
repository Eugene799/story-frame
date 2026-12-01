/**
 * Read-only YouTube Data API v3 client for the D1-D5 evidence path.
 *
 * The client is injected so callers and tests never need a real key or network.
 * It only calls `search.list` and `videos.list`: no media, transcript, comment,
 * or OAuth endpoint is touched, and an OAuth client secret (`GOCSPX-`) is
 * refused as a key rather than sent to Google.
 */

const YOUTUBE_DATA_API_ORIGIN = "https://www.googleapis.com/youtube/v3";
/** Data API keys are 39 characters; OAuth client secrets start with GOCSPX-. */
const YOUTUBE_DATA_KEY_PATTERN = /^AIza[0-9A-Za-z_-]{35}$/;

export interface YouTubeVideo {
  id: string;
  title: string;
  publishedAt: string | null;
  url: string;
  /** Only the public statistics the response actually carried. */
  metrics: Record<string, number>;
}

export interface YouTubeSearchInput {
  query: string;
  regionCode: string;
  language: string;
  maxResults: number;
}

export interface YouTubeVideosInput {
  ids: string[];
  regionCode: string;
  language: string;
}

export interface YouTubeDataClient {
  /** Returns video ids in relevance order; `videos` supplies their metadata. */
  search(input: YouTubeSearchInput): Promise<string[]>;
  videos(input: YouTubeVideosInput): Promise<YouTubeVideo[]>;
}

export type YouTubeDataErrorCode =
  | "INVALID_KEY"
  | "QUOTA_EXCEEDED"
  | "FORBIDDEN"
  | "UNAVAILABLE";

export class YouTubeDataError extends Error {
  constructor(
    readonly code: YouTubeDataErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YouTubeDataError";
  }
}

export function isYouTubeDataApiKey(value: string): boolean {
  return YOUTUBE_DATA_KEY_PATTERN.test(value.trim());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

/** Extracts Google's error reason without reading or echoing the payload. */
function errorReason(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.error) || !Array.isArray(payload.error.errors)) {
    return null;
  }
  const first = payload.error.errors[0];
  return isRecord(first) && typeof first.reason === "string" ? first.reason : null;
}

function providerError(status: number, payload: unknown): YouTubeDataError {
  const reason = errorReason(payload);
  if (status === 403 && (reason === "quotaExceeded" || reason === "dailyLimitExceeded")) {
    return new YouTubeDataError(
      "QUOTA_EXCEEDED",
      "The YouTube Data API daily quota is exhausted; no retry was attempted.",
    );
  }
  if (status === 400 && (reason === "keyInvalid" || reason === "API_KEY_INVALID")) {
    return new YouTubeDataError("INVALID_KEY", "The YouTube Data API rejected the key.");
  }
  if (status === 403) {
    return new YouTubeDataError(
      "FORBIDDEN",
      "The YouTube Data API refused the read-only request (HTTP 403).",
    );
  }
  if (status === 400) {
    return new YouTubeDataError(
      "FORBIDDEN",
      "The YouTube Data API rejected the request (HTTP 400).",
    );
  }
  return new YouTubeDataError(
    "UNAVAILABLE",
    `The YouTube Data API is unavailable (HTTP ${status}).`,
  );
}

export interface YouTubeDataClientOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function createYouTubeDataClient(
  options: YouTubeDataClientOptions,
): YouTubeDataClient {
  const apiKey = options.apiKey.trim();
  if (!isYouTubeDataApiKey(apiKey)) {
    throw new YouTubeDataError(
      "INVALID_KEY",
      "YOUTUBE_DATA_API_KEY must be a 39-character YouTube Data API key (it starts with AIza), not an OAuth client secret.",
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function read(
    method: "search" | "videos",
    params: URLSearchParams,
  ): Promise<Record<string, unknown>> {
    // The key is a query parameter in Google's v3 contract; it never appears in
    // an error message, a returned value, or a log line.
    params.set("key", apiKey);
    let response: Response;
    try {
      response = await fetchImpl(`${YOUTUBE_DATA_API_ORIGIN}/${method}?${params}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new YouTubeDataError("UNAVAILABLE", "The YouTube Data API is unreachable.");
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw providerError(response.status, payload);
    if (!isRecord(payload)) {
      throw new YouTubeDataError(
        "UNAVAILABLE",
        "The YouTube Data API returned an unreadable response.",
      );
    }
    return payload;
  }

  return {
    async search(input) {
      const query = input.query.trim();
      if (!query) {
        throw new YouTubeDataError("UNAVAILABLE", "A non-empty search query is required.");
      }
      const maxResults = Math.min(50, Math.max(1, Math.trunc(input.maxResults)));
      const params = new URLSearchParams({
        part: "snippet",
        type: "video",
        q: query.slice(0, 200),
        maxResults: String(maxResults),
      });
      if (input.regionCode) params.set("regionCode", input.regionCode);
      if (input.language) params.set("relevanceLanguage", input.language);

      const payload = await read("search", params);
      const items = Array.isArray(payload.items) ? payload.items : [];
      const ids = new Set<string>();
      for (const item of items) {
        if (!isRecord(item) || !isRecord(item.id)) continue;
        const videoId = stringValue(item.id.videoId);
        if (videoId) ids.add(videoId);
      }
      return [...ids];
    },

    async videos(input) {
      const ids = [...new Set(input.ids.map((id) => id.trim()).filter(Boolean))].slice(0, 50);
      if (ids.length === 0) return [];
      const params = new URLSearchParams({
        part: "snippet,statistics",
        id: ids.join(","),
        // Google defaults to 5 results even when more ids are supplied.
        maxResults: String(ids.length),
      });
      if (input.regionCode) params.set("regionCode", input.regionCode);
      if (input.language) params.set("hl", input.language);

      const payload = await read("videos", params);
      const items = Array.isArray(payload.items) ? payload.items : [];
      return items.flatMap((item) => {
        if (!isRecord(item) || !isRecord(item.snippet)) return [];
        const id = stringValue(item.id);
        const title = stringValue(item.snippet.title);
        if (!id || !title) return [];

        const statistics = isRecord(item.statistics) ? item.statistics : {};
        const metrics: Record<string, number> = {};
        for (const [name, field] of [
          ["views", "viewCount"],
          ["likes", "likeCount"],
          ["comments", "commentCount"],
        ] as const) {
          const value = numericValue(statistics[field]);
          if (value !== null) metrics[name] = value;
        }

        return [
          {
            id,
            title,
            publishedAt: stringValue(item.snippet.publishedAt),
            url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
            metrics,
          },
        ];
      });
    },
  };
}
