import { useEffect, useState } from "react";
import type {
  BillingCheckoutResponse,
  BillingPlan,
  BillingPlanId,
  BillingStateResponse,
  BillingTerm,
} from "../../shared/billing-contract";
import {
  AiRequestError,
  cancelBillingSubscription,
  completeFakeBillingCheckout,
  createBillingCheckout,
  getBillingPortalUrl,
  getBillingState,
} from "../api";
import { navigateToBillingPortal } from "./billing-portal";

interface BillingPanelProps {
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
}

function toRequestError(cause: unknown): AiRequestError {
  if (cause instanceof AiRequestError) return cause;
  return new AiRequestError(
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : "The billing request could not be completed.",
    0,
  );
}

function money(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

function compact(value: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function allowanceLines(plan: BillingPlan): string[] {
  const a = plan.allowances;
  return [
    `${a.seats} seat${a.seats === 1 ? "" : "s"}`,
    `${a.storageGb} GB storage`,
    `${a.brandKits} brand kit${a.brandKits === 1 ? "" : "s"}`,
    `${compact(a.aiTokensPerMonth)} AI tokens / month`,
    `${compact(a.sourceMinutesPerMonth)} source minutes / month`,
    `${compact(a.renderCreditsPerMonth)} render credits / month`,
    `${a.concurrency} job${a.concurrency === 1 ? "" : "s"} at once`,
    `${a.batchSize} clip${a.batchSize === 1 ? "" : "s"} per batch`,
  ];
}

export function BillingPanel({ getAccessToken, onBusyChange }: BillingPanelProps) {
  const [state, setState] = useState<BillingStateResponse | null>(null);
  const [term, setTerm] = useState<BillingTerm>("month");
  const [busyPlan, setBusyPlan] = useState<BillingPlanId | null>(null);
  const [portalBusy, setPortalBusy] = useState(false);
  const [checkout, setCheckout] = useState<BillingCheckoutResponse | null>(null);
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState<AiRequestError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    setState(await getBillingState(await getAccessToken()));
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const loaded = await getBillingState(await getAccessToken());
        if (active) setState(loaded);
      } catch (cause) {
        if (active) setError(toRequestError(cause));
      }
    })();
    return () => {
      active = false;
    };
    // The panel loads once; refreshes happen after a checkout or cancellation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choose(plan: BillingPlan) {
    if (busyPlan) return;
    setBusyPlan(plan.id);
    setError(null);
    setNotice(null);
    setCheckout(null);
    onBusyChange?.(true);
    try {
      const created = await createBillingCheckout(await getAccessToken(), {
        planId: plan.id,
        term,
        seats: 1,
      });
      setCheckout(created);
      setNotice(
        created.replayed
          ? "This is the same pending checkout you already started."
          : state?.fakeProvider
            ? "Fake checkout created. No card was charged and no real payment provider was called."
            : "Secure checkout created with the payment provider. Entitlements activate only after its signed webhook.",
      );
    } catch (cause) {
      setError(toRequestError(cause));
    } finally {
      setBusyPlan(null);
      onBusyChange?.(false);
    }
  }

  async function completeFake() {
    if (!checkout || completing) return;
    setCompleting(true);
    setError(null);
    onBusyChange?.(true);
    try {
      const next = await completeFakeBillingCheckout(
        await getAccessToken(),
        checkout.checkout.id,
      );
      setState(next);
      setNotice("Test purchase confirmed. No card was charged; the subscription was applied by a signed server event.");
    } catch (cause) {
      setError(toRequestError(cause));
    } finally {
      setCompleting(false);
      onBusyChange?.(false);
    }
  }

  async function openPortal() {
    if (portalBusy || busyPlan) return;
    setPortalBusy(true);
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      const portal = await getBillingPortalUrl(await getAccessToken());
      navigateToBillingPortal(portal.url);
    } catch (cause) {
      setError(toRequestError(cause));
    } finally {
      setPortalBusy(false);
      onBusyChange?.(false);
    }
  }

  async function cancel() {
    if (busyPlan) return;
    setBusyPlan("creator");
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      const canceled = await cancelBillingSubscription(await getAccessToken());
      await refresh();
      setNotice(
        canceled.subscription.status === "canceled"
          ? "Subscription canceled. You can start a new checkout now."
          : "Cancellation is scheduled for the end of the current period.",
      );
    } catch (cause) {
      setError(toRequestError(cause));
    } finally {
      setBusyPlan(null);
      onBusyChange?.(false);
    }
  }

  const subscription = state?.subscription ?? null;
  const usage = state?.usage ?? null;
  const usedPercent =
    usage && usage.renderCreditsLimit > 0
      ? Math.min(100, Math.round((usage.renderCreditsUsed / usage.renderCreditsLimit) * 100))
      : 0;

  return (
    <section className="billing-panel" aria-labelledby="billing-heading">
      <div className="panel-heading">
        <h3 id="billing-heading">Plans &amp; billing</h3>
        {state?.fakeProvider && <span className="status status-warn">Fake provider · no charges</span>}
      </div>
      <p className="muted">
        Prices and included allowances are provisional. We show the exact amount before a checkout. Entitlements
        change only from a verified payment-provider webhook, never from a browser success page.
      </p>

      {error && (
        <div className="alert" role="alert">
          <strong>{error.code}</strong>
          <p>{error.message}</p>
        </div>
      )}

      {!state && !error && <p className="muted">Loading billing state...</p>}

      {state && (
        <>
          {subscription ? (
            <div className="billing-current">
              <div>
                <strong>{subscription.planName}</strong>{" "}
                <span className="status">
                  {subscription.status === "active"
                    ? subscription.cancelAtPeriodEnd
                      ? "Cancels at period end"
                      : "Active"
                    : subscription.status === "past_due"
                      ? "Payment failed"
                      : "Canceled"}
                </span>
                <p className="hint">
                  {subscription.seats} seat{subscription.seats === 1 ? "" : "s"} ·{" "}
                  {subscription.term === "month" ? "Monthly" : "Annual"} · renews{" "}
                  {new Date(subscription.currentPeriodEnd).toLocaleDateString()}
                </p>
              </div>
              <div className="button-row">
                {subscription.status !== "canceled" && (
                  <button
                    type="button"
                    className="button-small"
                    onClick={() => void openPortal()}
                    disabled={portalBusy || busyPlan !== null}
                  >
                    {portalBusy ? "Opening portal..." : "Update payment method"}
                  </button>
                )}
                {(subscription.status === "past_due" ||
                  (subscription.status === "active" && !subscription.cancelAtPeriodEnd)) && (
                  <button
                    type="button"
                    className="button-secondary button-small"
                    onClick={() => void cancel()}
                    disabled={busyPlan !== null || portalBusy}
                  >
                    {subscription.status === "past_due"
                      ? "Cancel subscription"
                      : "Cancel at period end"}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="empty-state">No subscription. Renders use the existing per-project guards.</p>
          )}

          {usage && (
            <div className="billing-usage" aria-label="Render credit usage this period">
              <div className="billing-usage-heading">
                <span>Render credits</span>
                <span>
                  {compact(usage.renderCreditsUsed)} / {compact(usage.renderCreditsLimit)} used
                </span>
              </div>
              <div className="billing-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPercent}>
                <span style={{ width: `${usedPercent}%` }} />
              </div>
              <p className="hint">Counted from {new Date(usage.periodStart).toLocaleDateString()}.</p>
            </div>
          )}

          <div className="billing-term" role="group" aria-label="Billing term">
            <button
              type="button"
              className={term === "month" ? "button-small" : "button-secondary button-small"}
              onClick={() => setTerm("month")}
            >
              Monthly
            </button>
            <button
              type="button"
              className={term === "year" ? "button-small" : "button-secondary button-small"}
              onClick={() => setTerm("year")}
            >
              Annual
            </button>
          </div>

          <div className="billing-grid">
            {state.plans.map((plan) => (
              <article className="billing-card" key={plan.id}>
                <div className="billing-card-heading">
                  <h4>{plan.name}</h4>
                  <span className="status">Provisional</span>
                </div>
                <p className="billing-price">
                  {money(plan.prices[term])}
                  <span className="muted"> / {term === "month" ? "month" : "year"}</span>
                </p>
                <p className="muted">{plan.description}</p>
                <ul className="billing-allowances">
                  {allowanceLines(plan).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => void choose(plan)}
                  disabled={busyPlan !== null}
                >
                  {busyPlan === plan.id
                    ? "Starting checkout..."
                    : subscription?.planId === plan.id
                      ? `Change to ${plan.name}`
                      : `Choose ${plan.name}`}
                </button>
              </article>
            ))}
          </div>

          {notice && (
            <div className="billing-notice" role="status">
              <p>{notice}</p>
              {checkout && (
                <>
                  <p className="hint">
                    {money(checkout.checkout.amountUsd)} · {checkout.checkout.seats} seat
                    {checkout.checkout.seats === 1 ? "" : "s"} · expires{" "}
                    {new Date(checkout.checkout.expiresAt).toLocaleTimeString()}
                  </p>
                  <a href={checkout.checkout.checkoutUrl} target="_blank" rel="noreferrer">
                    {state.fakeProvider ? "Open fake checkout" : "Open secure checkout"}
                  </a>
                  {state.fakeProvider && (
                    <button
                      type="button"
                      className="button-small"
                      onClick={() => void completeFake()}
                      disabled={completing}
                    >
                      {completing ? "Confirming..." : "Complete test purchase (no charge)"}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
