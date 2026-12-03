// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BillingStateResponse } from "../shared/billing-contract";

const apiMocks = vi.hoisted(() => ({
  getBillingState: vi.fn(),
  createBillingCheckout: vi.fn(),
  completeFakeBillingCheckout: vi.fn(),
  cancelBillingSubscription: vi.fn(),
  getBillingPortalUrl: vi.fn(),
}));

const portalMocks = vi.hoisted(() => ({ navigateToBillingPortal: vi.fn() }));
vi.mock("../src/workspace/billing-portal", () => ({
  navigateToBillingPortal: portalMocks.navigateToBillingPortal,
}));

vi.mock("../src/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api")>();
  return { ...actual, ...apiMocks };
});

import { BillingPanel } from "../src/workspace/BillingPanel";

const NOW = "2026-11-28T12:00:00.000Z";

function state(overrides: Partial<BillingStateResponse> = {}): BillingStateResponse {
  return {
    ok: true,
    fakeProvider: true,
    subscription: null,
    usage: {
      periodStart: NOW,
      periodEnd: "2026-12-28T12:00:00.000Z",
      renderCreditsUsed: 10,
      renderCreditsLimit: 40,
    },
    plans: [
      {
        id: "creator",
        name: "Creator",
        description: "For one channel finding its rhythm.",
        prices: { month: 19, year: 190 },
        allowances: {
          seats: 1,
          storageGb: 10,
          brandKits: 1,
          aiTokensPerMonth: 100000,
          sourceMinutesPerMonth: 120,
          renderCreditsPerMonth: 40,
          concurrency: 1,
          batchSize: 5,
        },
        provisional: true,
      },
      {
        id: "pro",
        name: "Pro",
        description: "For a small team publishing weekly.",
        prices: { month: 49, year: 490 },
        allowances: {
          seats: 3,
          storageGb: 50,
          brandKits: 5,
          aiTokensPerMonth: 500000,
          sourceMinutesPerMonth: 600,
          renderCreditsPerMonth: 200,
          concurrency: 2,
          batchSize: 20,
        },
        provisional: true,
      },
      {
        id: "studio",
        name: "Studio",
        description: "For an agency running several brands.",
        prices: { month: 99, year: 990 },
        allowances: {
          seats: 10,
          storageGb: 200,
          brandKits: 20,
          aiTokensPerMonth: 2000000,
          sourceMinutesPerMonth: 2400,
          renderCreditsPerMonth: 800,
          concurrency: 4,
          batchSize: 50,
        },
        provisional: true,
      },
    ],
    ...overrides,
  };
}

describe("BillingPanel fake checkout", () => {
  beforeEach(() => {
    apiMocks.getBillingState.mockResolvedValue(state());
    apiMocks.createBillingCheckout.mockResolvedValue({
      ok: true,
      replayed: false,
      checkout: {
        id: "checkout-1",
        planId: "pro",
        planName: "Pro",
        term: "month",
        seats: 1,
        amountUsd: 49,
        status: "pending",
        checkoutUrl: "https://storyframe.test/fake-checkout/checkout-1",
        expiresAt: "2026-11-28T12:30:00.000Z",
      },
    });
    apiMocks.completeFakeBillingCheckout.mockResolvedValue(
      state({
        subscription: {
          planId: "pro",
          planName: "Pro",
          term: "month",
          status: "active",
          seats: 1,
          currentPeriodStart: NOW,
          currentPeriodEnd: "2026-12-28T12:00:00.000Z",
          cancelAtPeriodEnd: false,
          provider: "fake",
        },
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("loads provisional plans and completes a fake checkout without a real provider", async () => {
    render(<BillingPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByText("Plans & billing")).toBeTruthy();
    expect(await screen.findByText("Pro")).toBeTruthy();
    expect(screen.getByText("Fake provider · no charges")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Choose Pro" }));
    await waitFor(() => expect(apiMocks.createBillingCheckout).toHaveBeenCalledWith("token", {
      planId: "pro",
      term: "month",
      seats: 1,
    }));
    expect(await screen.findByText("Fake checkout created. No card was charged and no real payment provider was called.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open fake checkout" })).toHaveAttribute(
      "href",
      "https://storyframe.test/fake-checkout/checkout-1",
    );

    fireEvent.click(screen.getByRole("button", { name: "Complete test purchase (no charge)" }));
    await waitFor(() =>
      expect(apiMocks.completeFakeBillingCheckout).toHaveBeenCalledWith("token", "checkout-1"),
    );
    expect(await screen.findByText("Pro", { selector: "strong" })).toBeTruthy();
    expect(screen.getByText(/Test purchase confirmed/)).toBeTruthy();
  });

  it("opens the customer portal from the past-due billing panel without a popup", async () => {
    apiMocks.getBillingState.mockResolvedValue(
      state({
        fakeProvider: false,
        subscription: {
          planId: "pro",
          planName: "Pro",
          term: "month",
          status: "past_due",
          seats: 1,
          currentPeriodStart: NOW,
          currentPeriodEnd: "2026-12-28T12:00:00.000Z",
          cancelAtPeriodEnd: false,
          provider: "stripe",
        },
      }),
    );
    apiMocks.getBillingPortalUrl.mockResolvedValue({
      ok: true,
      url: "https://billing.stripe.com/p/session/test",
    });

    render(<BillingPanel getAccessToken={async () => "token"} />);

    fireEvent.click(await screen.findByRole("button", { name: "Update payment method" }));
    await waitFor(() => expect(apiMocks.getBillingPortalUrl).toHaveBeenCalledWith("token"));
    expect(portalMocks.navigateToBillingPortal).toHaveBeenCalledWith(
      "https://billing.stripe.com/p/session/test",
    );
  });

  it("lets a past-due account cancel the failed subscription instead of hiding the only way forward", async () => {
    apiMocks.getBillingState.mockResolvedValue(
      state({
        fakeProvider: false,
        subscription: {
          planId: "pro",
          planName: "Pro",
          term: "month",
          status: "past_due",
          seats: 1,
          currentPeriodStart: NOW,
          currentPeriodEnd: "2026-12-28T12:00:00.000Z",
          cancelAtPeriodEnd: true,
          provider: "stripe",
        },
      }),
    );
    apiMocks.cancelBillingSubscription.mockResolvedValue({
      ok: true,
      subscription: {
        planId: "pro",
        planName: "Pro",
        term: "month",
        status: "canceled",
        seats: 1,
        currentPeriodStart: NOW,
        currentPeriodEnd: NOW,
        cancelAtPeriodEnd: false,
        provider: "stripe",
      },
    });

    render(<BillingPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByText("Payment failed")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel subscription" }));
    await waitFor(() => expect(apiMocks.cancelBillingSubscription).toHaveBeenCalledWith("token"));
    expect(
      await screen.findByText("Subscription canceled. You can start a new checkout now."),
    ).toBeTruthy();
  });
});
