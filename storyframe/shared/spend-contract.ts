/** Phase 14 slice 1: read-only spend totals for one project. */

export const SPEND_CURRENCY = "USD" as const;

export type SpendUnit = "token" | "image" | "character" | "credit" | "second";

export interface UnpricedSpend {
  /** Ledger rows with a positive unpriced quantity. */
  events: number;
  tokens: number;
  images: number;
  characters: number;
  credits: number;
  seconds: number;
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
}

export interface ProjectSpendResponse {
  ok: true;
  spend: ProjectSpend;
}
