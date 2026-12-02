import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BillingCheckoutResponse, BillingStateResponse } from "../shared/billing-contract";
import { createStripeBillingProvider } from "../server/stripe-billing";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/account-contract";
import { USER_A } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Stripe is a local fetch stub. No Stripe account is called and no card
// can be charged by these tests. Supabase and R2 are the local fakes.

const STRIPE_CHECKOUT = "https://api.stripe.com/v1/checkout/sessions";
const STRIPE_SESSION = "https://api.stripe.com/v1/checkout/sessions/cs_test_123";
const STRIPE_SUBSCRIPTIONS = "https://api.stripe.com/v1/subscriptions/";
const STRIPE_SUBSCRIPTION = `${STRIPE_SUBSCRIPTIONS}sub_test_123`;
const STRIPE_URL = "https://checkout.stripe.com/c/pay/cs_test_123";
const WEBHOOK_SECRET = "whsec_test_only";

interface StripeCall {
  url: string;
  method: string;
  authorization: string | null;
  idempotencyKey: string | null;
  body: string;
}

function stubStripe(
  status = 200,
  subscriptionStatus = status,
  sessionStatus: "open" | "complete" | "expired" = "open",
  livemode = false,
): { calls: StripeCall[]; fetchImpl: typeof fetch } {
  const calls: StripeCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(STRIPE_SUBSCRIPTIONS)) {
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        idempotencyKey: headers.get("idempotency-key"),
        body: String(init?.body ?? ""),
      });
      if (subscriptionStatus !== 200) {
        return new Response(JSON.stringify({ error: { message: "stubbed refusal" } }), {
          status: subscriptionStatus,
          headers: { "Content-Type": "application/json" },
        });
      }
      const immediatelyCanceled = (init?.method ?? "GET") === "DELETE";
      // 2025-03-31.basil shape: billing periods live on the subscription item.
      return new Response(
        JSON.stringify({
          id: decodeURIComponent(url.slice(STRIPE_SUBSCRIPTIONS.length)),
          object: "subscription",
          status: immediatelyCanceled ? "canceled" : "active",
          cancel_at_period_end: !immediatelyCanceled,
          items: {
            object: "list",
            data: [
              {
                id: "si_test_123",
                object: "subscription_item",
                current_period_start: 1_799_000_000,
                current_period_end: 1_800_000_000,
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === `${STRIPE_SESSION}/expire`) {
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        idempotencyKey: headers.get("idempotency-key"),
        body: String(init?.body ?? ""),
      });
      return new Response(
        JSON.stringify({ id: "cs_test_123", object: "checkout.session", status: "expired" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === STRIPE_CHECKOUT || url === STRIPE_SESSION) {
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        idempotencyKey: headers.get("idempotency-key"),
        body: String(init?.body ?? ""),
      });
      if (status !== 200) {
        return new Response(JSON.stringify({ error: { message: "stubbed refusal" } }), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          id: "cs_test_123",
          object: "checkout.session",
          livemode,
          url: STRIPE_URL,
          expires_at: Math.floor(Date.now() / 1000) + 1800,
          status: url === STRIPE_SESSION ? sessionStatus : "open",
          subscription: url === STRIPE_SESSION && sessionStatus === "complete" ? "sub_late" : undefined,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return fetch(input, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function stripeSignature(raw: string, secret = WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000)): string {
  const digest = createHmac("sha256", secret).update(`${at}.${raw}`, "utf8").digest("hex");
  return `t=${at},v1=${digest}`;
}

function checkoutEvent(
  rawId = "evt_stripe_checkout_1",
  type: "checkout.session.completed" | "checkout.session.async_payment_succeeded" =
    "checkout.session.completed",
  paymentStatus: "paid" | "unpaid" | "no_payment_required" = "paid",
  livemode = false,
  sessionId = "cs_test_123",
): string {
  return JSON.stringify({
    id: rawId,
    type,
    created: Math.floor(Date.now() / 1000),
    livemode,
    data: {
      object: {
        id: sessionId,
        subscription: "sub_test_123",
        customer: "cus_test_123",
        payment_status: paymentStatus,
        metadata: { owner_id: USER_A.id },
      },
    },
  });
}

function subscriptionUpdatedEvent(
  input: {
    eventId?: string;
    status?: string;
    cancelAtPeriodEnd?: boolean;
    periodStart?: number;
    periodEnd?: number;
    subscriptionId?: string;
    livemode?: boolean;
  } = {},
): string {
  return JSON.stringify({
    id: input.eventId ?? "evt_stripe_subscription_updated_1",
    type: "customer.subscription.updated",
    created: Math.floor(Date.now() / 1000),
    livemode: input.livemode ?? false,
    data: {
      object: {
        id: input.subscriptionId ?? "sub_test_123",
        object: "subscription",
        status: input.status ?? "active",
        cancel_at_period_end: input.cancelAtPeriodEnd ?? true,
        metadata: { owner_id: USER_A.id },
        items: {
          object: "list",
          data: [
            {
              id: "si_test_123",
              object: "subscription_item",
              current_period_start: input.periodStart ?? 1_799_000_000,
              current_period_end: input.periodEnd ?? 1_800_000_000,
            },
          ],
        },
      },
    },
  });
}

function subscriptionDeletedEvent(
  eventId = "evt_stripe_subscription_deleted_1",
  subscriptionId = "sub_test_123",
  livemode = false,
): string {
  return JSON.stringify({
    id: eventId,
    type: "customer.subscription.deleted",
    created: Math.floor(Date.now() / 1000),
    livemode,
    data: {
      object: { id: subscriptionId, object: "subscription", metadata: { owner_id: USER_A.id } },
    },
  });
}

async function postWebhook(app: TestApp, raw: string, signature: string): Promise<Response> {
  return fetch(`${app.url}/api/billing/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": signature },
    body: raw,
  });
}

async function startStripeApp(
  subscriptionStatus = 200,
  sessionStatus: "open" | "complete" | "expired" = "open",
  livemode = false,
): Promise<{ app: TestApp; calls: StripeCall[] }> {
  const { calls, fetchImpl } = stubStripe(200, subscriptionStatus, sessionStatus, livemode);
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

describe("Stripe billing provider", () => {
  let app: TestApp | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("creates a subscription checkout server-side and resolves replay URLs without charging", async () => {
    const started = await startStripeApp();
    app = started.app;
    const response = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as BillingCheckoutResponse;
    expect(body.checkout.checkoutUrl).toBe(STRIPE_URL);
    expect(body.checkout.amountUsd).toBe(29);

    expect(started.calls).toHaveLength(1);
    const create = started.calls[0]!;
    expect(create.method).toBe("POST");
    expect(create.authorization).toBe("Bearer sk_test_stub");
    expect(create.idempotencyKey).toBe(body.checkout.id);
    const form = new URLSearchParams(create.body);
    expect(form.get("mode")).toBe("subscription");
    expect(form.get("managed_payments[enabled]")).toBe("false");
    expect(form.get("client_reference_id")).toBe(body.checkout.id);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("2900");
    expect(form.get("line_items[0][price_data][recurring][interval]")).toBe("month");
    expect(form.get("metadata[owner_id]")).toBe(USER_A.id);
    expect(form.get("subscription_data[metadata][plan_id]")).toBe("creator");
    // The public landing page now owns `/`; Stripe must return to the workspace.
    expect(form.get("success_url")).toBe(
      `https://storyframe.test/app?billing=success&checkout=${encodeURIComponent(body.checkout.id)}`,
    );
    expect(form.get("cancel_url")).toBe("https://storyframe.test/app?billing=canceled");

    const replay = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as BillingCheckoutResponse).checkout.checkoutUrl).toBe(STRIPE_URL);
    expect(started.calls).toHaveLength(2);
    expect(started.calls[1]).toMatchObject({ method: "GET", url: STRIPE_SESSION });

    const fakeRoute = await fetch(`${app.url}/api/billing/fake-checkout/${body.checkout.id}`);
    expect(fakeRoute.status).toBe(404);
  });

  it("activates only a Stripe-signed checkout event and stores real provider ids", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-2" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const raw = checkoutEvent();
    const invalid = await postWebhook(app, raw, stripeSignature(raw, "wrong_secret"));
    expect(invalid.status).toBe(401);
    expect(app.supabase.billingSubscriptions).toHaveLength(0);

    const accepted = await postWebhook(app, raw, stripeSignature(raw));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ ok: true, processed: true, duplicate: false });

    const stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    const state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.fakeProvider).toBe(false);
    expect(state.subscription).toMatchObject({
      planId: "creator",
      status: "active",
      provider: "stripe",
    });
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      provider: "stripe",
      provider_customer_id: "cus_test_123",
      provider_subscription_id: "sub_test_123",
    });
    expect(app.supabase.billingCheckouts[0]).toMatchObject({
      provider: "stripe",
      livemode: false,
      status: "completed",
    });

    const duplicate = await postWebhook(app, raw, stripeSignature(raw));
    expect(await duplicate.json()).toMatchObject({ processed: true, duplicate: true });
    expect(app.supabase.billingSubscriptions).toHaveLength(1);
  });

  it("stores live checkout mode and completes a live subscription", async () => {
    const started = await startStripeApp(200, "open", true);
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-live-checkout-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ livemode: true });

    const raw = checkoutEvent(
      "evt_stripe_live_checkout_1",
      "checkout.session.completed",
      "paid",
      true,
    );
    const accepted = await postWebhook(app, raw, stripeSignature(raw));
    expect(accepted.status).toBe(200);
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      provider: "stripe",
      livemode: true,
      status: "active",
      provider_subscription_id: "sub_test_123",
    });
  });

  it("does not let a test-mode Stripe event mutate a live subscription", async () => {
    const started = await startStripeApp();
    app = started.app;
    const originalAt = "2026-11-01T00:00:00.000Z";
    app.supabase.billingSubscriptions.push({
      owner_id: USER_A.id,
      plan_id: "creator",
      term: "month",
      status: "active",
      seats: 1,
      current_period_start: originalAt,
      current_period_end: "2026-12-01T00:00:00.000Z",
      cancel_at_period_end: false,
      provider: "stripe",
      livemode: true,
      provider_customer_id: "cus_live_mode",
      provider_subscription_id: "sub_test_123",
      created_at: originalAt,
      updated_at: originalAt,
    });

    const testUpdate = subscriptionUpdatedEvent({
      eventId: "evt_stripe_mode_test_update",
      subscriptionId: "sub_test_123",
      status: "past_due",
      cancelAtPeriodEnd: true,
      livemode: false,
    });
    const testResponse = await postWebhook(app, testUpdate, stripeSignature(testUpdate));
    expect(testResponse.status).toBe(200);
    expect(await testResponse.json()).toMatchObject({ processed: true, duplicate: false });
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      status: "active",
      cancel_at_period_end: false,
      updated_at: originalAt,
      livemode: true,
    });

    const liveUpdate = subscriptionUpdatedEvent({
      eventId: "evt_stripe_mode_live_update",
      subscriptionId: "sub_test_123",
      status: "past_due",
      cancelAtPeriodEnd: false,
      livemode: true,
    });
    expect((await postWebhook(app, liveUpdate, stripeSignature(liveUpdate))).status).toBe(200);
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      status: "past_due",
      livemode: true,
    });

    const testDelete = subscriptionDeletedEvent(
      "evt_stripe_mode_test_delete",
      "sub_test_123",
      false,
    );
    expect((await postWebhook(app, testDelete, stripeSignature(testDelete))).status).toBe(200);
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      status: "past_due",
      livemode: true,
    });
  });

  it("holds an unpaid completed checkout until the signed async success arrives", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-async-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const completedRaw = checkoutEvent(
      "evt_stripe_checkout_async_unpaid_1",
      "checkout.session.completed",
      "unpaid",
    );
    const completed = await postWebhook(app, completedRaw, stripeSignature(completedRaw));
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ ok: true, processed: true, duplicate: false });

    let stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    let state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.subscription).toBeNull();
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ status: "pending" });
    expect(app.supabase.billingSubscriptions).toHaveLength(0);

    const asyncRaw = checkoutEvent(
      "evt_stripe_checkout_async_succeeded_1",
      "checkout.session.async_payment_succeeded",
      "paid",
    );
    const accepted = await postWebhook(app, asyncRaw, stripeSignature(asyncRaw));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ ok: true, processed: true, duplicate: false });

    stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({
      planId: "creator",
      status: "active",
      provider: "stripe",
    });
    expect(app.supabase.billingCheckouts[0]).toMatchObject({ status: "completed" });
    expect(app.supabase.billingSubscriptions).toHaveLength(1);

    const duplicate = await postWebhook(app, asyncRaw, stripeSignature(asyncRaw));
    expect(await duplicate.json()).toMatchObject({ processed: true, duplicate: true });
    expect(app.supabase.billingSubscriptions).toHaveLength(1);
  });

  it("creates a customer-portal session for the stored provider customer", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.stripe.com/v1/billing_portal/sessions");
      expect(init?.method).toBe("POST");
      const form = new URLSearchParams(String(init?.body));
      expect(form.get("customer")).toBe("cus_test_123");
      expect(form.get("return_url")).toBe("https://storyframe.test/app?billing=past_due");
      return new Response(
        JSON.stringify({ id: "bps_test_123", url: "https://billing.stripe.com/p/session/test" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const session = await provider.createPortalSession!({
      providerCustomerId: "cus_test_123",
      returnUrl: "https://storyframe.test/app?billing=past_due",
    });
    expect(session.url).toBe("https://billing.stripe.com/p/session/test");
  });

  it("normalizes invoice and subscription events to provider ids", () => {
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
    });
    const failedRaw = JSON.stringify({
      id: "evt_stripe_invoice_1",
      type: "invoice.payment_failed",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: {
        object: {
          id: "in_test_123",
          subscription: "sub_test_123",
          parent: { subscription_details: { metadata: { owner_id: USER_A.id } } },
        },
      },
    });
    const failed = provider.verifyWebhook(failedRaw, stripeSignature(failedRaw));
    expect(failed).toMatchObject({
      id: "evt_stripe_invoice_1",
      type: "invoice.payment_failed",
      livemode: false,
      data: { providerSubscriptionId: "sub_test_123", ownerId: USER_A.id },
    });

    const checkoutRaw = checkoutEvent();
    const checkout = provider.verifyWebhook(checkoutRaw, stripeSignature(checkoutRaw));
    expect(checkout.livemode).toBe(false);
    expect(checkout.data.ownerId).toBe(USER_A.id);

    const missingModeRaw = JSON.stringify({
      id: "evt_stripe_missing_mode_1",
      type: "invoice.payment_failed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "in_test_missing_mode", subscription: "sub_test_123" } },
    });
    expect(() =>
      provider.verifyWebhook(missingModeRaw, stripeSignature(missingModeRaw)),
    ).toThrow(/livemode flag/);

    // 2025-03-31.basil moved the subscription under the invoice's parent.
    const movedRaw = JSON.stringify({
      id: "evt_stripe_invoice_parent_1",
      type: "invoice.payment_failed",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: {
        object: {
          id: "in_test_124",
          parent: {
            type: "subscription_details",
            subscription_details: { subscription: "sub_test_123" },
          },
        },
      },
    });
    const moved = provider.verifyWebhook(movedRaw, stripeSignature(movedRaw));
    expect(moved.data.providerSubscriptionId).toBe("sub_test_123");

    const updatedRaw = JSON.stringify({
      id: "evt_stripe_updated_1",
      type: "customer.subscription.updated",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: {
        object: {
          id: "sub_test_123",
          object: "subscription",
          status: "past_due",
          cancel_at_period_end: true,
          current_period_start: 1_799_000_000,
          current_period_end: 1_800_000_000,
        },
      },
    });
    const updated = provider.verifyWebhook(updatedRaw, stripeSignature(updatedRaw));
    expect(updated).toMatchObject({
      type: "customer.subscription.updated",
      data: {
        providerSubscriptionId: "sub_test_123",
        subscriptionStatus: "past_due",
        cancelAtPeriodEnd: true,
        currentPeriodStart: new Date(1_799_000_000 * 1000).toISOString(),
        currentPeriodEnd: new Date(1_800_000_000 * 1000).toISOString(),
      },
    });

    // The same event on 2025-03-31.basil carries the periods on its items.
    const itemsRaw = JSON.stringify({
      id: "evt_stripe_updated_items_1",
      type: "customer.subscription.updated",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: {
        object: {
          id: "sub_test_123",
          object: "subscription",
          status: "active",
          cancel_at_period_end: false,
          items: {
            object: "list",
            data: [
              {
                id: "si_test_123",
                object: "subscription_item",
                current_period_start: 1_810_000_000,
                current_period_end: 1_840_000_000,
              },
            ],
          },
        },
      },
    });
    const itemsUpdated = provider.verifyWebhook(itemsRaw, stripeSignature(itemsRaw));
    expect(itemsUpdated).toMatchObject({
      data: {
        subscriptionStatus: "active",
        cancelAtPeriodEnd: false,
        currentPeriodStart: new Date(1_810_000_000 * 1000).toISOString(),
        currentPeriodEnd: new Date(1_840_000_000 * 1000).toISOString(),
      },
    });

    const deletedRaw = JSON.stringify({
      id: "evt_stripe_deleted_1",
      type: "customer.subscription.deleted",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { id: "sub_test_123" } },
    });
    const deleted = provider.verifyWebhook(deletedRaw, stripeSignature(deletedRaw));
    expect(deleted.data.providerSubscriptionId).toBe("sub_test_123");
  });

  it("syncs subscription updates into local status, cancellation, and period dates", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-sync-1" },
        body: JSON.stringify({ planId: "creator", term: "year", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const checkoutRaw = checkoutEvent("evt_stripe_checkout_sync_1");
    expect((await postWebhook(app, checkoutRaw, stripeSignature(checkoutRaw))).status).toBe(200);

    const scheduledRaw = subscriptionUpdatedEvent();
    expect((await postWebhook(app, scheduledRaw, stripeSignature(scheduledRaw))).status).toBe(200);
    let stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    let state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date(1_800_000_000 * 1000).toISOString(),
    });
    expect(state.usage?.renderCreditsLimit).toBe(1440);

    const pastDueRaw = subscriptionUpdatedEvent({
      eventId: "evt_stripe_subscription_past_due_1",
      status: "past_due",
      cancelAtPeriodEnd: false,
      periodStart: 1_800_000_000,
      periodEnd: 1_830_000_000,
    });
    expect((await postWebhook(app, pastDueRaw, stripeSignature(pastDueRaw))).status).toBe(200);
    stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({
      status: "past_due",
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(1_800_000_000 * 1000).toISOString(),
      currentPeriodEnd: new Date(1_830_000_000 * 1000).toISOString(),
    });

    const deletedRaw = subscriptionDeletedEvent();
    expect((await postWebhook(app, deletedRaw, stripeSignature(deletedRaw))).status).toBe(200);

    // A late update for the same subscription must not restore an entitlement.
    const lateRaw = subscriptionUpdatedEvent({ eventId: "evt_stripe_subscription_late_1" });
    expect((await postWebhook(app, lateRaw, stripeSignature(lateRaw))).status).toBe(200);
    stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.subscription).toMatchObject({ status: "canceled", cancelAtPeriodEnd: false });
  });

  it("keeps the stored subscription and stops a duplicate checkout from renewing", async () => {
    const started = await startStripeApp();
    app = started.app;
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const checkoutRow = (id: string, sessionId: string, key: string) => ({
      id,
      owner_id: USER_A.id,
      plan_id: "creator",
      term: "month",
      seats: 1,
      amount_usd: 29,
      status: "pending",
      provider: "stripe",
      provider_session_id: sessionId,
      idempotency_key: key,
      expires_at: expiresAt,
      livemode: false,
      created_at: createdAt,
      completed_at: null,
    });
    app.supabase.billingCheckouts.push(
      checkoutRow("11111111-1111-4111-8111-111111111101", "cs_first", "stripe-duplicate-first"),
      checkoutRow("11111111-1111-4111-8111-111111111102", "cs_second", "stripe-duplicate-second"),
    );

    const completed = (eventId: string, sessionId: string, subscriptionId: string) =>
      JSON.stringify({
        id: eventId,
        type: "checkout.session.completed",
        created: Math.floor(Date.now() / 1000),
        livemode: false,
        data: {
          object: { id: sessionId, subscription: subscriptionId, customer: "cus_test_123" },
        },
      });
    const firstRaw = completed("evt_stripe_duplicate_first", "cs_first", "sub_first");
    expect((await postWebhook(app, firstRaw, stripeSignature(firstRaw))).status).toBe(200);
    const secondRaw = completed("evt_stripe_duplicate_second", "cs_second", "sub_second");
    expect((await postWebhook(app, secondRaw, stripeSignature(secondRaw))).status).toBe(200);

    expect(app.supabase.billingSubscriptions).toHaveLength(1);
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      provider_subscription_id: "sub_first",
      provider_customer_id: "cus_test_123",
      status: "active",
    });
    expect(
      app.supabase.billingCheckouts.find((row) => row.provider_session_id === "cs_second"),
    ).toMatchObject({ status: "completed" });

    const cancel = started.calls.find(
      (call) => call.url === `${STRIPE_SUBSCRIPTIONS}sub_second`,
    );
    expect(cancel).toBeDefined();
    expect(cancel).toMatchObject({ method: "POST", authorization: "Bearer sk_test_stub" });
    expect(new URLSearchParams(cancel!.body).get("cancel_at_period_end")).toBe("true");
    expect(
      started.calls.some((call) => call.url === `${STRIPE_SUBSCRIPTIONS}sub_first`),
    ).toBe(false);

    // The duplicate was deliberately orphaned. Stripe's later deletion event
    // must be acknowledged, not 404 forever, even though the account exists.
    const orphanDeleted = subscriptionDeletedEvent(
      "evt_stripe_duplicate_orphan_deleted",
      "sub_second",
    );
    const orphanResponse = await postWebhook(app, orphanDeleted, stripeSignature(orphanDeleted));
    expect(orphanResponse.status).toBe(200);
    expect(await orphanResponse.json()).toMatchObject({
      ok: true,
      processed: true,
      duplicate: false,
    });
    expect(app.supabase.billingOrphanedSubscriptions).toContainEqual(
      expect.objectContaining({
        provider: "stripe",
        provider_subscription_id: "sub_second",
        reason: "duplicate_checkout",
      }),
    );

    // A subscription nobody deliberately orphaned still retries for a live
    // account because the event may simply be out of order.
    const unknownDeleted = subscriptionDeletedEvent(
      "evt_stripe_duplicate_unknown_deleted",
      "sub_never_seen",
    );
    const unknownResponse = await postWebhook(app, unknownDeleted, stripeSignature(unknownDeleted));
    expect(unknownResponse.status).toBe(404);
    expect(await unknownResponse.json()).toMatchObject({
      error: { code: "BILLING_SUBSCRIPTION_NOT_FOUND" },
    });
  });

  it("schedules cancellation with Stripe before reporting it locally", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-cancel-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const raw = checkoutEvent("evt_stripe_checkout_cancel_1");
    expect((await postWebhook(app, raw, stripeSignature(raw))).status).toBe(200);

    const canceled = await apiRequest(
      app.url,
      "/api/billing/subscription/cancel",
      { method: "POST" },
      USER_A.token,
    );
    expect(canceled.status).toBe(200);
    const body = (await canceled.json()) as {
      subscription: { status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string };
    };
    expect(body.subscription).toMatchObject({ status: "active", cancelAtPeriodEnd: true });
    expect(body.subscription.currentPeriodEnd).toBe(new Date(1_800_000_000 * 1000).toISOString());

    const call = started.calls.find((candidate) => candidate.url === STRIPE_SUBSCRIPTION);
    expect(call).toBeDefined();
    expect(call).toMatchObject({ method: "POST", authorization: "Bearer sk_test_stub" });
    expect(new URLSearchParams(call!.body).get("cancel_at_period_end")).toBe("true");

    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      cancel_at_period_end: true,
      current_period_end: new Date(1_800_000_000 * 1000).toISOString(),
    });
  });

  it("ends a past-due subscription immediately so the account can check out again", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-past-due-cancel-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const completed = checkoutEvent("evt_stripe_checkout_past_due_cancel_1");
    expect((await postWebhook(app, completed, stripeSignature(completed))).status).toBe(200);
    const pastDue = subscriptionUpdatedEvent({
      eventId: "evt_stripe_past_due_cancel_1",
      status: "past_due",
      cancelAtPeriodEnd: false,
    });
    expect((await postWebhook(app, pastDue, stripeSignature(pastDue))).status).toBe(200);

    const body = JSON.stringify({ planId: "pro", term: "month", seats: 1 });
    const blocked = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-past-due-blocked-1" },
        body,
      },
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

    expect(
      started.calls.filter((candidate) => candidate.url === STRIPE_SUBSCRIPTION),
    ).toMatchObject([{ method: "DELETE", authorization: "Bearer sk_test_stub" }]);

    const retry = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-past-due-retry-1" },
        body,
      },
      USER_A.token,
    );
    expect(retry.status).toBe(201);
  });

  it("leaves the subscription active when Stripe refuses the cancellation", async () => {
    const started = await startStripeApp(500);
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-checkout-cancel-refused-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const raw = checkoutEvent("evt_stripe_checkout_cancel_refused_1");
    expect((await postWebhook(app, raw, stripeSignature(raw))).status).toBe(200);

    const canceled = await apiRequest(
      app.url,
      "/api/billing/subscription/cancel",
      { method: "POST" },
      USER_A.token,
    );
    expect(canceled.status).toBe(502);
    expect(app.supabase.billingSubscriptions[0]).toMatchObject({
      status: "active",
      cancel_at_period_end: false,
    });
  });

  it("expires an open checkout before deleting the account", async () => {
    const started = await startStripeApp();
    app = started.app;
    const checkoutResponse = await apiRequest(
      app.url,
      "/api/billing/checkout",
      {
        method: "POST",
        headers: { "Idempotency-Key": "stripe-delete-open-checkout-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      },
      USER_A.token,
    );
    expect(checkoutResponse.status).toBe(201);

    const deleted = await apiRequest(
      app.url,
      "/api/account/delete",
      {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      },
      USER_A.token,
    );
    expect(await deleted.json()).toEqual({ ok: true, deleted: true });
    expect(
      started.calls.some(
        (call) => call.url === `${STRIPE_SESSION}/expire` && call.method === "POST",
      ),
    ).toBe(true);
    expect(app.supabase.billingCheckouts).toHaveLength(0);
    expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(401);
  });

  it("cancels a subscription discovered by a checkout that completed during deletion", async () => {
    const started = await startStripeApp(200, "complete");
    app = started.app;
    expect(
      (
        await apiRequest(
          app.url,
          "/api/billing/checkout",
          {
            method: "POST",
            headers: { "Idempotency-Key": "stripe-delete-completed-checkout-1" },
            body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
          },
          USER_A.token,
        )
      ).status,
    ).toBe(201);

    const deleted = await apiRequest(
      app.url,
      "/api/account/delete",
      {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      },
      USER_A.token,
    );
    expect(await deleted.json()).toEqual({ ok: true, deleted: true });
    expect(
      started.calls.some(
        (call) =>
          call.url === `${STRIPE_SUBSCRIPTIONS}sub_late` &&
          call.method === "POST" &&
          call.body.includes("cancel_at_period_end=true"),
      ),
    ).toBe(true);
    expect(started.calls.some((call) => call.url === `${STRIPE_SESSION}/expire`)).toBe(false);
    expect(app.supabase.billingOrphanedSubscriptions).toContainEqual(
      expect.objectContaining({
        provider: "stripe",
        provider_subscription_id: "sub_late",
        reason: "deletion_late_checkout",
      }),
    );
  });

  it("fails closed when Stripe refuses checkout creation", async () => {
    const { fetchImpl } = stubStripe(500);
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl,
    });
    await expect(
      provider.createCheckout({
        checkoutId: "11111111-1111-4111-8111-111111111111",
        ownerId: USER_A.id,
        planId: "creator",
        planName: "Creator",
        term: "month",
        seats: 1,
        amountUsd: 29,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        idempotencyKey: "billing-stripe-refused-1",
      }),
    ).rejects.toMatchObject({ code: "BILLING_PROVIDER_FAILED" });
  });

  it("rejects an old Stripe signature timestamp", async () => {
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      now: () => 1_800_000_000_000,
    });
    const raw = checkoutEvent();
    const old = stripeSignature(raw, WEBHOOK_SECRET, 1_799_999_000);
    expect(() => provider.verifyWebhook(raw, old)).toThrow(/timestamp is outside/);
  });
});

describe("Stripe read retries", () => {
  function providerFor(
    fetchImpl: typeof fetch,
    options: { retryDelaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    return createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: WEBHOOK_SECRET,
      appOrigin: "https://storyframe.test",
      timeoutMs: 1000,
      fetchImpl,
      ...options,
    });
  }

  function subscriptionResponse(): Response {
    return new Response(
      JSON.stringify({
        id: "sub_test_retry",
        object: "subscription",
        status: "active",
        livemode: false,
        cancel_at_period_end: false,
        metadata: { plan_id: "creator", term: "month", seats: "1" },
        items: {
          object: "list",
          data: [{ current_period_start: 1_799_000_000, current_period_end: 1_800_000_000 }],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  it("retries a read-only 429 with backoff and normalizes the result", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 })
        : subscriptionResponse();
    }) as unknown as typeof fetch;
    const sleep = vi.fn(async () => {});

    const normalized = await providerFor(fetchImpl, {
      retryDelaysMs: [25, 50],
      sleep,
    }).retrieveSubscription!("sub_test_retry");

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(25);
    expect(normalized).toEqual({
      providerSubscriptionId: "sub_test_retry",
      livemode: false,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(1_799_000_000 * 1000).toISOString(),
      currentPeriodEnd: new Date(1_800_000_000 * 1000).toISOString(),
      planId: "creator",
      term: "month",
      seats: 1,
    });
  });

  it("retries 5xx up to the default backoff and then reports the refusal", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "unavailable" } }), { status: 503 }),
    ) as unknown as typeof fetch;
    const sleep = vi.fn(async () => {});

    await expect(
      providerFor(fetchImpl, { sleep }).retrieveSubscription!("sub_test_retry"),
    ).rejects.toMatchObject({
      status: 502,
      code: "BILLING_PROVIDER_FAILED",
      message: expect.stringContaining("HTTP 503"),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[500], [1500]]);
  });

  it("does not retry a non-retryable read refusal", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "forbidden" } }), { status: 403 }),
    ) as unknown as typeof fetch;
    const sleep = vi.fn(async () => {});

    await expect(
      providerFor(fetchImpl, { sleep }).retrieveSubscription!("sub_test_retry"),
    ).rejects.toMatchObject({ code: "BILLING_PROVIDER_FAILED" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("never retries a write refusal", async () => {
    const { calls, fetchImpl } = stubStripe(503);

    await expect(
      providerFor(fetchImpl).createCheckout({
        checkoutId: "11111111-1111-4111-8111-111111111111",
        ownerId: USER_A.id,
        planId: "creator",
        planName: "Creator",
        term: "month",
        seats: 1,
        amountUsd: 29,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        idempotencyKey: "billing-stripe-no-retry-1",
      }),
    ).rejects.toMatchObject({ code: "BILLING_PROVIDER_FAILED" });
    expect(calls).toHaveLength(1);
  });
});
