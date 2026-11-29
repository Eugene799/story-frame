import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError } from "./api-error";

/**
 * Local payment-provider stand-in for Phase 15.
 *
 * It is deliberately a separate adapter behind `BillingProvider`: replacing it
 * with Stripe or another approved provider must not change the subscription
 * service, entitlement checks, or webhook idempotency. A fake checkout never
 * charges anything and is labeled as fake in every API response.
 */

export interface FakeCheckoutSession {
  providerSessionId: string;
  checkoutUrl: string;
  expiresAt: string;
}

export interface BillingWebhookEvent {
  id: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface BillingProvider {
  readonly name: string;
  checkoutUrl(checkoutId: string): string;
  createCheckout(input: {
    checkoutId: string;
    amountUsd: number;
    expiresAt: string;
  }): Promise<FakeCheckoutSession>;
  verifyWebhook(rawBody: string, signature: string | null): BillingWebhookEvent;
}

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
  return {
    id: value.id,
    type: value.type,
    createdAt: typeof value.created_at === "string" ? value.created_at : new Date().toISOString(),
    data: value.data,
  };
}

export function createFakeBillingProvider(input: {
  webhookSecret: string;
  checkoutBaseUrl: string;
}): BillingProvider {
  const checkoutUrl = (checkoutId: string): string =>
    `${input.checkoutBaseUrl.replace(/\/+$/, "")}/api/billing/fake-checkout/${checkoutId}`;

  return {
    name: "fake",

    checkoutUrl,

    async createCheckout({ checkoutId, expiresAt }): Promise<FakeCheckoutSession> {
      // The id is stable for the checkout row, so a replayed idempotency key
      // returns the same fake provider session instead of minting a new one.
      return {
        providerSessionId: `fake_cs_${checkoutId}`,
        checkoutUrl: checkoutUrl(checkoutId),
        expiresAt,
      };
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
