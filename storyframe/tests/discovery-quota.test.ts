import { describe, expect, it } from "vitest";
import {
  createSupabaseDiscoveryQuotaLedger,
  DiscoveryQuotaError,
  pacificDay,
} from "../server/discovery-quota";
import { createMemoryDiscoveryQuotaLedger } from "./fake-discovery-quota";

describe("Pacific-Time quota day", () => {
  it("turns over at midnight Pacific, not midnight UTC", () => {
    // PST is UTC-8: 07:59:59Z is still the previous Pacific day.
    expect(pacificDay(Date.parse("2026-12-01T07:59:59.000Z"))).toBe("2026-11-30");
    expect(pacificDay(Date.parse("2026-12-01T08:00:00.000Z"))).toBe("2026-12-01");
    // PDT is UTC-7: the summer boundary is one hour earlier in UTC.
    expect(pacificDay(Date.parse("2026-07-01T06:59:59.000Z"))).toBe("2026-06-30");
    expect(pacificDay(Date.parse("2026-07-01T07:00:00.000Z"))).toBe("2026-07-01");
  });

  it("handles the year boundary and the fall-back hour", () => {
    expect(pacificDay(Date.parse("2027-01-01T07:30:00.000Z"))).toBe("2026-12-31");
    // 2026-11-01 09:00Z is when PDT becomes PST; both instants are Nov 1.
    expect(pacificDay(Date.parse("2026-11-01T08:30:00.000Z"))).toBe("2026-11-01");
    expect(pacificDay(Date.parse("2026-11-01T09:30:00.000Z"))).toBe("2026-11-01");
  });

  it("rejects a non-finite timestamp", () => {
    expect(() => pacificDay(Number.NaN)).toThrow(/finite timestamp/);
  });
});

describe("in-memory quota ledger", () => {
  it("keeps each day and bucket independent", async () => {
    const memory = createMemoryDiscoveryQuotaLedger({ "2026-12-01:search": 99 });
    expect(await memory.ledger.reserve({ day: "2026-12-01", bucket: "search", units: 1, limit: 100 })).toEqual({
      ok: true,
      used: 100,
    });
    expect(await memory.ledger.reserve({ day: "2026-12-01", bucket: "search", units: 1, limit: 100 })).toEqual({
      ok: false,
    });
    expect(memory.used("2026-12-01", "search")).toBe(100);
    // The units bucket and the next day both start fresh.
    expect(await memory.ledger.reserve({ day: "2026-12-01", bucket: "units", units: 101, limit: 10_000 })).toMatchObject({
      ok: true,
      used: 101,
    });
    expect(await memory.ledger.reserve({ day: "2026-12-02", bucket: "search", units: 1, limit: 100 })).toMatchObject({
      ok: true,
      used: 1,
    });
  });
});

function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = init ?? {};
    calls.push({ url: String(input), init: request });
    return respond(String(input), request);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function ledgerWith(respond: (url: string, init: RequestInit) => Response) {
  const { calls, fetchImpl } = fakeFetch(respond);
  return {
    calls,
    ledger: createSupabaseDiscoveryQuotaLedger({
      url: "https://project.supabase.co/",
      serviceRoleKey: "service-role-test",
      timeoutMs: 1_000,
      fetchImpl,
    }),
  };
}

describe("Supabase quota ledger", () => {
  it("reserves through one RPC with the Pacific day and bucket", async () => {
    const { calls, ledger } = ledgerWith(() => new Response("42", { status: 200 }));
    expect(
      await ledger.reserve({ day: "2026-12-01", bucket: "units", units: 101, limit: 10_000 }),
    ).toEqual({ ok: true, used: 42 });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://project.supabase.co/rest/v1/rpc/reserve_youtube_quota",
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      p_day: "2026-12-01",
      p_bucket: "units",
      p_units: 101,
      p_limit: 10_000,
    });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.apikey).toBe("service-role-test");
    expect(headers.Authorization).toBe("Bearer service-role-test");
  });

  it("treats a null function result as a refusal, not a failure", async () => {
    const { ledger } = ledgerWith(() => new Response("null", { status: 200 }));
    expect(
      await ledger.reserve({ day: "2026-12-01", bucket: "search", units: 1, limit: 100 }),
    ).toEqual({ ok: false });
  });

  it("refuses an impossible reservation without a round trip", async () => {
    const { calls, ledger } = ledgerWith(() => new Response("1", { status: 200 }));
    expect(
      await ledger.reserve({ day: "2026-12-01", bucket: "units", units: 20_000, limit: 10_000 }),
    ).toEqual({ ok: false });
    expect(calls).toHaveLength(0);
  });

  it("rejects a malformed unit count or reservation result", async () => {
    const { ledger } = ledgerWith(() => new Response("[]", { status: 200 }));
    await expect(
      ledger.reserve({ day: "2026-12-01", bucket: "search", units: 0, limit: 100 }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });
    await expect(
      ledger.reserve({ day: "2026-12-01", bucket: "search", units: 1, limit: 100 }),
    ).rejects.toBeInstanceOf(DiscoveryQuotaError);
    await expect(
      ledger.reserve({ day: "12/01/2026", bucket: "search", units: 1, limit: 100 }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });
  });

  it("reports an unavailable ledger without leaking its response", async () => {
    const { ledger } = ledgerWith(() => new Response("upstream detail", { status: 503 }));
    await expect(
      ledger.reserve({ day: "2026-12-01", bucket: "search", units: 1, limit: 100 }),
    ).rejects.toMatchObject({
      code: "DISCOVERY_LEDGER_UNAVAILABLE",
      message: "The discovery quota ledger is unavailable (HTTP 503).",
    });
  });

  it("reads one bucket's usage without creating a row", async () => {
    const withUsage = ledgerWith(() => new Response('[{"used":7}]', { status: 200 }));
    expect(await withUsage.ledger.used({ day: "2026-12-01", bucket: "search" })).toBe(7);
    expect(withUsage.calls).toHaveLength(1);
    expect(withUsage.calls[0]?.init.method).toBe("GET");
    expect(withUsage.calls[0]?.url).toContain("/rest/v1/youtube_quota_ledger?");
    expect(withUsage.calls[0]?.url).toContain("day=eq.2026-12-01");
    expect(withUsage.calls[0]?.url).toContain("bucket=eq.search");

    const empty = ledgerWith(() => new Response("[]", { status: 200 }));
    expect(await empty.ledger.used({ day: "2026-12-01", bucket: "units" })).toBe(0);
  });

  it("rejects malformed usage and a non-Pacific day", async () => {
    const malformed = ledgerWith(() => new Response('[{"used":"many"}]', { status: 200 }));
    await expect(
      malformed.ledger.used({ day: "2026-12-01", bucket: "search" }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });

    const { calls, ledger } = ledgerWith(() => new Response("[]", { status: 200 }));
    await expect(
      ledger.used({ day: "12/01/2026", bucket: "search" }),
    ).rejects.toMatchObject({ code: "DISCOVERY_LEDGER_UNAVAILABLE" });
    expect(calls).toHaveLength(0);
  });
});
