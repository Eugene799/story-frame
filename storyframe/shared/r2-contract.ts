/**
 * Phase 14 R2 accounting constants.
 *
 * Verified against Cloudflare's R2 pricing page on 2026-11-28:
 * - Standard storage: $0.015 / GB-month, 10 GB-month free per account/month.
 * - Class A operations: $4.50 / million, 1 million free per account/month.
 * - Class B operations: $0.36 / million, 10 million free per account/month.
 * - Egress is free; DeleteObject is a free operation.
 *
 * These are nominal project-attributable rates. The monthly free allowance is
 * account-level, so it is reported separately rather than allocated across
 * projects.
 */

export const R2_RATE_VERSION = "r2-standard-2026-11-28";

export const R2_FREE_TIER = {
  storageGbMonth: 10,
  classAOperations: 1_000_000,
  classBOperations: 10_000_000,
  scope: "account",
} as const;

export const R2_ACCOUNTING_NOTE =
  "Nominal Standard-class R2 cost before the account-level monthly free allowance; operation USD uses the rate-card version recorded on each row, and counts cover server-known media completion and playback, not every bucket read; egress and deletes are free.";

export type R2OperationClass = "a" | "b";
export type R2Operation = "put_object" | "head_object" | "get_object";
export type R2UsageSource = "media_lifecycle" | "playback_url" | "server_observed";

export interface R2OperationSummary {
  quantity: number;
  usd: number;
  estimated: boolean;
  rateVersion: string | null;
}

export interface ProjectR2Spend {
  storageBytes: number;
  /** Continuous byte-time over a 30-day month, valued at the latest card. */
  storageGbMonth: number;
  storageUsd: number | null;
  storageRateVersion: string | null;
  operations: {
    classA: R2OperationSummary;
    classB: R2OperationSummary;
  };
  operationsUsd: number;
  /** Null when storage has no applicable rate; operations are still priced. */
  totalUsd: number | null;
  freeTier: typeof R2_FREE_TIER;
  note: string;
}
