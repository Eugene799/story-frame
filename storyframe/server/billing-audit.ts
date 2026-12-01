import {
  createBillingService,
  type BillingDriftDifference,
  type BillingDriftReason,
  type BillingStore,
  type BillingSubscriptionDrift,
} from "./billing";
import type { BillingProvider } from "./billing-provider";
import { DEFAULT_BILLING_PLANS } from "./billing-plans";

export const BILLING_AUDIT_USAGE = "Usage: npm run audit:billing -- --owner <uuid>";

const OWNER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StripeKeyMode = "test" | "live";

/** Rejects publishable/invalid keys before the CLI makes a Stripe request. */
export function stripeKeyMode(secretKey: string): StripeKeyMode | null {
  const match = /^(?:sk|rk)_(test|live)_.+$/.exec(secretKey.trim());
  return match ? (match[1] as StripeKeyMode) : null;
}

/** Parses the one required operator argument without touching configuration. */
export function parseBillingAuditOwner(argv: string[]): string {
  let ownerId: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    let value: string | undefined;
    if (argument === "--owner") {
      value = argv[index + 1];
      index += 1;
    } else if (argument.startsWith("--owner=")) {
      value = argument.slice("--owner=".length);
    } else {
      throw new Error(`Unknown argument "${argument}".`);
    }
    if (ownerId !== null) throw new Error("--owner may only be given once.");
    if (!value || !value.trim()) throw new Error("--owner requires an account id.");
    ownerId = value.trim();
  }
  if (!ownerId) throw new Error("--owner is required.");
  if (!OWNER_ID_PATTERN.test(ownerId)) throw new Error("--owner must be a UUID.");
  return ownerId.toLowerCase();
}

/** Exit 0 for a clean (or empty) comparison, 1 for any detected drift. */
export function billingAuditExitCode(report: BillingSubscriptionDrift): 0 | 1 {
  return report.drift ? 1 : 0;
}

function formatValue(value: BillingDriftDifference["local"]): string {
  return value === null ? "null" : String(value);
}

function reasonLabel(reason: BillingDriftReason): string {
  switch (reason) {
    case "provider_missing":
      return "provider subscription is missing";
    case "unlinked":
      return "local subscription has no provider subscription id";
    case "mode_mismatch":
      return "test/live mode mismatch";
    case "no_subscription":
      return "no local subscription";
    case null:
      return "subscription field drift";
  }
}

/** Compact operator-facing output; the check itself never changes state. */
export function formatBillingAudit(
  report: BillingSubscriptionDrift,
  ownerId: string,
): string {
  const lines = [
    "StoryFrame billing audit (read-only)",
    `owner: ${ownerId}`,
    `checked: ${report.checkedAt}`,
    `subscription: ${report.subscriptionId ?? "none"}`,
  ];
  if (report.drift) {
    lines.push(`FAIL ${reasonLabel(report.reason)}. Nothing was changed.`);
    if (report.reason) lines.push(`reason: ${report.reason}`);
    if (report.differences.length > 0) {
      lines.push("differences:");
      for (const difference of report.differences) {
        lines.push(
          `  ${difference.field}: local=${formatValue(difference.local)} provider=${formatValue(difference.provider)}`,
        );
      }
    }
  } else if (report.reason === "no_subscription") {
    lines.push("PASS no local subscription; nothing to compare.");
  } else {
    lines.push("PASS no drift.");
  }
  return lines.join("\n");
}

/** Runs the existing read-only comparison for one owner. */
export async function runBillingDriftAudit(input: {
  ownerId: string;
  store: BillingStore;
  provider: BillingProvider;
  now?: () => number;
}): Promise<BillingSubscriptionDrift> {
  const service = createBillingService({
    store: input.store,
    plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
    provider: input.provider,
    // This command only calls checkSubscriptionDrift; webhook configuration is unused.
    webhookSecret: "",
    now: input.now,
  });
  return service.checkSubscriptionDrift(input.ownerId);
}
