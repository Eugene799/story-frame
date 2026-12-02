import { describe, expect, it } from "vitest";
import {
  evaluateDiscoveryMonitor,
  formatDiscoveryMonitorReport,
  readDiscoveryMonitor,
  resolveDiscoveryAlertThresholds,
  type DiscoveryMonitorAccounts,
} from "../server/discovery-monitor";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const DAY = "2026-12-02";
const KEY = "service-role-test";

const NO_ACCOUNTS: DiscoveryMonitorAccounts = {
  accounts: 0,
  batches: 0,
  refreshes: 0,
  searchesInFlight: 0,
  atBatchLimit: 0,
  atRefreshLimit: 0,
  overBatchLimit: 0,
  overRefreshLimit: 0,
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface MonitorCall {
  url: URL;
  method: string;
}

function monitorFetch(overrides: Record<string, (url: URL) => Response> = {}) {
  const calls: MonitorCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, method: init?.method ?? "GET" });
    const override = overrides[url.pathname];
    if (override) return override(url);
    if (url.pathname === "/rest/v1/youtube_quota_ledger") return json([]);
    if (url.pathname === "/rest/v1/youtube_discovery_account_ledger") return json([]);
    throw new Error(`unexpected request ${url.href}`);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("discovery quota monitor", () => {
  it("warns at 70% and turns critical at 90% of a user cap", () => {
    const warning = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 56, units: 0 },
      accounts: NO_ACCOUNTS,
    });
    expect(warning.status).toBe("warning");
    expect(warning.alerts).toMatchObject([{ code: "search-warning", level: "warning" }]);
    expect(warning.buckets[0]).toMatchObject({
      bucket: "search",
      used: 56,
      userLimit: 80,
      projectLimit: 100,
      remaining: 24,
      state: "warning",
    });

    const critical = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 72, units: 8_550 },
      accounts: NO_ACCOUNTS,
    });
    expect(critical.status).toBe("critical");
    expect(critical.alerts.map((alert) => alert.code)).toEqual([
      "search-critical",
      "units-critical",
    ]);
  });

  it("flags reserve and project breaches above the user cap", () => {
    const reserve = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 81, units: 0 },
      accounts: NO_ACCOUNTS,
    });
    expect(reserve.status).toBe("critical");
    expect(reserve.alerts[0]).toMatchObject({ code: "search-reserve-breach", level: "critical" });
    expect(reserve.buckets[0]).toMatchObject({ remaining: 0, state: "critical" });

    const project = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 101, units: 0 },
      accounts: NO_ACCOUNTS,
    });
    expect(project.alerts[0]).toMatchObject({ code: "search-project-breach" });
  });

  it("uses caller-supplied thresholds and rejects an invalid pair", () => {
    const early = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 40, units: 0 },
      accounts: NO_ACCOUNTS,
      thresholds: { warning: 0.5, critical: 0.75 },
    });
    expect(early.status).toBe("warning");
    expect(early.thresholds).toEqual({ warning: 0.5, critical: 0.75 });

    expect(() => resolveDiscoveryAlertThresholds({ warning: 0.9, critical: 0.7 })).toThrow(
      /0 < warning < critical <= 1/,
    );
    expect(() => resolveDiscoveryAlertThresholds({ critical: 1.1 })).toThrow(RangeError);
  });

  it("flags account rows above the daily counters", () => {
    const report = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 0, units: 0 },
      accounts: { ...NO_ACCOUNTS, accounts: 2, overBatchLimit: 1, overRefreshLimit: 2 },
    });
    expect(report.status).toBe("critical");
    expect(report.alerts.map((alert) => alert.code)).toEqual([
      "account-batches-over-cap",
      "account-refreshes-over-cap",
    ]);
  });

  it("reads both ledgers for the Pacific day with GET requests only", async () => {
    const { calls, fetchImpl } = monitorFetch({
      "/rest/v1/youtube_quota_ledger": () =>
        json([
          { bucket: "search", used: 56 },
          { bucket: "units", used: 6_650 },
        ]),
      "/rest/v1/youtube_discovery_account_ledger": (url) =>
        url.searchParams.get("offset") === "0"
          ? json([
              {
                batches: 4,
                refreshes: 1,
                search_holder: "22222222-2222-4222-8222-222222222222",
                search_expires_at: "2026-12-02T12:01:00.000Z",
              },
              {
                batches: 1,
                refreshes: 0,
                search_holder: null,
                search_expires_at: null,
              },
            ])
          : json([]),
    });

    const report = await readDiscoveryMonitor({
      url: "https://project.supabase.co/",
      serviceRoleKey: KEY,
      now: NOW,
      fetchImpl,
      timeoutMs: 1_000,
    });

    expect(report.day).toBe(DAY);
    expect(report.status).toBe("warning");
    expect(report.buckets.map((bucket) => bucket.used)).toEqual([56, 6_650]);
    expect(report.accounts).toEqual({
      accounts: 2,
      batches: 5,
      refreshes: 1,
      searchesInFlight: 1,
      atBatchLimit: 1,
      atRefreshLimit: 1,
      overBatchLimit: 0,
      overRefreshLimit: 0,
    });
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(calls.every((call) => call.url.pathname.startsWith("/rest/v1/"))).toBe(true);
    expect(calls.every((call) => call.url.searchParams.get("day") === `eq.${DAY}`)).toBe(true);
    expect(calls[0]?.url.searchParams.get("select")).toBe("bucket,used");
    expect(calls[1]?.url.searchParams.get("select")).toBe(
      "batches,refreshes,search_holder,search_expires_at",
    );
    expect(calls[1]?.url.searchParams.get("offset")).toBe("0");
    expect(calls[2]?.url.searchParams.get("offset")).toBe("2");
  });

  it("pages through the account ledger instead of stopping after one page", async () => {
    const accounts = Array.from({ length: 1_001 }, (_, index) => ({
      batches: index === 0 ? 4 : 1,
      refreshes: 0,
      search_holder: null,
      search_expires_at: null,
    }));
    const accountCalls: URL[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/rest/v1/youtube_quota_ledger") return json([]);
      if (url.pathname === "/rest/v1/youtube_discovery_account_ledger") {
        expect(init?.method ?? "GET").toBe("GET");
        accountCalls.push(url);
        const offset = Number(url.searchParams.get("offset"));
        const limit = Number(url.searchParams.get("limit"));
        return json(accounts.slice(offset, offset + limit));
      }
      throw new Error(`unexpected request ${url.href}`);
    }) as typeof fetch;

    const report = await readDiscoveryMonitor({
      url: "https://project.supabase.co",
      serviceRoleKey: KEY,
      now: NOW,
      fetchImpl,
    });

    expect(report.accounts.accounts).toBe(1_001);
    expect(report.accounts.batches).toBe(1_004);
    expect(report.accounts.atBatchLimit).toBe(1);
    expect(accountCalls.map((url) => url.searchParams.get("offset"))).toEqual([
      "0",
      "1000",
      "1001",
    ]);
    expect(accountCalls.every((url) => url.searchParams.get("limit") === "1000")).toBe(true);
    expect(accountCalls.every((url) => url.searchParams.get("order") === "owner_id.asc")).toBe(
      true,
    );
  });

  it("treats absent ledger rows as zero usage", async () => {
    const report = await readDiscoveryMonitor({
      url: "https://project.supabase.co",
      serviceRoleKey: KEY,
      now: NOW,
      fetchImpl: monitorFetch().fetchImpl,
    });
    expect(report.status).toBe("ok");
    expect(report.buckets.map((bucket) => bucket.used)).toEqual([0, 0]);
    expect(report.accounts).toEqual(NO_ACCOUNTS);
  });

  it("rejects malformed rows, HTTP failures, and an unreachable ledger", async () => {
    await expect(
      readDiscoveryMonitor({
        url: "https://project.supabase.co",
        serviceRoleKey: KEY,
        now: NOW,
        fetchImpl: monitorFetch({
          "/rest/v1/youtube_quota_ledger": () => json([{ bucket: "search", used: "many" }]),
        }).fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });

    await expect(
      readDiscoveryMonitor({
        url: "https://project.supabase.co",
        serviceRoleKey: KEY,
        now: NOW,
        fetchImpl: monitorFetch({
          "/rest/v1/youtube_discovery_account_ledger": () => new Response("no", { status: 503 }),
        }).fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });

    await expect(
      readDiscoveryMonitor({
        url: "https://project.supabase.co",
        serviceRoleKey: KEY,
        now: NOW,
        fetchImpl: monitorFetch({
          "/rest/v1/youtube_quota_ledger": () => {
            throw new Error(`network down for ${KEY}`);
          },
        }).fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });
  });

  it("requires both ledger credentials and formats alerts without secrets", async () => {
    await expect(
      readDiscoveryMonitor({ url: "https://project.supabase.co", serviceRoleKey: "  " }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });

    const report = evaluateDiscoveryMonitor({
      day: DAY,
      usage: { search: 81, units: 0 },
      accounts: NO_ACCOUNTS,
    });
    const text = formatDiscoveryMonitorReport(report);
    expect(text).toContain("Discovery quota monitor: CRITICAL");
    expect(text).toContain("search: 81/80");
    expect(text).toContain("CRITICAL");
    expect(text).toContain("reserve is in use");
    expect(text).not.toContain(KEY);
  });
});
