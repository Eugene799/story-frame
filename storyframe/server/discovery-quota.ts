/**
 * Durable daily quota ledger for the YouTube discovery adapter.
 *
 * YouTube resets Data API quota at midnight Pacific Time, so a UTC day would
 * leave the adapter using the wrong window for 7-8 hours. Every reservation is
 * keyed by the Pacific-Time day and a bucket, and the durable reserve is a
 * single SQL statement so two server instances cannot both take the last unit.
 * A second service-only ledger enforces each account's daily batch/refresh
 * counts, the ten-minute batch gap, and the single in-flight search lease.
 */

const PACIFIC_TIME_ZONE = "America/Los_Angeles";
const YOUTUBE_QUOTA_RPC = "reserve_youtube_quota";
const YOUTUBE_QUOTA_TABLE = "youtube_quota_ledger";
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type DiscoveryQuotaBucket = "search" | "units";

export interface DiscoveryQuotaLimits {
  /** `search.list` calls; Google gives this a separate 100/day bucket. */
  search: number;
  /** Quota units shared by data-pool methods; search and upload use separate buckets. */
  units: number;
}

/** The full Google Cloud project buckets, kept separate from the user cap. */
export const GOOGLE_DISCOVERY_QUOTA_LIMITS: DiscoveryQuotaLimits = {
  search: 100,
  units: 10_000,
};

/**
 * Reserved for QA, retries, and the D6 audit; never available to user traffic.
 * The 20 searches use Google's separate 100/day search bucket, so they do not
 * spend these 500 data-pool units.
 */
export const DISCOVERY_QUOTA_RESERVE: DiscoveryQuotaLimits = {
  search: 20,
  units: 500,
};

export const DEFAULT_DISCOVERY_QUOTA_LIMITS: DiscoveryQuotaLimits = {
  // Hold back 20 search-bucket calls and 500 data-pool units from user traffic
  // for QA, retries, and the D6 audit. Search has its own 100/day bucket, so
  // the two reserves are independent; the project buckets remain 100 / 10,000.
  search: GOOGLE_DISCOVERY_QUOTA_LIMITS.search - DISCOVERY_QUOTA_RESERVE.search,
  units: GOOGLE_DISCOVERY_QUOTA_LIMITS.units - DISCOVERY_QUOTA_RESERVE.units,
};

/** Per-account fairness limits from the D1-D5 budget. */
export const DEFAULT_DISCOVERY_ACCOUNT_LIMITS = {
  batchesPerDay: 4,
  refreshesPerDay: 1,
  minBatchGapMs: 10 * 60 * 1000,
  searchLeaseMs: 2 * 60 * 1000,
} as const;

export interface DiscoveryQuotaReservation {
  /** Pacific-Time calendar day, `YYYY-MM-DD`. */
  day: string;
  bucket: DiscoveryQuotaBucket;
  units: number;
  limit: number;
}

export type DiscoveryQuotaReservationResult =
  | { ok: true; used: number }
  | { ok: false };

export interface DiscoveryQuotaLedger {
  /** Atomically adds `units` if the day's bucket stays within `limit`. */
  reserve(input: DiscoveryQuotaReservation): Promise<DiscoveryQuotaReservationResult>;
  /** Current usage for one Pacific-Time day and bucket; no row means zero. */
  used(input: { day: string; bucket: DiscoveryQuotaBucket }): Promise<number>;
}

export type DiscoveryQuotaErrorCode =
  | "DISCOVERY_QUOTA_EXCEEDED"
  | "DISCOVERY_ACCOUNT_LIMIT"
  | "DISCOVERY_LEDGER_UNAVAILABLE";

export class DiscoveryQuotaError extends Error {
  constructor(
    readonly code: DiscoveryQuotaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DiscoveryQuotaError";
  }
}

/**
 * The Pacific-Time calendar day for an instant. `formatToParts` is used instead
 * of a locale string so the output cannot change with the host locale.
 */
export function pacificDay(now: number): string {
  if (!Number.isFinite(now)) {
    throw new RangeError("A finite timestamp is required to resolve the Pacific day.");
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(now));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export type DiscoveryAccountRefusalReason = "batch-limit" | "refresh-limit";

export type DiscoveryAccountReservation =
  | { ok: true }
  | { ok: false; reason: DiscoveryAccountRefusalReason };

export interface DiscoveryAccountUsage {
  batches: number;
  refreshes: number;
  lastBatchAt: number | null;
  searchInFlight: boolean;
}

export interface DiscoveryAccountLedger {
  /** Atomically counts a new batch, enforces the gap, and claims the search lock. */
  reserveBatch(input: {
    ownerId: string;
    day: string;
    limit: number;
    minGapMs: number;
    holder: string;
    searchLeaseMs: number;
    now: number;
  }): Promise<DiscoveryAccountReservation>;
  /** Atomically counts one refresh for the account and Pacific day. */
  reserveRefresh(input: {
    ownerId: string;
    day: string;
    limit: number;
    now: number;
  }): Promise<DiscoveryAccountReservation>;
  /** Releases only the caller's search lock. */
  releaseSearch(input: { ownerId: string; day: string; holder: string }): Promise<void>;
  /**
   * Refunds a batch count after a failed provider call without touching the
   * search lease, which `releaseSearch` clears. The spacing timestamp is
   * preserved so the ten-minute gap still protects the search bucket. Call
   * this before `releaseSearch`: the holder guard needs the live lease.
   */
  releaseBatch(input: { ownerId: string; day: string; holder: string }): Promise<void>;
  /** Refunds a refresh count after its provider call failed. */
  releaseRefresh(input: { ownerId: string; day: string }): Promise<void>;
  /** Read-only usage for account quota display; never creates a row. */
  usage(input: { ownerId: string; day: string }): Promise<DiscoveryAccountUsage>;
}

export interface SupabaseDiscoveryQuotaOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export function createSupabaseDiscoveryQuotaLedger(
  options: SupabaseDiscoveryQuotaOptions,
): DiscoveryQuotaLedger {
  const base = options.url.replace(/\/+$/, "");
  const rpcEndpoint = `${base}/rest/v1/rpc/${YOUTUBE_QUOTA_RPC}`;
  const tableEndpoint = `${base}/rest/v1/${YOUTUBE_QUOTA_TABLE}`;
  const authHeaders = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  };
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request(url: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: { ...authHeaders, Accept: "application/json", ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      throw new DiscoveryQuotaError(
        "DISCOVERY_LEDGER_UNAVAILABLE",
        "The discovery quota ledger is unreachable.",
      );
    }
    if (!response.ok) {
      throw new DiscoveryQuotaError(
        "DISCOVERY_LEDGER_UNAVAILABLE",
        `The discovery quota ledger is unavailable (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  return {
    async reserve(input) {
      if (!DAY_PATTERN.test(input.day)) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "The discovery quota day must be YYYY-MM-DD.",
        );
      }
      if (!Number.isInteger(input.units) || input.units < 1) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "A quota reservation needs a positive whole number of units.",
        );
      }
      if (!Number.isInteger(input.limit) || input.limit < 1) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "A quota reservation needs a positive whole limit.",
        );
      }
      // Asking for more than the whole day's bucket can never succeed; skip the
      // round trip and report it as a refusal rather than a provider error.
      if (input.units > input.limit) return { ok: false };

      const payload = await request(rpcEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          p_day: input.day,
          p_bucket: input.bucket,
          p_units: input.units,
          p_limit: input.limit,
        }),
      });
      // The SQL function returns the new total, or null when it refused.
      if (payload === null) return { ok: false };
      if (typeof payload !== "number" || !Number.isSafeInteger(payload) || payload < 0) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "The discovery quota ledger returned an unreadable reservation.",
        );
      }
      return { ok: true, used: payload };
    },

    async used(input) {
      if (!DAY_PATTERN.test(input.day)) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "The discovery quota day must be YYYY-MM-DD.",
        );
      }
      const query = new URLSearchParams({
        select: "used",
        day: `eq.${input.day}`,
        bucket: `eq.${input.bucket}`,
        limit: "1",
      });
      const payload = await request(`${tableEndpoint}?${query}`, { method: "GET" });
      if (!Array.isArray(payload)) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "The discovery quota ledger returned unreadable usage.",
        );
      }
      const row = payload[0];
      if (row === undefined) return 0;
      const used =
        typeof row === "object" && row !== null
          ? (row as Record<string, unknown>).used
          : undefined;
      if (typeof used !== "number" || !Number.isSafeInteger(used) || used < 0) {
        throw new DiscoveryQuotaError(
          "DISCOVERY_LEDGER_UNAVAILABLE",
          "The discovery quota ledger returned malformed usage.",
        );
      }
      return used;
    },
  };
}

const ACCOUNT_BATCH_RPC = "reserve_youtube_discovery_batch";
const ACCOUNT_REFRESH_RPC = "reserve_youtube_discovery_refresh";
const ACCOUNT_RELEASE_RPC = "release_youtube_discovery_search";
const ACCOUNT_BATCH_RELEASE_RPC = "release_youtube_discovery_batch";
const ACCOUNT_REFRESH_RELEASE_RPC = "release_youtube_discovery_refresh";
const ACCOUNT_TABLE = "youtube_discovery_account_ledger";

function accountInputError(message: string): DiscoveryQuotaError {
  return new DiscoveryQuotaError("DISCOVERY_LEDGER_UNAVAILABLE", message);
}

function validAccountInput(input: {
  ownerId: string;
  day: string;
  limit: number;
  now: number;
}): void {
  if (input.ownerId.trim().length === 0) throw accountInputError("A discovery account id is required.");
  if (!DAY_PATTERN.test(input.day)) throw accountInputError("The discovery quota day must be YYYY-MM-DD.");
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw accountInputError("A discovery account limit must be a positive whole number.");
  }
  if (!Number.isFinite(input.now)) throw accountInputError("A finite discovery timestamp is required.");
}

export function createSupabaseDiscoveryAccountLedger(
  options: SupabaseDiscoveryQuotaOptions,
): DiscoveryAccountLedger {
  const base = options.url.replace(/\/+$/, "");
  const headers = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request(target: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(target, {
        ...init,
        headers: { ...headers, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      throw accountInputError("The discovery account ledger is unreachable.");
    }
    if (!response.ok) {
      throw accountInputError(`The discovery account ledger is unavailable (HTTP ${response.status}).`);
    }
    return response.json().catch(() => null);
  }

  async function reserve(
    rpc: string,
    body: Record<string, unknown>,
    refusalReason: DiscoveryAccountRefusalReason,
  ): Promise<DiscoveryAccountReservation> {
    const payload = await request(`${base}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (payload === false || payload === null) return { ok: false, reason: refusalReason };
    if (payload !== true) throw accountInputError("The discovery account ledger returned an unreadable reservation.");
    return { ok: true };
  }

  async function releaseHolderRpc(
    rpc: string,
    input: { ownerId: string; day: string; holder: string },
  ): Promise<void> {
    if (input.ownerId.trim().length === 0 || !DAY_PATTERN.test(input.day) || input.holder.trim().length === 0) {
      throw accountInputError("A discovery release needs an owner, day, and holder.");
    }
    await request(`${base}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      body: JSON.stringify({
        p_owner_id: input.ownerId,
        p_day: input.day,
        p_holder: input.holder,
      }),
    });
  }

  return {
    async reserveBatch(input) {
      validAccountInput(input);
      if (!Number.isInteger(input.minGapMs) || input.minGapMs < 0) {
        throw accountInputError("The discovery batch gap must be a non-negative whole number.");
      }
      if (!Number.isInteger(input.searchLeaseMs) || input.searchLeaseMs < 1) {
        throw accountInputError("The discovery search lease must be a positive whole number.");
      }
      if (input.holder.trim().length === 0) throw accountInputError("A discovery search holder is required.");
      return reserve(
        ACCOUNT_BATCH_RPC,
        {
          p_owner_id: input.ownerId,
          p_day: input.day,
          p_limit: input.limit,
          p_min_gap_seconds: Math.ceil(input.minGapMs / 1000),
          p_holder: input.holder,
          p_search_ttl_seconds: Math.ceil(input.searchLeaseMs / 1000),
          p_now: new Date(input.now).toISOString(),
        },
        "batch-limit",
      );
    },

    async reserveRefresh(input) {
      validAccountInput(input);
      return reserve(
        ACCOUNT_REFRESH_RPC,
        {
          p_owner_id: input.ownerId,
          p_day: input.day,
          p_limit: input.limit,
          p_now: new Date(input.now).toISOString(),
        },
        "refresh-limit",
      );
    },

    async releaseSearch(input) {
      await releaseHolderRpc(ACCOUNT_RELEASE_RPC, input);
    },

    async releaseBatch(input) {
      await releaseHolderRpc(ACCOUNT_BATCH_RELEASE_RPC, input);
    },

    async releaseRefresh(input) {
      if (input.ownerId.trim().length === 0 || !DAY_PATTERN.test(input.day)) {
        throw accountInputError("A discovery refresh release needs an owner and Pacific day.");
      }
      await request(
        `${base}/rest/v1/rpc/${ACCOUNT_REFRESH_RELEASE_RPC}`,
        {
          method: "POST",
          body: JSON.stringify({
            p_owner_id: input.ownerId,
            p_day: input.day,
          }),
        },
      );
    },

    async usage(input) {
      if (input.ownerId.trim().length === 0 || !DAY_PATTERN.test(input.day)) {
        throw accountInputError("A discovery account usage read needs an owner and Pacific day.");
      }
      const query = new URLSearchParams({
        select: "batches,refreshes,last_batch_at,search_holder,search_expires_at",
        owner_id: `eq.${input.ownerId}`,
        day: `eq.${input.day}`,
        limit: "1",
      });
      const payload = await request(`${base}/rest/v1/${ACCOUNT_TABLE}?${query}`, { method: "GET" });
      if (!Array.isArray(payload)) {
        throw accountInputError("The discovery account ledger returned unreadable usage.");
      }
      const raw = payload[0];
      if (raw === undefined) {
        return { batches: 0, refreshes: 0, lastBatchAt: null, searchInFlight: false };
      }
      if (typeof raw !== "object" || raw === null) {
        throw accountInputError("The discovery account ledger returned malformed usage.");
      }
      const row = raw as Record<string, unknown>;
      const batches = row.batches;
      const refreshes = row.refreshes;
      const lastBatchAt = row.last_batch_at;
      const searchHolder = row.search_holder;
      const searchExpiresAt = row.search_expires_at;
      const lastBatch = lastBatchAt === null ? null : typeof lastBatchAt === "string" ? Date.parse(lastBatchAt) : NaN;
      const searchExpires = searchExpiresAt === null ? null : typeof searchExpiresAt === "string" ? Date.parse(searchExpiresAt) : NaN;
      if (
        typeof batches !== "number" || !Number.isSafeInteger(batches) || batches < 0 ||
        typeof refreshes !== "number" || !Number.isSafeInteger(refreshes) || refreshes < 0 ||
        (lastBatch !== null && !Number.isFinite(lastBatch)) ||
        !(searchHolder === null || typeof searchHolder === "string") ||
        (searchExpires !== null && !Number.isFinite(searchExpires))
      ) {
        throw accountInputError("The discovery account ledger returned malformed usage.");
      }
      return {
        batches,
        refreshes,
        lastBatchAt: lastBatch,
        searchInFlight:
          searchHolder !== null &&
          searchExpires !== null &&
          searchExpires > Date.now(),
      };
    },
  };
}
