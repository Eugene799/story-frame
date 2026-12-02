/**
 * Read-only discovery quota monitor.
 *
 * Reads the current Pacific-Time quota and account ledgers through PostgREST
 * and reports usage against the user caps and the full Google buckets. It never
 * reserves quota, creates a ledger row, or calls the YouTube Data API.
 *
 * Alerts fire at 70% (warning) and 90% (critical) of each user cap by default.
 * Usage above the user cap means the held-back reserve is being consumed, which
 * is also critical. Account rows above their per-account counters indicate a
 * ledger integrity problem.
 */

import {
  DEFAULT_DISCOVERY_ACCOUNT_LIMITS,
  DEFAULT_DISCOVERY_QUOTA_LIMITS,
  DiscoveryQuotaError,
  GOOGLE_DISCOVERY_QUOTA_LIMITS,
  pacificDay,
  type DiscoveryQuotaBucket,
} from "./discovery-quota";

export interface DiscoveryAlertThresholds {
  /** Fraction of the user cap that raises a warning (default 0.7). */
  warning: number;
  /** Fraction of the user cap that raises a critical alert (default 0.9). */
  critical: number;
}

export const DEFAULT_DISCOVERY_ALERT_THRESHOLDS: DiscoveryAlertThresholds = {
  warning: 0.7,
  critical: 0.9,
};

export type DiscoveryMonitorAlertLevel = "warning" | "critical";

export interface DiscoveryMonitorAlert {
  code: string;
  level: DiscoveryMonitorAlertLevel;
  message: string;
}

export interface DiscoveryMonitorBucket {
  bucket: DiscoveryQuotaBucket;
  used: number;
  userLimit: number;
  projectLimit: number;
  remaining: number;
  /** Usage as a fraction of the user cap; can exceed 1 only if the reserve is used. */
  percent: number;
  state: "ok" | DiscoveryMonitorAlertLevel;
}

export interface DiscoveryMonitorAccounts {
  accounts: number;
  batches: number;
  refreshes: number;
  searchesInFlight: number;
  atBatchLimit: number;
  atRefreshLimit: number;
  overBatchLimit: number;
  overRefreshLimit: number;
}

export interface DiscoveryMonitorReport {
  day: string;
  status: "ok" | DiscoveryMonitorAlertLevel;
  thresholds: DiscoveryAlertThresholds;
  buckets: DiscoveryMonitorBucket[];
  accounts: DiscoveryMonitorAccounts;
  alerts: DiscoveryMonitorAlert[];
}

export interface DiscoveryMonitorOptions {
  url: string;
  serviceRoleKey: string;
  now?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  thresholds?: Partial<DiscoveryAlertThresholds>;
}

const QUOTA_TABLE = "youtube_quota_ledger";
const ACCOUNT_TABLE = "youtube_discovery_account_ledger";
const BUCKETS: DiscoveryQuotaBucket[] = ["search", "units"];
const ACCOUNT_PAGE_SIZE = 1_000;
const MAX_ACCOUNT_PAGES = 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function resolveDiscoveryAlertThresholds(
  partial: Partial<DiscoveryAlertThresholds> = {},
): DiscoveryAlertThresholds {
  const thresholds = { ...DEFAULT_DISCOVERY_ALERT_THRESHOLDS, ...partial };
  if (
    !(thresholds.warning > 0) ||
    !(thresholds.warning < thresholds.critical) ||
    !(thresholds.critical <= 1)
  ) {
    throw new RangeError("Discovery alert thresholds must satisfy 0 < warning < critical <= 1.");
  }
  return thresholds;
}

export function evaluateDiscoveryMonitor(input: {
  day: string;
  usage: Record<DiscoveryQuotaBucket, number>;
  accounts: DiscoveryMonitorAccounts;
  thresholds?: Partial<DiscoveryAlertThresholds>;
}): DiscoveryMonitorReport {
  const thresholds = resolveDiscoveryAlertThresholds(input.thresholds);
  const alerts: DiscoveryMonitorAlert[] = [];

  const buckets = BUCKETS.map((bucket): DiscoveryMonitorBucket => {
    const used = input.usage[bucket];
    const userLimit = DEFAULT_DISCOVERY_QUOTA_LIMITS[bucket];
    const projectLimit = GOOGLE_DISCOVERY_QUOTA_LIMITS[bucket];
    const percent = used / userLimit;
    const label = bucket === "search" ? "search calls" : "data units";

    let state: DiscoveryMonitorBucket["state"] = "ok";
    if (used > projectLimit) {
      state = "critical";
      alerts.push({
        code: `${bucket}-project-breach`,
        level: "critical",
        message: `${label} used ${used} of the project limit ${projectLimit}; the Google bucket is exhausted.`,
      });
    } else if (used > userLimit) {
      state = "critical";
      alerts.push({
        code: `${bucket}-reserve-breach`,
        level: "critical",
        message: `${label} used ${used} of the ${userLimit} user limit; the held-back reserve is in use.`,
      });
    } else if (used >= userLimit * thresholds.critical) {
      state = "critical";
      alerts.push({
        code: `${bucket}-critical`,
        level: "critical",
        message: `${label} used ${used} of ${userLimit} (${Math.round(percent * 100)}%).`,
      });
    } else if (used >= userLimit * thresholds.warning) {
      state = "warning";
      alerts.push({
        code: `${bucket}-warning`,
        level: "warning",
        message: `${label} used ${used} of ${userLimit} (${Math.round(percent * 100)}%).`,
      });
    }

    return {
      bucket,
      used,
      userLimit,
      projectLimit,
      remaining: Math.max(0, userLimit - used),
      percent,
      state,
    };
  });

  const accountLimits = DEFAULT_DISCOVERY_ACCOUNT_LIMITS;
  if (input.accounts.overBatchLimit > 0) {
    alerts.push({
      code: "account-batches-over-cap",
      level: "critical",
      message: `${input.accounts.overBatchLimit} account row(s) exceed the daily batch cap of ${accountLimits.batchesPerDay}.`,
    });
  }
  if (input.accounts.overRefreshLimit > 0) {
    alerts.push({
      code: "account-refreshes-over-cap",
      level: "critical",
      message: `${input.accounts.overRefreshLimit} account row(s) exceed the daily refresh cap of ${accountLimits.refreshesPerDay}.`,
    });
  }

  const status = alerts.some((alert) => alert.level === "critical")
    ? "critical"
    : alerts.length > 0
      ? "warning"
      : "ok";

  return {
    day: input.day,
    status,
    thresholds,
    buckets,
    accounts: input.accounts,
    alerts,
  };
}

function ledgerError(message: string): DiscoveryQuotaError {
  return new DiscoveryQuotaError("DISCOVERY_LEDGER_UNAVAILABLE", message);
}

async function readRows(
  options: DiscoveryMonitorOptions,
  table: string,
  query: string,
): Promise<unknown[]> {
  const base = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${base}/rest/v1/${table}?${query}`, {
      headers: {
        apikey: options.serviceRoleKey,
        Authorization: `Bearer ${options.serviceRoleKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
  } catch {
    throw ledgerError(`The ${table} monitor read is unreachable.`);
  }
  if (!response.ok) {
    throw ledgerError(`The ${table} monitor read is unavailable (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!Array.isArray(payload)) {
    throw ledgerError(`The ${table} monitor read returned unreadable rows.`);
  }
  return payload;
}

/**
 * Read every account row for the day.
 *
 * PostgREST caps a response at the project's max-rows setting, so stopping at
 * the first page — or any short page — would silently undercount the ledger. The
 * read continues until a page is empty. `owner_id` is the first half of the
 * table's primary key, which makes the offset order stable for a fixed day.
 */
async function readAccountRows(
  options: DiscoveryMonitorOptions,
  query: string,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page += 1) {
    const params = new URLSearchParams(query);
    params.set("order", "owner_id.asc");
    params.set("limit", String(ACCOUNT_PAGE_SIZE));
    params.set("offset", String(rows.length));
    const pageRows = await readRows(options, ACCOUNT_TABLE, params.toString());
    if (pageRows.length === 0) return rows;
    rows.push(...pageRows);
  }
  throw ledgerError(
    `The ${ACCOUNT_TABLE} monitor read exceeded ${MAX_ACCOUNT_PAGES} pages; refusing to report a partial ledger.`,
  );
}

export async function readDiscoveryMonitor(
  options: DiscoveryMonitorOptions,
): Promise<DiscoveryMonitorReport> {
  if (options.url.trim().length === 0 || options.serviceRoleKey.trim().length === 0) {
    throw ledgerError("The discovery monitor needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }
  const now = options.now ?? Date.now();
  const day = pacificDay(now);
  const [quotaRows, accountRows] = await Promise.all([
    readRows(options, QUOTA_TABLE, new URLSearchParams({ select: "bucket,used", day: `eq.${day}` }).toString()),
    readAccountRows(
      options,
      new URLSearchParams({
        select: "batches,refreshes,search_holder,search_expires_at",
        day: `eq.${day}`,
      }).toString(),
    ),
  ]);

  const usage: Record<DiscoveryQuotaBucket, number> = { search: 0, units: 0 };
  for (const raw of quotaRows) {
    if (!isRecord(raw) || (raw.bucket !== "search" && raw.bucket !== "units") || !isCount(raw.used)) {
      throw ledgerError("The quota ledger monitor read returned malformed rows.");
    }
    usage[raw.bucket] = raw.used;
  }

  const accounts: DiscoveryMonitorAccounts = {
    accounts: accountRows.length,
    batches: 0,
    refreshes: 0,
    searchesInFlight: 0,
    atBatchLimit: 0,
    atRefreshLimit: 0,
    overBatchLimit: 0,
    overRefreshLimit: 0,
  };
  for (const raw of accountRows) {
    if (!isRecord(raw) || !isCount(raw.batches) || !isCount(raw.refreshes)) {
      throw ledgerError("The account ledger monitor read returned malformed rows.");
    }
    const holder = raw.search_holder;
    const expiresAt = raw.search_expires_at;
    const expires =
      expiresAt === null ? null : typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
    if (
      !(holder === null || typeof holder === "string") ||
      (expires !== null && !Number.isFinite(expires))
    ) {
      throw ledgerError("The account ledger monitor read returned malformed rows.");
    }

    accounts.batches += raw.batches;
    accounts.refreshes += raw.refreshes;
    if (holder !== null && expires !== null && expires > now) accounts.searchesInFlight += 1;
    if (raw.batches >= DEFAULT_DISCOVERY_ACCOUNT_LIMITS.batchesPerDay) accounts.atBatchLimit += 1;
    if (raw.refreshes >= DEFAULT_DISCOVERY_ACCOUNT_LIMITS.refreshesPerDay) accounts.atRefreshLimit += 1;
    if (raw.batches > DEFAULT_DISCOVERY_ACCOUNT_LIMITS.batchesPerDay) accounts.overBatchLimit += 1;
    if (raw.refreshes > DEFAULT_DISCOVERY_ACCOUNT_LIMITS.refreshesPerDay) accounts.overRefreshLimit += 1;
  }

  return evaluateDiscoveryMonitor({
    day,
    usage,
    accounts,
    thresholds: options.thresholds,
  });
}

export function formatDiscoveryMonitorReport(report: DiscoveryMonitorReport): string {
  const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;
  const lines = [
    `Discovery quota monitor: ${report.status.toUpperCase()}`,
    `Pacific day: ${report.day}`,
    `Thresholds: warning ${percent(report.thresholds.warning)}, critical ${percent(report.thresholds.critical)}`,
    ...report.buckets.map(
      (bucket) =>
        `${bucket.bucket}: ${bucket.used}/${bucket.userLimit} user (${bucket.projectLimit} project), ` +
        `remaining ${bucket.remaining}, ${percent(bucket.percent)} — ${bucket.state.toUpperCase()}`,
    ),
    `accounts: ${report.accounts.accounts}; batches ${report.accounts.batches}; refreshes ${report.accounts.refreshes}; ` +
      `searches in flight ${report.accounts.searchesInFlight}; at batch cap ${report.accounts.atBatchLimit}; ` +
      `at refresh cap ${report.accounts.atRefreshLimit}`,
    report.alerts.length === 0
      ? "alerts: none"
      : `alerts: ${report.alerts.map((alert) => `${alert.level} ${alert.code}`).join(", ")}`,
  ];
  for (const alert of report.alerts) {
    lines.push(`  ${alert.level.toUpperCase()} ${alert.message}`);
  }
  return lines.join("\n");
}
