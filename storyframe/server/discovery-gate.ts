/**
 * Live discovery readiness gate.
 *
 * `selectStudioProviders` treats `YOUTUBE_DISCOVERY_MODE=live` as an operator
 * assertion that migrations 41–42 are applied. This gate turns that assertion
 * into a check: it verifies the mode and Data API key, reads both ledgers
 * through PostgREST, and calls the release RPCs with a nonexistent owner so a
 * missing function fails without changing any ledger row.
 *
 * It runs separately from the OAuth submission gate (`--discovery`), makes only
 * read-only requests plus the two no-op release probes, and never prints a
 * credential.
 */

import { isYouTubeDataApiKey } from "./youtube-data";

export type DiscoveryGateCheckState = "pass" | "fail" | "pending";

export interface DiscoveryGateCheck {
  id: string;
  label: string;
  state: DiscoveryGateCheckState;
  detail: string;
}

export interface DiscoveryGateResult {
  ok: boolean;
  checks: DiscoveryGateCheck[];
  summary: { passed: number; failed: number; pending: number; total: number };
}

export interface DiscoveryGateOptions {
  env?: NodeJS.ProcessEnv;
  supabaseUrl?: string | null;
  serviceRoleKey?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const NIL_OWNER = "00000000-0000-4000-8000-000000000000";
const NIL_HOLDER = "00000000-0000-4000-8000-000000000001";
const PROBE_DAY = "1970-01-01";

const LEDGERS = [
  {
    id: "discovery-migration-41",
    label: "Quota ledger (migration 41)",
    table: "youtube_quota_ledger",
    select: "day,bucket,used",
    migration: "41",
  },
  {
    id: "discovery-migration-42",
    label: "Account ledger (migration 42)",
    table: "youtube_discovery_account_ledger",
    select: "batches,refreshes,last_batch_at,search_holder,search_expires_at",
    migration: "42",
  },
] as const;

const RELEASE_PROBES = [
  {
    name: "release_youtube_discovery_batch",
    body: { p_owner_id: NIL_OWNER, p_day: PROBE_DAY, p_holder: NIL_HOLDER },
  },
  {
    name: "release_youtube_discovery_refresh",
    body: { p_owner_id: NIL_OWNER, p_day: PROBE_DAY },
  },
] as const;

function check(
  id: string,
  label: string,
  state: DiscoveryGateCheckState,
  detail: string,
): DiscoveryGateCheck {
  return { id, label, state, detail };
}

function modeCheck(env: NodeJS.ProcessEnv): DiscoveryGateCheck {
  const mode = (env.YOUTUBE_DISCOVERY_MODE ?? "").trim().toLowerCase();
  if (mode === "live") {
    return check("discovery-mode", "Live discovery mode", "pass", "YOUTUBE_DISCOVERY_MODE is live.");
  }
  if (mode === "" || mode === "demo") {
    return check(
      "discovery-mode",
      "Live discovery mode",
      "pending",
      "Live discovery is off; set YOUTUBE_DISCOVERY_MODE=live to enable the live adapter.",
    );
  }
  return check(
    "discovery-mode",
    "Live discovery mode",
    "fail",
    `YOUTUBE_DISCOVERY_MODE is "${mode}", not live or demo.`,
  );
}

function keyCheck(env: NodeJS.ProcessEnv): DiscoveryGateCheck {
  const key = (env.YOUTUBE_DATA_API_KEY ?? "").trim();
  if (!key) {
    return check("discovery-key", "Data API key", "fail", "YOUTUBE_DATA_API_KEY is not configured.");
  }
  if (!isYouTubeDataApiKey(key)) {
    return check(
      "discovery-key",
      "Data API key",
      "fail",
      "YOUTUBE_DATA_API_KEY is not a 39-character Data API key; an OAuth client secret will not be used.",
    );
  }
  return check("discovery-key", "Data API key", "pass", "A Data API key with the expected shape is configured.");
}

function ledgerConfig(
  options: DiscoveryGateOptions,
  env: NodeJS.ProcessEnv,
): { base: string; key: string } | { problem: string } {
  const url = (
    options.supabaseUrl !== undefined ? (options.supabaseUrl ?? "") : (env.SUPABASE_URL ?? "")
  ).trim();
  const key = (
    options.serviceRoleKey !== undefined
      ? (options.serviceRoleKey ?? "")
      : (env.SUPABASE_SERVICE_ROLE_KEY ?? "")
  ).trim();

  const missing: string[] = [];
  if (!url) missing.push("SUPABASE_URL");
  if (!key) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length > 0) {
    return { problem: `Missing ${missing.join(", ")}; the live ledger cannot be checked.` };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch {
    return { problem: "SUPABASE_URL is not an absolute HTTP(S) URL." };
  }
  return { base: url.replace(/\/+$/, ""), key };
}

async function ledgerCheck(
  fetchImpl: typeof fetch,
  base: string,
  serviceRoleKey: string,
  ledger: (typeof LEDGERS)[number],
  timeoutMs: number,
): Promise<DiscoveryGateCheck> {
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    Accept: "application/json",
  };
  try {
    const response = await fetchImpl(
      `${base}/rest/v1/${ledger.table}?select=${ledger.select}&limit=1`,
      { headers, signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) {
      return check(
        ledger.id,
        ledger.label,
        "fail",
        `${ledger.table} is not readable (HTTP ${response.status}); apply migration ${ledger.migration} to this project.`,
      );
    }
    if (!Array.isArray(await response.json().catch(() => null))) {
      return check(
        ledger.id,
        ledger.label,
        "fail",
        `${ledger.table} returned an unreadable response; re-check migration ${ledger.migration}.`,
      );
    }
    return check(
      ledger.id,
      ledger.label,
      "pass",
      `${ledger.table} is readable; migration ${ledger.migration} is applied.`,
    );
  } catch {
    return check(
      ledger.id,
      ledger.label,
      "fail",
      `${ledger.table} is unreachable; check SUPABASE_URL and migration ${ledger.migration}.`,
    );
  }
}

async function releaseRpcCheck(
  fetchImpl: typeof fetch,
  base: string,
  serviceRoleKey: string,
  timeoutMs: number,
): Promise<DiscoveryGateCheck> {
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  for (const probe of RELEASE_PROBES) {
    let failure: string | null = null;
    try {
      const response = await fetchImpl(`${base}/rest/v1/rpc/${probe.name}`, {
        method: "POST",
        headers,
        body: JSON.stringify(probe.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        failure = `${probe.name} is not callable (HTTP ${response.status}); apply migration 42.`;
      } else if ((await response.json().catch(() => null)) !== false) {
        failure = `${probe.name} returned an unexpected probe result; re-check migration 42.`;
      }
    } catch {
      failure = `${probe.name} is unreachable; check SUPABASE_URL and migration 42.`;
    }
    if (failure) return check("discovery-release-rpcs", "Slot release RPCs", "fail", failure);
  }
  return check(
    "discovery-release-rpcs",
    "Slot release RPCs",
    "pass",
    "Both failed-call release RPCs are callable by the service role.",
  );
}

export async function runDiscoveryGate(
  options: DiscoveryGateOptions = {},
): Promise<DiscoveryGateResult> {
  const env = options.env ?? process.env;
  const checks: DiscoveryGateCheck[] = [modeCheck(env), keyCheck(env)];
  const config = ledgerConfig(options, env);

  if ("problem" in config) {
    checks.push(
      check("discovery-ledger-config", "Ledger configuration", "fail", config.problem),
      check("discovery-migration-41", "Quota ledger (migration 41)", "pending", "Not checked: the ledger is not configured."),
      check("discovery-migration-42", "Account ledger (migration 42)", "pending", "Not checked: the ledger is not configured."),
      check("discovery-release-rpcs", "Slot release RPCs", "pending", "Not checked: the ledger is not configured."),
    );
  } else {
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? 5_000;
    checks.push(
      check(
        "discovery-ledger-config",
        "Ledger configuration",
        "pass",
        "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are configured.",
      ),
      ...(await Promise.all(
        LEDGERS.map((ledger) => ledgerCheck(fetchImpl, config.base, config.key, ledger, timeoutMs)),
      )),
      await releaseRpcCheck(fetchImpl, config.base, config.key, timeoutMs),
    );
  }

  const failed = checks.filter((item) => item.state === "fail").length;
  const pending = checks.filter((item) => item.state === "pending").length;
  const passed = checks.filter((item) => item.state === "pass").length;
  return {
    ok: failed === 0 && pending === 0,
    checks,
    summary: { passed, failed, pending, total: checks.length },
  };
}

export function formatDiscoveryGateReport(result: DiscoveryGateResult): string {
  const lines: string[] = [
    `Live discovery gate: ${result.ok ? "PASS" : "BLOCKED"}`,
    `${result.summary.total} checks: ${result.summary.passed} passed, ${result.summary.failed} failed, ${result.summary.pending} pending`,
    "",
    "Live discovery",
  ];
  for (const item of result.checks) {
    const state = item.state === "pass" ? "PASS" : item.state === "fail" ? "FAIL" : "PENDING";
    lines.push(`  ${state.padEnd(8)} ${item.label} — ${item.detail}`);
  }
  return lines.join("\n");
}
