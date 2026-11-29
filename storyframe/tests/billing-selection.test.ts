import { describe, expect, it } from "vitest";
import { resolveBillingProvider } from "../server/billing-selection";

describe("billing provider selection", () => {
  it("leaves billing disabled when no provider is selected", () => {
    expect(resolveBillingProvider({}, { timeoutMs: 1000 })).toBeNull();
  });

  it("rejects an unknown provider instead of falling back to fake", () => {
    expect(() =>
      resolveBillingProvider({ BILLING_PROVIDER: "paypal" }, { timeoutMs: 1000 }),
    ).toThrow(/BILLING_PROVIDER must be "stripe" or "fake"/);
  });

  it("requires the selected provider's credentials", () => {
    expect(() =>
      resolveBillingProvider({ BILLING_PROVIDER: "fake" }, { timeoutMs: 1000 }),
    ).toThrow(/BILLING_WEBHOOK_SECRET/);
    expect(() =>
      resolveBillingProvider(
        { BILLING_PROVIDER: "stripe", STRIPE_WEBHOOK_SECRET: "whsec_test" },
        { timeoutMs: 1000 },
      ),
    ).toThrow(/STRIPE_SECRET_KEY/);
    expect(() =>
      resolveBillingProvider(
        {
          BILLING_PROVIDER: "stripe",
          STRIPE_WEBHOOK_SECRET: "whsec_test",
          STRIPE_SECRET_KEY: "sk_test_stub",
        },
        { timeoutMs: 1000 },
      ),
    ).toThrow(/APP_ORIGIN/);
  });

  it("selects the fake and Stripe providers explicitly", () => {
    const fake = resolveBillingProvider(
      {
        BILLING_PROVIDER: "fake",
        BILLING_WEBHOOK_SECRET: "TEST_ONLY_FAKE_BILLING_WEBHOOK_SECRET",
        APP_ORIGIN: "https://storyframe.test",
      },
      { timeoutMs: 1000 },
    );
    expect(fake?.provider.name).toBe("fake");
    expect(fake?.provider.webhookSignatureHeader).toBe("x-storyframe-signature");

    const stripe = resolveBillingProvider(
      {
        BILLING_PROVIDER: "stripe",
        STRIPE_SECRET_KEY: "sk_test_stub",
        STRIPE_WEBHOOK_SECRET: "whsec_test",
        APP_ORIGIN: "https://storyframe.test",
      },
      { timeoutMs: 1000 },
    );
    expect(stripe?.provider.name).toBe("stripe");
    expect(stripe?.provider.webhookSignatureHeader).toBe("stripe-signature");
    expect(stripe?.webhookSecret).toBe("whsec_test");
  });
});
