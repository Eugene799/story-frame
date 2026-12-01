import type { BillingStore } from "./billing";
import type { BillingProvider, BillingProviderSubscriptionPage } from "./billing-provider";

const DEFAULT_PAGE_LIMIT = 100;
const MAX_PAGE_LIMIT = 100;
export const DEFAULT_PROVIDER_SUBSCRIPTIONS = 1000;
export const MAX_PROVIDER_SUBSCRIPTIONS = 10_000;

export interface BillingProviderOrphan {
  providerSubscriptionId: string;
  status: "active";
  livemode: boolean;
  ownerId: string | null;
  currentPeriodEnd: string | null;
}

export interface BillingProviderReconciliationReport {
  checkedAt: string;
  finishedAt: string;
  durationMs: number;
  /** Provider subscriptions inspected, including ignored ones. */
  scanned: number;
  /** Provider subscriptions with a local row. */
  linked: number;
  /** Deliberately orphaned subscriptions recorded in the tombstone table. */
  tombstoned: number;
  /** Non-active subscriptions and rows from another provider mode. */
  ignored: number;
  /** Active subscriptions with neither a local row nor a tombstone. */
  findings: BillingProviderOrphan[];
  /** Provider cursor for the next run; null when the enumeration ended. */
  nextCursor: string | null;
  /** True when a page request failed and the scan restarted from the beginning. */
  restarted: boolean;
}

function boundedWholeNumber(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/** Exit 0 only when the provider enumeration ended with no active orphans. */
export function billingProviderReconciliationExitCode(
  report: BillingProviderReconciliationReport,
): 0 | 1 {
  return report.findings.length > 0 || report.nextCursor !== null ? 1 : 0;
}

/**
 * Reasons a scheduled coverage alarm should fire for this reconciliation.
 * A resumed run can legitimately reach an empty page, so a zero scan only
 * alarms when the enumeration effectively started from the beginning; a
 * restart counts as starting over.
 */
export function billingProviderReconciliationAlarm(
  report: BillingProviderReconciliationReport,
  options: { resumed: boolean },
): string[] {
  const reasons: string[] = [];
  if (report.findings.length > 0) reasons.push("findings");
  if (report.nextCursor !== null) reasons.push("incomplete");
  if (report.scanned === 0 && (report.restarted || !options.resumed)) {
    reasons.push("no subscriptions scanned");
  }
  return reasons;
}

/**
 * Reads the provider's subscriptions and reports active ones that have neither
 * a local row nor a deliberately orphaned tombstone. It never writes provider
 * or local billing state.
 */
export async function runBillingProviderReconciliation(input: {
  store: BillingStore;
  provider: BillingProvider;
  livemode: boolean;
  limit?: number;
  maxSubscriptions?: number;
  /** Provider cursor from a previous bounded run. */
  cursor?: string | null;
  /** Findings carried from a previous partial pass. */
  previousFindings?: BillingProviderOrphan[];
  now?: () => number;
}): Promise<BillingProviderReconciliationReport> {
  const list = input.provider.listSubscriptions;
  if (!list) {
    throw new Error("This billing provider cannot enumerate subscriptions for reconciliation.");
  }
  const limit = boundedWholeNumber("limit", input.limit ?? DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT);
  const maxSubscriptions = boundedWholeNumber(
    "maxSubscriptions",
    input.maxSubscriptions ?? DEFAULT_PROVIDER_SUBSCRIPTIONS,
    MAX_PROVIDER_SUBSCRIPTIONS,
  );
  const clock = input.now ?? (() => Date.now());
  const startedMs = clock();
  const startedAt = new Date(startedMs).toISOString();
  const startedFromBeginning = (input.cursor ?? null) === null;
  const knownFindings = new Map<string, BillingProviderOrphan>();
  for (const finding of input.previousFindings ?? []) {
    knownFindings.set(finding.providerSubscriptionId, { ...finding });
  }
  let seenFindingIds = new Set<string>();
  let scanned = 0;
  let linked = 0;
  let tombstoned = 0;
  let ignored = 0;
  let cursor: string | null = input.cursor ?? null;
  let lastProcessedId: string | null = null;
  let nextCursor: string | null = null;
  let restarted = false;

  for (;;) {
    let page: BillingProviderSubscriptionPage;
    try {
      page = await list.call(input.provider, { cursor, limit });
    } catch (error) {
      if (restarted || cursor === null) throw error;
      // The provider can reject a cursor whose subscription was canceled or
      // removed since the last run. A read-only rescan is safer than failing
      // the scheduled audit forever, so restart once from the beginning and
      // discard any partial page results.
      restarted = true;
      cursor = null;
      scanned = 0;
      linked = 0;
      tombstoned = 0;
      ignored = 0;
      // The abandoned attempt's sightings do not count for the restarted pass.
      seenFindingIds = new Set<string>();
      continue;
    }
    if (page.subscriptions.length === 0) break;

    let stopped = false;
    for (const subscription of page.subscriptions) {
      if (scanned >= maxSubscriptions) {
        nextCursor = lastProcessedId;
        stopped = true;
        break;
      }
      lastProcessedId = subscription.providerSubscriptionId;
      scanned += 1;

      if (subscription.livemode !== input.livemode) {
        ignored += 1;
        continue;
      }
      const local = await input.store.findSubscriptionByProviderId(
        subscription.providerSubscriptionId,
      );
      if (local) {
        linked += 1;
        continue;
      }
      if (
        await input.store.isOrphanedProviderSubscription(
          input.provider.name,
          subscription.providerSubscriptionId,
        )
      ) {
        tombstoned += 1;
        continue;
      }
      if (subscription.status === "active") {
        const finding: BillingProviderOrphan = {
          providerSubscriptionId: subscription.providerSubscriptionId,
          status: "active",
          livemode: subscription.livemode,
          ownerId: subscription.ownerId,
          currentPeriodEnd: subscription.currentPeriodEnd,
        };
        knownFindings.set(finding.providerSubscriptionId, finding);
        seenFindingIds.add(finding.providerSubscriptionId);
      } else {
        ignored += 1;
      }
    }
    if (stopped) break;
    // A page that ends the list is complete even when it filled the cap exactly.
    if (page.nextCursor === null) break;
    if (scanned >= maxSubscriptions) {
      nextCursor = lastProcessedId;
      break;
    }
    cursor = page.nextCursor;
  }

  const findings = [...knownFindings.values()];
  const finalFindings =
    (startedFromBeginning || restarted) && nextCursor === null
      ? findings.filter((finding) => seenFindingIds.has(finding.providerSubscriptionId))
      : findings;
  const finishedMs = clock();
  return {
    checkedAt: startedAt,
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: finishedMs - startedMs,
    scanned,
    linked,
    tombstoned,
    ignored,
    findings: finalFindings,
    nextCursor,
    restarted,
  };
}

/** Compact operator-facing output; the reconciliation never changes state. */
export function formatBillingProviderReconciliation(
  report: BillingProviderReconciliationReport,
): string {
  const lines = [
    "StoryFrame provider-first billing audit (read-only)",
    `scanned: ${report.scanned}  linked: ${report.linked}  tombstones: ${report.tombstoned}  ignored: ${report.ignored}  findings: ${report.findings.length}`,
    `checked at: ${report.checkedAt}`,
  ];
  if (report.restarted) {
    lines.push(
      "RESTART a resumed page failed; the audit restarted from the beginning. Nothing was changed.",
    );
  }
  for (const finding of report.findings) {
    lines.push(
      `ORPHAN ${finding.providerSubscriptionId} owner=${finding.ownerId ?? "none"} status=active period_end=${finding.currentPeriodEnd ?? "unknown"}`,
    );
  }
  if (report.nextCursor !== null) {
    lines.push(
      `INCOMPLETE  stopped at the subscription cap; resume with --provider-first --cursor ${report.nextCursor}. Nothing was changed.`,
    );
  } else if (report.findings.length === 0) {
    lines.push("PASS no active provider subscriptions without a local row or tombstone.");
  } else {
    lines.push(
      "FAIL active provider subscriptions have no local row or tombstone. Nothing was changed.",
    );
  }
  return lines.join("\n");
}

/** Stable machine-readable result for the reconciliation: one JSON object. */
export function formatBillingProviderReconciliationJson(
  report: BillingProviderReconciliationReport,
  mode: "test" | "live",
): string {
  return JSON.stringify(
    {
      mode,
      checkedAt: report.checkedAt,
      finishedAt: report.finishedAt,
      durationMs: report.durationMs,
      restarted: report.restarted,
      counts: {
        scanned: report.scanned,
        linked: report.linked,
        tombstoned: report.tombstoned,
        ignored: report.ignored,
        findings: report.findings.length,
      },
      findings: report.findings,
      nextCursor: report.nextCursor,
    },
    null,
    2,
  );
}
