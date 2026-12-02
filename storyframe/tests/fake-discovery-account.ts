import type {
  DiscoveryAccountLedger,
  DiscoveryAccountUsage,
} from "../server/discovery-quota";

export interface MemoryDiscoveryAccountLedger {
  ledger: DiscoveryAccountLedger;
  used(ownerId: string, day: string): DiscoveryAccountUsage;
}

interface AccountDay {
  batches: number;
  refreshes: number;
  lastBatchAt: number | null;
  holder: string | null;
  expiresAt: number;
}

function emptyDay(): AccountDay {
  return {
    batches: 0,
    refreshes: 0,
    lastBatchAt: null,
    holder: null,
    expiresAt: 0,
  };
}

/**
 * Mirrors the durable account ledger: one account/day row, a batch counter and
 * spacing gate, a refresh counter, and a single expiring search holder.
 */
export function createMemoryDiscoveryAccountLedger(): MemoryDiscoveryAccountLedger {
  const days = new Map<string, AccountDay>();
  const key = (ownerId: string, day: string): string => `${ownerId}:${day}`;
  const dayFor = (ownerId: string, day: string): AccountDay => {
    const existing = days.get(key(ownerId, day));
    if (existing) return existing;
    const created = emptyDay();
    days.set(key(ownerId, day), created);
    return created;
  };

  return {
    used(ownerId, day) {
      const entry = dayFor(ownerId, day);
      return {
        batches: entry.batches,
        refreshes: entry.refreshes,
        lastBatchAt: entry.lastBatchAt,
        searchInFlight: entry.holder !== null && entry.expiresAt > Date.now(),
      };
    },
    ledger: {
      async reserveBatch(input) {
        const entry = dayFor(input.ownerId, input.day);
        if (entry.batches >= input.limit) return { ok: false, reason: "batch-limit" };
        if (entry.lastBatchAt !== null && input.now - entry.lastBatchAt < input.minGapMs) {
          return { ok: false, reason: "batch-limit" };
        }
        if (entry.holder !== null && entry.expiresAt > input.now) {
          return { ok: false, reason: "batch-limit" };
        }
        entry.batches += 1;
        entry.lastBatchAt = input.now;
        entry.holder = input.holder;
        entry.expiresAt = input.now + input.searchLeaseMs;
        return { ok: true };
      },
      async reserveRefresh(input) {
        const entry = dayFor(input.ownerId, input.day);
        if (entry.refreshes >= input.limit) return { ok: false, reason: "refresh-limit" };
        entry.refreshes += 1;
        return { ok: true };
      },
      async releaseSearch(input) {
        const entry = days.get(key(input.ownerId, input.day));
        if (!entry || entry.holder !== input.holder) return;
        entry.holder = null;
        entry.expiresAt = 0;
      },
      async releaseBatch(input) {
        const entry = days.get(key(input.ownerId, input.day));
        if (!entry || entry.holder !== input.holder || entry.batches < 1) return;
        // Keep lastBatchAt: the failed attempt still counts toward the gap. The
        // lease is left for releaseSearch, which the adapter always calls.
        entry.batches -= 1;
      },
      async releaseRefresh(input) {
        const entry = days.get(key(input.ownerId, input.day));
        if (!entry || entry.refreshes < 1) return;
        entry.refreshes -= 1;
      },
      async usage(input) {
        const entry = dayFor(input.ownerId, input.day);
        return {
          batches: entry.batches,
          refreshes: entry.refreshes,
          lastBatchAt: entry.lastBatchAt,
          searchInFlight: entry.holder !== null && entry.expiresAt > Date.now(),
        };
      },
    },
  };
}
