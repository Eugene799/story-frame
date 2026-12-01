import type {
  DiscoveryQuotaBucket,
  DiscoveryQuotaLedger,
} from "../server/discovery-quota";

export interface MemoryDiscoveryQuotaLedger {
  ledger: DiscoveryQuotaLedger;
  /** Seed and inspect usage with `Record<"YYYY-MM-DD:bucket", used>`. */
  used(day: string, bucket: DiscoveryQuotaBucket): number;
  reservations: {
    day: string;
    bucket: DiscoveryQuotaBucket;
    units: number;
    limit: number;
  }[];
}

/**
 * In-memory stand-in for the durable ledger. It mirrors the SQL contract: a
 * reservation either fits in the remaining day/bucket or changes nothing.
 */
export function createMemoryDiscoveryQuotaLedger(
  initial: Record<string, number> = {},
): MemoryDiscoveryQuotaLedger {
  const usage = new Map<string, number>(Object.entries(initial));
  const reservations: MemoryDiscoveryQuotaLedger["reservations"] = [];
  const key = (day: string, bucket: DiscoveryQuotaBucket): string => `${day}:${bucket}`;

  return {
    reservations,
    used(day, bucket) {
      return usage.get(key(day, bucket)) ?? 0;
    },
    ledger: {
      async reserve(input) {
        reservations.push({ ...input });
        const used = usage.get(key(input.day, input.bucket)) ?? 0;
        if (used + input.units > input.limit) return { ok: false };
        const next = used + input.units;
        usage.set(key(input.day, input.bucket), next);
        return { ok: true, used: next };
      },
      async used(input) {
        return usage.get(key(input.day, input.bucket)) ?? 0;
      },
    },
  };
}
