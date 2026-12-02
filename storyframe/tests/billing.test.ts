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

function event(
  type: string,
  data: Record<string, unknown>,
  id: string = randomUUID(),
  createdAt = new Date().toISOString(),
  livemode = false,
): string {
  return JSON.stringify({
    id: `evt_${id}`,
    type,
    created_at: createdAt,
    livemode,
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
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ livemode: false });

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

  it("emails the owner once when the first payment failure arrives", async () => {
    const sent: { to: string[]; subject: string; html: string }[] = [];
    const dunner = await startTestServer({
      env: {
        RESEND_API_KEY: "re_test",
        RESEND_FROM_EMAIL: "StoryFrame <billing@example.com>",
      },
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ id: "email-dunning" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });
    try {
      const checkout = await subscribe(dunner);
      await postWebhook(
        dunner,
        event("checkout.session.completed", {
          providerSessionId: `fake_cs_${checkout.checkout.id}`,
        }),
      );
      const subscriptionId = String(
        dunner.supabase.billingSubscriptions[0]?.provider_subscription_id,
      );

      expect(
        (
          await postWebhook(
            dunner,
            event("invoice.payment_failed", { providerSubscriptionId: subscriptionId }),
          )
        ).status,
      ).toBe(200);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        to: [USER_A.email],
        subject: "Action needed: your StoryFrame payment failed",
      });
      expect(sent[0]?.html).toContain("StoryFrame Creator subscription");
      expect(sent[0]?.html).toContain("https://storyframe.test/app?billing=past_due");

      // A second failed invoice while already past due must not repeat the mail.
      expect(
        (
          await postWebhook(
            dunner,
            event("invoice.payment_failed", { providerSubscriptionId: subscriptionId }),
          )
        ).status,
      ).toBe(200);
      expect(sent).toHaveLength(1);
    } finally {
      await dunner.close();
    }
  });

  it("records past due without a dunning email when Resend is not configured", async () => {
    const checkout = await subscribe(app);
    await postWebhook(
      app,
      event("checkout.session.completed", {
        providerSessionId: `fake_cs_${checkout.checkout.id}`,
      }),
    );
    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);
    const failed = await postWebhook(
      app,
      event("invoice.payment_failed", { providerSubscriptionId: subscriptionId }),
    );
    expect(failed.status).toBe(200);
    const response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("past_due");
  });

  it("keeps the past-due state when the dunning notice fails", async () => {
    const failing = await startTestServer({
      env: {
        RESEND_API_KEY: "re_test",
        RESEND_FROM_EMAIL: "StoryFrame <billing@example.com>",
      },
      fetchImpl: (async () => new Response("mail unavailable", { status: 500 })) as typeof fetch,
    });
    try {
      const checkout = await subscribe(failing);
      await postWebhook(
        failing,
        event("checkout.session.completed", {
          providerSessionId: `fake_cs_${checkout.checkout.id}`,
        }),
      );
      const subscriptionId = String(failing.supabase.billingSubscriptions[0]?.provider_subscription_id);
      const failed = await postWebhook(
        failing,
        event("invoice.payment_failed", { providerSubscriptionId: subscriptionId }),
      );
      expect(failed.status).toBe(200);
      const response = await apiRequest(failing.url, "/api/billing/subscription");
      expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("past_due");
    } finally {
      await failing.close();
    }
  });

  it("refuses a customer portal when the selected provider has none", async () => {
    const checkout = await subscribe(app);
    await postWebhook(
      app,
      event("checkout.session.completed", {
        providerSessionId: `fake_cs_${checkout.checkout.id}`,
      }),
    );
    const response = await apiRequest(
      app.url,
      "/api/billing/portal",
      { method: "POST" },
      USER_A.token,
    );
    expect(response.status).toBe(409);
    expect((await response.json()) as { error?: { code?: string } }).toMatchObject({
      error: { code: "BILLING_PORTAL_UNAVAILABLE" },
    });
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

  it("does not let events from another provider mode mutate a subscription", async () => {
    const originalAt = "2026-11-01T00:00:00.000Z";
    const base = {
      plan_id: "creator",
      term: "month",
      status: "active",
      seats: 1,
      current_period_start: originalAt,
      current_period_end: "2026-12-01T00:00:00.000Z",
      cancel_at_period_end: false,
      provider: "fake",
      provider_customer_id: null,
      created_at: originalAt,
      updated_at: originalAt,
    };
    app.supabase.billingSubscriptions.push(
      {
        ...base,
        owner_id: USER_A.id,
        livemode: true,
        provider_subscription_id: "fake_sub_mode_live",
      },
      {
        ...base,
        owner_id: USER_B.id,
        livemode: false,
        provider_subscription_id: "fake_sub_mode_test",
      },
    );

    const testEvents = [
      event(
        "invoice.payment_failed",
        { providerSubscriptionId: "fake_sub_mode_live" },
        "mode-test-failure",
        "2026-11-30T13:00:00.000Z",
        false,
      ),
      event(
        "customer.subscription.updated",
        {
          providerSubscriptionId: "fake_sub_mode_live",
          subscriptionStatus: "past_due",
          cancelAtPeriodEnd: true,
        },
        "mode-test-update",
        "2026-11-30T13:10:00.000Z",
        false,
      ),
      event(
        "customer.subscription.deleted",
        { providerSubscriptionId: "fake_sub_mode_live" },
        "mode-test-delete",
        "2026-11-30T13:20:00.000Z",
        false,
      ),
    ];
    for (const raw of testEvents) {
      const response = await postWebhook(app, raw);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ processed: true, duplicate: false });
    }
    expect(
      app.supabase.billingSubscriptions.find(
        (row) => row.provider_subscription_id === "fake_sub_mode_live",
      ),
    ).toMatchObject({
      status: "active",
      cancel_at_period_end: false,
      updated_at: originalAt,
      livemode: true,
    });

    const liveEventForTest = event(
      "customer.subscription.updated",
      {
        providerSubscriptionId: "fake_sub_mode_test",
        subscriptionStatus: "past_due",
      },
      "mode-live-on-test",
      "2026-11-30T14:00:00.000Z",
      true,
    );
    expect((await postWebhook(app, liveEventForTest)).status).toBe(200);
    expect(
      app.supabase.billingSubscriptions.find(
        (row) => row.provider_subscription_id === "fake_sub_mode_test",
      ),
    ).toMatchObject({ status: "active", livemode: false });

    const liveEvent = event(
      "customer.subscription.updated",
      {
        providerSubscriptionId: "fake_sub_mode_live",
        subscriptionStatus: "past_due",
      },
      "mode-live-on-live",
      "2026-11-30T14:10:00.000Z",
      true,
    );
    expect((await postWebhook(app, liveEvent)).status).toBe(200);
    expect(
      app.supabase.billingSubscriptions.find(
        (row) => row.provider_subscription_id === "fake_sub_mode_live",
      ),
    ).toMatchObject({ status: "past_due", livemode: true });
  });

  it("does not complete a live checkout from a test-mode event", async () => {
    const createdAt = "2026-11-01T00:00:00.000Z";
    const sessionId = "fake_cs_mode_live";
    app.supabase.billingCheckouts.push({
      id: "33333333-3333-4333-8333-333333333333",
      owner_id: USER_A.id,
      plan_id: "creator",
      term: "month",
      seats: 1,
      amount_usd: 29,
      status: "pending",
      provider: "fake",
      livemode: true,
      provider_session_id: sessionId,
      idempotency_key: "mode-live-checkout",
      expires_at: "2026-12-01T00:00:00.000Z",
      created_at: createdAt,
      completed_at: null,
    });

    const testEvent = event(
      "checkout.session.completed",
      { providerSessionId: sessionId },
      "mode-checkout-test",
      "2026-11-30T13:00:00.000Z",
      false,
    );
    expect((await postWebhook(app, testEvent)).status).toBe(200);
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ status: "pending" });
    expect(app.supabase.billingSubscriptions).toHaveLength(0);

    const liveEvent = event(
      "checkout.session.completed",
      { providerSessionId: sessionId },
      "mode-checkout-live",
      "2026-11-30T14:00:00.000Z",
      true,
    );
    expect((await postWebhook(app, liveEvent)).status).toBe(200);
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ status: "completed" });
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      provider: "fake",
      livemode: true,
      status: "active",
    });
  });

  it("does not move a canceled subscription back to past_due from a late payment failure", async () => {
    const checkout = await subscribe(app);
    const completed = event(
      "checkout.session.completed",
      { providerSessionId: `fake_cs_${checkout.checkout.id}` },
      "late-failure-checkout",
      "2026-11-30T12:00:00.000Z",
    );
    expect((await postWebhook(app, completed)).status).toBe(200);
    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);

    const deleted = event(
      "customer.subscription.deleted",
      { providerSubscriptionId: subscriptionId },
      "late-failure-deleted",
      "2026-11-30T13:00:00.000Z",
    );
    expect((await postWebhook(app, deleted)).status).toBe(200);

    // Delivered after cancellation but created before it.
    const late = event(
      "invoice.payment_failed",
      { providerSubscriptionId: subscriptionId },
      "late-failure-event",
      "2026-11-30T12:30:00.000Z",
    );
    expect((await postWebhook(app, late)).status).toBe(200);
    let response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("canceled");

    // A failure created after cancellation must not resurrect it either.
    const after = event(
      "invoice.payment_failed",
      { providerSubscriptionId: subscriptionId },
      "after-cancel-failure",
      "2026-11-30T14:00:00.000Z",
    );
    expect((await postWebhook(app, after)).status).toBe(200);
    response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription?.status).toBe("canceled");
  });

  it("keeps newer subscription state when older events arrive late", async () => {
    const checkout = await subscribe(app);
    const completed = event(
      "checkout.session.completed",
      { providerSessionId: `fake_cs_${checkout.checkout.id}` },
      "stale-order-checkout",
      "2026-11-30T12:00:00.000Z",
    );
    expect((await postWebhook(app, completed)).status).toBe(200);
    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);

    const newer = event(
      "customer.subscription.updated",
      {
        providerSubscriptionId: subscriptionId,
        subscriptionStatus: "active",
        cancelAtPeriodEnd: false,
        currentPeriodStart: "2026-11-30T14:00:00.000Z",
        currentPeriodEnd: "2026-12-30T14:00:00.000Z",
      },
      "newer-update",
      "2026-11-30T14:00:00.000Z",
    );
    expect((await postWebhook(app, newer)).status).toBe(200);

    const staleFailure = event(
      "invoice.payment_failed",
      { providerSubscriptionId: subscriptionId },
      "stale-failure",
      "2026-11-30T13:00:00.000Z",
    );
    expect((await postWebhook(app, staleFailure)).status).toBe(200);

    const staleUpdate = event(
      "customer.subscription.updated",
      {
        providerSubscriptionId: subscriptionId,
        subscriptionStatus: "past_due",
        cancelAtPeriodEnd: true,
      },
      "stale-update",
      "2026-11-30T13:30:00.000Z",
    );
    expect((await postWebhook(app, staleUpdate)).status).toBe(200);

    const response = await apiRequest(app.url, "/api/billing/subscription");
    expect(((await response.json()) as BillingStateResponse).subscription).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodStart: "2026-11-30T14:00:00.000Z",
      currentPeriodEnd: "2026-12-30T14:00:00.000Z",
    });
  });

  it("processes only one of two concurrent duplicate deliveries", async () => {
    const checkout = await subscribe(app);
    const completed = event(
      "checkout.session.completed",
      { providerSessionId: `fake_cs_${checkout.checkout.id}` },
      "concurrent-checkout",
      "2026-11-30T12:00:00.000Z",
    );
    expect((await postWebhook(app, completed)).status).toBe(200);
    const subscriptionId = String(app.supabase.billingSubscriptions[0]?.provider_subscription_id);

    const raw = event(
      "customer.subscription.updated",
      {
        providerSubscriptionId: subscriptionId,
        subscriptionStatus: "past_due",
        cancelAtPeriodEnd: false,
      },
      "concurrent-update",
      "2026-11-30T14:00:00.000Z",
    );
    const [first, second] = await Promise.all([postWebhook(app, raw), postWebhook(app, raw)]);
    const bodies = (await Promise.all([first.json(), second.json()])) as {
      processed: boolean;
      duplicate: boolean;
    }[];
    expect(bodies.filter((body) => body.duplicate === false)).toHaveLength(1);
    expect(
      app.supabase.billingEvents.filter((row) => row.provider_event_id === "evt_concurrent-update"),
    ).toHaveLength(1);
    expect(
      app.supabase.billingEvents.find((row) => row.provider_event_id === "evt_concurrent-update")
        ?.processed_at,
    ).not.toBeNull();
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

describe("billing webhook concurrency", () => {
  type SubscriptionRow = Parameters<BillingStore["updateSubscriptionIfNewer"]>[0];

  async function startRaceHarness(
    providerSubscriptionId: string,
    hooks: {
      beforeConditionalWrite?: (row: SubscriptionRow) => Promise<void>;
      afterConditionalWrite?: (row: SubscriptionRow) => void;
      afterCanceled?: () => void;
    } = {},
  ) {
    const supabase = await startFakeSupabase();
    const originalAt = "2026-11-01T00:00:00.000Z";
    supabase.billingSubscriptions.push({
      owner_id: USER_A.id,
      plan_id: "creator",
      term: "month",
      status: "active",
      seats: 1,
      current_period_start: originalAt,
      current_period_end: "2026-12-01T00:00:00.000Z",
      cancel_at_period_end: false,
      provider: "fake",
      livemode: false,
      provider_customer_id: null,
      provider_subscription_id: providerSubscriptionId,
      created_at: originalAt,
      updated_at: originalAt,
    });
    const supabaseStore = createSupabaseBillingStore({
      url: supabase.url,
      serviceRoleKey: SERVICE_ROLE_KEY,
      timeoutMs: 5000,
    });
    const conditionalWrite = vi.fn(
      supabaseStore.updateSubscriptionIfNewer.bind(supabaseStore),
    );
    let reads = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    const store: BillingStore = {
      ...supabaseStore,
      // Both handlers must read the subscription before either can write, so
      // the tests exercise the database condition rather than the read guard.
      async findSubscriptionByProviderId(id) {
        const row = await supabaseStore.findSubscriptionByProviderId(id);
        reads += 1;
        if (reads === 2) releaseReads();
        await bothRead;
        return row;
      },
      async upsertSubscription(row) {
        await supabaseStore.upsertSubscription(row);
        if (row.status === "canceled") hooks.afterCanceled?.();
      },
      async updateSubscriptionIfNewer(row) {
        await hooks.beforeConditionalWrite?.(row);
        const applied = await conditionalWrite(row);
        hooks.afterConditionalWrite?.(row);
        return applied;
      },
    };
    const service = createBillingService({
      store,
      plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
      provider: createFakeBillingProvider({
        webhookSecret: SECRET,
        checkoutBaseUrl: "https://storyframe.test",
      }),
      webhookSecret: SECRET,
    });
    return { supabase, service, conditionalWrite, close: () => supabase.close() };
  }

  it("returns a retryable error when another delivery already owns the event", async () => {
    let release!: () => void;
    const bothChecked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let checks = 0;
    let recorded = false;
    const existing = {
      ownerId: USER_A.id,
      planId: "creator" as const,
      term: "month" as const,
      status: "active" as const,
      seats: 1,
      currentPeriodStart: "2026-11-01T00:00:00.000Z",
      currentPeriodEnd: "2026-12-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      provider: "fake",
      livemode: false,
      providerCustomerId: null,
      providerSubscriptionId: "fake_sub_race",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const store: BillingStore = {
      getSubscription: vi.fn(async () => existing),
      findSubscriptionByProviderId: vi.fn(async () => existing),
      findCheckout: vi.fn(async () => null),
      findCheckoutByKey: vi.fn(async () => null),
      findCheckoutByProviderSession: vi.fn(async () => null),
      listPendingCheckouts: vi.fn(async () => []),
      recordOrphanedProviderSubscription: vi.fn(async () => undefined),
      isOrphanedProviderSubscription: vi.fn(async () => false),
      createCheckout: vi.fn(async (checkout) => checkout),
      completeCheckout: vi.fn(async () => true),
      upsertSubscription: vi.fn(async () => undefined),
      updateSubscriptionIfNewer: vi.fn(async () => true),
      recordEvent: vi.fn(async () => {
        if (recorded) return false;
        recorded = true;
        return true;
      }),
      claimEvent: vi.fn(async () => false),
      eventProcessed: vi.fn(async () => {
        checks += 1;
        if (checks === 2) release();
        await bothChecked;
        return false;
      }),
      markEventProcessed: vi.fn(async () => undefined),
      listSubscriptions: vi.fn(async () => ({ rows: [], nextOwnerId: null })),
      renderCreditsSince: vi.fn(async () => 0),
    };
    const service = createBillingService({
      store,
      plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
      provider: createFakeBillingProvider({
        webhookSecret: SECRET,
        checkoutBaseUrl: "https://storyframe.test",
      }),
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      id: "evt_concurrent_race",
      type: "customer.subscription.updated",
      created_at: "2026-11-30T14:00:00.000Z",
      data: {
        providerSubscriptionId: "fake_sub_race",
        subscriptionStatus: "past_due",
      },
    });

    // Both deliveries pass the processed check; the event row and the claim
    // must let exactly one apply the state.
    const results = await Promise.allSettled([
      service.handleWebhook(raw, signature(raw)),
      service.handleWebhook(raw, signature(raw)),
    ]);
    expect(store.updateSubscriptionIfNewer).toHaveBeenCalledTimes(1);
    expect(store.markEventProcessed).toHaveBeenCalledTimes(1);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({
      status: 503,
      code: "BILLING_EVENT_IN_PROGRESS",
    });
  });

  it("reclaims an unprocessed event after its lease expires", async () => {
    const existing = {
      ownerId: USER_A.id,
      planId: "creator" as const,
      term: "month" as const,
      status: "active" as const,
      seats: 1,
      currentPeriodStart: "2026-11-01T00:00:00.000Z",
      currentPeriodEnd: "2026-12-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      provider: "fake",
      livemode: false,
      providerCustomerId: null,
      providerSubscriptionId: "fake_sub_stuck",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const store: BillingStore = {
      getSubscription: vi.fn(async () => existing),
      findSubscriptionByProviderId: vi.fn(async () => existing),
      findCheckout: vi.fn(async () => null),
      findCheckoutByKey: vi.fn(async () => null),
      findCheckoutByProviderSession: vi.fn(async () => null),
      listPendingCheckouts: vi.fn(async () => []),
      recordOrphanedProviderSubscription: vi.fn(async () => undefined),
      isOrphanedProviderSubscription: vi.fn(async () => false),
      createCheckout: vi.fn(async (checkout) => checkout),
      completeCheckout: vi.fn(async () => true),
      upsertSubscription: vi.fn(async () => undefined),
      updateSubscriptionIfNewer: vi.fn(async () => true),
      recordEvent: vi.fn(async () => false),
      claimEvent: vi.fn(async () => true),
      eventProcessed: vi.fn(async () => false),
      markEventProcessed: vi.fn(async () => undefined),
      listSubscriptions: vi.fn(async () => ({ rows: [], nextOwnerId: null })),
      renderCreditsSince: vi.fn(async () => 0),
    };
    const service = createBillingService({
      store,
      plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
      provider: createFakeBillingProvider({
        webhookSecret: SECRET,
        checkoutBaseUrl: "https://storyframe.test",
      }),
      webhookSecret: SECRET,
      now: () => Date.parse("2026-11-30T15:00:00.000Z"),
    });
    const raw = JSON.stringify({
      id: "evt_stuck_event",
      type: "customer.subscription.updated",
      created_at: "2026-11-30T14:00:00.000Z",
      data: {
        providerSubscriptionId: "fake_sub_stuck",
        subscriptionStatus: "past_due",
      },
    });

    await expect(service.handleWebhook(raw, signature(raw))).resolves.toEqual({
      processed: true,
      duplicate: false,
    });
    expect(store.claimEvent).toHaveBeenCalledWith(
      "evt_stuck_event",
      "2026-11-30T14:55:00.000Z",
      "2026-11-30T15:00:00.000Z",
    );
    expect(store.updateSubscriptionIfNewer).toHaveBeenCalledTimes(1);
  });

  it("does not let an older event overwrite a newer one that won the race", async () => {
    const olderAt = "2026-11-30T13:00:00.000Z";
    const newerAt = "2026-11-30T14:00:00.000Z";
    let releaseNewer!: () => void;
    const newerWritten = new Promise<void>((resolve) => {
      releaseNewer = resolve;
    });
    const { supabase, service, conditionalWrite, close } = await startRaceHarness(
      "fake_sub_interleaved",
      {
        beforeConditionalWrite: async (row) => {
          // Both handlers already read the old row. Hold the older write until
          // the newer one has committed, then prove the database filter stops it.
          if (row.updatedAt === olderAt) await newerWritten;
        },
        afterConditionalWrite: (row) => {
          if (row.updatedAt === newerAt) releaseNewer();
        },
      },
    );
    try {
      const newerRaw = JSON.stringify({
        id: "evt_interleave_newer",
        type: "customer.subscription.updated",
        created_at: newerAt,
        data: {
          providerSubscriptionId: "fake_sub_interleaved",
          subscriptionStatus: "past_due",
          cancelAtPeriodEnd: true,
          currentPeriodStart: newerAt,
          currentPeriodEnd: "2026-12-30T14:00:00.000Z",
        },
      });
      const olderRaw = JSON.stringify({
        id: "evt_interleave_older",
        type: "customer.subscription.updated",
        created_at: olderAt,
        data: {
          providerSubscriptionId: "fake_sub_interleaved",
          subscriptionStatus: "active",
          cancelAtPeriodEnd: false,
        },
      });

      await Promise.all([
        service.handleWebhook(newerRaw, signature(newerRaw)),
        service.handleWebhook(olderRaw, signature(olderRaw)),
      ]);

      expect(conditionalWrite).toHaveBeenCalledTimes(2);
      const stored = supabase.billingSubscriptions.find(
        (row) => row.provider_subscription_id === "fake_sub_interleaved",
      );
      expect(stored).toMatchObject({
        status: "past_due",
        cancel_at_period_end: true,
        current_period_start: newerAt,
        current_period_end: "2026-12-30T14:00:00.000Z",
        updated_at: newerAt,
      });
      expect(
        supabase.billingEvents.filter(
          (row) =>
            typeof row.provider_event_id === "string" &&
            row.provider_event_id.startsWith("evt_interleave_"),
        ),
      ).toHaveLength(2);
    } finally {
      await close();
    }
  });

  it("does not let an update newer than a racing deletion resurrect the subscription", async () => {
    const deletionAt = "2026-11-30T13:00:00.000Z";
    const updateAt = "2026-11-30T14:00:00.000Z";
    let releaseDeletion!: () => void;
    const deletionWritten = new Promise<void>((resolve) => {
      releaseDeletion = resolve;
    });
    const { supabase, service, conditionalWrite, close } = await startRaceHarness(
      "fake_sub_deletion_race",
      {
        beforeConditionalWrite: async () => {
          // The deletion commits first even though the update event is newer.
          await deletionWritten;
        },
        afterCanceled: () => releaseDeletion(),
      },
    );
    try {
      const deletionRaw = JSON.stringify({
        id: "evt_deletion_race",
        type: "customer.subscription.deleted",
        created_at: deletionAt,
        data: { providerSubscriptionId: "fake_sub_deletion_race" },
      });
      const updateRaw = JSON.stringify({
        id: "evt_update_race",
        type: "customer.subscription.updated",
        created_at: updateAt,
        data: {
          providerSubscriptionId: "fake_sub_deletion_race",
          subscriptionStatus: "active",
          cancelAtPeriodEnd: false,
        },
      });

      await Promise.all([
        service.handleWebhook(deletionRaw, signature(deletionRaw)),
        service.handleWebhook(updateRaw, signature(updateRaw)),
      ]);

      expect(conditionalWrite).toHaveBeenCalledTimes(1);
      const stored = supabase.billingSubscriptions.find(
        (row) => row.provider_subscription_id === "fake_sub_deletion_race",
      );
      expect(stored).toMatchObject({
        status: "canceled",
        updated_at: deletionAt,
      });
      expect(supabase.billingEvents.map((row) => row.provider_event_id)).toEqual(
        expect.arrayContaining(["evt_deletion_race", "evt_update_race"]),
      );
    } finally {
      await close();
    }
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
        livemode: false,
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
      updateSubscriptionIfNewer: vi.fn(async () => true),
      recordEvent: vi.fn(async () => true),
      claimEvent: vi.fn(async () => false),
      eventProcessed: vi.fn(async () => false),
      markEventProcessed: vi.fn(async () => undefined),
      listSubscriptions: vi.fn(async () => ({ rows: [], nextOwnerId: null })),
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

describe("billing subscription enumeration", () => {
  function subscription(
    ownerId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      owner_id: ownerId,
      plan_id: "creator",
      term: "month",
      status: "active",
      seats: 1,
      current_period_start: "2026-11-01T00:00:00.000Z",
      current_period_end: "2026-12-01T00:00:00.000Z",
      cancel_at_period_end: false,
      provider: "stripe",
      livemode: false,
      provider_customer_id: null,
      provider_subscription_id: `sub_${ownerId}`,
      created_at: "2026-11-01T00:00:00.000Z",
      updated_at: "2026-11-01T00:00:00.000Z",
      ...overrides,
    };
  }

  function storeFor(url: string) {
    return createSupabaseBillingStore({
      url,
      serviceRoleKey: SERVICE_ROLE_KEY,
      timeoutMs: 1_000,
    });
  }

  it("pages by owner id without gaps or repeats", async () => {
    const supabase = await startFakeSupabase();
    try {
      // Inserted out of order: page order must come from the cursor, not storage order.
      const owners = [
        "00000000-0000-4000-8000-00000000000e",
        "00000000-0000-4000-8000-000000000002",
        "00000000-0000-4000-8000-00000000000a",
        "00000000-0000-4000-8000-000000000001",
        "00000000-0000-4000-8000-000000000007",
      ];
      for (const owner of owners) supabase.billingSubscriptions.push(subscription(owner));
      const store = storeFor(supabase.url);
      const expected = [...owners].sort();

      const first = await store.listSubscriptions({ limit: 2 });
      expect(first.rows.map((row) => row.ownerId)).toEqual(expected.slice(0, 2));
      expect(first.nextOwnerId).toBe(expected[1]);

      const second = await store.listSubscriptions({ after: first.nextOwnerId!, limit: 2 });
      expect(second.rows.map((row) => row.ownerId)).toEqual(expected.slice(2, 4));
      expect(second.nextOwnerId).toBe(expected[3]);

      const last = await store.listSubscriptions({ after: second.nextOwnerId!, limit: 2 });
      expect(last.rows.map((row) => row.ownerId)).toEqual(expected.slice(4));
      expect(last.nextOwnerId).toBeNull();
    } finally {
      await supabase.close();
    }
  });

  it("hands out a cursor on a full page and an empty page after it", async () => {
    const supabase = await startFakeSupabase();
    try {
      const owners = [
        "00000000-0000-4000-8000-000000000004",
        "00000000-0000-4000-8000-000000000003",
        "00000000-0000-4000-8000-000000000002",
        "00000000-0000-4000-8000-000000000001",
      ];
      for (const owner of owners) supabase.billingSubscriptions.push(subscription(owner));
      const store = storeFor(supabase.url);
      const expected = [...owners].sort();

      const first = await store.listSubscriptions({ limit: 2 });
      const second = await store.listSubscriptions({ after: first.nextOwnerId!, limit: 2 });
      expect(second.rows.map((row) => row.ownerId)).toEqual(expected.slice(2));
      expect(second.nextOwnerId).toBe(expected[3]);

      const empty = await store.listSubscriptions({ after: second.nextOwnerId!, limit: 2 });
      expect(empty.rows).toEqual([]);
      expect(empty.nextOwnerId).toBeNull();
    } finally {
      await supabase.close();
    }
  });

  it("filters a page by provider and provider mode", async () => {
    const supabase = await startFakeSupabase();
    try {
      const live = "00000000-0000-4000-8000-0000000000a1";
      const test = "00000000-0000-4000-8000-0000000000a2";
      const fake = "00000000-0000-4000-8000-0000000000a3";
      supabase.billingSubscriptions.push(
        subscription(live, { livemode: true }),
        subscription(test),
        subscription(fake, { provider: "fake" }),
      );
      const store = storeFor(supabase.url);

      const livePage = await store.listSubscriptions({ provider: "stripe", livemode: true });
      expect(livePage.rows.map((row) => row.ownerId)).toEqual([live]);
      expect(livePage.rows[0]).toMatchObject({ provider: "stripe", livemode: true });

      const testPage = await store.listSubscriptions({ provider: "stripe", livemode: false });
      expect(testPage.rows.map((row) => row.ownerId)).toEqual([test]);

      await expect(store.listSubscriptions({ provider: "fake", livemode: true })).resolves.toEqual({
        rows: [],
        nextOwnerId: null,
      });
    } finally {
      await supabase.close();
    }
  });

  it("rejects an invalid page request before reading", async () => {
    const supabase = await startFakeSupabase();
    try {
      const store = storeFor(supabase.url);
      for (const input of [
        { after: "not-an-owner-id" },
        { limit: 0 },
        { limit: 201 },
        { limit: 1.5 },
        { provider: "   " },
      ]) {
        await expect(store.listSubscriptions(input)).rejects.toMatchObject({
          status: 400,
          code: "INVALID_BILLING_PAGE",
        });
      }
    } finally {
      await supabase.close();
    }
  });
});
