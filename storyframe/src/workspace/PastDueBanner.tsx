import { useEffect, useState } from "react";
import { getBillingPortalUrl, getBillingState } from "../api";
import { navigateToBillingPortal } from "./billing-portal";

interface PastDueBannerProps {
  getAccessToken: () => Promise<string>;
  /** Opens the in-app billing panel when the provider portal is unavailable. */
  onOpenBilling: () => void;
}

/**
 * A failed renewal leaves the subscription past due, which pauses renders and
 * exports. The banner is deliberately best-effort: a deployment without billing
 * configured answers 503 here and the banner stays hidden.
 */
export function PastDueBanner({ getAccessToken, onOpenBilling }: PastDueBannerProps) {
  const [pastDue, setPastDue] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const state = await getBillingState(await getAccessToken());
        if (active) setPastDue(state.subscription?.status === "past_due");
      } catch {
        // Billing is optional on this deployment; the workspace still works.
      }
    })();
    return () => {
      active = false;
    };
    // The dashboard loads once; a later revisit reloads the state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!pastDue) return null;

  async function updatePayment() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const portal = await getBillingPortalUrl(await getAccessToken());
      navigateToBillingPortal(portal.url);
    } catch {
      // A provider without a customer portal still gets the account to the
      // panel where it can cancel or retry.
      setError("Open Plans & billing to update your payment method.");
      onOpenBilling();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alert billing-past-due" role="alert">
      <strong>Payment failed.</strong>
      <p>
        Your subscription is past due. Renders and exports stay paused until the payment succeeds.
      </p>
      <div className="button-row">
        <button type="button" className="button-small" onClick={() => void updatePayment()} disabled={busy}>
          {busy ? "Opening portal..." : "Update payment method"}
        </button>
        <button type="button" className="button-secondary button-small" onClick={onOpenBilling}>
          Plans &amp; billing
        </button>
      </div>
      {error && <p className="hint">{error}</p>}
    </div>
  );
}
