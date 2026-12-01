import { describe, expect, it } from "vitest";
import type { BillingStore, BillingSubscriptionDrift } from "../server/billing";
import type { BillingProvider } from "../server/billing-provider";
import {
  billingAuditExitCode,
  formatBillingAudit,
  parseBillingAuditOwner,
  runBillingDriftAudit,
  stripeKeyMode,
} from "../server/billing-audit";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const SUBSCRIPTION_ID = "sub_audit_123";
const CHECKED_AT = "2026-11-30T12:00:00.000Z";
const LOCAL_START = "2026-11-01T00:00:00.000Z";
const LOCAL_END = "2026-12-01T00:00:00.000Z";

function report(
  overrides: Partial<BillingSubscriptionDrift> = {},
): BillingSubscriptionDrift {
  return {
    checkedAt: CHECKED_AT,
    subscriptionId: SUBSCRIPTION_ID,
    drift: false,
    reason: null,
    differences: [],
    ...overrides,
  };
}

describe("billing drift audit Stripe configuration", () => {
  it("classifies secret and restricted keys and rejects other key types", () => {
    expect(stripeKeyMode("sk_test_123")).toBe("test");
    expect(stripeKeyMode("sk_live_123")).toBe("live");
    expect(stripeKeyMode("rk_test_123")).toBe("test");
    expect(stripeKeyMode("rk_live_123")).toBe("live");
    expect(stripeKeyMode("pk_test_123")).toBeNull();
    expect(stripeKeyMode("sk_test_")).toBeNull();
    expect(stripeKeyMode("not-a-key")).toBeNull();
  });
});

describe("billing drift audit arguments", () => {
  it("accepts one owner as a separate value or an equals argument", () => {
    expect(parseBillingAuditOwner(["--owner", OWNER_ID])).toBe(OWNER_ID);
    expect(parseBillingAuditOwner([`--owner=${OWNER_ID}`])).toBe(OWNER_ID);
    expect(parseBillingAuditOwner([`--owner=${OWNER_ID.toUpperCase()}`])).toBe(OWNER_ID);
  });

  it("rejects missing, duplicate, unknown, and malformed owner arguments", () => {
    expect(() => parseBillingAuditOwner([])).toThrow("--owner is required");
    expect(() => parseBillingAuditOwner(["--owner"])).toThrow("requires an account id");
    expect(() => parseBillingAuditOwner(["--owner", OWNER_ID, "--owner", OWNER_ID])).toThrow(
      "only be given once",
    );
    expect(() => parseBillingAuditOwner(["--unknown", OWNER_ID])).toThrow("Unknown argument");
    expect(() => parseBillingAuditOwner(["--owner", "not-a-uuid"])).toThrow("must be a UUID");
  });
});

describe("billing drift audit report", () => {
  it("prints a compact clean report and exits zero", () => {
    const text = formatBillingAudit(report(), OWNER_ID);

    expect(text).toContain("StoryFrame billing audit (read-only)");
    expect(text).toContain(`owner: ${OWNER_ID}`);
    expect(text).toContain(`checked: ${CHECKED_AT}`);
    expect(text).toContain(`subscription: ${SUBSCRIPTION_ID}`);
    expect(text).toContain("PASS no drift.");
    expect(billingAuditExitCode(report())).toBe(0);
  });

  it("distinguishes an account with no local subscription", () => {
    const text = formatBillingAudit(
      report({ subscriptionId: null, reason: "no_subscription" }),
      OWNER_ID,
    );

    expect(text).toContain("subscription: none");
    expect(text).toContain("PASS no local subscription; nothing to compare.");
  });

  it("prints drift reasons and field differences, then exits one", () => {
    const modeMismatch = formatBillingAudit(
      report({
        drift: true,
        reason: "mode_mismatch",
        differences: [{ field: "livemode", local: true, provider: false }],
      }),
      OWNER_ID,
    );

    expect(modeMismatch).toContain("FAIL test/live mode mismatch. Nothing was changed.");
    expect(modeMismatch).toContain("reason: mode_mismatch");
    expect(modeMismatch).toContain("livemode: local=true provider=false");

    const fieldDrift = formatBillingAudit(
      report({
        drift: true,
        differences: [{ field: "status", local: "active", provider: "past_due" }],
      }),
      OWNER_ID,
    );
    expect(fieldDrift).toContain("FAIL subscription field drift. Nothing was changed.");
    expect(fieldDrift).toContain("status: local=active provider=past_due");
    expect(billingAuditExitCode(report({ drift: true }))).toBe(1);
  });
});

describe("billing drift audit runner", () => {
  it("uses the existing comparison core for one owner", async () => {
    const row = {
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
      providerCustomerId: null,
      providerSubscriptionId: SUBSCRIPTION_ID,
      createdAt: LOCAL_START,
      updatedAt: LOCAL_START,
    };
    // The audit only reads getSubscription; omitting write methods makes an
    // accidental write fail the test.
    const store = { getSubscription: async () => row } as unknown as BillingStore;
    const unused = (): never => {
      throw new Error("not used by the audit");
    };
    const provider: BillingProvider = {
      name: "stripe",
      webhookSignatureHeader: "stripe-signature",
      createCheckout: unused,
      checkoutUrl: unused,
      async retrieveSubscription() {
        return {
          providerSubscriptionId: SUBSCRIPTION_ID,
          livemode: false,
          status: "active",
          cancelAtPeriodEnd: false,
          currentPeriodStart: LOCAL_START,
          currentPeriodEnd: LOCAL_END,
          planId: "creator",
          term: "month",
          seats: 1,
        };
      },
      cancelSubscription: unused,
      closeCheckout: unused,
      verifyWebhook: unused,
    };

    const result = await runBillingDriftAudit({
      ownerId: OWNER_ID,
      store,
      provider,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(result).toMatchObject({
      checkedAt: CHECKED_AT,
      subscriptionId: SUBSCRIPTION_ID,
      drift: false,
      reason: null,
      differences: [],
    });
  });
});
