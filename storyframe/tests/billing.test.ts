import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BillingCheckoutResponse,
  BillingStateResponse,
} from "../shared/billing-contract";
import { SERVICE_ROLE_KEY, USER_A, USER_B, startFakeSupabase } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";
import {
  createBillingService,
  createSupabaseBillingStore,
  type BillingStore,
} from "../server/billing";
import { DEFAULT_BILLING_PLANS } from "../server/billing-plans";
import { createFakeBillingProvider } from "../server/fake-billing";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/account-contract";

const SECRET = "TEST_ONLY_FAKE_BILLING_WEBHOOK_SECRET";

function event(type: string, data: Record<string, unknown>, id = randomUUID()): string {
  return JSON.stringify({
    id: `evt_${id}`,
    type,
    created_at: new Date().toISOString(),
    data,
  });
}

function signature(raw: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(raw, "utf8").digest("hex")}`;
}

async function postWebhook(app: TestApp, raw: string): Promise<Response> {
  return fetch(`${app.url}/api/billing/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-storyframe-signature": signature(raw),
    },
    body: raw,
  });
}

async function subscribe(app: TestApp, planId = "creator"): Promise<BillingCheckoutResponse> {
  const response = await apiRequest(
    app.url,
    "/api/billing/checkout",
    {
      method: "POST",
      headers: { "Idempotency-Key": `billing-${planId}-1` },
      body: JSON.stringify({ planId, term: "month", seats: 1 }),
    },
    USER_A.token,
  );
  expect(response.status).toBe(201);
  return (await response.json()) as BillingCheckoutResponse;
}

describe("billing plans and fake checkout", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("fails closed when no billing provider is selected", async () => {
    const disabled = await startTestServer({ env: { BILLING_PROVIDER: "" } });
    try {
      const response = await apiRequest(disabled.url, "/api/billing/plans");
      expect(response.status).toBe(503);
      expect((await response.json()) as { error?: { code?: string } }).toMatchObject({
        error: { code: "BILLING_DISABLED" },
      });
    } finally {
      await disabled.close();
    }
  });

  it("returns the provisional plan catalog only to a signed-in account", async () => {
    const anonymous = await apiRequest(app.url, "/api/billing/plans", {}, null);
    expect(anonymous.status).toBe(401);

    const response = await apiRequest(app.url, "/api/billing/plans");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: true;
      plans: { id: string; prices: { month: number; year: number }; provisional: boolean }[];
      fakeProvider: boolean;
    };
    expect(body.fakeProvider).toBe(true);
    expect(body.plans.map((plan) => plan.id)).toEqual(["creator", "pro", "studio"]);
    expect(body.plans.map((plan) => plan.prices.month)).toEqual([29, 79, 199]);
    expect(body.plans.map((plan) => plan.prices.year)).toEqual([290, 790, 1990]);
    expect(body.plans.every((plan) => plan.provisional)).toBe(true);
  });

  it("creates one idempotent fake checkout and validates seats", async () => {
    const first = await subscribe(app);
    expect(first.replayed).toBe(false);
    expect(first.checkout).toMatchObject({
      planId: "creator",
      term: "month",
      seats: 1,
      amountUsd: 29,
      status: "pending",
    });
    expect(first.checkout.checkoutUrl).toContain("/api/billing/fake-checkout/");

    const replay = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "billing-creator-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as BillingCheckoutResponse;
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.checkout.id).toBe(first.checkout.id);
    expect(app.supabase.billingCheckouts).toHaveLength(1);

    const tooManySeats = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "billing-creator-seats-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 2 }),
      },
      USER_A.token,
    );
    expect(tooManySeats.status).toBe(400);
    expect((await tooManySeats.json()) as { error?: { code?: string } }).toMatchObject({
      error: { code: "INVALID_BILLING_SEATS" },
    });
  });

  it("activates entitlements only from a verified, idempotent webhook", async () => {
    const checkout = await subscribe(app);
    const raw = event("checkout.session.completed", {
      providerSessionId: `fake_cs_${checkout.checkout.id}`,
    });

    const invalid = await fetch(`${app.url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-storyframe-signature": "sha256=bad" },
      body: raw,
    });
    expect(invalid.status).toBe(401);
    const before = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await before.json()) as BillingStateResponse).subscription).toBeNull();

    const accepted = await postWebhook(app, raw);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ ok: true, processed: true, duplicate: false });

    const response = await apiRequest(app.url, "/api/billing/subscription");
    const state = (await response.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({
      planId: "creator",
      planName: "Creator",
      term: "month",
      status: "active",
      seats: 1,
      cancelAtPeriodEnd: false,
    });
    expect(state.usage).toMatchObject({ renderCreditsUsed: 0, renderCreditsLimit: 120 });

    const duplicate = await postWebhook(app, raw);
    expect(await duplicate.json()).toMatchObject({ processed: true, duplicate: true });
    expect(app.supabase.billingSubscriptions).toHaveLength(1);

    const otherAccount = await apiRequest(
      app.url,
      "/api/billing/subscription",
      {},
      USER_B.token,
    );
    expect(((await otherAccount.json()) as BillingStateResponse).subscription).toBeNull();
  });

  it("completes a fake checkout through the signed server path, not a browser success claim", async () => {
    const checkout = await subscribe(app);
    const completed = await apiRequest(
      app.url,
      `/api/billing/fake-checkout/${checkout.checkout.id}/complete`,
      { method: "POST" },
      USER_A.token,
    );
    expect(completed.status).toBe(200);
    const state = (await completed.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({ planId: "creator", status: "active" });
    expect(state.fakeProvider).toBe(true);
    expect(app.supabase.billingSubscriptions).toHaveLength(1);

    const replay = await apiRequest(
      app.url,
      `/api/billing/fake-checkout/${checkout.checkout.id}/complete`,
      { method: "POST" },
      USER_A.token,
    );
    expect(replay.status).toBe(200);
    expect(app.supabase.billingSubscriptions).toHaveLength(1);
  });

  it("handles payment failure, cancellation, and deletion without a browser success claim", async () => {
    const checkout = await subscribe(app);
    const completed = event("checkout.session.completed", {
      providerSessionId: `fake_cs_${checkout.checkout.id}`,
    });
    expect((await postWebhook(app, completed)).status).toBe(200);

    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);
    const failed = event("invoice.payment_failed", { providerSubscriptionId: subscriptionId });
    expect((await postWebhook(app, failed)).status).toBe(200);
    let response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("past_due");

    const canceled = await apiRequest(
      app.url,
      "/api/billing/subscription/cancel",
      { method: "POST" },
      USER_A.token,
    );
    expect(canceled.status).toBe(200);
    expect(
      (await canceled.json()) as { subscription: { status: string; cancelAtPeriodEnd: boolean } },
    ).toMatchObject({ subscription: { status: "canceled", cancelAtPeriodEnd: false } });

    const deleted = event("customer.subscription.deleted", { providerSubscriptionId: subscriptionId });
    expect((await postWebhook(app, deleted)).status).toBe(200);
    response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("canceled");
  });

  it("refuses a second checkout while a subscription is still in effect", async () => {
    const checkout = await subscribe(app);
    const completed = event("checkout.session.completed", {
      providerSessionId: `fake_cs_${checkout.checkout.id}`,
    });
    expect((await postWebhook(app, completed)).status).toBe(200);

    const body = JSON.stringify({ planId: "pro", term: "year", seats: 1 });
    const second = await apiRequest(
      app.url,
      "/api/billing/checkout",
      { method: "POST", headers: { "Idempotency-Key": "billing-second-checkout-1" }, body },
      USER_A.token,
    );
    expect(second.status).toBe(409);
    expect((await second.json()) as { error?: { code?: string } }).toMatchObject({
      error: { code: "BILLING_SUBSCRIPTION_ACTIVE" },
    });
    expect(app.supabase.billingCheckouts).toHaveLength(1);
    expect(app.supabase.billingSubscriptions).toHaveLength(1);

    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);
    const deleted = event("customer.subscription.deleted", { providerSubscriptionId: subscriptionId });
    expect((await postWebhook(app, deleted)).status).toBe(200);

    const afterCancel = await apiRequest(
      app.url,
      "/api/billing/checkout",
      { method: "POST", headers: { "Idempotency-Key": "billing-after-cancel-1" }, body },
      USER_A.token,
    );
    expect(afterCancel.status).toBe(201);
    expect(app.supabase.billingCheckouts).toHaveLength(2);
  });

  it("lets a past-due account cancel the failed subscription and start a new checkout", async () => {
    const checkout = await subscribe(app);
    const completed = event("checkout.session.completed", {
      providerSessionId: `fake_cs_${checkout.checkout.id}`,
    });
    expect((await postWebhook(app, completed)).status).toBe(200);

    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);
    const failed = event("invoice.payment_failed", { providerSubscriptionId: subscriptionId });
    expect((await postWebhook(app, failed)).status).toBe(200);

    const body = JSON.stringify({ planId: "pro", term: "month", seats: 1 });
    const blocked = await apiRequest(
      app.url,
      "/api/billing/checkout",
      { method: "POST", headers: { "Idempotency-Key": "billing-past-due-blocked-1" }, body },
      USER_A.token,
    );
    expect(blocked.status).toBe(409);

    const canceled = await apiRequest(
      app.url,
      "/api/billing/subscription/cancel",
      { method: "POST" },
      USER_A.token,
    );
    expect(canceled.status).toBe(200);
    expect(
      (await canceled.json()) as { subscription: { status: string; cancelAtPeriodEnd: boolean } },
    ).toMatchObject({ subscription: { status: "canceled", cancelAtPeriodEnd: false } });

    const retry = await apiRequest(
      app.url,
      "/api/billing/checkout",
      { method: "POST", headers: { "Idempotency-Key": "billing-past-due-retry-1" }, body },
      USER_A.token,
    );
    expect(retry.status).toBe(201);
    const next = (await retry.json()) as BillingCheckoutResponse;
    expect(next.checkout).toMatchObject({ planId: "pro", status: "pending" });

    const completedNext = await apiRequest(
      app.url,
      `/api/billing/fake-checkout/${next.checkout.id}/complete`,
      { method: "POST" },
      USER_A.token,
    );
    expect(completedNext.status).toBe(200);
    expect(((await completedNext.json()) as BillingStateResponse).subscription).toMatchObject({
      planId: "pro",
      status: "active",
    });
  });

  it("syncs provider subscription updates without resurrecting a canceled subscription", async () => {
    const checkout = await subscribe(app);
    const completed = event("checkout.session.completed", {
      providerSessionId: `fake_cs_${checkout.checkout.id}`,
    });
    expect((await postWebhook(app, completed)).status).toBe(200);

    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);
    const updated = event("customer.subscription.updated", {
      providerSubscriptionId: subscriptionId,
      subscriptionStatus: "active",
      cancelAtPeriodEnd: true,
      currentPeriodStart: "2026-11-15T00:00:00.000Z",
      currentPeriodEnd: "2027-11-15T00:00:00.000Z",
    });
    expect((await postWebhook(app, updated)).status).toBe(200);
    let response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: true,
      currentPeriodStart: "2026-11-15T00:00:00.000Z",
      currentPeriodEnd: "2027-11-15T00:00:00.000Z",
    });

    const deleted = event("customer.subscription.deleted", { providerSubscriptionId: subscriptionId });
    expect((await postWebhook(app, deleted)).status).toBe(200);

    const late = event("customer.subscription.updated", {
      providerSubscriptionId: subscriptionId,
      subscriptionStatus: "active",
      cancelAtPeriodEnd: false,
    });
    expect((await postWebhook(app, late)).status).toBe(200);
    response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription).toMatchObject({
      status: "canceled",
    });
  });

  it("acknowledges late events only when their account was actually deleted", async () => {
    // Out-of-order events for a live account keep the 404 so the provider retries.
    const liveEvents = [
      event("customer.subscription.updated", {
        providerSubscriptionId: "fake_sub_live",
        ownerId: USER_B.id,
        subscriptionStatus: "active",
      }),
      event("checkout.session.completed", {
        providerSessionId: "fake_cs_live",
        ownerId: USER_B.id,
      }),
      event("customer.subscription.deleted", {
        providerSubscriptionId: "fake_sub_no_owner",
      }),
    ];
    const liveResponses = await Promise.all(liveEvents.map((raw) => postWebhook(app, raw)));
    expect(liveResponses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect(await liveResponses[0]!.json()).toMatchObject({
      error: { code: "BILLING_SUBSCRIPTION_NOT_FOUND" },
    });
    expect(await liveResponses[1]!.json()).toMatchObject({
      error: { code: "BILLING_CHECKOUT_NOT_FOUND" },
    });

    const deleted = await apiRequest(app.url, "/api/account/delete", {
      method: "POST",
      body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
    });
    expect(deleted.status).toBe(200);

    const lateEvents = [
      event("checkout.session.completed", { providerSessionId: "fake_cs_deleted", ownerId: USER_A.id }),
      event("invoice.payment_failed", {
        providerSubscriptionId: "fake_sub_deleted",
        ownerId: USER_A.id,
      }),
      event("customer.subscription.updated", {
        providerSubscriptionId: "fake_sub_deleted",
        ownerId: USER_A.id,
        subscriptionStatus: "active",
      }),
      event("customer.subscription.deleted", {
        providerSubscriptionId: "fake_sub_deleted",
        ownerId: USER_A.id,
      }),
    ];

    for (const raw of lateEvents) {
      const response = await postWebhook(app, raw);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        processed: true,
        duplicate: false,
      });
    }

    // The provider's retry is acknowledged as a replay, not processed twice.
    const replay = await postWebhook(app, lateEvents[0]!);
    expect(await replay.json()).toMatchObject({ ok: true, processed: true, duplicate: true });
    expect(app.supabase.billingSubscriptions).toHaveLength(0);
  });
});

describe("billing entitlement guards", () => {
  function guardStore(term: "month" | "year", used: number): BillingStore {
    return {
      getSubscription: vi.fn(async () => ({
        ownerId: "user-guard",
        planId: "creator" as const,
        term,
        status: "active" as const,
        seats: 1,
        currentPeriodStart: "2026-11-01T00:00:00.000Z",
        currentPeriodEnd:
          term === "year" ? "2027-11-01T00:00:00.000Z" : "2026-12-01T00:00:00.000Z",
        cancelAtPeriodEnd: false,
        provider: "fake",
        providerCustomerId: null,
        providerSubscriptionId: "fake_sub_guard",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      })),
      findSubscriptionByProviderId: vi.fn(async () => null),
      findCheckout: vi.fn(async () => null),
      findCheckoutByKey: vi.fn(async () => null),
      findCheckoutByProviderSession: vi.fn(async () => null),
      listPendingCheckouts: vi.fn(async () => []),
      recordOrphanedProviderSubscription: vi.fn(async () => undefined),
      isOrphanedProviderSubscription: vi.fn(async () => false),
      createCheckout: vi.fn(async (row) => row),
      completeCheckout: vi.fn(async () => true),
      upsertSubscription: vi.fn(async () => undefined),
      recordEvent: vi.fn(async () => true),
      eventProcessed: vi.fn(async () => false),
      markEventProcessed: vi.fn(async () => undefined),
      renderCreditsSince: vi.fn(async () => used),
    };
  }

  function guardService(store: BillingStore) {
    return createBillingService({
      store,
      plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
      provider: createFakeBillingProvider({
        webhookSecret: SECRET,
        checkoutBaseUrl: "https://storyframe.test",
      }),
      webhookSecret: SECRET,
    });
  }

  it("blocks a render that would cross the period allowance and an oversized batch", async () => {
    const service = guardService(guardStore("month", 120));

    await expect(service.assertRenderAllowance("user-guard", 1)).rejects.toMatchObject({
      status: 429,
      code: "BILLING_RENDER_QUOTA_EXCEEDED",
    });
    await expect(service.assertBatchSize("user-guard", 4)).rejects.toMatchObject({
      status: 400,
      code: "BILLING_BATCH_LIMIT",
    });
  });

  it("meters an annual subscription against twelve monthly render allowances", async () => {
    const service = guardService(guardStore("year", 120));

    await expect(service.assertRenderAllowance("user-guard", 1)).resolves.toBeUndefined();
    const state = await service.state("user-guard");
    expect(state.usage).toMatchObject({ renderCreditsUsed: 120, renderCreditsLimit: 1440 });
    await expect(service.assertRenderAllowance("user-guard", 1321)).rejects.toMatchObject({
      status: 429,
      code: "BILLING_RENDER_QUOTA_EXCEEDED",
    });
  });
});

describe("billing usage metering", () => {
  it("sums every usage row when the period spans more than one PostgREST page", async () => {
    const supabase = await startFakeSupabase();
    try {
      for (let index = 0; index < 250; index += 1) {
        supabase.videoUsage.push({
          id: randomUUID(),
          owner_id: USER_A.id,
          project_id: null,
          render_id: `render-${index}`,
          status: "settled",
          credits_counted: 2,
          created_at: `2026-11-02T00:00:${String(index % 60).padStart(2, "0")}.${String(index).padStart(3, "0")}Z`,
        });
      }
      supabase.videoUsage.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        project_id: null,
        render_id: "render-before-period",
        status: "settled",
        credits_counted: 999,
        created_at: "2026-10-01T00:00:00.000Z",
      });
      const store = createSupabaseBillingStore({
        url: supabase.url,
        serviceRoleKey: SERVICE_ROLE_KEY,
        timeoutMs: 1_000,
      });

      await expect(
        store.renderCreditsSince(USER_A.id, "2026-11-01T00:00:00.000Z"),
      ).resolves.toBe(500);
    } finally {
      await supabase.close();
    }
  });
});
