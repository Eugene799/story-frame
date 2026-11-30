import { afterEach, describe, expect, it } from "vitest";
import type { BillingSubscriptionDriftReport } from "../shared/billing-contract";
import { createStripeBillingProvider } from "../server/stripe-billing";
import { USER_A } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Stripe is a local fetch stub. No Stripe account is called and no card
// can be charged by these tests. Supabase and R2 are the local fakes.

const SUBSCRIPTION_ID = "sub_drift_123";
const STRIPE_SUBSCRIPTION = `https://api.stripe.com/v1/subscriptions/${SUBSCRIPTION_ID}`;
const WEBHOOK_SECRET = "whsec_test_only";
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
                owner_id: USER_A.id,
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

async function startDriftApp(options: DriftOptions = {}): Promise<{
  app: TestApp;
  calls: StripeCall[];
}> {
  const { calls, fetchImpl } = stubDrift(options);
  const app = await startTestServer({
    fetchImpl,
    env: {
      BILLING_PROVIDER: "stripe",
      STRIPE_SECRET_KEY: "sk_test_stub",
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      APP_ORIGIN: "https://storyframe.test",
    },
  });
  return { app, calls };
}

function seedSubscription(
  app: TestApp,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const row = {
    owner_id: USER_A.id,
    plan_id: "creator",
    term: "month",
    status: "active",
    seats: 1,
    current_period_start: LOCAL_START,
    current_period_end: LOCAL_END,
    cancel_at_period_end: false,
    provider: "stripe",
    livemode: false,
    provider_customer_id: "cus_drift_123",
    provider_subscription_id: SUBSCRIPTION_ID,
    created_at: LOCAL_START,
    updated_at: LOCAL_START,
    ...overrides,
  };
  app.supabase.billingSubscriptions.push(row);
  return row;
}

async function getDrift(app: TestApp): Promise<BillingSubscriptionDriftReport> {
  const response = await apiRequest(
    app.url,
    "/api/billing/subscription/drift",
    {},
    USER_A.token,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as BillingSubscriptionDriftReport;
}

describe("Stripe subscription drift check", () => {
  let app: TestApp | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("reports no drift and only reads Stripe when local state matches", async () => {
    const started = await startDriftApp();
    app = started.app;
    const row = seedSubscription(app);

    const report = await getDrift(app);

    expect(report).toMatchObject({
      ok: true,
      provider: "stripe",
      subscriptionId: SUBSCRIPTION_ID,
      checked: true,
      drift: false,
      reason: null,
      differences: [],
    });
    expect(report.local).toMatchObject({
      livemode: false,
      status: "active",
      planId: "creator",
      term: "month",
      seats: 1,
      currentPeriodStart: LOCAL_START,
      currentPeriodEnd: LOCAL_END,
      cancelAtPeriodEnd: false,
    });
    expect(report.remote).toEqual(report.local);
    expect(started.calls).toEqual([{ url: STRIPE_SUBSCRIPTION, method: "GET" }]);
    expect(app.supabase.billingSubscriptions).toEqual([row]);
  });

  it("reports field drift without repairing or writing local state", async () => {
    const started = await startDriftApp({
      status: "past_due",
      cancelAtPeriodEnd: true,
      periodStart: PROVIDER_START + 3600,
      periodEnd: PROVIDER_END + 3600,
      metadata: { plan_id: "pro", term: "year", seats: "2" },
    });
    app = started.app;
    const row = seedSubscription(app);

    const report = await getDrift(app);

    expect(report).toMatchObject({
      checked: true,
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
    expect(report.remote).toMatchObject({
      livemode: false,
      status: "past_due",
      planId: "pro",
      term: "year",
      seats: 2,
      cancelAtPeriodEnd: true,
    });
    expect(app.supabase.billingSubscriptions).toEqual([row]);
    expect(started.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("reports a mode mismatch first and does not compare test state with live state", async () => {
    const started = await startDriftApp({
      livemode: false,
      status: "past_due",
      periodStart: PROVIDER_START + 3600,
      metadata: { plan_id: "pro", term: "year", seats: "2" },
    });
    app = started.app;
    const row = seedSubscription(app, { livemode: true });

    const report = await getDrift(app);

    expect(report).toMatchObject({
      checked: true,
      drift: true,
      reason: "mode_mismatch",
      subscriptionId: SUBSCRIPTION_ID,
    });
    expect(report.differences).toEqual([
      { field: "livemode", local: true, provider: false },
    ]);
    expect(report.remote).toMatchObject({ livemode: false, status: "past_due" });
    expect(app.supabase.billingSubscriptions).toEqual([row]);
  });

  it("fails closed when retrieval omits livemode and leaves local state untouched", async () => {
    const started = await startDriftApp({ omitMode: true });
    app = started.app;
    const row = seedSubscription(app);

    const response = await apiRequest(
      app.url,
      "/api/billing/subscription/drift",
      {},
      USER_A.token,
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { code: "BILLING_PROVIDER_FAILED" },
    });
    expect(app.supabase.billingSubscriptions).toEqual([row]);
  });

  it("fails closed when retrieval omits the subscription period", async () => {
    const started = await startDriftApp({ omitPeriod: true });
    app = started.app;
    const row = seedSubscription(app);

    const response = await apiRequest(
      app.url,
      "/api/billing/subscription/drift",
      {},
      USER_A.token,
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { code: "BILLING_PROVIDER_FAILED" },
    });
    expect(app.supabase.billingSubscriptions).toEqual([row]);
  });

  it("accepts a small checkout clock skew in the provider period", async () => {
    const started = await startDriftApp({
      periodStart: PROVIDER_START + 120,
      periodEnd: PROVIDER_END + 120,
    });
    app = started.app;
    seedSubscription(app);

    const report = await getDrift(app);

    expect(report).toMatchObject({ checked: true, drift: false, reason: null });
    expect(report.differences).toEqual([]);
  });

  it("reports missing plan metadata as drift", async () => {
    const started = await startDriftApp({ metadata: null });
    app = started.app;
    const row = seedSubscription(app);

    const report = await getDrift(app);

    expect(report).toMatchObject({ checked: true, drift: true, reason: null });
    expect(report.differences.map((difference) => difference.field)).toEqual([
      "planId",
      "term",
      "seats",
    ]);
    expect(report.remote).toMatchObject({ planId: null, term: null, seats: null });
    expect(app.supabase.billingSubscriptions).toEqual([row]);
  });

  it("reports a provider subscription that Stripe no longer has", async () => {
    const started = await startDriftApp({ retrieveStatus: 404 });
    app = started.app;
    seedSubscription(app);

    const report = await getDrift(app);

    expect(report).toMatchObject({
      checked: true,
      drift: true,
      reason: "provider_missing",
      subscriptionId: SUBSCRIPTION_ID,
      differences: [],
    });
    expect(report.local).not.toBeNull();
    expect(report.remote).toBeNull();
    expect(started.calls).toEqual([{ url: STRIPE_SUBSCRIPTION, method: "GET" }]);
  });

  it("flags an unlinked local subscription without calling Stripe", async () => {
    const started = await startDriftApp();
    app = started.app;
    seedSubscription(app, { provider_subscription_id: null });

    const report = await getDrift(app);

    expect(report).toMatchObject({
      checked: false,
      drift: true,
      reason: "unlinked",
      subscriptionId: null,
      differences: [],
    });
    expect(report.local).not.toBeNull();
    expect(report.remote).toBeNull();
    expect(started.calls).toEqual([]);
  });

  it("does not call Stripe when the account has no subscription", async () => {
    const started = await startDriftApp();
    app = started.app;

    const report = await getDrift(app);

    expect(report).toMatchObject({
      checked: false,
      drift: false,
      reason: "no_subscription",
      subscriptionId: null,
      differences: [],
    });
    expect(report.local).toBeNull();
    expect(report.remote).toBeNull();
    expect(started.calls).toEqual([]);
  });

  it("refuses the check for the fake provider", async () => {
    app = await startTestServer();
    const response = await apiRequest(
      app.url,
      "/api/billing/subscription/drift",
      {},
      USER_A.token,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "BILLING_DRIFT_UNSUPPORTED" },
    });
  });

  it("refuses to compare a row owned by another provider", async () => {
    const started = await startDriftApp();
    app = started.app;
    seedSubscription(app, { provider: "fake" });

    const response = await apiRequest(
      app.url,
      "/api/billing/subscription/drift",
      {},
      USER_A.token,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "BILLING_PROVIDER_MISMATCH" },
    });
    expect(started.calls).toEqual([]);
  });

  it("rejects a retrieved subscription with a different id", async () => {
    const { fetchImpl } = stubDrift({ subscriptionId: "sub_other_123" });
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl,
    });

    await expect(provider.retrieveSubscription?.(SUBSCRIPTION_ID)).rejects.toMatchObject({
      status: 502,
      code: "BILLING_PROVIDER_FAILED",
    });
  });

  it("normalizes retrieval and treats Stripe's 404 as a missing subscription", async () => {
    const { fetchImpl } = stubDrift();
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl,
    });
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

    const missing = stubDrift({ retrieveStatus: 404 });
    const missingProvider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl: missing.fetchImpl,
    });
    expect(await missingProvider.retrieveSubscription?.(SUBSCRIPTION_ID)).toBeNull();
  });
});
