/**
 * Phase 15: editable customer plans and server-owned entitlements.
 *
 * Prices are provisional. Included allowances are deliberately marked
 * provisional until Phase 14 has measured representative full workflows; a
 * plan row never turns a provider credit into a dollar amount by itself.
 */

export const BILLING_PLAN_IDS = ["creator", "pro", "studio"] as const;
export type BillingPlanId = (typeof BILLING_PLAN_IDS)[number];

export const BILLING_TERMS = ["month", "year"] as const;
export type BillingTerm = (typeof BILLING_TERMS)[number];

export const BILLING_STATUSES = ["active", "past_due", "canceled"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

export interface BillingAllowances {
  seats: number;
  storageGb: number;
  brandKits: number;
  aiTokensPerMonth: number;
  sourceMinutesPerMonth: number;
  renderCreditsPerMonth: number;
  concurrency: number;
  batchSize: number;
}

export interface BillingPlan {
  id: BillingPlanId;
  name: string;
  description: string;
  /** USD per period. These are provisional customer prices, not provider costs. */
  prices: Record<BillingTerm, number>;
  allowances: BillingAllowances;
  /** True until Phase 14's measured workflows set the included allowances. */
  provisional: true;
}

export interface BillingSubscription {
  planId: BillingPlanId;
  planName: string;
  term: BillingTerm;
  status: BillingStatus;
  seats: number;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  provider: string;
}

export interface BillingUsage {
  periodStart: string;
  periodEnd: string;
  renderCreditsUsed: number;
  renderCreditsLimit: number;
}

export interface BillingStateResponse {
  ok: true;
  plans: BillingPlan[];
  subscription: BillingSubscription | null;
  usage: BillingUsage | null;
  /** Clearly identifies the local fake checkout; never a real charge. */
  fakeProvider: boolean;
}

export interface BillingCheckoutRequest {
  planId: BillingPlanId;
  term: BillingTerm;
  seats: number;
}

export interface BillingCheckout {
  id: string;
  planId: BillingPlanId;
  planName: string;
  term: BillingTerm;
  seats: number;
  amountUsd: number;
  status: "pending" | "completed" | "expired";
  checkoutUrl: string;
  expiresAt: string;
}

export interface BillingCheckoutResponse {
  ok: true;
  checkout: BillingCheckout;
  replayed: boolean;
}

export interface BillingCancelResponse {
  ok: true;
  subscription: BillingSubscription;
}

export interface BillingWebhookResponse {
  ok: true;
  processed: boolean;
  duplicate: boolean;
}

export type BillingDriftField =
  | "livemode"
  | "status"
  | "planId"
  | "term"
  | "seats"
  | "cancelAtPeriodEnd"
  | "currentPeriodStart"
  | "currentPeriodEnd";

export interface BillingDriftSnapshot {
  livemode: boolean;
  status: BillingStatus;
  planId: BillingPlanId | null;
  term: BillingTerm | null;
  seats: number | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
}

export interface BillingDriftDifference {
  field: BillingDriftField;
  local: string | number | boolean | null;
  provider: string | number | boolean | null;
}

export type BillingDriftReason =
  | "no_subscription"
  | "unlinked"
  | "provider_missing"
  | "mode_mismatch"
  | null;

/** Read-only comparison of the local subscription against the provider. */
export interface BillingSubscriptionDriftReport {
  ok: true;
  checkedAt: string;
  provider: string;
  subscriptionId: string | null;
  checked: boolean;
  drift: boolean;
  reason: BillingDriftReason;
  differences: BillingDriftDifference[];
  local: BillingDriftSnapshot | null;
  remote: BillingDriftSnapshot | null;
}
