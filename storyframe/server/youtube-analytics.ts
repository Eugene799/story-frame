/**
 * P20: real YouTube Analytics adapter.
 *
 * One report request for a single video over an inclusive calendar-day window.
 * The caller supplies a fresh channel access token with `yt-analytics.readonly`;
 * no OAuth flow or route wiring lives here. Every returned observation names the
 * exact YouTube Analytics metric and the requested window, and never claims a
 * cause or a guaranteed result.
 *
 * Daily boundaries follow the channel's reporting time zone, so the window is
 * expressed as dates rather than as a UTC instant. A response without the
 * requested metrics is an error, not a zero, because inventing a metric would
 * misrepresent the account.
 */

import type { AnalyticsObservation } from "../shared/studio-contract";

export const YOUTUBE_ANALYTICS_URL = "https://youtubeanalytics.googleapis.com/v2/reports";

export type YouTubeAnalyticsFailure = "invalid_request" | "auth" | "quota" | "provider";

export class YouTubeAnalyticsError extends Error {
  readonly code: YouTubeAnalyticsFailure;
  readonly status: number | null;

  constructor(code: YouTubeAnalyticsFailure, message: string, status: number | null = null) {
    super(message);
    this.name = "YouTubeAnalyticsError";
    this.code = code;
    this.status = status;
  }
}

export interface YouTubeAnalyticsQuery {
  /** A fresh OAuth access token with the yt-analytics.readonly scope. */
  accessToken: string;
  /** An 11-character YouTube video id. */
  videoId: string;
  /** Inclusive start day, YYYY-MM-DD, in the channel's reporting time zone. */
  startDate: string;
  /** Inclusive end day, YYYY-MM-DD, in the channel's reporting time zone. */
  endDate: string;
}

export interface YouTubeAnalyticsClient {
  query(input: YouTubeAnalyticsQuery): Promise<AnalyticsObservation[]>;
}

export interface YouTubeAnalyticsOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

const METRICS = ["views", "likes", "comments"] as const;
type Metric = (typeof METRICS)[number];

/**
 * The API's own metric names are preserved. The window note is part of every
 * definition because a headline number without its window invites comparison
 * across incompatible periods.
 */
const DEFINITIONS: Record<Metric, string> = {
  views:
    'YouTube Analytics "views" for this video in the requested window. A view follows YouTube\'s own eligibility rules, and daily boundaries use the channel\'s reporting time zone. This is not a guarantee of future performance.',
  likes:
    'YouTube Analytics "likes" added to this video in the requested window. Daily boundaries use the channel\'s reporting time zone.',
  comments:
    'YouTube Analytics "comments" added to this video in the requested window. Daily boundaries use the channel\'s reporting time zone.',
};

const DEFAULT_TIMEOUT_MS = 20_000;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function invalid(message: string): never {
  throw new YouTubeAnalyticsError("invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface NormalizedQuery {
  accessToken: string;
  videoId: string;
  startDate: string;
  endDate: string;
}

function normalize(input: YouTubeAnalyticsQuery): NormalizedQuery {
  const accessToken = input.accessToken.trim();
  if (accessToken.length === 0) invalid("A channel access token is required.");
  const videoId = input.videoId.trim();
  if (!VIDEO_ID.test(videoId)) invalid("A YouTube video id must be 11 characters.");
  if (!DAY.test(input.startDate) || !DAY.test(input.endDate)) {
    invalid("startDate and endDate must be YYYY-MM-DD dates.");
  }
  const start = Date.parse(`${input.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${input.endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) invalid("The reporting window is not a real date range.");
  if (start > end) invalid("startDate must not be after endDate.");
  return { accessToken, videoId, startDate: input.startDate, endDate: input.endDate };
}

function failureFor(status: number): YouTubeAnalyticsFailure {
  if (status === 400) return "invalid_request";
  if (status === 401) return "auth";
  if (status === 403) return "quota";
  return "provider";
}

function failureMessage(status: number): string {
  if (status === 401) return "YouTube rejected the channel token. Reconnect the channel.";
  if (status === 403) {
    return "YouTube refused analytics; the channel's analytics permission or API quota is unavailable.";
  }
  if (status === 400) return "YouTube Analytics rejected the report request.";
  return `YouTube Analytics refused the request (HTTP ${status}).`;
}

export function createYouTubeAnalytics(options: YouTubeAnalyticsOptions = {}): YouTubeAnalyticsClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async query(input) {
      const query = normalize(input);
      const url = new URL(YOUTUBE_ANALYTICS_URL);
      url.searchParams.set("ids", "channel==MINE");
      url.searchParams.set("startDate", query.startDate);
      url.searchParams.set("endDate", query.endDate);
      url.searchParams.set("metrics", METRICS.join(","));
      url.searchParams.set("filters", `video==${query.videoId}`);

      let response: Response;
      try {
        response = await fetchImpl(url, {
          headers: {
            Authorization: `Bearer ${query.accessToken}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new YouTubeAnalyticsError("provider", "YouTube Analytics could not be reached.");
      }
      if (!response.ok) {
        throw new YouTubeAnalyticsError(failureFor(response.status), failureMessage(response.status), response.status);
      }

      const payload: unknown = await response.json().catch(() => null);
      const headers =
        isRecord(payload) && Array.isArray(payload.columnHeaders)
          ? payload.columnHeaders
              .filter(isRecord)
              .map((header) => (typeof header.name === "string" ? header.name : ""))
          : [];
      const rows = isRecord(payload) && Array.isArray(payload.rows) ? payload.rows : [];
      const first = rows[0];
      if (!Array.isArray(first)) {
        throw new YouTubeAnalyticsError("provider", "YouTube Analytics returned no report row.");
      }

      const observedAt = new Date(now()).toISOString();
      const windowStart = `${query.startDate}T00:00:00.000Z`;
      const windowEnd = `${query.endDate}T23:59:59.999Z`;
      return METRICS.map((metric) => {
        const index = headers.indexOf(metric);
        if (index < 0) {
          throw new YouTubeAnalyticsError("provider", `YouTube Analytics did not return the ${metric} metric.`);
        }
        const value = first[index];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          throw new YouTubeAnalyticsError("provider", `YouTube Analytics returned an invalid ${metric} value.`);
        }
        return {
          metric,
          value,
          definition: DEFINITIONS[metric],
          windowStart,
          windowEnd,
          observedAt,
          demo: false,
        };
      });
    },
  };
}
