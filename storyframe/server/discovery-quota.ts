/**
 * Durable daily quota ledger for the YouTube discovery adapter.
 *
 * YouTube resets Data API quota at midnight Pacific Time, so a UTC day would
 * leave the adapter using the wrong window for 7-8 hours. Every reservation is
 * keyed by the Pacific-Time day and a bucket, and the durable reserve is a
 * single SQL statement so two server instances cannot both take the last unit.
 */

const PACIFIC_TIME_ZONE = "America/Los_Angeles";
const YOUTUBE_QUOTA_RPC = "reserve_youtube_quota";
const YOUTUBE_QUOTA_TABLE = "youtube_quota_ledger";
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type DiscoveryQuotaBucket = "search" | "units";

export interface DiscoveryQuotaLimits {
  /** `search.list` calls; Google gives this a separate 100/day bucket. */
  search: number;
  /** Quota units shared by every Data API method. */
  units: number;
}

export const DEFAULT_DISCOVERY_QUOTA_LIMITS: DiscoveryQuotaLimits = {
  search: 100,
  units: 10_000,
};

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
