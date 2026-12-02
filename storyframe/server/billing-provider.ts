import type { BillingPlanId, BillingStatus, BillingTerm } from "../shared/billing-contract";

/**
 * The payment-provider seam. Implementations are selected explicitly at
 * startup; the billing service and entitlement checks never import a concrete
 * provider. Provider payloads are normalized into `BillingWebhookEvent` here so
 * Stripe, the local fake, or a future provider cannot change subscription
 * semantics.
 */

export interface BillingProviderSession {
  providerSessionId: string;
  checkoutUrl: string;
  expiresAt: string;
  /** Whether the provider session belongs to live mode, not test mode. */
  livemode: boolean;
}

export interface BillingCheckoutInput {
  checkoutId: string;
  ownerId: string;
  planId: BillingPlanId;
  planName: string;
  term: BillingTerm;
  seats: number;
  amountUsd: number;
  expiresAt: string;
  idempotencyKey: string;
}

export interface BillingProviderCheckoutRef {
  id: string;
  providerSessionId: string;
}

export interface BillingSubscriptionCancelResult {
  /** The provider's authoritative period end, when it returns one. */
  currentPeriodEnd: string | null;
}

export interface BillingCheckoutCloseResult {
  /**
   * Set when the checkout completed before it could be expired. The caller must
   * cancel this subscription before the account is deleted.
   */
  subscriptionId: string | null;
}

export interface BillingWebhookEvent {
  id: string;
  type: string;
  createdAt: string;
  /** Provider mode; state is never shared between test and live mode. */
  livemode: boolean;
  data: Record<string, unknown>;
}

/**
 * Normalized authoritative subscription state for reconciliation. The mode is
 * part of the object, not inferred from the key, because a key can be switched
 * while old rows remain in the other mode.
 */
export interface BillingProviderSubscription {
  providerSubscriptionId: string;
  livemode: boolean;
  status: BillingStatus;
  cancelAtPeriodEnd: boolean;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  planId: BillingPlanId | null;
  term: BillingTerm | null;
  seats: number | null;
}

/** Minimal provider state for the provider-first reconciliation sweep. */
export interface BillingProviderSubscriptionSummary {
  providerSubscriptionId: string;
  livemode: boolean;
  status: BillingStatus;
  /** Owner id from provider metadata; null when the provider has none. */
  ownerId: string | null;
  currentPeriodEnd: string | null;
}

export interface BillingProviderSubscriptionPage {
  subscriptions: BillingProviderSubscriptionSummary[];
  /** Pass back as `cursor` for the next page; null when enumeration ended. */
  nextCursor: string | null;
}

export interface BillingProvider {
  readonly name: string;
  readonly webhookSignatureHeader: string;
  createCheckout(input: BillingCheckoutInput): Promise<BillingProviderSession>;
  /** Resolves the hosted checkout URL for a replay, including a provider read. */
  checkoutUrl(checkout: BillingProviderCheckoutRef): Promise<string>;
  /**
   * Creates a single-use customer-portal session for payment-method changes.
   * Optional: a provider without a portal leaves the account on the in-app
   * billing panel instead.
   */
  createPortalSession?(input: {
    providerCustomerId: string;
    returnUrl: string;
  }): Promise<{ url: string }>;
  /**
   * Reads authoritative subscription state for a read-only drift check. Null
   * means the provider has no such subscription. Implementations must return
   * `livemode` so test and live objects are never compared as one namespace.
   */
  retrieveSubscription?(providerSubscriptionId: string): Promise<BillingProviderSubscription | null>;
  /**
   * Read-only enumeration for provider-first reconciliation. Implementations
   * must return each subscription's mode and metadata owner id.
   */
  listSubscriptions?(input?: {
    cursor?: string | null;
    limit?: number;
  }): Promise<BillingProviderSubscriptionPage>;
  /**
   * Stops the provider subscription: at the end of the paid period by default,
   * or immediately when `immediate` is set. Resolves only after the provider
   * confirms it; the caller records local cancellation after this succeeds so
   * the UI never claims a cancellation that did not happen.
   */
  cancelSubscription(
    providerSubscriptionId: string,
    options?: { immediate?: boolean },
  ): Promise<BillingSubscriptionCancelResult>;
  /**
   * Closes a hosted checkout so it cannot complete after the account is gone.
   * An open session is expired; a session that already completed reports the
   * subscription it created so deletion can cancel that too.
   */
  closeCheckout(providerSessionId: string): Promise<BillingCheckoutCloseResult>;
  verifyWebhook(rawBody: string, signature: string | null): BillingWebhookEvent;
}
