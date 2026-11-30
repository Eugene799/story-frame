import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError } from "./api-error";
import type {
  BillingCheckoutCloseResult,
  BillingProvider,
  BillingProviderSession,
  BillingSubscriptionCancelResult,
  BillingWebhookEvent,
} from "./billing-provider";

/**
 * Local payment-provider stand-in for Phase 15.
 *
 * It is deliberately a separate adapter behind `BillingProvider`: replacing it
 * with Stripe or another approved provider must not change the subscription
 * service, entitlement checks, or webhook idempotency. A fake checkout never
 * charges anything and is labeled as fake in every API response.
 */

export type FakeCheckoutSession = BillingProviderSession;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exposed for the local webhook test and the operator fake-checkout script. */
export function signFakeWebhook(secret: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

function validEvent(value: unknown): BillingWebhookEvent {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.length < 8) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing a stable id.");
  }
  if (typeof value.type !== "string" || value.type.length === 0) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event is missing its type.");
  }
  if (!isRecord(value.data)) {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event data must be an object.");
  }
  if (value.livemode !== undefined && typeof value.livemode !== "boolean") {
    throw new ApiError(400, "INVALID_BILLING_EVENT", "The billing event has an invalid livemode flag.");
  }
  return {
    id: value.id,
    type: value.type,
    createdAt: typeof value.created_at === "string" ? value.created_at : new Date().toISOString(),
    livemode: value.livemode === true,
    data: value.data,
  };
}

export function createFakeBillingProvider(input: {
  webhookSecret: string;
  checkoutBaseUrl: string;
}): BillingProvider {
  const fakeCheckoutUrl = (checkoutId: string): string =>
    `${input.checkoutBaseUrl.replace(/\/+$/, "")}/api/billing/fake-checkout/${checkoutId}`;

  return {
    name: "fake",
    webhookSignatureHeader: "x-storyframe-signature",

    async checkoutUrl({ id }): Promise<string> {
      return fakeCheckoutUrl(id);
    },

    async createCheckout({ checkoutId, expiresAt }): Promise<BillingProviderSession> {
      // The id is stable for the checkout row, so a replayed idempotency key
      // returns the same fake provider session instead of minting a new one.
      return {
        providerSessionId: `fake_cs_${checkoutId}`,
        checkoutUrl: fakeCheckoutUrl(checkoutId),
        expiresAt,
        livemode: false,
      };
    },

    async cancelSubscription(): Promise<BillingSubscriptionCancelResult> {
      // The fake subscription never renews, so there is nothing to stop at the
      // provider; the caller still records the local cancellation.
      return { currentPeriodEnd: null };
    },

    async closeCheckout(): Promise<BillingCheckoutCloseResult> {
      // A fake checkout never charges and completes only through the local
      // endpoint, so there is no hosted session to expire.
      return { subscriptionId: null };
    },

    verifyWebhook(rawBody, signature): BillingWebhookEvent {
      if (!signature) {
        throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook signature is missing.");
      }
      const expected = signFakeWebhook(input.webhookSecret, rawBody);
      const provided = signature.trim();
      const expectedBuffer = Buffer.from(expected, "utf8");
      const providedBuffer = Buffer.from(provided, "utf8");
      if (
        expectedBuffer.length !== providedBuffer.length ||
        !timingSafeEqual(expectedBuffer, providedBuffer)
      ) {
        throw new ApiError(401, "INVALID_BILLING_SIGNATURE", "The billing webhook signature is invalid.");
      }
      return validEvent(JSON.parse(rawBody) as unknown);
    },
  };
}

/** A second helper so local tests do not need to know the signature format. */
export function newFakeEventId(): string {
  return `evt_${randomUUID()}`;
}
