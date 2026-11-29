import { randomUUID } from "node:crypto";
import type {
  BillingCheckout,
  BillingCheckoutRequest,
  BillingCheckoutResponse,
  BillingPlan,
  BillingPlanId,
  BillingStateResponse,
  BillingStatus,
  BillingSubscription,
  BillingTerm,
} from "../shared/billing-contract";
import { ApiError } from "./api-error";
import { findBillingPlan } from "./billing-plans";
import { signFakeWebhook, type BillingProvider, type BillingWebhookEvent } from "./fake-billing";

interface BillingSubscriptionRow {
  ownerId: string;
  planId: BillingPlanId;
  term: BillingTerm;
  status: BillingStatus;
  seats: number;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  provider: string;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BillingCheckoutRow {
  id: string;
  ownerId: string;
  planId: BillingPlanId;
  term: BillingTerm;
  seats: number;
  amountUsd: number;
  status: "pending" | "completed" | "expired";
  provider: string;
  providerSessionId: string;
  idempotencyKey: string;
  expiresAt: string;
  createdAt: string;
  completedAt: string | null;
}

export interface BillingStore {
  getSubscription(ownerId: string): Promise<BillingSubscriptionRow | null>;
  findSubscriptionByProviderId(providerSubscriptionId: string): Promise<BillingSubscriptionRow | null>;
  findCheckout(ownerId: string, checkoutId: string): Promise<BillingCheckoutRow | null>;
  findCheckoutByKey(ownerId: string, idempotencyKey: string): Promise<BillingCheckoutRow | null>;
  findCheckoutByProviderSession(providerSessionId: string): Promise<BillingCheckoutRow | null>;
  createCheckout(row: BillingCheckoutRow): Promise<BillingCheckoutRow>;
  completeCheckout(ownerId: string, checkoutId: string, completedAt: string): Promise<boolean>;
  upsertSubscription(row: BillingSubscriptionRow): Promise<void>;
  recordEvent(event: BillingWebhookEvent): Promise<boolean>;
  eventProcessed(eventId: string): Promise<boolean>;
  markEventProcessed(eventId: string, processedAt: string): Promise<void>;
  renderCreditsSince(ownerId: string, sinceIso: string): Promise<number>;
}

export function parseBillingCheckoutRequest(input: unknown): BillingCheckoutRequest {
  if (!isRecord(input)) {
    throw new ApiError(400, "INVALID_BILLING_CHECKOUT", "The checkout request must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (key !== "planId" && key !== "term" && key !== "seats") {
      throw new ApiError(400, "UNEXPECTED_FIELD", `The checkout request may not contain "${key}".`);
    }
  }
  if (typeof input.planId !== "string" || input.planId.length === 0) {
    throw new ApiError(400, "INVALID_BILLING_CHECKOUT", "planId is required.");
  }
  if (input.term !== "month" && input.term !== "year") {
    throw new ApiError(400, "INVALID_BILLING_CHECKOUT", "term must be month or year.");
  }
  if (typeof input.seats !== "number" || !Number.isInteger(input.seats) || input.seats < 1) {
    throw new ApiError(400, "INVALID_BILLING_CHECKOUT", "seats must be a positive integer.");
  }
  return {
    planId: input.planId as BillingPlanId,
    term: input.term,
    seats: input.seats,
  };
}

export interface BillingService {
  plans(): BillingPlan[];
  state(ownerId: string): Promise<BillingStateResponse>;
  createCheckout(
    ownerId: string,
    input: BillingCheckoutRequest,
    idempotencyKey: string,
  ): Promise<BillingCheckoutResponse>;
  handleWebhook(rawBody: string, signature: string | null): Promise<{ processed: boolean; duplicate: boolean }>;
  completeFakeCheckout(ownerId: string, checkoutId: string): Promise<BillingStateResponse>;
  cancel(ownerId: string): Promise<BillingSubscription>;
  assertRenderAllowance(ownerId: string, requestedCredits: number): Promise<void>;
  assertBatchSize(ownerId: string, requestedItems: number): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", `The billing store returned a malformed row (${key}).`);
  }
  return value;
}

function nullableText(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", `The billing store returned a malformed row (${key}).`);
  }
  return value;
}

function integer(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed)) {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", `The billing store returned a malformed row (${key}).`);
  }
  return parsed;
}

function bool(row: Record<string, unknown>, key: string): boolean {
  return row[key] === true;
}

function subscriptionStatus(value: string): BillingStatus {
  if (value === "active" || value === "past_due" || value === "canceled") return value;
  throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown subscription status.");
}

function subscriptionRow(raw: Record<string, unknown>): BillingSubscriptionRow {
  const planId = text(raw, "plan_id");
  if (planId !== "creator" && planId !== "pro" && planId !== "studio") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown plan.");
  }
  const term = text(raw, "term");
  if (term !== "month" && term !== "year") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown billing term.");
  }
  return {
    ownerId: text(raw, "owner_id"),
    planId,
    term,
    status: subscriptionStatus(text(raw, "status")),
    seats: integer(raw, "seats"),
    currentPeriodStart: text(raw, "current_period_start"),
    currentPeriodEnd: text(raw, "current_period_end"),
    cancelAtPeriodEnd: bool(raw, "cancel_at_period_end"),
    provider: text(raw, "provider"),
    providerCustomerId: nullableText(raw, "provider_customer_id"),
    providerSubscriptionId: nullableText(raw, "provider_subscription_id"),
    createdAt: text(raw, "created_at"),
    updatedAt: text(raw, "updated_at"),
  };
}

function checkoutRow(raw: Record<string, unknown>): BillingCheckoutRow {
  const planId = text(raw, "plan_id");
  if (planId !== "creator" && planId !== "pro" && planId !== "studio") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown checkout plan.");
  }
  const term = text(raw, "term");
  if (term !== "month" && term !== "year") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown checkout term.");
  }
  const status = text(raw, "status");
  if (status !== "pending" && status !== "completed" && status !== "expired") {
    throw new ApiError(503, "BILLING_STORE_CORRUPT", "The billing store returned an unknown checkout status.");
  }
  return {
    id: text(raw, "id"),
    ownerId: text(raw, "owner_id"),
    planId,
    term,
    seats: integer(raw, "seats"),
    amountUsd: Number(raw.amount_usd),
    status,
    provider: text(raw, "provider"),
    providerSessionId: text(raw, "provider_session_id"),
    idempotencyKey: text(raw, "idempotency_key"),
    expiresAt: text(raw, "expires_at"),
    createdAt: text(raw, "created_at"),
    completedAt: nullableText(raw, "completed_at"),
  };
}

export function createSupabaseBillingStore(input: {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}): BillingStore {
  const base = `${input.url.replace(/\/+$/, "")}/rest/v1`;
  const authHeaders = {
    apikey: input.serviceRoleKey,
    Authorization: `Bearer ${input.serviceRoleKey}`,
  };
  const readHeaders = { ...authHeaders, Accept: "application/json" };
  const writeHeaders = { ...authHeaders, "Content-Type": "application/json", Prefer: "return=representation" };
  const subscriptionColumns =
    "owner_id,plan_id,term,status,seats,current_period_start,current_period_end,cancel_at_period_end," +
    "provider,provider_customer_id,provider_subscription_id,created_at,updated_at";
  const checkoutColumns =
    "id,owner_id,plan_id,term,seats,amount_usd,status,provider,provider_session_id,idempotency_key," +
    "expires_at,created_at,completed_at";

  async function request(target: string, init: RequestInit, action: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(input.timeoutMs) });
    } catch {
      throw new ApiError(503, "BILLING_STORE_UNAVAILABLE", "The billing store is unreachable.");
    }
    if (!response.ok) {
      throw new ApiError(
        503,
        response.status === 409 ? "BILLING_STORE_CONFLICT" : "BILLING_STORE_UNAVAILABLE",
        `The billing store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  function rows(payload: unknown): Record<string, unknown>[] {
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "BILLING_STORE_UNAVAILABLE", "The billing store returned an unreadable response.");
    }
    return payload.filter(isRecord);
  }

  function table(name: string, query: Record<string, string> = {}): string {
    return `${base}/${name}?${new URLSearchParams(query)}`;
  }

  return {
    async getSubscription(ownerId) {
      const found = rows(
        await request(
          table("billing_subscriptions", {
            select: subscriptionColumns,
            owner_id: `eq.${ownerId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the subscription read",
        ),
      );
      return found[0] ? subscriptionRow(found[0]) : null;
    },

    async findSubscriptionByProviderId(providerSubscriptionId) {
      const found = rows(
        await request(
          table("billing_subscriptions", {
            select: subscriptionColumns,
            provider_subscription_id: `eq.${providerSubscriptionId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the provider subscription read",
        ),
      );
      return found[0] ? subscriptionRow(found[0]) : null;
    },

    async findCheckout(ownerId, checkoutId) {
      const found = rows(
        await request(
          table("billing_checkout_sessions", {
            select: checkoutColumns,
            id: `eq.${checkoutId}`,
            owner_id: `eq.${ownerId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the checkout read",
        ),
      );
      return found[0] ? checkoutRow(found[0]) : null;
    },

    async findCheckoutByKey(ownerId, idempotencyKey) {
      const found = rows(
        await request(
          table("billing_checkout_sessions", {
            select: checkoutColumns,
            owner_id: `eq.${ownerId}`,
            idempotency_key: `eq.${idempotencyKey}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the checkout idempotency read",
        ),
      );
      return found[0] ? checkoutRow(found[0]) : null;
    },

    async findCheckoutByProviderSession(providerSessionId) {
      const found = rows(
        await request(
          table("billing_checkout_sessions", {
            select: checkoutColumns,
            provider_session_id: `eq.${providerSessionId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the provider checkout read",
        ),
      );
      return found[0] ? checkoutRow(found[0]) : null;
    },

    async createCheckout(row) {
      const created = rows(
        await request(
          table("billing_checkout_sessions"),
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify({
              id: row.id,
              owner_id: row.ownerId,
              plan_id: row.planId,
              term: row.term,
              seats: row.seats,
              amount_usd: row.amountUsd,
              status: row.status,
              provider: row.provider,
              provider_session_id: row.providerSessionId,
              idempotency_key: row.idempotencyKey,
              expires_at: row.expiresAt,
              created_at: row.createdAt,
              completed_at: null,
            }),
          },
          "the checkout creation",
        ),
      );
      return created[0] ? checkoutRow(created[0]) : row;
    },

    async completeCheckout(ownerId, checkoutId, completedAt) {
      const updated = rows(
        await request(
          table("billing_checkout_sessions", {
            id: `eq.${checkoutId}`,
            owner_id: `eq.${ownerId}`,
            status: "eq.pending",
          }),
          {
            method: "PATCH",
            headers: writeHeaders,
            body: JSON.stringify({ status: "completed", completed_at: completedAt }),
          },
          "the checkout completion",
        ),
      );
      return updated.length > 0;
    },

    async upsertSubscription(row) {
      const existing = await this.getSubscription(row.ownerId);
      const body = {
        owner_id: row.ownerId,
        plan_id: row.planId,
        term: row.term,
        status: row.status,
        seats: row.seats,
        current_period_start: row.currentPeriodStart,
        current_period_end: row.currentPeriodEnd,
        cancel_at_period_end: row.cancelAtPeriodEnd,
        provider: row.provider,
        provider_customer_id: row.providerCustomerId,
        provider_subscription_id: row.providerSubscriptionId,
        updated_at: row.updatedAt,
      };
      if (existing) {
        await request(
          table("billing_subscriptions", { owner_id: `eq.${row.ownerId}` }),
          { method: "PATCH", headers: writeHeaders, body: JSON.stringify(body) },
          "the subscription update",
        );
        return;
      }
      await request(
        table("billing_subscriptions"),
        { method: "POST", headers: writeHeaders, body: JSON.stringify({ ...body, created_at: row.createdAt }) },
        "the subscription creation",
      );
    },

    async recordEvent(event) {
      const found = rows(
        await request(
          table("billing_events", {
            select: "id",
            provider_event_id: `eq.${event.id}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the billing event read",
        ),
      );
      if (found.length > 0) return false;
      try {
        await request(
          table("billing_events"),
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify({
              provider_event_id: event.id,
              event_type: event.type,
              payload: event,
              received_at: new Date().toISOString(),
              processed_at: null,
            }),
          },
          "the billing event record",
        );
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "BILLING_STORE_CONFLICT") return false;
        throw error;
      }
    },

    async eventProcessed(eventId) {
      const found = rows(
        await request(
          table("billing_events", {
            select: "processed_at",
            provider_event_id: `eq.${eventId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the billing event status read",
        ),
      );
      return found[0]?.processed_at !== null && found[0]?.processed_at !== undefined;
    },

    async markEventProcessed(eventId, processedAt) {
      await request(
        table("billing_events", { provider_event_id: `eq.${eventId}` }),
        {
          method: "PATCH",
          headers: writeHeaders,
          body: JSON.stringify({ processed_at: processedAt }),
        },
        "the billing event completion",
      );
    },

    async renderCreditsSince(ownerId, sinceIso) {
      const found = rows(
        await request(
          table("video_usage", {
            select: "credits_counted",
            owner_id: `eq.${ownerId}`,
            created_at: `gte.${sinceIso}`,
            limit: "2000",
          }),
          { headers: readHeaders },
          "the render usage read",
        ),
      );
      let total = 0;
      for (const row of found) {
        const value = Number(row.credits_counted ?? 0);
        if (Number.isFinite(value)) total += value;
      }
      return total;
    },
  };
}

function publicSubscription(row: BillingSubscriptionRow, plan: BillingPlan): BillingSubscription {
  return {
    planId: row.planId,
    planName: plan.name,
    term: row.term,
    status: row.status,
    seats: row.seats,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    provider: row.provider,
  };
}

function publicCheckout(row: BillingCheckoutRow, plan: BillingPlan, checkoutUrl: string): BillingCheckout {
  return {
    id: row.id,
    planId: row.planId,
    planName: plan.name,
    term: row.term,
    seats: row.seats,
    amountUsd: row.amountUsd,
    status: row.status,
    checkoutUrl,
    expiresAt: row.expiresAt,
  };
}

function nextPeriod(start: number, term: BillingTerm): number {
  const date = new Date(start);
  if (term === "month") date.setUTCMonth(date.getUTCMonth() + 1);
  else date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.getTime();
}

function stringData(event: BillingWebhookEvent, key: string): string {
  const value = event.data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", `The billing event is missing ${key}.`);
  }
  return value;
}

export function createBillingService(input: {
  store: BillingStore;
  plans: BillingPlan[];
  provider: BillingProvider;
  webhookSecret: string | null;
  now?: () => number;
  logger?: { error(message: string): void };
}): BillingService {
  const now = input.now ?? (() => Date.now());
  const log = input.logger ?? console;

  function planFor(id: string): BillingPlan {
    const plan = findBillingPlan(input.plans, id);
    if (!plan) throw new ApiError(400, "UNKNOWN_BILLING_PLAN", "That subscription plan does not exist.");
    return plan;
  }

  async function state(ownerId: string): Promise<BillingStateResponse> {
    const row = await input.store.getSubscription(ownerId);
    if (!row) {
      return { ok: true, plans: input.plans, subscription: null, usage: null, fakeProvider: input.provider.name === "fake" };
    }
    const plan = planFor(row.planId);
    const used = await input.store.renderCreditsSince(ownerId, row.currentPeriodStart);
    return {
      ok: true,
      plans: input.plans,
      subscription: publicSubscription(row, plan),
      usage: {
        periodStart: row.currentPeriodStart,
        periodEnd: row.currentPeriodEnd,
        renderCreditsUsed: used,
        renderCreditsLimit: plan.allowances.renderCreditsPerMonth,
      },
      fakeProvider: input.provider.name === "fake",
    };
  }

  async function createCheckout(
    ownerId: string,
    request: BillingCheckoutRequest,
    idempotencyKey: string,
  ): Promise<BillingCheckoutResponse> {
    const replay = await input.store.findCheckoutByKey(ownerId, idempotencyKey);
    if (replay) {
      const plan = planFor(replay.planId);
      return {
        ok: true,
        checkout: publicCheckout(replay, plan, input.provider.checkoutUrl(replay.id)),
        replayed: true,
      };
    }
    const plan = planFor(request.planId);
    if (request.seats < 1 || request.seats > plan.allowances.seats) {
      throw new ApiError(
        400,
        "INVALID_BILLING_SEATS",
        `${plan.name} includes between 1 and ${plan.allowances.seats} seats.`,
      );
    }
    const at = now();
    const expiresAt = new Date(at + 30 * 60 * 1000).toISOString();
    const id = randomUUID();
    const provider = await input.provider.createCheckout({
      checkoutId: id,
      amountUsd: plan.prices[request.term],
      expiresAt,
    });
    const row: BillingCheckoutRow = {
      id,
      ownerId,
      planId: plan.id,
      term: request.term,
      seats: request.seats,
      amountUsd: plan.prices[request.term],
      status: "pending",
      provider: input.provider.name,
      providerSessionId: provider.providerSessionId,
      idempotencyKey,
      expiresAt: provider.expiresAt,
      createdAt: new Date(at).toISOString(),
      completedAt: null,
    };
    const created = await input.store.createCheckout(row);
    return {
      ok: true,
      checkout: publicCheckout(created, plan, provider.checkoutUrl),
      replayed: false,
    };
  }

  async function handleWebhook(
    rawBody: string,
    signature: string | null,
  ): Promise<{ processed: boolean; duplicate: boolean }> {
    if (!input.webhookSecret) {
      throw new ApiError(
        503,
        "BILLING_WEBHOOK_DISABLED",
        "Billing webhooks are disabled because BILLING_WEBHOOK_SECRET is not configured.",
      );
    }
    const event = input.provider.verifyWebhook(rawBody, signature);
    if (await input.store.eventProcessed(event.id)) return { processed: true, duplicate: true };
    await input.store.recordEvent(event);

    const at = now();
    if (event.type === "checkout.session.completed") {
      const providerSessionId = stringData(event, "providerSessionId");
      const checkout = await input.store.findCheckoutByProviderSession(providerSessionId);
      if (!checkout) {
        throw new ApiError(404, "BILLING_CHECKOUT_NOT_FOUND", "The billing provider named an unknown checkout.");
      }
      if (checkout.status !== "pending") {
        log.error("[billing] BILLING_CHECKOUT_NOT_PENDING");
      } else {
        const plan = planFor(checkout.planId);
        await input.store.completeCheckout(checkout.ownerId, checkout.id, new Date(at).toISOString());
        const start = at;
        const end = nextPeriod(start, checkout.term);
        const existing = await input.store.getSubscription(checkout.ownerId);
        await input.store.upsertSubscription({
          ownerId: checkout.ownerId,
          planId: plan.id,
          term: checkout.term,
          status: "active",
          seats: checkout.seats,
          currentPeriodStart: new Date(start).toISOString(),
          currentPeriodEnd: new Date(end).toISOString(),
          cancelAtPeriodEnd: false,
          provider: checkout.provider,
          providerCustomerId: existing?.providerCustomerId ?? `fake_customer_${checkout.ownerId}`,
          providerSubscriptionId:
            existing?.providerSubscriptionId ?? `fake_sub_${checkout.ownerId}_${checkout.id}`,
          createdAt: existing?.createdAt ?? new Date(at).toISOString(),
          updatedAt: new Date(at).toISOString(),
        });
      }
    } else if (event.type === "invoice.payment_failed") {
      const providerSubscriptionId = stringData(event, "providerSubscriptionId");
      const existing = await input.store.findSubscriptionByProviderId(providerSubscriptionId);
      if (!existing) {
        throw new ApiError(404, "BILLING_SUBSCRIPTION_NOT_FOUND", "The billing provider named an unknown subscription.");
      }
      await input.store.upsertSubscription({ ...existing, status: "past_due", updatedAt: new Date(at).toISOString() });
    } else if (event.type === "customer.subscription.deleted") {
      const providerSubscriptionId = stringData(event, "providerSubscriptionId");
      const existing = await input.store.findSubscriptionByProviderId(providerSubscriptionId);
      if (!existing) {
        throw new ApiError(404, "BILLING_SUBSCRIPTION_NOT_FOUND", "The billing provider named an unknown subscription.");
      }
      await input.store.upsertSubscription({
        ...existing,
        status: "canceled",
        cancelAtPeriodEnd: false,
        updatedAt: new Date(at).toISOString(),
      });
    }

    await input.store.markEventProcessed(event.id, new Date(at).toISOString());
    return { processed: true, duplicate: false };
  }

  async function completeFakeCheckout(ownerId: string, checkoutId: string): Promise<BillingStateResponse> {
    if (input.provider.name !== "fake" || !input.webhookSecret) {
      throw new ApiError(400, "FAKE_BILLING_DISABLED", "Fake checkout completion is not available.");
    }
    const checkout = await input.store.findCheckout(ownerId, checkoutId);
    if (!checkout) {
      throw new ApiError(404, "BILLING_CHECKOUT_NOT_FOUND", "No checkout with that id belongs to this account.");
    }
    if (checkout.status === "pending") {
      const raw = JSON.stringify({
        id: `evt_fake_complete_${checkout.id}`,
        type: "checkout.session.completed",
        created_at: new Date(now()).toISOString(),
        data: { providerSessionId: checkout.providerSessionId },
      });
      await handleWebhook(raw, signFakeWebhook(input.webhookSecret, raw));
    }
    return state(ownerId);
  }

  async function cancel(ownerId: string): Promise<BillingSubscription> {
    const existing = await input.store.getSubscription(ownerId);
    if (!existing) throw new ApiError(404, "BILLING_SUBSCRIPTION_NOT_FOUND", "This account has no subscription.");
    if (existing.status === "canceled") {
      return publicSubscription(existing, planFor(existing.planId));
    }
    const updated = { ...existing, cancelAtPeriodEnd: true, updatedAt: new Date(now()).toISOString() };
    await input.store.upsertSubscription(updated);
    return publicSubscription(updated, planFor(updated.planId));
  }

  async function activeSubscription(ownerId: string): Promise<{ row: BillingSubscriptionRow; plan: BillingPlan } | null> {
    const row = await input.store.getSubscription(ownerId);
    if (!row) return null;
    const plan = planFor(row.planId);
    if (row.status === "past_due") {
      throw new ApiError(402, "BILLING_PAST_DUE", "The subscription has a failed payment. Update billing to resume work.");
    }
    if (row.status !== "active") {
      throw new ApiError(403, "BILLING_SUBSCRIPTION_INACTIVE", "The subscription is not active.");
    }
    return { row, plan };
  }

  async function assertRenderAllowance(ownerId: string, requestedCredits: number): Promise<void> {
    const active = await activeSubscription(ownerId);
    if (!active) return; // No subscription keeps the legacy per-route guards.
    if (!Number.isFinite(requestedCredits) || requestedCredits <= 0) return;
    const used = await input.store.renderCreditsSince(ownerId, active.row.currentPeriodStart);
    if (used + requestedCredits > active.plan.allowances.renderCreditsPerMonth) {
      throw new ApiError(
        429,
        "BILLING_RENDER_QUOTA_EXCEEDED",
        `This ${active.plan.name} plan has ${Math.max(0, active.plan.allowances.renderCreditsPerMonth - used)} render credits left this period; this work needs ${requestedCredits}.`,
      );
    }
  }

  async function assertBatchSize(ownerId: string, requestedItems: number): Promise<void> {
    const active = await activeSubscription(ownerId);
    if (!active) return;
    if (requestedItems > active.plan.allowances.batchSize) {
      throw new ApiError(
        400,
        "BILLING_BATCH_LIMIT",
        `This ${active.plan.name} plan exports at most ${active.plan.allowances.batchSize} clips in one batch.`,
      );
    }
  }

  return {
    plans: () => input.plans,
    state,
    createCheckout,
    handleWebhook,
    completeFakeCheckout,
    cancel,
    assertRenderAllowance,
    assertBatchSize,
  };
}

export type { BillingProvider, BillingWebhookEvent };
export { signFakeWebhook } from "./fake-billing";
