import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError } from "./api-error";
import type {
  BillingCheckoutCloseResult,
  BillingCheckoutInput,
  BillingProvider,
  BillingProviderCheckoutRef,
  BillingProviderSession,
  BillingProviderSubscription,
  BillingProviderSubscriptionPage,
  BillingProviderSubscriptionSummary,
  BillingSubscriptionCancelResult,
  BillingWebhookEvent,
} from "./billing-provider";
import type { BillingPlanId, BillingTerm } from "../shared/billing-contract";

/**
 * Stripe Checkout + signed webhook adapter. This does not use a browser SDK and
 * never accepts a client success claim: checkout sessions are created
 * server-side, and entitlement changes happen only after `verifyWebhook`
 * validates Stripe's signature over the exact raw body.
 *
 * The adapter makes no live call unless the server explicitly selects
 * `BILLING_PROVIDER=stripe`; tests inject a fetch stub and pay nothing.
 */

const STRIPE_API = "https://api.stripe.com/v1";
const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Backoff before retrying a read-only 429/5xx response; writes are never retried. */
const READ_RETRY_DELAYS_MS = [500, 1500];

type StripeRequestOptions = {
  /** Return null for a 404 instead of throwing. */
  allowNotFound?: boolean;
  /** Retry 429/5xx with backoff. Only read-only GETs may set this. */
  retryRead?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string, message: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(502, "BILLING_PROVIDER_FAILED", message);
  }
  return value;
}

function booleanField(record: Record<string, unknown>, key: string, message: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new ApiError(502, "BILLING_PROVIDER_FAILED", message);
  }
  return value;
}

function optionalId(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (isRecord(value) && typeof value.id === "string" && value.id.length > 0) return value.id;
  return null;
}

/** The owner id we attach to checkout and subscription metadata. */
function metadataOwnerId(value: Record<string, unknown> | null): string | null {
  if (!value || !isRecord(value.metadata)) return null;
  const ownerId = value.metadata.owner_id;
  return typeof ownerId === "string" && ownerId.length > 0 ? ownerId : null;
}

function invoiceOwnerId(object: Record<string, unknown>): string | null {
  const direct = metadataOwnerId(object);
  if (direct) return direct;
  const parent = object.parent;
  if (isRecord(parent) && isRecord(parent.subscription_details)) {
    const parentOwner = metadataOwnerId(parent.subscription_details);
    if (parentOwner) return parentOwner;
  }
  return isRecord(object.subscription_details) ? metadataOwnerId(object.subscription_details) : null;
}

function unixIso(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000).toISOString()
    : null;
}

/**
 * 2025-03-31.basil removed subscription-level billing periods and moved them
 * onto each subscription item. Read the item periods when the top-level fields
 * are absent so a renewal still advances the local period (which resets
 * metered credits), and accept the legacy fields for older API versions.
 */
function subscriptionPeriods(value: Record<string, unknown>): {
  start: string | null;
  end: string | null;
} {
  // Checkout creates a single-item subscription, so the first item carries the
  // subscription's billing period from 2025-03-31.basil on. Older API versions
  // still expose the period on the subscription itself.
  const item =
    isRecord(value.items) && Array.isArray(value.items.data) && isRecord(value.items.data[0])
      ? value.items.data[0]
      : null;
  return {
    start: unixIso(value.current_period_start) ?? unixIso(item?.current_period_start),
    end: unixIso(value.current_period_end) ?? unixIso(item?.current_period_end),
  };
}

/**
 * Stripe moved the invoice's subscription reference in the 2025-03-31.basil
 * API: `invoice.subscription` became `invoice.parent.subscription_details.
 * subscription`. Read the new location first and keep the old one so events
 * from either API version resolve the same subscription.
 */
function invoiceSubscriptionId(object: Record<string, unknown>): string | null {
  const parent = object.parent;
  if (isRecord(parent) && parent.type === "subscription_details" && isRecord(parent.subscription_details)) {
    const current = optionalId(parent.subscription_details.subscription);
    if (current) return current;
  }
  return optionalId(object.subscription);
}

function metadataValue(payload: Record<string, unknown>, key: string): string | null {
  if (!isRecord(payload.metadata)) return null;
  const value = payload.metadata[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function metadataPlanId(payload: Record<string, unknown>): BillingPlanId | null {
  const value = metadataValue(payload, "plan_id");
  return value === "creator" || value === "pro" || value === "studio" ? value : null;
}

function metadataTerm(payload: Record<string, unknown>): BillingTerm | null {
  const value = metadataValue(payload, "term");
  return value === "month" || value === "year" ? value : null;
}

function metadataSeats(payload: Record<string, unknown>): number | null {
  const value = metadataValue(payload, "seats");
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Maps Stripe's subscription statuses onto the three local entitlement states. */
function subscriptionStatusFor(value: unknown): "active" | "past_due" | "canceled" | null {
  if (value === "active" || value === "trialing") return "active";
  if (
    value === "past_due" ||
    value === "unpaid" ||
    value === "incomplete" ||
    value === "paused"
  ) {
    return "past_due";
  }
  if (value === "canceled" || value === "incomplete_expired") return "canceled";
  return null;
}

/** Normalizes one item from the provider's paginated subscription list. */
function subscriptionSummary(
  payload: Record<string, unknown>,
): BillingProviderSubscriptionSummary {
  const status = subscriptionStatusFor(
    stringField(payload, "status", "The payment provider did not return the subscription status."),
  );
  if (!status) {
    throw new ApiError(
      502,
      "BILLING_PROVIDER_FAILED",
      "The payment provider returned an unknown subscription status.",
    );
  }
  return {
    providerSubscriptionId: stringField(
      payload,
      "id",
      "The payment provider did not return the subscription id.",
    ),
    livemode: booleanField(
      payload,
      "livemode",
      "The payment provider did not return the subscription mode.",
    ),
    status,
    ownerId: metadataOwnerId(payload),
    currentPeriodEnd: subscriptionPeriods(payload).end,
  };
}

function parseSignature(header: string): { timestamp: number; signatures: string[] } {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) timestamp = Number(value);
    if (key === "v1" && /^[a-f0-9]{64}$/i.test(value)) signatures.push(value.toLowerCase());
  }
  if (timestamp === null || signatures.length === 0) {
    throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook signature is invalid.");
  }
  return { timestamp, signatures };
}

function validEvent(payload: unknown): BillingWebhookEvent {
  if (!isRecord(payload)) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event must be a JSON object.");
  }
  const id = payload.id;
  const type = payload.type;
  const created = payload.created;
  if (typeof id !== "string" || id.length < 8 || id.length > 300) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing a stable id.");
  }
  if (typeof type !== "string" || type.length === 0 || type.length > 120) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing its type.");
  }
  if (typeof created !== "number" || !Number.isFinite(created)) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing its created timestamp.");
  }
  const livemode = payload.livemode;
  if (typeof livemode !== "boolean") {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing its livemode flag.");
  }
  if (!isRecord(payload.data) || !isRecord(payload.data.object)) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event data must contain an object.");
  }

  const object = payload.data.object;
  const data: Record<string, unknown> = { object };
  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const sessionId = object.id;
    if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 300) {
      throw new ApiError(400, "INVALID_BILLING_EVENT", "The checkout event is missing its session id.");
    }
    data.providerSessionId = sessionId;
    const subscription = optionalId(object.subscription);
    if (subscription) data.providerSubscriptionId = subscription;
    const customer = optionalId(object.customer);
    if (customer) data.providerCustomerId = customer;
    const ownerId = metadataOwnerId(object);
    if (ownerId) data.ownerId = ownerId;
    // Delayed payment methods first send `checkout.session.completed` with
    // `payment_status=unpaid`; the entitlement must wait for the async success
    // event. Card checkouts normally arrive already paid.
    if (typeof object.payment_status === "string" && object.payment_status.length > 0) {
      data.paymentStatus = object.payment_status;
    }
  } else if (type === "invoice.payment_failed") {
    const subscription = invoiceSubscriptionId(object);
    if (subscription) data.providerSubscriptionId = subscription;
    const ownerId = invoiceOwnerId(object);
    if (ownerId) data.ownerId = ownerId;
  } else if (type === "customer.subscription.updated") {
    const subscription = optionalId(object.id);
    if (subscription) data.providerSubscriptionId = subscription;
    const ownerId = metadataOwnerId(object);
    if (ownerId) data.ownerId = ownerId;
    const status = subscriptionStatusFor(object.status);
    if (status) data.subscriptionStatus = status;
    if (typeof object.cancel_at_period_end === "boolean") {
      data.cancelAtPeriodEnd = object.cancel_at_period_end;
    }
    const periods = subscriptionPeriods(object);
    if (periods.start) data.currentPeriodStart = periods.start;
    if (periods.end) data.currentPeriodEnd = periods.end;
  } else if (type === "customer.subscription.deleted") {
    const subscription = optionalId(object.id);
    if (subscription) data.providerSubscriptionId = subscription;
    const ownerId = metadataOwnerId(object);
    if (ownerId) data.ownerId = ownerId;
  }

  return {
    id,
    type,
    createdAt: new Date(created * 1000).toISOString(),
    livemode,
    data,
  };
}

export function createStripeBillingProvider(input: {
  secretKey: string;
  webhookSecret: string;
  appOrigin: string;
  timeoutMs: number;
  /** Overrides the read-only 429/5xx backoff; an empty list disables retries. */
  retryDelaysMs?: number[];
  /** Test seam for backoff; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): BillingProvider {
  const fetchImpl = input.fetchImpl ?? fetch;
  const retryDelays = input.retryDelaysMs ?? READ_RETRY_DELAYS_MS;
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = input.now ?? (() => Date.now());
  const appOrigin = input.appOrigin.replace(/\/+$/, "");

  async function stripeRequest(path: string, init: RequestInit): Promise<Record<string, unknown>>;
  async function stripeRequest(
    path: string,
    init: RequestInit,
    options: StripeRequestOptions,
  ): Promise<Record<string, unknown> | null>;
  async function stripeRequest(
    path: string,
    init: RequestInit,
    { allowNotFound = false, retryRead = false }: StripeRequestOptions = {},
  ): Promise<Record<string, unknown> | null> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(`${STRIPE_API}${path}`, {
          ...init,
          signal: AbortSignal.timeout(input.timeoutMs),
        });
      } catch {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_UNAVAILABLE",
          "The payment provider is unreachable.",
        );
      }
      if (!response.ok) {
        // Only the read-only retrieval opts in: a write must never be replayed.
        const retryable = retryRead && (response.status === 429 || response.status >= 500);
        if (retryable && attempt < retryDelays.length) {
          await sleep(retryDelays[attempt]!);
          continue;
        }
        if (allowNotFound && response.status === 404) return null;
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          `The payment provider rejected the request (HTTP ${response.status}).`,
        );
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!isRecord(payload)) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned an unreadable response.",
        );
      }
      return payload;
    }
  }

  return {
    name: "stripe",
    webhookSignatureHeader: "stripe-signature",

    async createCheckout(checkout: BillingCheckoutInput): Promise<BillingProviderSession> {
      const cents = Math.round(checkout.amountUsd * 100);
      if (!Number.isInteger(cents) || cents <= 0) {
        throw new ApiError(400, "INVALID_BILLING_CHECKOUT", "The checkout amount must be positive.");
      }
      const form = new URLSearchParams();
      form.set("mode", "subscription");
      // Managed Payments (on by default for some accounts) requires a product
      // tax code; StoryFrame does not use it, so opt out for this session.
      form.set("managed_payments[enabled]", "false");
      form.set("success_url", `${appOrigin}/app?billing=success&checkout=${encodeURIComponent(checkout.checkoutId)}`);
      form.set("cancel_url", `${appOrigin}/app?billing=canceled`);
      form.set("client_reference_id", checkout.checkoutId);
      form.set("line_items[0][quantity]", "1");
      form.set("line_items[0][price_data][currency]", "usd");
      form.set("line_items[0][price_data][unit_amount]", String(cents));
      form.set("line_items[0][price_data][recurring][interval]", checkout.term);
      form.set(
        "line_items[0][price_data][product_data][name]",
        `StoryFrame ${checkout.planName} (${checkout.term === "month" ? "monthly" : "annual"})`,
      );
      for (const [key, value] of [
        ["checkout_id", checkout.checkoutId],
        ["owner_id", checkout.ownerId],
        ["plan_id", checkout.planId],
        ["term", checkout.term],
        ["seats", String(checkout.seats)],
      ] as const) {
        form.set(`metadata[${key}]`, value);
        form.set(`subscription_data[metadata][${key}]`, value);
      }

      const payload = await stripeRequest("/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": checkout.checkoutId,
        },
        body: form.toString(),
      });
      const sessionId = stringField(
        payload,
        "id",
        "The payment provider did not return a checkout session id.",
      );
      const checkoutUrl = stringField(
        payload,
        "url",
        "The payment provider did not return a checkout URL.",
      );
      if (!checkoutUrl.startsWith("https://")) {
        throw new ApiError(502, "BILLING_PROVIDER_FAILED", "The payment provider returned an insecure checkout URL.");
      }
      const expiresAt =
        typeof payload.expires_at === "number" && Number.isFinite(payload.expires_at)
          ? new Date(payload.expires_at * 1000).toISOString()
          : checkout.expiresAt;
      return {
        providerSessionId: sessionId,
        checkoutUrl,
        expiresAt,
        livemode: booleanField(
          payload,
          "livemode",
          "The payment provider did not return the checkout mode.",
        ),
      };
    },

    async checkoutUrl(checkout: BillingProviderCheckoutRef): Promise<string> {
      const payload = await stripeRequest(
        `/checkout/sessions/${encodeURIComponent(checkout.providerSessionId)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${input.secretKey}` },
        },
      );
      const checkoutUrl = stringField(
        payload,
        "url",
        "The payment provider did not return a checkout URL.",
      );
      if (!checkoutUrl.startsWith("https://")) {
        throw new ApiError(502, "BILLING_PROVIDER_FAILED", "The payment provider returned an insecure checkout URL.");
      }
      return checkoutUrl;
    },

    async createPortalSession(inputValue: {
      providerCustomerId: string;
      returnUrl: string;
    }): Promise<{ url: string }> {
      const form = new URLSearchParams();
      form.set("customer", inputValue.providerCustomerId);
      form.set("return_url", inputValue.returnUrl);
      const payload = await stripeRequest("/billing_portal/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      const url = stringField(
        payload,
        "url",
        "The payment provider did not return a customer-portal URL.",
      );
      if (!url.startsWith("https://")) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned an insecure customer-portal URL.",
        );
      }
      return { url };
    },

    async retrieveSubscription(
      providerSubscriptionId: string,
    ): Promise<BillingProviderSubscription | null> {
      const payload = await stripeRequest(
        `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${input.secretKey}` },
        },
        { allowNotFound: true, retryRead: true },
      );
      if (!payload) return null;
      const id = stringField(
        payload,
        "id",
        "The payment provider did not return the subscription id.",
      );
      if (id !== providerSubscriptionId) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned a different subscription id.",
        );
      }
      const status = subscriptionStatusFor(
        stringField(payload, "status", "The payment provider did not return the subscription status."),
      );
      if (!status) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned an unknown subscription status.",
        );
      }
      const periods = subscriptionPeriods(payload);
      if (!periods.start || !periods.end) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider did not return the subscription period.",
        );
      }
      return {
        providerSubscriptionId: id,
        livemode: booleanField(
          payload,
          "livemode",
          "The payment provider did not return the subscription mode.",
        ),
        status,
        cancelAtPeriodEnd: booleanField(
          payload,
          "cancel_at_period_end",
          "The payment provider did not return the scheduled cancellation state.",
        ),
        currentPeriodStart: periods.start,
        currentPeriodEnd: periods.end,
        planId: metadataPlanId(payload),
        term: metadataTerm(payload),
        seats: metadataSeats(payload),
      };
    },

    async listSubscriptions(
      listInput: { cursor?: string | null; limit?: number } = {},
    ): Promise<BillingProviderSubscriptionPage> {
      const limit = listInput.limit ?? 100;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ApiError(
          400,
          "INVALID_BILLING_PAGE",
          "The provider subscription page limit must be a whole number from 1 to 100.",
        );
      }
      const query = new URLSearchParams({ limit: String(limit), status: "all" });
      if (listInput.cursor) query.set("starting_after", listInput.cursor);
      const payload = await stripeRequest(
        `/subscriptions?${query.toString()}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${input.secretKey}` },
        },
        { retryRead: true },
      );
      if (!payload) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned an empty subscription list.",
        );
      }
      const data = payload.data;
      if (!Array.isArray(data) || typeof payload.has_more !== "boolean" || !data.every(isRecord)) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider returned an unreadable subscription list.",
        );
      }
      const subscriptions = data.map(subscriptionSummary);
      const last = subscriptions.at(-1);
      return {
        subscriptions,
        nextCursor: payload.has_more && last ? last.providerSubscriptionId : null,
      };
    },

    async closeCheckout(providerSessionId: string): Promise<BillingCheckoutCloseResult> {
      const path = `/checkout/sessions/${encodeURIComponent(providerSessionId)}`;
      // Read first so an already-completed session can report the subscription
      // it created; Stripe refuses to expire a session that is not open.
      const session = await stripeRequest(path, {
        method: "GET",
        headers: { Authorization: `Bearer ${input.secretKey}` },
      });
      if (session.status === "expired") return { subscriptionId: null };
      if (session.status === "complete") {
        return { subscriptionId: optionalId(session.subscription) };
      }
      if (session.status !== "open") {
        throw new ApiError(502, "BILLING_PROVIDER_FAILED", "The payment provider returned an unknown checkout status.");
      }
      const expired = await stripeRequest(`${path}/expire`, {
        method: "POST",
        headers: { Authorization: `Bearer ${input.secretKey}` },
      });
      if (expired.status !== "expired") {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider did not confirm the checkout expiration.",
        );
      }
      return { subscriptionId: null };
    },

    async cancelSubscription(
      providerSubscriptionId: string,
      options: { immediate?: boolean } = {},
    ): Promise<BillingSubscriptionCancelResult> {
      const path = `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
      if (options.immediate) {
        // DELETE ends the subscription now. A past-due subscription must not
        // keep blocking the account until a period end it will never pay for.
        const canceled = await stripeRequest(path, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${input.secretKey}` },
        });
        if (canceled.status !== "canceled") {
          throw new ApiError(
            502,
            "BILLING_PROVIDER_FAILED",
            "The payment provider did not confirm the immediate cancellation.",
          );
        }
        return { currentPeriodEnd: subscriptionPeriods(canceled).end };
      }
      const form = new URLSearchParams();
      form.set("cancel_at_period_end", "true");
      const payload = await stripeRequest(path, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      if (payload.cancel_at_period_end !== true) {
        throw new ApiError(
          502,
          "BILLING_PROVIDER_FAILED",
          "The payment provider did not confirm the scheduled cancellation.",
        );
      }
      return { currentPeriodEnd: subscriptionPeriods(payload).end };
    },

    verifyWebhook(rawBody: string, signature: string | null): BillingWebhookEvent {
      if (!signature) {
        throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook signature is missing.");
      }
      const parsed = parseSignature(signature);
      const expected = createHmac("sha256", input.webhookSecret)
        .update(`${parsed.timestamp}.${rawBody}`, "utf8")
        .digest("hex");
      const expectedBuffer = Buffer.from(expected, "utf8");
      const valid = parsed.signatures.some((provided) => {
        const providedBuffer = Buffer.from(provided, "utf8");
        return (
          expectedBuffer.length === providedBuffer.length &&
          timingSafeEqual(expectedBuffer, providedBuffer)
        );
      });
      if (!valid) {
        throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook signature is invalid.");
      }
      const age = Math.abs(Math.floor(now() / 1000) - parsed.timestamp);
      if (age > SIGNATURE_TOLERANCE_SECONDS) {
        throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook timestamp is outside the allowed window.");
      }
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing webhook body is not valid JSON.");
      }
      return validEvent(payload);
    },
  };
}
