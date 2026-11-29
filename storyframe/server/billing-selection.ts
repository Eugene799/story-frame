import type { BillingProvider } from "./billing-provider";
import { createFakeBillingProvider } from "./fake-billing";
import { createStripeBillingProvider } from "./stripe-billing";

export interface ResolvedBillingProvider {
  provider: BillingProvider;
  webhookSecret: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`BILLING_PROVIDER requires ${name}.`);
  return value;
}

/**
 * Explicit selection: no `BILLING_PROVIDER` disables billing, an unknown value
 * is a startup error, and a selected provider with missing credentials is a
 * startup error. There is no implicit fallback to the fake adapter.
 */
export function resolveBillingProvider(
  env: NodeJS.ProcessEnv,
  options: {
    timeoutMs: number;
    fetchImpl?: typeof fetch;
    now?: () => number;
  },
): ResolvedBillingProvider | null {
  const selected = env.BILLING_PROVIDER?.trim().toLowerCase();
  if (!selected) return null;

  if (selected === "fake") {
    const webhookSecret = required(env, "BILLING_WEBHOOK_SECRET");
    return {
      provider: createFakeBillingProvider({
        webhookSecret,
        checkoutBaseUrl: env.APP_ORIGIN?.trim() || "http://localhost:8787",
      }),
      webhookSecret,
    };
  }

  if (selected === "stripe") {
    const webhookSecret = required(env, "STRIPE_WEBHOOK_SECRET");
    const secretKey = required(env, "STRIPE_SECRET_KEY");
    const appOrigin = required(env, "APP_ORIGIN");
    return {
      provider: createStripeBillingProvider({
        secretKey,
        webhookSecret,
        appOrigin,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
        now: options.now,
      }),
      webhookSecret,
    };
  }

  throw new Error(`BILLING_PROVIDER must be "stripe" or "fake"; got "${selected}".`);
}
