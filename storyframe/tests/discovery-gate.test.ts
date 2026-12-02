import { describe, expect, it } from "vitest";
import {
  formatDiscoveryGateReport,
  runDiscoveryGate,
  type DiscoveryGateCheck,
} from "../server/discovery-gate";

const KEY = "AIzaTestOnlyDiscoveryKey1234567890abcde";
const SERVICE_ROLE_KEY = "service-role-test";
const ENV: NodeJS.ProcessEnv = {
  YOUTUBE_DISCOVERY_MODE: "live",
  YOUTUBE_DATA_API_KEY: KEY,
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface GateCall {
  url: URL;
  method: string;
  body: unknown;
}

function gateFetch(overrides: Record<string, () => Response> = {}) {
  const calls: GateCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const override = overrides[url.pathname];
    if (override) return override();
    if (url.pathname === "/rest/v1/youtube_quota_ledger") return json([]);
    if (url.pathname === "/rest/v1/youtube_discovery_account_ledger") return json([]);
    if (url.pathname === "/rest/v1/rpc/release_youtube_discovery_batch") return json(false);
    if (url.pathname === "/rest/v1/rpc/release_youtube_discovery_refresh") return json(false);
    throw new Error(`unexpected request ${url.href}`);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function state(result: Awaited<ReturnType<typeof runDiscoveryGate>>, id: string): DiscoveryGateCheck {
  const found = result.checks.find((item) => item.id === id);
  if (!found) throw new Error(`missing gate check ${id}`);
  return found;
}

describe("live discovery gate", () => {
  it("passes when the mode, key, migrations, and release RPCs are all ready", async () => {
    const { calls, fetchImpl } = gateFetch();
    const result = await runDiscoveryGate({ env: ENV, fetchImpl, timeoutMs: 1_000 });

    expect(result.ok).toBe(true);
    expect(result.checks.every((item) => item.state === "pass")).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
      "GET /rest/v1/youtube_quota_ledger",
      "GET /rest/v1/youtube_discovery_account_ledger",
      "POST /rest/v1/rpc/release_youtube_discovery_batch",
      "POST /rest/v1/rpc/release_youtube_discovery_refresh",
    ]);
    expect(calls[0]?.url.searchParams.get("select")).toBe("day,bucket,used");
    expect(calls[0]?.url.searchParams.get("limit")).toBe("1");
    expect(calls[1]?.url.searchParams.get("select")).toBe(
      "batches,refreshes,last_batch_at,search_holder,search_expires_at",
    );
    // The probes must not touch a real ledger row.
    expect(calls[2]?.body).toEqual({
      p_owner_id: "00000000-0000-4000-8000-000000000000",
      p_day: "1970-01-01",
      p_holder: "00000000-0000-4000-8000-000000000001",
    });
    expect(calls[3]?.body).toEqual({
      p_owner_id: "00000000-0000-4000-8000-000000000000",
      p_day: "1970-01-01",
    });
  });

  it("fails a missing migration 41 while still checking migration 42", async () => {
    const { fetchImpl } = gateFetch({
      "/rest/v1/youtube_quota_ledger": () => new Response("missing", { status: 404 }),
    });
    const result = await runDiscoveryGate({ env: ENV, fetchImpl, timeoutMs: 1_000 });

    expect(result.ok).toBe(false);
    expect(state(result, "discovery-migration-41")).toMatchObject({ state: "fail" });
    expect(state(result, "discovery-migration-41").detail).toContain("migration 41");
    expect(state(result, "discovery-migration-42").state).toBe("pass");
  });

  it("fails a missing migration 42 and its release RPCs", async () => {
    const { fetchImpl } = gateFetch({
      "/rest/v1/youtube_discovery_account_ledger": () => new Response("missing", { status: 404 }),
      "/rest/v1/rpc/release_youtube_discovery_batch": () => new Response("missing", { status: 404 }),
    });
    const result = await runDiscoveryGate({ env: ENV, fetchImpl, timeoutMs: 1_000 });

    expect(result.ok).toBe(false);
    expect(state(result, "discovery-migration-42").detail).toContain("migration 42");
    expect(state(result, "discovery-release-rpcs")).toMatchObject({ state: "fail" });
    expect(state(result, "discovery-release-rpcs").detail).toContain(
      "release_youtube_discovery_batch",
    );
  });

  it("treats an unreadable ledger response as a failed migration check", async () => {
    const { fetchImpl } = gateFetch({
      "/rest/v1/youtube_quota_ledger": () => json({ not: "a list" }),
    });
    const result = await runDiscoveryGate({ env: ENV, fetchImpl, timeoutMs: 1_000 });
    expect(state(result, "discovery-migration-41").state).toBe("fail");
  });

  it("reports an unreachable ledger without leaking the service key", async () => {
    const { fetchImpl } = gateFetch({
      "/rest/v1/youtube_quota_ledger": () => {
        throw new Error(`network down for ${SERVICE_ROLE_KEY}`);
      },
    });
    const result = await runDiscoveryGate({ env: ENV, fetchImpl, timeoutMs: 1_000 });
    expect(state(result, "discovery-migration-41").detail).toContain("unreachable");
    expect(formatDiscoveryGateReport(result)).not.toContain(SERVICE_ROLE_KEY);
  });

  it("keeps demo mode pending while still checking a configured ledger", async () => {
    const { calls, fetchImpl } = gateFetch();
    const result = await runDiscoveryGate({
      env: { ...ENV, YOUTUBE_DISCOVERY_MODE: "demo" },
      fetchImpl,
      timeoutMs: 1_000,
    });

    expect(result.ok).toBe(false);
    expect(state(result, "discovery-mode")).toMatchObject({ state: "pending" });
    expect(state(result, "discovery-key").state).toBe("pass");
    expect(state(result, "discovery-migration-41").state).toBe("pass");
    expect(calls).toHaveLength(4);
  });

  it("skips the network when the ledger is not configured and never prints the key", async () => {
    const secret = "GOCSPX-test-only-client-secret";
    let calls = 0;
    const result = await runDiscoveryGate({
      env: {
        YOUTUBE_DISCOVERY_MODE: "live",
        YOUTUBE_DATA_API_KEY: secret,
        SUPABASE_URL: "",
        SUPABASE_SERVICE_ROLE_KEY: "",
      },
      fetchImpl: (async () => {
        calls += 1;
        return json([]);
      }) as typeof fetch,
    });

    expect(result.ok).toBe(false);
    expect(state(result, "discovery-key")).toMatchObject({ state: "fail" });
    expect(state(result, "discovery-ledger-config")).toMatchObject({ state: "fail" });
    expect(state(result, "discovery-migration-41").state).toBe("pending");
    expect(state(result, "discovery-release-rpcs").state).toBe("pending");
    expect(calls).toBe(0);
    const report = formatDiscoveryGateReport(result);
    expect(report).toContain("Live discovery gate: BLOCKED");
    expect(report).not.toContain(secret);
    expect(report).not.toContain("GOCSPX");
  });

  it("fails an invalid mode and an invalid Supabase URL", async () => {
    const invalidMode = await runDiscoveryGate({
      env: { ...ENV, YOUTUBE_DISCOVERY_MODE: "sometimes" },
      fetchImpl: gateFetch().fetchImpl,
      timeoutMs: 1_000,
    });
    expect(state(invalidMode, "discovery-mode").state).toBe("fail");

    const invalidUrl = await runDiscoveryGate({
      env: ENV,
      supabaseUrl: "not a url",
      fetchImpl: gateFetch().fetchImpl,
      timeoutMs: 1_000,
    });
    expect(state(invalidUrl, "discovery-ledger-config").state).toBe("fail");
    expect(state(invalidUrl, "discovery-migration-41").state).toBe("pending");
  });
});
