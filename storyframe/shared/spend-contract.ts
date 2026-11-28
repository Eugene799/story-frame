/** Phase 14 slices 1–4: spend totals, provider provenance, and R2 accounting. */

import type { ProjectR2Spend } from "./r2-contract";

export const SPEND_CURRENCY = "USD" as const;

export type SpendUnit = "token" | "image" | "character" | "credit" | "second";

/** How the matched card prices the ledger unit. */
export type SpendRateStatus =
  | "fixed"
  | "estimated"
  | "variable"
  | "provider_unit"
  | "unpriced";

export interface UnpricedSpend {
  /** Ledger rows with a positive unpriced quantity. */
  events: number;
  tokens: number;
  images: number;
  characters: number;
  credits: number;
  seconds: number;
}

export interface ProjectSpendBreakdown {
  provider: string;
  modelKey: string | null;
  unit: SpendUnit;
  /** The rate version written on the ledger row, if the row has one. */
  rateVersion: string | null;
  /** The effective rate-card row matched to the ledger timestamp. */
  rateCardVersion: string | null;
  rateStatus: SpendRateStatus;
  /** The card's nominal USD per unit; null when variable, provider-unit, or unpriced. */
  rateUsd: number | null;
  committedUsd: number;
  reservedUsd: number;
  actualUsd: number;
  unpricedQuantity: number;
  events: number;
}

export interface ProjectSpend {
  projectId: string;
  currency: typeof SPEND_CURRENCY;
  /** Pending estimates plus settled costs. */
  committedUsd: number;
  /** The pending portion of `committedUsd`. */
  reservedUsd: number;
  /** Settled actual costs only; a settled estimated row is not counted here. */
  actualUsd: number;
  unpriced: UnpricedSpend;
  /** Cost provenance grouped by provider, model, unit, and rate. */
  byProvider: ProjectSpendBreakdown[];
  /**
   * Project-attributable R2 storage and operation accounting. This is kept
   * separate from `committedUsd` because R2's monthly free allowance is
   * account-level, not project-level.
   */
  r2: ProjectR2Spend;
}

export interface ProjectSpendResponse {
  ok: true;
  spend: ProjectSpend;
}
