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
import type { LongFormEntitlement } from "../shared/longform-contract";
import { ApiError } from "./api-error";
import type { BillingProvider, BillingWebhookEvent } from "./billing-provider";
import { findBillingPlan, renderCreditsPerPeriod } from "./billing-plans";
import { signFakeWebhook } from "./fake-billing";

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
  /** True when this row belongs to the provider's live mode. */
  livemode: boolean;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  createdAt: string;
  /**
   * State version: the provider event's created time for webhook-driven
   * changes, or the server time for a local action such as cancellation.
   * Older provider events must not overwrite a newer state.
   */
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
  livemode: boolean;
  providerSessionId: string;
  idempotencyKey: string;
  expiresAt: string;
  createdAt: string;
  completedAt: string | null;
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

/** Internal, read-only comparison of local subscription state with the provider. */
export interface BillingSubscriptionDrift {
  checkedAt: string;
  subscriptionId: string | null;
  drift: boolean;
  reason: BillingDriftReason;
  differences: BillingDriftDifference[];
}

/** A read-only keyset page of subscriptions for an operator sweep. */
export interface BillingSubscriptionPage {
  /** Rows ordered by ascending owner id. */
  rows: BillingSubscriptionRow[];
  /**
   * Pass back as `after` to read the next page. A page shorter than the
   * requested limit is the last page; a full page always returns a cursor, so
   * an exact multiple ends with one empty page.
   */
  nextOwnerId: string | null;
}

export interface BillingSubscriptionPageRequest {
  /** Owner id of the last row on the previous page. */
  after?: string;
  /** Page size, 1-200. Defaults to 50. */
  limit?: number;
  /** Only rows for this provider, e.g. `stripe`. */
  provider?: string;
  /** Only rows for this provider mode. */
  livemode?: boolean;
}

export interface BillingStore {
  getSubscription(ownerId: string): Promise<BillingSubscriptionRow | null>;
  /**
   * Read-only enumeration ordered by owner id. Rows from another provider or
   * mode are filtered at the source, so a single-provider check never compares
   * local state that belongs to a different provider or mode.
   */
  listSubscriptions(input?: BillingSubscriptionPageRequest): Promise<BillingSubscriptionPage>;
  findSubscriptionByProviderId(providerSubscriptionId: string): Promise<BillingSubscriptionRow | null>;
  findCheckout(ownerId: string, checkoutId: string): Promise<BillingCheckoutRow | null>;
  findCheckoutByKey(ownerId: string, idempotencyKey: string): Promise<BillingCheckoutRow | null>;
  findCheckoutByProviderSession(providerSessionId: string): Promise<BillingCheckoutRow | null>;
  /** Pending local checkouts, oldest first, for account-deletion cleanup. */
  listPendingCheckouts(ownerId: string): Promise<BillingCheckoutRow[]>;
  /**
   * Records a provider subscription this server intentionally left without a
   * local row, so its later provider events are acknowledged rather than
   * retried forever.
   */
  recordOrphanedProviderSubscription(
    provider: string,
    providerSubscriptionId: string,
    reason: string,
  ): Promise<void>;
  /** True when the provider subscription was deliberately left without a local row. */
  isOrphanedProviderSubscription(provider: string, providerSubscriptionId: string): Promise<boolean>;
  createCheckout(row: BillingCheckoutRow): Promise<BillingCheckoutRow>;
  completeCheckout(ownerId: string, checkoutId: string, completedAt: string): Promise<boolean>;
  upsertSubscription(row: BillingSubscriptionRow): Promise<void>;
  /**
   * Applies a provider-driven update only when the stored state version is not
   * newer than `row.updatedAt` and the stored status is not canceled. The
   * condition and the write are one statement, so a concurrent newer event or
   * a deletion cannot be overwritten after a read-side check. Returns false
   * when no row matched.
   */
  updateSubscriptionIfNewer(row: BillingSubscriptionRow): Promise<boolean>;
  recordEvent(event: BillingWebhookEvent): Promise<boolean>;
  /**
   * Claims an unprocessed event whose last receive/claim time is older than
   * `receivedBefore` by moving its lease forward. False means another delivery
   * already owns it, or it has been processed.
   */
  claimEvent(eventId: string, receivedBefore: string, receivedAt: string): Promise<boolean>;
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
  readonly providerName: string;
  readonly webhookSignatureHeader: string;
  plans(): BillingPlan[];
  state(ownerId: string): Promise<BillingStateResponse>;
  /** Read-only comparison of the stored subscription with the provider. */
  checkSubscriptionDrift(ownerId: string): Promise<BillingSubscriptionDrift>;
  createCheckout(
    ownerId: string,
    input: BillingCheckoutRequest,
    idempotencyKey: string,
  ): Promise<BillingCheckoutResponse>;
  handleWebhook(rawBody: string, signature: string | null): Promise<{ processed: boolean; duplicate: boolean }>;
  completeFakeCheckout(ownerId: string, checkoutId: string): Promise<BillingStateResponse>;
  cancel(ownerId: string): Promise<BillingSubscription>;
  /** A single-use customer-portal URL for payment-method changes. */
  portal(ownerId: string): Promise<{ url: string }>;
  /** Expire open checkouts, then cancel the subscription, before account deletion. */
  prepareAccountDeletion(ownerId: string): Promise<void>;
  longFormEntitlement(ownerId: string): Promise<LongFormEntitlement>;
  assertLongFormAllowed(ownerId: string): Promise<void>;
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
    livemode: bool(raw, "livemode"),
    providerCustomerId: nullableText(raw, "provider_customer_id"),
    providerSubscriptionId: nullableText(raw, "provider_subscription_id"),
    createdAt: text(raw, "created_at"),
    updatedAt: text(raw, "updated_at"),
  };
}

const SUBSCRIPTION_PAGE_LIMIT = 50;
const SUBSCRIPTION_PAGE_MAX = 200;
const OWNER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates a page request before any read and builds its PostgREST filters. */
function subscriptionPageRequest(input: BillingSubscriptionPageRequest): {
  limit: number;
  filters: Record<string, string>;
} {
  const limit = input.limit ?? SUBSCRIPTION_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > SUBSCRIPTION_PAGE_MAX) {
    throw new ApiError(
      400,
      "INVALID_BILLING_PAGE",
      `The subscription page limit must be a whole number from 1 to ${SUBSCRIPTION_PAGE_MAX}.`,
    );
  }
  const filters: Record<string, string> = {};
  if (input.after !== undefined) {
    if (!OWNER_ID_PATTERN.test(input.after)) {
      throw new ApiError(400, "INVALID_BILLING_PAGE", "The subscription page cursor must be an owner id.");
    }
    filters.owner_id = `gt.${input.after.toLowerCase()}`;
  }
  if (input.provider !== undefined) {
    const provider = input.provider.trim();
    if (provider.length === 0 || provider.length > 64) {
      throw new ApiError(400, "INVALID_BILLING_PAGE", "The subscription provider filter must be 1 to 64 characters.");
    }
    filters.provider = `eq.${provider}`;
  }
  if (input.livemode !== undefined) filters.livemode = `eq.${input.livemode}`;
  return { limit, filters };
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
    livemode: bool(raw, "livemode"),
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
    "provider,livemode,provider_customer_id,provider_subscription_id,created_at,updated_at";
  const checkoutColumns =
    "id,owner_id,plan_id,term,seats,amount_usd,status,provider,livemode,provider_session_id," +
    "idempotency_key,expires_at,created_at,completed_at";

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

    async listSubscriptions(input = {}) {
      const { limit, filters } = subscriptionPageRequest(input);
      const found = rows(
        await request(
          table("billing_subscriptions", {
            select: subscriptionColumns,
            order: "owner_id.asc",
            limit: String(limit),
            ...filters,
          }),
          { headers: readHeaders },
          "the subscription page read",
        ),
      );
      const pageRows = found.map(subscriptionRow);
      const last = pageRows.at(-1);
      return {
        rows: pageRows,
        nextOwnerId: pageRows.length === limit && last ? last.ownerId : null,
      };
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

    async listPendingCheckouts(ownerId) {
      const found: Record<string, unknown>[] = [];
      // Stable ordering and paging keep every pending session visible even when
      // an account accumulated more than one page of abandoned checkouts.
      for (let page = 0; page < 100; page += 1) {
        const pageRows = rows(
          await request(
            table("billing_checkout_sessions", {
              select: checkoutColumns,
              owner_id: `eq.${ownerId}`,
              status: "eq.pending",
              order: "created_at.asc,id.asc",
              limit: "200",
              offset: String(page * 200),
            }),
            { headers: readHeaders },
            "the pending checkout read",
          ),
        );
        found.push(...pageRows);
        if (pageRows.length < 200) break;
      }
      return found.map(checkoutRow);
    },

    async recordOrphanedProviderSubscription(provider, providerSubscriptionId, reason) {
      await request(
        table("billing_orphaned_subscriptions", {
          on_conflict: "provider,provider_subscription_id",
        }),
        {
          method: "POST",
          headers: { ...writeHeaders, Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify({
            provider,
            provider_subscription_id: providerSubscriptionId,
            reason,
          }),
        },
        "the orphaned subscription record",
      );
    },

    async isOrphanedProviderSubscription(provider, providerSubscriptionId) {
      const found = rows(
        await request(
          table("billing_orphaned_subscriptions", {
            select: "provider_subscription_id",
            provider: `eq.${provider}`,
            provider_subscription_id: `eq.${providerSubscriptionId}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the orphaned subscription read",
        ),
      );
      return found.length > 0;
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
              livemode: row.livemode,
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
        livemode: row.livemode,
        provider_customer_id: row.providerCustomerId,
        provider_subscription_id: row.providerSubscriptionId,
        updated_at: row.updatedAt,
      };
      if (existing) {
        await request(
          table("billing_subscriptions", {
            owner_id: `eq.${row.ownerId}`,
            livemode: `eq.${row.livemode}`,
          }),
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

    async updateSubscriptionIfNewer(row) {
      // `lte` keeps equal-timestamp events eligible so they apply in write
      // order; the status filter makes cancellation terminal even when the
      // update itself is newer.
      const updated = rows(
        await request(
          table("billing_subscriptions", {
            owner_id: `eq.${row.ownerId}`,
            livemode: `eq.${row.livemode}`,
            status: "neq.canceled",
            updated_at: `lte.${row.updatedAt}`,
          }),
          {
            method: "PATCH",
            headers: writeHeaders,
            body: JSON.stringify({
              plan_id: row.planId,
              term: row.term,
              status: row.status,
              seats: row.seats,
              current_period_start: row.currentPeriodStart,
              current_period_end: row.currentPeriodEnd,
              cancel_at_period_end: row.cancelAtPeriodEnd,
              provider: row.provider,
              livemode: row.livemode,
              provider_customer_id: row.providerCustomerId,
              provider_subscription_id: row.providerSubscriptionId,
              updated_at: row.updatedAt,
            }),
          },
          "the versioned subscription update",
        ),
      );
      return updated.length > 0;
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

    async claimEvent(eventId, receivedBefore, receivedAt) {
      const claimed = rows(
        await request(
          table("billing_events", {
            provider_event_id: `eq.${eventId}`,
            processed_at: "is.null",
            received_at: `lt.${receivedBefore}`,
          }),
          {
            method: "PATCH",
            headers: writeHeaders,
            body: JSON.stringify({ received_at: receivedAt }),
          },
          "the billing event claim",
        ),
      );
      return claimed.length > 0;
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
      // Supabase caps a single PostgREST response at its configured max rows,
      // so a fixed limit silently stops counting once an account exceeds it.
      // Page through the whole period until an empty page. Advancing by the
      // rows actually returned keeps every row counted even when the server's
      // row cap is lower than the requested page size.
      const pageSize = 200;
      let total = 0;
      let offset = 0;
      for (;;) {
        const found = rows(
          await request(
            table("video_usage", {
              select: "credits_counted",
              owner_id: `eq.${ownerId}`,
              created_at: `gte.${sinceIso}`,
              order: "created_at.asc,id.asc",
              limit: String(pageSize),
              offset: String(offset),
            }),
            { headers: readHeaders },
            "the render usage read",
          ),
        );
        if (found.length === 0) return total;
        for (const row of found) {
          const value = Number(row.credits_counted ?? 0);
          if (Number.isFinite(value)) total += value;
        }
        offset += found.length;
      }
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

/**
 * Checkout completion records the event time as the first local period, while
 * Stripe records the subscription's own start a few seconds away. Ignore that
 * small skew, but report a real renewal or period mismatch.
 */
const PERIOD_DRIFT_TOLERANCE_MS = 5 * 60 * 1000;

interface DriftSnapshot {
  livemode: boolean;
  status: BillingStatus;
  planId: BillingPlanId | null;
  term: BillingTerm | null;
  seats: number | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
}

function driftSnapshot(value: DriftSnapshot): DriftSnapshot {
  return {
    livemode: value.livemode,
    status: value.status,
    planId: value.planId,
    term: value.term,
    seats: value.seats,
    currentPeriodStart: value.currentPeriodStart,
    currentPeriodEnd: value.currentPeriodEnd,
    cancelAtPeriodEnd: value.cancelAtPeriodEnd,
  };
}

function periodMatches(local: string, remote: string): boolean {
  const localAt = Date.parse(local);
  const remoteAt = Date.parse(remote);
  if (!Number.isFinite(localAt) || !Number.isFinite(remoteAt)) return local === remote;
  return Math.abs(localAt - remoteAt) <= PERIOD_DRIFT_TOLERANCE_MS;
}

function compareDrift(local: DriftSnapshot, remote: DriftSnapshot): BillingDriftDifference[] {
  const differences: BillingDriftDifference[] = [];
  const add = (
    field: BillingDriftDifference["field"],
    localValue: BillingDriftDifference["local"],
    providerValue: BillingDriftDifference["provider"],
  ) => {
    if (localValue !== providerValue) {
      differences.push({ field, local: localValue, provider: providerValue });
    }
  };
  add("status", local.status, remote.status);
  add("planId", local.planId, remote.planId);
  add("term", local.term, remote.term);
  add("seats", local.seats, remote.seats);
  add("cancelAtPeriodEnd", local.cancelAtPeriodEnd, remote.cancelAtPeriodEnd);
  if (!periodMatches(local.currentPeriodStart, remote.currentPeriodStart)) {
    differences.push({
      field: "currentPeriodStart",
      local: local.currentPeriodStart,
      provider: remote.currentPeriodStart,
    });
  }
  if (!periodMatches(local.currentPeriodEnd, remote.currentPeriodEnd)) {
    differences.push({
      field: "currentPeriodEnd",
      local: local.currentPeriodEnd,
      provider: remote.currentPeriodEnd,
    });
  }
  return differences;
}

/** True when a provider event predates the state already stored for it. */
function eventIsStale(event: BillingWebhookEvent, existing: BillingSubscriptionRow): boolean {
  const eventAt = Date.parse(event.createdAt);
  const stateAt = Date.parse(existing.updatedAt);
  return Number.isFinite(eventAt) && Number.isFinite(stateAt) && eventAt < stateAt;
}

/** Keeps the stored state version monotonic when an older event is still applied. */
function laterTimestamp(first: string, second: string): string {
  const firstAt = Date.parse(first);
  const secondAt = Date.parse(second);
  if (!Number.isFinite(firstAt)) return second;
  if (!Number.isFinite(secondAt)) return first;
  return secondAt > firstAt ? second : first;
}

function stringData(event: BillingWebhookEvent, key: string): string {
  const value = event.data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", `The billing event is missing ${key}.`);
  }
  return value;
}

function optionalStringData(event: BillingWebhookEvent, key: string): string | null {
  const value = event.data[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function optionalBooleanData(event: BillingWebhookEvent, key: string): boolean | null {
  const value = event.data[key];
  return typeof value === "boolean" ? value : null;
}

function billingStatusData(event: BillingWebhookEvent): BillingStatus | null {
  const value = event.data.subscriptionStatus;
  return value === "active" || value === "past_due" || value === "canceled" ? value : null;
}

/** A webhook should finish in seconds; a retry may reclaim a stuck delivery after this. */
const EVENT_PROCESSING_LEASE_MS = 5 * 60 * 1000;

export function createBillingService(input: {
  store: BillingStore;
  plans: BillingPlan[];
  provider: BillingProvider;
  webhookSecret: string | null;
  /** Checks the auth account behind an event's verified owner metadata. */
  accountExists?: (ownerId: string) => Promise<boolean>;
  /** Sends the first failed-payment notice; absent leaves the state change only. */
  notifyPaymentFailed?: (input: {
    ownerId: string;
    planId: BillingPlanId;
    planName: string;
    term: BillingTerm;
  }) => Promise<void>;
  /** Absolute return URL for the provider's customer portal. */
  portalReturnUrl?: string;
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
        renderCreditsLimit: renderCreditsPerPeriod(plan, row.term),
      },
      fakeProvider: input.provider.name === "fake",
    };
  }

  async function checkSubscriptionDrift(
    ownerId: string,
  ): Promise<BillingSubscriptionDrift> {
    const checkedAt = new Date(now()).toISOString();
    const retrieve = input.provider.retrieveSubscription;
    if (!retrieve) {
      throw new ApiError(
        409,
        "BILLING_DRIFT_UNSUPPORTED",
        "This billing provider cannot check subscription drift.",
      );
    }
    const row = await input.store.getSubscription(ownerId);
    const base = {
      checkedAt,
      subscriptionId: row?.providerSubscriptionId || null,
    };
    if (!row) {
      return {
        ...base,
        drift: false,
        reason: "no_subscription",
        differences: [],
      };
    }
    if (row.provider !== input.provider.name) {
      throw new ApiError(
        409,
        "BILLING_PROVIDER_MISMATCH",
        "This subscription belongs to a different payment provider and cannot be checked here.",
      );
    }
    if (!row.providerSubscriptionId) {
      log.error("[billing] BILLING_SUBSCRIPTION_DRIFT subscription=unlinked fields=provider_subscription_id");
      return {
        ...base,
        drift: true,
        reason: "unlinked",
        differences: [],
      };
    }
    const remoteValue = await retrieve.call(input.provider, row.providerSubscriptionId);
    if (!remoteValue) {
      log.error(
        `[billing] BILLING_SUBSCRIPTION_DRIFT subscription=${row.providerSubscriptionId} fields=provider_missing`,
      );
      return {
        ...base,
        drift: true,
        reason: "provider_missing",
        differences: [],
      };
    }
    const local = driftSnapshot(row);
    const remote = driftSnapshot(remoteValue);
    if (remote.livemode !== local.livemode) {
      const differences: BillingDriftDifference[] = [
        { field: "livemode", local: local.livemode, provider: remote.livemode },
      ];
      log.error(
        `[billing] BILLING_SUBSCRIPTION_DRIFT subscription=${row.providerSubscriptionId} fields=livemode`,
      );
      return {
        ...base,
        drift: true,
        reason: "mode_mismatch",
        differences,
      };
    }
    const differences = compareDrift(local, remote);
    const drift = differences.length > 0;
    if (drift) {
      log.error(
        `[billing] BILLING_SUBSCRIPTION_DRIFT subscription=${row.providerSubscriptionId} fields=${differences
          .map((difference) => difference.field)
          .join(",")}`,
      );
    }
    return {
      ...base,
      drift,
      reason: null,
      differences,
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
        checkout: publicCheckout(
          replay,
          plan,
          await input.provider.checkoutUrl({ id: replay.id, providerSessionId: replay.providerSessionId }),
        ),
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
    // One live subscription per account: a second checkout would create a
    // second provider subscription, and its completion would replace the
    // stored provider id. The first subscription would then keep billing with
    // no way to cancel it from this app.
    const current = await input.store.getSubscription(ownerId);
    if (current && current.status !== "canceled") {
      throw new ApiError(
        409,
        "BILLING_SUBSCRIPTION_ACTIVE",
        "This account already has a subscription in effect. Cancel it before starting a new checkout.",
      );
    }
    const at = now();
    const expiresAt = new Date(at + 30 * 60 * 1000).toISOString();
    const id = randomUUID();
    const provider = await input.provider.createCheckout({
      checkoutId: id,
      ownerId,
      planId: plan.id,
      planName: plan.name,
      term: request.term,
      seats: request.seats,
      amountUsd: plan.prices[request.term],
      expiresAt,
      idempotencyKey,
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
      livemode: provider.livemode,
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

  /**
   * A provider event for a checkout or subscription that no longer exists is
   * normal after account deletion. Acknowledge it so the provider stops
   * retrying, but only when the verified owner's auth account is gone; an
   * out-of-order event for a live account must keep returning 404 to retry.
   */
  async function acknowledgeIfDeleted(
    event: BillingWebhookEvent,
    at: number,
    message: string,
  ): Promise<{ processed: boolean; duplicate: boolean } | null> {
    const ownerId = typeof event.data.ownerId === "string" ? event.data.ownerId : "";
    if (!ownerId || !input.accountExists || (await input.accountExists(ownerId))) return null;
    log.error(message);
    await input.store.markEventProcessed(event.id, new Date(at).toISOString());
    return { processed: true, duplicate: false };
  }

  /**
   * A subscription this server deliberately canceled without a local row (a
   * duplicate checkout, or a checkout that completed during deletion) is
   * expected to send later provider events. Acknowledge those even while the
   * account is live. Everything else keeps the 404 so a genuinely out-of-order
   * event retries instead of being silently dropped.
   */
  async function acknowledgeUnknownSubscription(
    event: BillingWebhookEvent,
    at: number,
    providerSubscriptionId: string,
  ): Promise<{ processed: boolean; duplicate: boolean }> {
    const message = `[billing] BILLING_SUBSCRIPTION_UNKNOWN type=${event.type} subscription=${providerSubscriptionId}`;
    if (
      await input.store.isOrphanedProviderSubscription(input.provider.name, providerSubscriptionId)
    ) {
      log.error(message);
      await input.store.markEventProcessed(event.id, new Date(at).toISOString());
      return { processed: true, duplicate: false };
    }
    const acknowledged = await acknowledgeIfDeleted(event, at, message);
    if (acknowledged) return acknowledged;
    throw new ApiError(
      404,
      "BILLING_SUBSCRIPTION_NOT_FOUND",
      "The billing provider named an unknown subscription.",
    );
  }

  /**
   * A webhook from the wrong provider mode must not mutate stored state.
   * Acknowledge it so the provider stops retrying, but leave the row untouched.
   */
  async function acknowledgeModeMismatch(
    event: BillingWebhookEvent,
    at: number,
    detail: string,
  ): Promise<{ processed: boolean; duplicate: boolean }> {
    log.error(
      `[billing] BILLING_MODE_MISMATCH ${detail} event=${event.id} livemode=${event.livemode}`,
    );
    await input.store.markEventProcessed(event.id, new Date(at).toISOString());
    return { processed: true, duplicate: false };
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
    const at = now();
    const recorded = await input.store.recordEvent(event);
    if (!recorded) {
      // A concurrent delivery may already own this row. Reclaim it only after
      // the previous attempt is old enough to have died; otherwise this is a
      // duplicate and must not apply the event a second time.
      const claimed = await input.store.claimEvent(
        event.id,
        new Date(at - EVENT_PROCESSING_LEASE_MS).toISOString(),
        new Date(at).toISOString(),
      );
      if (!claimed) {
        if (await input.store.eventProcessed(event.id)) return { processed: true, duplicate: true };
        throw new ApiError(
          503,
          "BILLING_EVENT_IN_PROGRESS",
          "The billing event is already being processed; retry it.",
        );
      }
    }

    const isCheckoutCompletion =
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded";
    // A delayed payment first arrives as completed with `unpaid`; leave the
    // checkout pending and let checkout.session.async_payment_succeeded grant it.
    const awaitingAsyncPayment =
      event.type === "checkout.session.completed" &&
      optionalStringData(event, "paymentStatus") === "unpaid";
    if (isCheckoutCompletion && !awaitingAsyncPayment) {
      const providerSessionId = stringData(event, "providerSessionId");
      const checkout = await input.store.findCheckoutByProviderSession(providerSessionId);
      if (!checkout) {
        const acknowledged = await acknowledgeIfDeleted(
          event,
          at,
          `[billing] BILLING_CHECKOUT_UNKNOWN type=${event.type} session=${providerSessionId}`,
        );
        if (acknowledged) return acknowledged;
        throw new ApiError(
          404,
          "BILLING_CHECKOUT_NOT_FOUND",
          "The billing provider named an unknown checkout.",
        );
      }
      if (checkout.livemode !== event.livemode) {
        return acknowledgeModeMismatch(event, at, `checkout=${checkout.id}`);
      }
      if (checkout.status !== "pending") {
        log.error("[billing] BILLING_CHECKOUT_NOT_PENDING");
      } else {
        const plan = planFor(checkout.planId);
        const providerCustomerId = optionalStringData(event, "providerCustomerId");
        const providerSubscriptionId = optionalStringData(event, "providerSubscriptionId");
        const fake = input.provider.name === "fake";
        if (!fake && !providerSubscriptionId) {
          throw new ApiError(
            400,
            "INVALID_BILLING_EVENT",
            "The payment provider did not include the subscription id for this checkout.",
          );
        }
        const existing = await input.store.getSubscription(checkout.ownerId);
        if (existing && existing.livemode !== event.livemode) {
          return acknowledgeModeMismatch(
            event,
            at,
            `subscription=${existing.providerSubscriptionId ?? checkout.ownerId}`,
          );
        }
        // A second checkout can complete for an account with a live
        // subscription (for example two checkout tabs opened before the first
        // completed). Replacing the stored provider id would orphan the first
        // subscription, so keep it and stop the duplicate from renewing. Cancel
        // before completing the checkout so a provider failure retries safely.
        const duplicateProviderSubscriptionId =
          existing !== null &&
          existing.status !== "canceled" &&
          existing.providerSubscriptionId !== null &&
          providerSubscriptionId !== null &&
          existing.providerSubscriptionId !== providerSubscriptionId
            ? providerSubscriptionId
            : null;
        if (duplicateProviderSubscriptionId) {
          log.error(`[billing] BILLING_DUPLICATE_SUBSCRIPTION checkout=${checkout.id}`);
          await input.provider.cancelSubscription(duplicateProviderSubscriptionId);
          // This subscription is deliberately left without a local row. Keep a
          // tombstone so its later provider events, including the eventual
          // deletion, are acknowledged instead of retried forever while the
          // account still exists.
          await input.store.recordOrphanedProviderSubscription(
            input.provider.name,
            duplicateProviderSubscriptionId,
            "duplicate_checkout",
          );
        }
        await input.store.completeCheckout(checkout.ownerId, checkout.id, new Date(at).toISOString());
        if (!duplicateProviderSubscriptionId) {
          const start = at;
          const end = nextPeriod(start, checkout.term);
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
            livemode: checkout.livemode,
            providerCustomerId:
              providerCustomerId ?? existing?.providerCustomerId ?? (fake ? `fake_customer_${checkout.ownerId}` : null),
            providerSubscriptionId:
              providerSubscriptionId ?? (fake ? `fake_sub_${checkout.ownerId}_${checkout.id}` : null),
            createdAt: existing?.createdAt ?? new Date(at).toISOString(),
            updatedAt: laterTimestamp(existing?.updatedAt ?? event.createdAt, event.createdAt),
          });
        }
      }
    } else if (event.type === "invoice.payment_failed") {
      const providerSubscriptionId = stringData(event, "providerSubscriptionId");
      const existing = await input.store.findSubscriptionByProviderId(providerSubscriptionId);
      if (!existing) {
        return acknowledgeUnknownSubscription(event, at, providerSubscriptionId);
      }
      if (existing.livemode !== event.livemode) {
        return acknowledgeModeMismatch(event, at, `subscription=${providerSubscriptionId}`);
      }
      // Cancellation is terminal, and an older failure must not overwrite a
      // newer active/past-due state. Acknowledging without applying still marks
      // the event processed so the provider stops retrying it.
      if (existing.status !== "canceled" && !eventIsStale(event, existing)) {
        // The conditional write is authoritative: a newer event can win after
        // this read, and then this older update applies zero rows.
        const applied = await input.store.updateSubscriptionIfNewer({
          ...existing,
          status: "past_due",
          livemode: event.livemode,
          updatedAt: event.createdAt,
        });
        // Only the first failure for a subscription sends the dunning notice;
        // repeated invoices while already past due must not repeat the email.
        if (applied && existing.status !== "past_due" && input.notifyPaymentFailed) {
          try {
            const plan = planFor(existing.planId);
            await input.notifyPaymentFailed({
              ownerId: existing.ownerId,
              planId: plan.id,
              planName: plan.name,
              term: existing.term,
            });
          } catch (error) {
            // The state change is authoritative. A mail outage must not make
            // the provider retry this event and apply it again.
            log.error(
              `[billing] BILLING_DUNNING_FAILED subscription=${providerSubscriptionId} ${
                error instanceof Error ? error.message : "unknown error"
              }`,
            );
          }
        }
      }
    } else if (event.type === "customer.subscription.updated") {
      const providerSubscriptionId = stringData(event, "providerSubscriptionId");
      const existing = await input.store.findSubscriptionByProviderId(providerSubscriptionId);
      if (!existing) {
        return acknowledgeUnknownSubscription(event, at, providerSubscriptionId);
      }
      if (existing.livemode !== event.livemode) {
        return acknowledgeModeMismatch(event, at, `subscription=${providerSubscriptionId}`);
      }
      // `customer.subscription.deleted` is final, so a late update for the same
      // subscription must not restore an entitlement that already ended. Every
      // other update syncs the provider's status, scheduled cancellation, and
      // billing period (renewals move the period start, which resets metering).
      if (existing.status !== "canceled" && !eventIsStale(event, existing)) {
        await input.store.updateSubscriptionIfNewer({
          ...existing,
          status: billingStatusData(event) ?? existing.status,
          livemode: event.livemode,
          cancelAtPeriodEnd:
            optionalBooleanData(event, "cancelAtPeriodEnd") ?? existing.cancelAtPeriodEnd,
          currentPeriodStart:
            optionalStringData(event, "currentPeriodStart") ?? existing.currentPeriodStart,
          currentPeriodEnd:
            optionalStringData(event, "currentPeriodEnd") ?? existing.currentPeriodEnd,
          updatedAt: event.createdAt,
        });
      }
    } else if (event.type === "customer.subscription.deleted") {
      const providerSubscriptionId = stringData(event, "providerSubscriptionId");
      const existing = await input.store.findSubscriptionByProviderId(providerSubscriptionId);
      if (!existing) {
        return acknowledgeUnknownSubscription(event, at, providerSubscriptionId);
      }
      if (existing.livemode !== event.livemode) {
        return acknowledgeModeMismatch(event, at, `subscription=${providerSubscriptionId}`);
      }
      await input.store.upsertSubscription({
        ...existing,
        status: "canceled",
        livemode: event.livemode,
        cancelAtPeriodEnd: false,
        updatedAt: laterTimestamp(existing.updatedAt, event.createdAt),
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
    if (existing.provider !== input.provider.name) {
      throw new ApiError(
        409,
        "BILLING_PROVIDER_MISMATCH",
        "This subscription belongs to a different payment provider and cannot be canceled here.",
      );
    }
    if (!existing.providerSubscriptionId) {
      throw new ApiError(
        409,
        "BILLING_SUBSCRIPTION_NOT_LINKED",
        "This subscription has no payment-provider id, so it cannot be canceled automatically.",
      );
    }
    // A past-due subscription is not renewing and the checkout guard refuses to
    // replace it, so scheduling a period-end cancellation would leave the
    // account blocked until a period it cannot pay for. End it now instead.
    const immediate = existing.status === "past_due";
    // Stop the real renewal first. If the provider refuses, local state must
    // still say active so the account never looks canceled when it is not.
    const provider = await input.provider.cancelSubscription(existing.providerSubscriptionId, {
      immediate,
    });
    const updated: BillingSubscriptionRow = {
      ...existing,
      status: immediate ? "canceled" : existing.status,
      cancelAtPeriodEnd: !immediate,
      currentPeriodEnd: provider.currentPeriodEnd ?? existing.currentPeriodEnd,
      updatedAt: new Date(now()).toISOString(),
    };
    await input.store.upsertSubscription(updated);
    return publicSubscription(updated, planFor(updated.planId));
  }

  async function portal(ownerId: string): Promise<{ url: string }> {
    const existing = await input.store.getSubscription(ownerId);
    if (!existing || existing.status === "canceled") {
      throw new ApiError(404, "BILLING_SUBSCRIPTION_NOT_FOUND", "This account has no subscription in effect.");
    }
    if (existing.provider !== input.provider.name) {
      throw new ApiError(
        409,
        "BILLING_PROVIDER_MISMATCH",
        "This subscription belongs to a different payment provider and cannot be managed here.",
      );
    }
    if (
      !existing.providerCustomerId ||
      !input.portalReturnUrl ||
      !input.provider.createPortalSession
    ) {
      throw new ApiError(
        409,
        "BILLING_PORTAL_UNAVAILABLE",
        "The payment provider's customer portal is not configured for this subscription.",
      );
    }
    return input.provider.createPortalSession({
      providerCustomerId: existing.providerCustomerId,
      returnUrl: input.portalReturnUrl,
    });
  }

  async function prepareAccountDeletion(ownerId: string): Promise<void> {
    const pending = await input.store.listPendingCheckouts(ownerId);
    const existing = await input.store.getSubscription(ownerId);
    const canceled = new Set<string>();
    for (const checkout of pending) {
      if (checkout.provider !== input.provider.name) {
        throw new ApiError(
          409,
          "BILLING_PROVIDER_MISMATCH",
          "A pending checkout belongs to a different payment provider and cannot be closed here.",
        );
      }
      const closed = await input.provider.closeCheckout(checkout.providerSessionId);
      if (!closed.subscriptionId) continue;
      if (closed.subscriptionId === existing?.providerSubscriptionId || canceled.has(closed.subscriptionId)) {
        continue;
      }
      // The checkout completed just before it could be expired, so this account
      // has a subscription that is not in the local row yet. Cancel it directly
      // and keep a tombstone for the provider events that follow.
      await input.provider.cancelSubscription(closed.subscriptionId);
      await input.store.recordOrphanedProviderSubscription(
        input.provider.name,
        closed.subscriptionId,
        "deletion_late_checkout",
      );
      canceled.add(closed.subscriptionId);
    }
    if (existing && existing.status !== "canceled") {
      await cancel(ownerId);
    }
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

  async function longFormEntitlement(ownerId: string): Promise<LongFormEntitlement> {
    const row = await input.store.getSubscription(ownerId);
    if (!row) {
      return { allowed: true, planId: null, planName: null, status: null, reason: null };
    }
    const plan = planFor(row.planId);
    const projection = { planId: row.planId, planName: plan.name, status: row.status };
    if (row.status === "past_due") return { ...projection, allowed: false, reason: "past_due" };
    if (row.status !== "active") return { ...projection, allowed: false, reason: "inactive" };
    if (row.planId === "creator") return { ...projection, allowed: false, reason: "creator" };
    return { ...projection, allowed: true, reason: null };
  }

  async function assertLongFormAllowed(ownerId: string): Promise<void> {
    const entitlement = await longFormEntitlement(ownerId);
    if (entitlement.allowed) return; // No subscription keeps the existing open behavior.
    if (entitlement.reason === "creator") {
      throw new ApiError(
        403,
        "BILLING_PLAN_UPGRADE_REQUIRED",
        "Long-form production requires the Pro or Studio plan. Upgrade this Creator account to assemble long-form video.",
      );
    }
    if (entitlement.reason === "past_due") {
      throw new ApiError(402, "BILLING_PAST_DUE", "The subscription has a failed payment. Update billing to resume work.");
    }
    throw new ApiError(403, "BILLING_SUBSCRIPTION_INACTIVE", "The subscription is not active.");
  }

  async function assertRenderAllowance(ownerId: string, requestedCredits: number): Promise<void> {
    const active = await activeSubscription(ownerId);
    if (!active) return; // No subscription keeps the legacy per-route guards.
    if (!Number.isFinite(requestedCredits) || requestedCredits <= 0) return;
    const limit = renderCreditsPerPeriod(active.plan, active.row.term);
    const used = await input.store.renderCreditsSince(ownerId, active.row.currentPeriodStart);
    if (used + requestedCredits > limit) {
      throw new ApiError(
        429,
        "BILLING_RENDER_QUOTA_EXCEEDED",
        `This ${active.plan.name} plan has ${Math.max(0, limit - used)} render credits left this period; this work needs ${requestedCredits}.`,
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
    providerName: input.provider.name,
    webhookSignatureHeader: input.provider.webhookSignatureHeader,
    plans: () => input.plans,
    state,
    checkSubscriptionDrift,
    createCheckout,
    handleWebhook,
    completeFakeCheckout,
    cancel,
    portal,
    prepareAccountDeletion,
    longFormEntitlement,
    assertLongFormAllowed,
    assertRenderAllowance,
    assertBatchSize,
  };
}

export type { BillingProvider, BillingWebhookEvent } from "./billing-provider";
export { signFakeWebhook } from "./fake-billing";
