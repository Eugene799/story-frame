/**
 * D1-D5 live evidence adapter.
 *
 * This is the only place a YouTube read can become discovery evidence. It
 * reserves the Pacific-Time day's quota before any provider call and maps the
 * response to the existing `DiscoveryEvidence` shape with `demo: false` and a
 * 30-day expiry. It is deliberately not wired into the Studio routes yet: the
 * routes still use the deterministic fake provider and keep every demo label
 * until a real `AIza` Data API key exists and the ledger migration is applied.
 */

import type {
  DiscoveryEvidence,
  DiscoveryPreferences,
  DiscoveryQuotaBucketView,
  DiscoveryQuotaView,
} from "../shared/studio-contract";
import {
  DEFAULT_DISCOVERY_QUOTA_LIMITS,
  DiscoveryQuotaError,
  pacificDay,
  type DiscoveryQuotaBucket,
  type DiscoveryQuotaLedger,
} from "./discovery-quota";
import type { YouTubeDataClient, YouTubeVideo } from "./youtube-data";

/** D6 allows no more than 30 days of stored evidence. */
export const DISCOVERY_EVIDENCE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** `search.list` costs 100 quota units. */
const DISCOVERY_SEARCH_UNITS = 100;
/** One `videos.list` call costs 1 unit regardless of how many ids it carries. */
const DISCOVERY_VIDEOS_UNITS = 1;
/** One idea batch holds six cards, so one search page is enough. */
const DISCOVERY_MAX_EVIDENCE = 6;

/** What one evidence batch reserves: one search and one videos.list call. */
const DISCOVERY_BATCH_COST = {
  search: 1,
  units: DISCOVERY_SEARCH_UNITS + DISCOVERY_VIDEOS_UNITS,
} as const;

export interface DiscoveryEvidenceProvider {
  evidence(preferences: DiscoveryPreferences, now: number): Promise<DiscoveryEvidence[]>;
  /** Read-only usage for the current Pacific day; never creates a ledger row. */
  quota(now: number): Promise<DiscoveryQuotaView>;
}

export interface YouTubeDiscoveryEvidenceOptions {
  client: YouTubeDataClient;
  ledger: DiscoveryQuotaLedger;
}

function queryFor(preferences: DiscoveryPreferences): string | null {
  const niche = preferences.niche.trim();
  if (!niche) return null;
  const extras = preferences.subniches
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .slice(0, 2);
  return [niche, ...extras].join(" ").slice(0, 200);
}

function toEvidence(
  video: YouTubeVideo,
  preferences: DiscoveryPreferences,
  now: number,
): DiscoveryEvidence {
  const retrievedAt = new Date(now).toISOString();
  const observedMetrics = Object.keys(video.metrics).length > 0;
  return {
    id: `youtube-${video.id}`,
    provider: "youtube-data",
    sourceUrl: video.url,
    sourceId: video.id,
    title: video.title,
    publishedAt: video.publishedAt,
    retrievedAt,
    region: preferences.region,
    language: preferences.language,
    metrics: { ...video.metrics },
    metricObservedAt: observedMetrics ? retrievedAt : null,
    expiresAt: new Date(now + DISCOVERY_EVIDENCE_TTL_MS).toISOString(),
    demo: false,
  };
}

async function reserve(
  ledger: DiscoveryQuotaLedger,
  day: string,
  bucket: DiscoveryQuotaBucket,
  units: number,
  limit: number,
): Promise<void> {
  const result = await ledger.reserve({ day, bucket, units, limit });
  if (result.ok) return;
  throw new DiscoveryQuotaError(
    "DISCOVERY_QUOTA_EXCEEDED",
    bucket === "search"
      ? "The daily YouTube search quota is exhausted; no provider call was made."
      : "The daily YouTube data-unit quota is exhausted; no provider call was made.",
  );
}

function bucketView(
  bucket: DiscoveryQuotaBucket,
  used: number,
  limit: number,
): DiscoveryQuotaBucketView {
  const remaining = Math.max(0, limit - used);
  return { bucket, used, limit, remaining, exhausted: remaining === 0 };
}

export function createYouTubeDiscoveryEvidence(
  options: YouTubeDiscoveryEvidenceOptions,
): DiscoveryEvidenceProvider {
  return {
    async evidence(preferences, now) {
      const query = queryFor(preferences);
      if (!query) return [];

      const day = pacificDay(now);
      const limits = DEFAULT_DISCOVERY_QUOTA_LIMITS;
      // Search first: if the much smaller search bucket refuses, only one call
      // could have been wasted; reserving data units first would waste 100.
      await reserve(options.ledger, day, "search", 1, limits.search);
      await reserve(
        options.ledger,
        day,
        "units",
        DISCOVERY_SEARCH_UNITS + DISCOVERY_VIDEOS_UNITS,
        limits.units,
      );

      const ids = await options.client.search({
        query,
        regionCode: preferences.region,
        language: preferences.language,
        maxResults: DISCOVERY_MAX_EVIDENCE,
      });
      if (ids.length === 0) return [];

      const videos = await options.client.videos({
        ids,
        regionCode: preferences.region,
        language: preferences.language,
      });
      const byId = new Map(videos.map((video) => [video.id, video]));
      // Keep the search relevance order instead of the videos.list order.
      return ids
        .flatMap((id) => {
          const video = byId.get(id);
          return video ? [toEvidence(video, preferences, now)] : [];
        })
        .slice(0, DISCOVERY_MAX_EVIDENCE);
    },

    async quota(now) {
      const day = pacificDay(now);
      const limits = DEFAULT_DISCOVERY_QUOTA_LIMITS;
      const [searchUsed, unitsUsed] = await Promise.all([
        options.ledger.used({ day, bucket: "search" }),
        options.ledger.used({ day, bucket: "units" }),
      ]);
      const search = bucketView("search", searchUsed, limits.search);
      const units = bucketView("units", unitsUsed, limits.units);
      const canRefresh =
        search.remaining >= DISCOVERY_BATCH_COST.search &&
        units.remaining >= DISCOVERY_BATCH_COST.units;
      return {
        status: "ok",
        day,
        buckets: [search, units],
        batchCost: { ...DISCOVERY_BATCH_COST },
        canRefresh,
        reason: canRefresh
          ? null
          : search.remaining < DISCOVERY_BATCH_COST.search
            ? "search-exhausted"
            : "insufficient-units",
      };
    },
  };
}
