import {
  createBillingService,
  type BillingDriftDifference,
  type BillingDriftReason,
  type BillingStore,
  type BillingSubscriptionDrift,
} from "./billing";
import type { BillingProvider } from "./billing-provider";
import { DEFAULT_BILLING_PLANS } from "./billing-plans";
import { MAX_PROVIDER_SUBSCRIPTIONS } from "./billing-reconcile";

export const BILLING_AUDIT_USAGE =
  "Usage: npm run audit:billing -- --owner <uuid>\n" +
  "       npm run audit:billing -- --all [--limit <n>] [--max-accounts <n>] [--max-runtime <seconds>] [--after <uuid>] [--state-file <path>] [--coverage-alarm] [--json]\n" +
  "       npm run audit:billing -- --provider-first [--max-subscriptions <n>] [--cursor <id>] [--state-file <path>] [--coverage-alarm] [--json]";

const OWNER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const DEFAULT_MAX_ACCOUNTS = 100;
const MAX_ACCOUNTS = 1000;
const DEFAULT_MAX_RUNTIME_SECONDS = 300;
const MAX_RUNTIME_SECONDS = 3600;

type StripeKeyMode = "test" | "live";

export type BillingAuditArguments =
  | { mode: "owner"; ownerId: string }
  | {
      mode: "provider";
      cursor: string | null;
      maxSubscriptions: number | null;
      stateFile: string | null;
      coverageAlarm: boolean;
      json: boolean;
    }
  | {
      mode: "sweep";
      after: string | null;
      limit: number;
      maxAccounts: number;
      maxRuntimeMs: number;
      stateFile: string | null;
      coverageAlarm: boolean;
      json: boolean;
    };

/** Rejects publishable/invalid keys before the CLI makes a Stripe request. */
export function stripeKeyMode(secretKey: string): StripeKeyMode | null {
  const match = /^(?:sk|rk)_(test|live)_.+$/.exec(secretKey.trim());
  return match ? (match[1] as StripeKeyMode) : null;
}

function accountId(flag: string, value: string): string {
  if (!OWNER_ID_PATTERN.test(value)) throw new Error(`${flag} must be a UUID.`);
  return value.toLowerCase();
}

/** Rejects a value that is not a whole number within 1..max. */
function boundedWholeNumber(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

function wholeNumber(flag: string, value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  return boundedWholeNumber(flag, /^\d+$/.test(value) ? Number(value) : 0, max);
}

/** Parses one account or a bounded sweep without touching configuration. */
export function parseBillingAuditArguments(argv: string[]): BillingAuditArguments {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith("--")) throw new Error(`Unknown argument "${argument}".`);
    const equals = argument.indexOf("=");
    const name = equals < 0 ? argument : argument.slice(0, equals);
    const inline = equals < 0 ? undefined : argument.slice(equals + 1);
    if (
      name === "--all" ||
      name === "--json" ||
      name === "--coverage-alarm" ||
      name === "--provider-first"
    ) {
      if (inline !== undefined) throw new Error(`${name} does not take a value.`);
      if (flags.has(name)) throw new Error(`${name} may only be given once.`);
      flags.add(name);
      continue;
    }
    if (
      name !== "--owner" &&
      name !== "--after" &&
      name !== "--cursor" &&
      name !== "--max-subscriptions" &&
      name !== "--limit" &&
      name !== "--max-accounts" &&
      name !== "--max-runtime" &&
      name !== "--state-file"
    ) {
      throw new Error(`Unknown argument "${argument}".`);
    }
    if (values.has(name)) throw new Error(`${name} may only be given once.`);
    const value = inline ?? argv[index + 1];
    if (
      value === undefined ||
      value.trim() === "" ||
      (inline === undefined && value.startsWith("--"))
    ) {
      throw new Error(`${name} requires a value.`);
    }
    if (inline === undefined) index += 1;
    values.set(name, value.trim());
  }

  const all = flags.has("--all");
  const json = flags.has("--json");
  const coverageAlarm = flags.has("--coverage-alarm");
  const providerFirst = flags.has("--provider-first");
  const owner = values.get("--owner");
  if (providerFirst) {
    for (const name of [...flags, ...values.keys()]) {
      if (
        name !== "--provider-first" &&
        name !== "--json" &&
        name !== "--coverage-alarm" &&
        name !== "--cursor" &&
        name !== "--max-subscriptions" &&
        name !== "--state-file"
      ) {
        throw new Error(`${name} cannot be combined with --provider-first.`);
      }
    }
    const stateFile = values.get("--state-file") ?? null;
    const cursor = values.get("--cursor") ?? null;
    if (stateFile !== null && cursor !== null) {
      throw new Error(
        "--state-file manages the provider cursor and cannot be combined with --cursor.",
      );
    }
    const maxSubscriptionsValue = values.get("--max-subscriptions");
    const maxSubscriptions =
      maxSubscriptionsValue === undefined
        ? null
        : wholeNumber(
            "--max-subscriptions",
            maxSubscriptionsValue,
            0,
            MAX_PROVIDER_SUBSCRIPTIONS,
          );
    return {
      mode: "provider",
      cursor,
      maxSubscriptions,
      stateFile,
      coverageAlarm,
      json,
    };
  }
  if (values.has("--cursor")) throw new Error("--cursor requires --provider-first.");
  if (values.has("--max-subscriptions")) {
    throw new Error("--max-subscriptions requires --provider-first.");
  }
  if (all && owner !== undefined) throw new Error("--owner and --all cannot be combined.");
  if (!all) {
    if (values.has("--after")) throw new Error("--after requires --all.");
    if (values.has("--limit")) throw new Error("--limit requires --all.");
    if (values.has("--max-accounts")) throw new Error("--max-accounts requires --all.");
    if (values.has("--max-runtime")) throw new Error("--max-runtime requires --all.");
    if (values.has("--state-file")) throw new Error("--state-file requires --all.");
    if (coverageAlarm) throw new Error("--coverage-alarm requires --all.");
    if (json) throw new Error("--json requires --all.");
    if (owner === undefined) throw new Error("--owner or --all is required.");
    return { mode: "owner", ownerId: accountId("--owner", owner) };
  }

  const after = values.get("--after");
  if (values.has("--state-file") && after !== undefined) {
    throw new Error("--state-file manages the sweep cursor and cannot be combined with --after.");
  }
  return {
    mode: "sweep",
    after: after === undefined ? null : accountId("--after", after),
    limit: wholeNumber("--limit", values.get("--limit"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
    maxAccounts: wholeNumber(
      "--max-accounts",
      values.get("--max-accounts"),
      DEFAULT_MAX_ACCOUNTS,
      MAX_ACCOUNTS,
    ),
    maxRuntimeMs:
      wholeNumber(
        "--max-runtime",
        values.get("--max-runtime"),
        DEFAULT_MAX_RUNTIME_SECONDS,
        MAX_RUNTIME_SECONDS,
      ) * 1000,
    stateFile: values.get("--state-file") ?? null,
    coverageAlarm,
    json,
  };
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

export interface BillingAuditSweepEntry {
  ownerId: string;
  report: BillingSubscriptionDrift | null;
  error: string | null;
}

export interface BillingAuditSweepReport {
  /** When the sweep started. */
  checkedAt: string;
  finishedAt: string;
  /** Wall-clock duration of the run in milliseconds. */
  durationMs: number;
  checked: number;
  clean: number;
  drifted: number;
  failed: number;
  /** Drifted and failed accounts only; clean accounts are counted, not listed. */
  entries: BillingAuditSweepEntry[];
  /** Resume cursor for the next run; null when every row was checked. */
  nextOwnerId: string | null;
}

/** Exit 0 only when every subscription in the sweep was checked clean. */
export function billingAuditSweepExitCode(report: BillingAuditSweepReport): 0 | 1 {
  return report.drifted > 0 || report.failed > 0 || report.nextOwnerId !== null ? 1 : 0;
}

/** Reasons a scheduled coverage alarm should fire for this sweep report. */
export function billingAuditSweepAlarm(report: BillingAuditSweepReport): string[] {
  const reasons: string[] = [];
  if (report.drifted > 0) reasons.push("drift");
  if (report.failed > 0) reasons.push("errors");
  if (report.nextOwnerId !== null) reasons.push("incomplete");
  if (report.checked === 0) reasons.push("no accounts checked");
  return reasons;
}

/** Compact sweep output: counts, failures only, and the resume cursor. */
export function formatBillingAuditSweep(report: BillingAuditSweepReport): string {
  const lines = [
    "StoryFrame billing audit sweep (read-only)",
    `checked: ${report.checked}  clean: ${report.clean}  drift: ${report.drifted}  errors: ${report.failed}`,
    `checked at: ${report.checkedAt}`,
  ];
  for (const entry of report.entries) {
    if (entry.report === null) {
      lines.push(`ERROR ${entry.ownerId} ${entry.error ?? "unknown error"}`);
      continue;
    }
    lines.push(`FAIL ${entry.ownerId} ${reasonLabel(entry.report.reason)}.`);
    for (const difference of entry.report.differences) {
      lines.push(
        `  ${difference.field}: local=${formatValue(difference.local)} provider=${formatValue(difference.provider)}`,
      );
    }
  }
  if (report.nextOwnerId !== null) {
    lines.push(
      `INCOMPLETE  stopped before the end; resume with --all --after ${report.nextOwnerId}. Nothing was changed.`,
    );
  } else if (report.drifted === 0 && report.failed === 0) {
    lines.push(
      report.checked === 0
        ? "PASS no subscriptions matched; nothing to check."
        : "PASS no drift in any checked account.",
    );
  } else {
    lines.push("FAIL the sweep found drift or errors. Nothing was changed.");
  }
  return lines.join("\n");
}

/** Stable machine-readable result for the sweep: one JSON object, no prose. */
export function formatBillingAuditSweepJson(
  report: BillingAuditSweepReport,
  mode: "test" | "live",
): string {
  return JSON.stringify(
    {
      mode,
      checkedAt: report.checkedAt,
      finishedAt: report.finishedAt,
      durationMs: report.durationMs,
      counts: {
        checked: report.checked,
        clean: report.clean,
        drifted: report.drifted,
        errors: report.failed,
      },
      failures: report.entries.map((entry) => {
        if (entry.report === null) {
          return { ownerId: entry.ownerId, kind: "error", error: entry.error ?? "unknown error" };
        }
        return {
          ownerId: entry.ownerId,
          kind: "drift",
          subscriptionId: entry.report.subscriptionId,
          reason: entry.report.reason ?? "field_drift",
          checkedAt: entry.report.checkedAt,
          differences: entry.report.differences,
        };
      }),
      nextOwnerId: report.nextOwnerId,
    },
    null,
    2,
  );
}

/** The audit only reads subscriptions, so webhook configuration is unused. */
function auditService(input: {
  store: BillingStore;
  provider: BillingProvider;
  now?: () => number;
}) {
  return createBillingService({
    store: input.store,
    plans: DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan })),
    provider: input.provider,
    webhookSecret: "",
    now: input.now,
  });
}

/**
 * Reads one provider/mode page at a time and audits each account in isolation:
 * a failed read is recorded and the sweep continues with the next account.
 * Nothing is written, and the run stops at `maxAccounts` or at the
 * `maxRuntimeMs` wall-clock budget, checked between accounts so a provider
 * call is never cut off and the last checked owner is a resume cursor. At
 * least one account is checked when rows exist, so an incomplete run always
 * has a real cursor.
 */
export async function runBillingAuditSweep(input: {
  store: BillingStore;
  provider: BillingProvider;
  /** Provider mode being checked; rows in the other mode are skipped. */
  livemode: boolean;
  limit: number;
  maxAccounts: number;
  /** Wall-clock budget in milliseconds; defaults to five minutes. */
  maxRuntimeMs?: number;
  after?: string | null;
  now?: () => number;
}): Promise<BillingAuditSweepReport> {
  const limit = boundedWholeNumber("limit", input.limit, MAX_PAGE_SIZE);
  const maxAccounts = boundedWholeNumber("maxAccounts", input.maxAccounts, MAX_ACCOUNTS);
  const maxRuntimeMs = boundedWholeNumber(
    "maxRuntimeMs",
    input.maxRuntimeMs ?? DEFAULT_MAX_RUNTIME_SECONDS * 1000,
    MAX_RUNTIME_SECONDS * 1000,
  );
  const clock = input.now ?? (() => Date.now());
  const startedMs = clock();
  const deadlineMs = startedMs + maxRuntimeMs;
  const startedAt = new Date(startedMs).toISOString();
  const service = auditService({ store: input.store, provider: input.provider, now: clock });
  const entries: BillingAuditSweepEntry[] = [];
  let checked = 0;
  let clean = 0;
  let drifted = 0;
  let failed = 0;
  let after = input.after ?? null;
  let nextOwnerId: string | null = null;
  let lastCheckedOwnerId: string | null = null;
  let stoppedByRuntime = false;

  for (;;) {
    const page = await input.store.listSubscriptions({
      after: after ?? undefined,
      limit,
      provider: input.provider.name,
      livemode: input.livemode,
    });
    if (page.rows.length === 0) break;

    const rows = page.rows.slice(0, maxAccounts - checked);
    for (const row of rows) {
      if (checked > 0 && clock() >= deadlineMs) {
        stoppedByRuntime = true;
        break;
      }
      checked += 1;
      lastCheckedOwnerId = row.ownerId;
      try {
        const report = await service.checkSubscriptionDrift(row.ownerId);
        if (report.drift) {
          drifted += 1;
          entries.push({ ownerId: row.ownerId, report, error: null });
        } else {
          clean += 1;
        }
      } catch (error) {
        failed += 1;
        entries.push({
          ownerId: row.ownerId,
          report: null,
          error: error instanceof Error ? error.message : "unknown error",
        });
      }
    }

    if (stoppedByRuntime) {
      // The deadline is only checked between accounts, so the last checked
      // owner is both fully audited and the correct resume cursor.
      nextOwnerId = lastCheckedOwnerId;
      break;
    }
    if (rows.length < page.rows.length) {
      // The account limit stopped this page partway through, so the row after
      // the last one checked is the resume cursor.
      nextOwnerId = rows[rows.length - 1]!.ownerId;
      break;
    }
    if (page.nextOwnerId === null) break;
    after = page.nextOwnerId;
    if (checked >= maxAccounts) {
      // A full page always yields a cursor, so one more read is needed to tell
      // "more rows exist" from "the table ended exactly at the limit".
      const probe = await input.store.listSubscriptions({
        after,
        limit: 1,
        provider: input.provider.name,
        livemode: input.livemode,
      });
      nextOwnerId = probe.rows.length > 0 ? after : null;
      break;
    }
  }

  const finishedMs = clock();
  return {
    checkedAt: startedAt,
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: finishedMs - startedMs,
    checked,
    clean,
    drifted,
    failed,
    entries,
    nextOwnerId,
  };
}

/** Runs the existing read-only comparison for one owner. */
export async function runBillingDriftAudit(input: {
  ownerId: string;
  store: BillingStore;
  provider: BillingProvider;
  now?: () => number;
}): Promise<BillingSubscriptionDrift> {
  const service = auditService({ store: input.store, provider: input.provider, now: input.now });
  return service.checkSubscriptionDrift(input.ownerId);
}
