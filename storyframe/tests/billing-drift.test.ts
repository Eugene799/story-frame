import { describe, expect, it, vi } from "vitest";
import type { BillingProvider } from "../server/billing-provider";
import { createBillingService, type BillingStore } from "../server/billing";
import { DEFAULT_BILLING_PLANS } from "../server/billing-plans";
import { createFakeBillingProvider } from "../server/fake-billing";
import { createStripeBillingProvider } from "../server/stripe-billing";

// MOCKED: Stripe is a local fetch stub. No Stripe account is called and no card
// can be charged by these tests.

const OWNER_ID = "user_drift_123";
const SUBSCRIPTION_ID = "sub_drift_123";
const STRIPE_SUBSCRIPTION = `https://api.stripe.com/v1/subscriptions/${SUBSCRIPTION_ID}`;
const WEBHOOK_SECRET = "whsec_test_only";
const CHECKED_AT = "2026-11-30T12:00:00.000Z";
const LOCAL_START = "2026-11-01T00:00:00.000Z";
const LOCAL_END = "2026-12-01T00:00:00.000Z";
const PROVIDER_START = Date.parse(LOCAL_START) / 1000;
const PROVIDER_END = Date.parse(LOCAL_END) / 1000;

interface StripeCall {
  url: string;
  method: string;
}

interface DriftOptions {
  livemode?: boolean;
  omitMode?: boolean;
  omitPeriod?: boolean;
  subscriptionId?: string;
  status?: string;
  cancelAtPeriodEnd?: boolean;
  periodStart?: number;
  periodEnd?: number;
  metadata?: Record<string, string> | null;
  retrieveStatus?: number;
}

type SubscriptionRow = Parameters<BillingStore["upsertSubscription"]>[0];

function subscriptionRow(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    ownerId: OWNER_ID,
    planId: "creator",
    term: "month",
    status: "active",
    seats: 1,
    currentPeriodStart: LOCAL_START,
    currentPeriodEnd: LOCAL_END,
    cancelAtPeriodEnd: false,
    provider: "stripe",
    livemode: false,
    providerCustomerId: "cus_drift_123",
    providerSubscriptionId: SUBSCRIPTION_ID,
    createdAt: LOCAL_START,
    updatedAt: LOCAL_START,
    ...overrides,
  };
}

function emptyStore(row: SubscriptionRow | null): BillingStore {
  return {
    getSubscription: vi.fn(async () => row),
    listSubscriptions: vi.fn(async () => ({ rows: [], nextOwnerId: null })),
    findSubscriptionByProviderId: vi.fn(async () => null),
    findCheckout: vi.fn(async () => null),
    findCheckoutByKey: vi.fn(async () => null),
    findCheckoutByProviderSession: vi.fn(async () => null),
    listPendingCheckouts: vi.fn(async () => []),
    recordOrphanedProviderSubscription: vi.fn(async () => undefined),
    isOrphanedProviderSubscription: vi.fn(async () => false),
    createCheckout: vi.fn(async () => {
      throw new Error("createCheckout is not used by the drift check");
    }),
    completeCheckout: vi.fn(async () => false),
    upsertSubscription: vi.fn(async () => undefined),
    updateSubscriptionIfNewer: vi.fn(async () => false),
    recordEvent: vi.fn(async () => false),
    claimEvent: vi.fn(async () => false),
    eventProcessed: vi.fn(async () => false),
    markEventProcessed: vi.fn(async () => undefined),
    renderCreditsSince: vi.fn(async () => 0),
  };
}

function serviceFor(
  row: SubscriptionRow | null,
  provider: BillingProvider,
): { service: ReturnType<typeof createBillingService>; store: BillingStore } {
  const store = emptyStore(row);
  const service = createBillingService({
    store,
    plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
    provider,
    webhookSecret: null,
    now: () => Date.parse(CHECKED_AT),
  });
  return { service, store };
}

function stubDrift(options: DriftOptions = {}): {
  calls: StripeCall[];
  fetchImpl: typeof fetch;
} {
  const calls: StripeCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === STRIPE_SUBSCRIPTION) {
      calls.push({ url, method: init?.method ?? "GET" });
      if (options.retrieveStatus && options.retrieveStatus !== 200) {
        return new Response(JSON.stringify({ error: { message: "stubbed refusal" } }), {
          status: options.retrieveStatus,
          headers: { "Content-Type": "application/json" },
        });
      }
      const payload: Record<string, unknown> = {
        id: options.subscriptionId ?? SUBSCRIPTION_ID,
        object: "subscription",
        status: options.status ?? "active",
        cancel_at_period_end: options.cancelAtPeriodEnd ?? false,
        metadata:
          options.metadata === null
            ? {}
            : (options.metadata ?? {
                owner_id: OWNER_ID,
                plan_id: "creator",
                term: "month",
                seats: "1",
              }),
      };
      if (!options.omitMode) payload.livemode = options.livemode ?? false;
      if (!options.omitPeriod) {
        payload.items = {
          object: "list",
          data: [
            {
              id: "si_drift_123",
              object: "subscription_item",
              current_period_start: options.periodStart ?? PROVIDER_START,
              current_period_end: options.periodEnd ?? PROVIDER_END,
            },
          ],
        };
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return fetch(input, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function stripeProvider(options: DriftOptions = {}): {
  provider: BillingProvider;
  calls: StripeCall[];
} {
  const { calls, fetchImpl } = stubDrift(options);
  const provider = createStripeBillingProvider({
    secretKey: "sk_test_stub",
    webhookSecret: WEBHOOK_SECRET,
    appOrigin: "https://storyframe.test",
    timeoutMs: 1000,
    fetchImpl,
  });
  return { provider, calls };
}

describe("Stripe subscription drift comparison", () => {
  it("reports no drift and only reads Stripe when local state matches", async () => {
    const { provider, calls } = stripeProvider();
    const { service, store } = serviceFor(subscriptionRow(), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      checkedAt: CHECKED_AT,
      subscriptionId: SUBSCRIPTION_ID,
      drift: false,
      reason: null,
      differences: [],
    });
    expect(calls).toEqual([{ url: STRIPE_SUBSCRIPTION, method: "GET" }]);
    expect(store.upsertSubscription).not.toHaveBeenCalled();
  });

  it("reports field drift without repairing or writing local state", async () => {
    const { provider, calls } = stripeProvider({
      status: "past_due",
      cancelAtPeriodEnd: true,
      periodStart: PROVIDER_START + 3600,
      periodEnd: PROVIDER_END + 3600,
      metadata: { plan_id: "pro", term: "year", seats: "2" },
    });
    const { service, store } = serviceFor(subscriptionRow(), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      drift: true,
      reason: null,
      subscriptionId: SUBSCRIPTION_ID,
    });
    expect(report.differences.map((difference) => difference.field)).toEqual([
      "status",
      "planId",
      "term",
      "seats",
      "cancelAtPeriodEnd",
      "currentPeriodStart",
      "currentPeriodEnd",
    ]);
    expect(report.differences).toContainEqual({
      field: "status",
      local: "active",
      provider: "past_due",
    });
    expect(store.upsertSubscription).not.toHaveBeenCalled();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("reports a mode mismatch first and does not compare test state with live state", async () => {
    const { provider } = stripeProvider({
      livemode: false,
      status: "past_due",
      periodStart: PROVIDER_START + 3600,
      metadata: { plan_id: "pro", term: "year", seats: "2" },
    });
    const { service } = serviceFor(subscriptionRow({ livemode: true }), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      drift: true,
      reason: "mode_mismatch",
      subscriptionId: SUBSCRIPTION_ID,
    });
    expect(report.differences).toEqual([
      { field: "livemode", local: true, provider: false },
    ]);
  });

  it("fails closed when retrieval omits livemode and leaves local state untouched", async () => {
    const { provider } = stripeProvider({ omitMode: true });
    const { service, store } = serviceFor(subscriptionRow(), provider);

    await expect(service.checkSubscriptionDrift(OWNER_ID)).rejects.toMatchObject({
      status: 502,
      code: "BILLING_PROVIDER_FAILED",
    });
    expect(store.upsertSubscription).not.toHaveBeenCalled();
  });

  it("fails closed when retrieval omits the subscription period", async () => {
    const { provider } = stripeProvider({ omitPeriod: true });
    const { service, store } = serviceFor(subscriptionRow(), provider);

    await expect(service.checkSubscriptionDrift(OWNER_ID)).rejects.toMatchObject({
      status: 502,
      code: "BILLING_PROVIDER_FAILED",
    });
    expect(store.upsertSubscription).not.toHaveBeenCalled();
  });

  it("accepts a small checkout clock skew in the provider period", async () => {
    const { provider } = stripeProvider({
      periodStart: PROVIDER_START + 120,
      periodEnd: PROVIDER_END + 120,
    });
    const { service } = serviceFor(subscriptionRow(), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({ drift: false, reason: null });
    expect(report.differences).toEqual([]);
  });

  it("reports missing plan metadata as drift", async () => {
    const { provider } = stripeProvider({ metadata: null });
    const { service, store } = serviceFor(subscriptionRow(), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({ drift: true, reason: null });
    expect(report.differences.map((difference) => difference.field)).toEqual([
      "planId",
      "term",
      "seats",
    ]);
    expect(store.upsertSubscription).not.toHaveBeenCalled();
  });

  it("reports a provider subscription that Stripe no longer has", async () => {
    const { provider, calls } = stripeProvider({ retrieveStatus: 404 });
    const { service } = serviceFor(subscriptionRow(), provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      drift: true,
      reason: "provider_missing",
      subscriptionId: SUBSCRIPTION_ID,
      differences: [],
    });
    expect(calls).toEqual([{ url: STRIPE_SUBSCRIPTION, method: "GET" }]);
  });

  it("flags an unlinked local subscription without calling Stripe", async () => {
    const { provider, calls } = stripeProvider();
    const { service } = serviceFor(
      subscriptionRow({ providerSubscriptionId: null }),
      provider,
    );

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      drift: true,
      reason: "unlinked",
      subscriptionId: null,
      differences: [],
    });
    expect(calls).toEqual([]);
  });

  it("does not call Stripe when the account has no subscription", async () => {
    const { provider, calls } = stripeProvider();
    const { service } = serviceFor(null, provider);

    const report = await service.checkSubscriptionDrift(OWNER_ID);

    expect(report).toMatchObject({
      drift: false,
      reason: "no_subscription",
      subscriptionId: null,
      differences: [],
    });
    expect(calls).toEqual([]);
  });

  it("refuses the check for the fake provider", async () => {
    const provider = createFakeBillingProvider({
      webhookSecret: WEBHOOK_SECRET,
      checkoutBaseUrl: "https://storyframe.test",
    });
    const { service } = serviceFor(subscriptionRow(), provider);

    await expect(service.checkSubscriptionDrift(OWNER_ID)).rejects.toMatchObject({
      status: 409,
      code: "BILLING_DRIFT_UNSUPPORTED",
    });
  });

  it("refuses to compare a row owned by another provider", async () => {
    const { provider, calls } = stripeProvider();
    const { service } = serviceFor(subscriptionRow({ provider: "fake" }), provider);

    await expect(service.checkSubscriptionDrift(OWNER_ID)).rejects.toMatchObject({
      status: 409,
      code: "BILLING_PROVIDER_MISMATCH",
    });
    expect(calls).toEqual([]);
  });

  it("rejects a retrieved subscription with a different id", async () => {
    const { provider } = stripeProvider({ subscriptionId: "sub_other_123" });

    await expect(provider.retrieveSubscription?.(SUBSCRIPTION_ID)).rejects.toMatchObject({
      status: 502,
      code: "BILLING_PROVIDER_FAILED",
    });
  });

  it("normalizes retrieval and treats Stripe's 404 as a missing subscription", async () => {
    const { provider } = stripeProvider();
    const remote = await provider.retrieveSubscription?.(SUBSCRIPTION_ID);
    expect(remote).toMatchObject({
      providerSubscriptionId: SUBSCRIPTION_ID,
      livemode: false,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodStart: LOCAL_START,
      currentPeriodEnd: LOCAL_END,
      planId: "creator",
      term: "month",
      seats: 1,
    });

    const missing = stripeProvider({ retrieveStatus: 404 });
    expect(await missing.provider.retrieveSubscription?.(SUBSCRIPTION_ID)).toBeNull();
  });
});
