// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BillingStateResponse } from "../shared/billing-contract";

const apiMocks = vi.hoisted(() => ({
  getBillingState: vi.fn(),
  getBillingPortalUrl: vi.fn(),
}));

vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  ...apiMocks,
}));

import { PastDueBanner } from "../src/workspace/PastDueBanner";

const NOW = "2026-12-01T12:00:00.000Z";

function state(status: "active" | "past_due"): BillingStateResponse {
  return {
    ok: true,
    fakeProvider: false,
    plans: [],
    usage: null,
    subscription: {
      planId: "creator",
      planName: "Creator",
      term: "month",
      status,
      seats: 1,
      currentPeriodStart: NOW,
      currentPeriodEnd: NOW,
      cancelAtPeriodEnd: false,
      provider: "stripe",
    },
  };
}

describe("PastDueBanner", () => {
  beforeEach(() => {
    vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("stays hidden while the subscription is active", async () => {
    apiMocks.getBillingState.mockResolvedValue(state("active"));
    render(<PastDueBanner getAccessToken={async () => "token"} onOpenBilling={() => {}} />);
    await waitFor(() => expect(apiMocks.getBillingState).toHaveBeenCalledWith("token"));
    expect(screen.queryByText("Payment failed.")).toBeNull();
  });

  it("opens the customer portal after a failed payment", async () => {
    apiMocks.getBillingState.mockResolvedValue(state("past_due"));
    apiMocks.getBillingPortalUrl.mockResolvedValue({
      ok: true,
      url: "https://billing.stripe.com/p/session/test",
    });
    render(<PastDueBanner getAccessToken={async () => "token"} onOpenBilling={() => {}} />);

    expect(await screen.findByText("Payment failed.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update payment method" }));

    await waitFor(() => expect(apiMocks.getBillingPortalUrl).toHaveBeenCalledWith("token"));
    expect(window.open).toHaveBeenCalledWith(
      "https://billing.stripe.com/p/session/test",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("falls back to the billing panel when the provider has no portal", async () => {
    apiMocks.getBillingState.mockResolvedValue(state("past_due"));
    apiMocks.getBillingPortalUrl.mockRejectedValue(new Error("BILLING_PORTAL_UNAVAILABLE"));
    const openBilling = vi.fn();
    render(
      <PastDueBanner getAccessToken={async () => "token"} onOpenBilling={openBilling} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Update payment method" }));

    await waitFor(() => expect(openBilling).toHaveBeenCalled());
    expect(
      await screen.findByText("Open Plans & billing to update your payment method."),
    ).toBeTruthy();
  });
});
