/**
 * D1-D5 live evidence adapter.
 *
 * This is the only place a YouTube read can become discovery evidence. A new
 * batch reserves the global Pacific-Time buckets and an account's daily batch
 * slot before calling `search.list` + `videos.list`. A refresh re-reads the
 * batch's saved video ids with one `videos.list` call, so it never spends the
 * scarce 100/day search bucket.
 *
 * The returned evidence has `demo: false` and a 30-day expiry. The rest of the
 * studio provider bundle remains fake until each live path is separately
 * enabled and verified.
 */

import { randomUUID } from "node:crypto";
import type {
  DiscoveryAccountView,
  DiscoveryEvidence,
  DiscoveryPreferences,
  DiscoveryQuotaBucketView,
  DiscoveryQuotaView,
} from "../shared/studio-contract";
import {
  DEFAULT_DISCOVERY_ACCOUNT_LIMITS,
  DEFAULT_DISCOVERY_QUOTA_LIMITS,
  DiscoveryQuotaError,
  pacificDay,
  type DiscoveryAccountLedger,
  type DiscoveryAccountRefusalReason,
  type DiscoveryQuotaBucket,
  type DiscoveryQuotaLedger,
} from "./discovery-quota";
import type { YouTubeDataClient, YouTubeVideo } from "./youtube-data";

/** D6 allows no more than 30 days of stored evidence. */
export const DISCOVERY_EVIDENCE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * `search.list` has its own 100-call/day bucket and costs one point there; it
 * does not draw from the 10,000-unit data pool. A new batch's data-pool cost is
 * therefore only its `videos.list` call.
 */
const DISCOVERY_VIDEOS_UNITS = 1;
/** One idea batch holds six cards, so one search page is enough. */
const DISCOVERY_MAX_EVIDENCE = 6;

/** What one new evidence batch reserves: one search and one videos.list call. */
const DISCOVERY_BATCH_COST = {
  search: 1,
  units: DISCOVERY_VIDEOS_UNITS,
} as const;
/** A saved-id refresh reuses the batch's ids, so it spends no search call. */
const DISCOVERY_REFRESH_COST = {
  search: 0,
  units: DISCOVERY_VIDEOS_UNITS,
} as const;

export interface DiscoveryEvidenceProvider {
  /** New batch: one search call plus one videos.list call. */
  evidence(
    ownerId: string,
    preferences: DiscoveryPreferences,
    now: number,
  ): Promise<DiscoveryEvidence[]>;
  /** Refresh: one videos.list call for the batch's already-saved video ids. */
  refreshEvidence(
    ownerId: string,
    ids: string[],
    preferences: DiscoveryPreferences,
    now: number,
  ): Promise<DiscoveryEvidence[]>;
  /** Read-only global usage for the current Pacific day; no ledger row is created. */
  quota(now: number): Promise<DiscoveryQuotaView>;
  /** Read-only per-account caps for the current Pacific day. */
  accountUsage(ownerId: string, now: number): Promise<DiscoveryAccountView | null>;
}

export interface YouTubeDiscoveryEvidenceOptions {
  client: YouTubeDataClient;
  ledger: DiscoveryQuotaLedger;
  account: DiscoveryAccountLedger;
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

function sourceIdFromEvidenceId(id: string): string {
  return id.startsWith("youtube-") ? id.slice("youtube-".length) : id;
}

function videoById(ids: string[], videos: YouTubeVideo[]): YouTubeVideo[] {
  const byId = new Map(videos.map((video) => [video.id, video]));
  // Keep the saved/search order instead of the videos.list order.
  return ids.flatMap((id) => {
    const video = byId.get(id);
    return video ? [video] : [];
  });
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

function accountRefusal(
  reason: DiscoveryAccountRefusalReason,
): DiscoveryQuotaError {
  const limits = DEFAULT_DISCOVERY_ACCOUNT_LIMITS;
  const message =
    reason === "refresh-limit"
      ? `The daily limit of ${limits.refreshesPerDay} discovery refresh is exhausted; no provider call was made.`
      : `The account discovery batch limit was reached (daily cap of ${limits.batchesPerDay}, the ${Math.round(limits.minBatchGapMs / 60_000)}-minute spacing, or another search in flight); no provider call was made.`;
  return new DiscoveryQuotaError("DISCOVERY_ACCOUNT_LIMIT", message);
}

function accountView(
  usage: { batches: number; refreshes: number; lastBatchAt: number | null; searchInFlight: boolean },
  now: number,
): DiscoveryAccountView {
  const limits = DEFAULT_DISCOVERY_ACCOUNT_LIMITS;
  const nextBatchAt =
    usage.lastBatchAt === null ? null : usage.lastBatchAt + limits.minBatchGapMs;
  return {
    batchesUsed: usage.batches,
    batchesLimit: limits.batchesPerDay,
    refreshesUsed: usage.refreshes,
    refreshesLimit: limits.refreshesPerDay,
    nextBatchAt: nextBatchAt !== null && nextBatchAt > now ? new Date(nextBatchAt).toISOString() : null,
    searchInFlight: usage.searchInFlight,
  };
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
  const accountLimits = DEFAULT_DISCOVERY_ACCOUNT_LIMITS;

  return {
    async evidence(ownerId, preferences, now) {
      const query = queryFor(preferences);
      if (!query) return [];

      const day = pacificDay(now);
      const limits = DEFAULT_DISCOVERY_QUOTA_LIMITS;
      const holder = randomUUID();
      const account = await options.account.reserveBatch({
        ownerId,
        day,
        limit: accountLimits.batchesPerDay,
        minGapMs: accountLimits.minBatchGapMs,
        holder,
        searchLeaseMs: accountLimits.searchLeaseMs,
        now,
      });
      if (!account.ok) throw accountRefusal(account.reason);

      try {
        // Search first: search.list has its own 100/day bucket, so a refusal
        // there has no data-pool cost to unwind. The account batch slot is
        // already counted for this attempt.
        await reserve(options.ledger, day, "search", 1, limits.search);
        await reserve(options.ledger, day, "units", DISCOVERY_BATCH_COST.units, limits.units);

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
        return videoById(ids, videos)
          .slice(0, DISCOVERY_MAX_EVIDENCE)
          .map((video) => toEvidence(video, preferences, now));
      } catch (error) {
        // Any failure after the batch slot was reserved produced no evidence,
        // so it must not spend one of the account's four daily batch slots. The
        // quota reservations stay spent: Google may already have charged the
        // call, and an ambiguous timeout cannot be safely refunded.
        await options.account.releaseBatch({ ownerId, day, holder }).catch(() => undefined);
        throw error;
      } finally {
        // A failed provider call must not hold the account's search slot until
        // the lease expires. The refund above runs first because it needs the
        // holder; a failed release is bounded by the lease TTL.
        await options.account.releaseSearch({ ownerId, day, holder }).catch(() => undefined);
      }
    },

    async refreshEvidence(ownerId, ids, preferences, now) {
      const unique = [...new Set(ids.filter((id) => id.trim().length > 0))]
        .slice(0, DISCOVERY_MAX_EVIDENCE)
        .map(sourceIdFromEvidenceId);
      if (unique.length === 0) return [];

      const day = pacificDay(now);
      const limits = DEFAULT_DISCOVERY_QUOTA_LIMITS;
      const account = await options.account.reserveRefresh({
        ownerId,
        day,
        limit: accountLimits.refreshesPerDay,
        now,
      });
      if (!account.ok) throw accountRefusal(account.reason);

      try {
        // Refresh deliberately has no search reservation: it only re-reads the
        // saved ids, which is one data-pool unit.
        await reserve(options.ledger, day, "units", DISCOVERY_VIDEOS_UNITS, limits.units);
        const videos = await options.client.videos({
          ids: unique,
          regionCode: preferences.region,
          language: preferences.language,
        });
        return videoById(unique, videos).map((video) => toEvidence(video, preferences, now));
      } catch (error) {
        // Any failure after the refresh slot was reserved produced no evidence,
        // so it must not spend the account's single daily refresh; the data-unit
        // reservation stays spent (see evidence above).
        await options.account.releaseRefresh({ ownerId, day }).catch(() => undefined);
        throw error;
      }
    },

    async accountUsage(ownerId, now) {
      const usage = await options.account.usage({ ownerId, day: pacificDay(now) });
      return accountView(usage, now);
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
      const canRefreshSaved = units.remaining >= DISCOVERY_REFRESH_COST.units;
      return {
        status: "ok",
        day,
        buckets: [search, units],
        batchCost: { ...DISCOVERY_BATCH_COST },
        refreshCost: { ...DISCOVERY_REFRESH_COST },
        canRefresh,
        canRefreshSaved,
        reason: canRefresh
          ? null
          : search.remaining < DISCOVERY_BATCH_COST.search
            ? "search-exhausted"
            : "insufficient-units",
      };
    },
  };
}
