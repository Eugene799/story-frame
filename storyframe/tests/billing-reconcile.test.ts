import { describe, expect, it } from "vitest";
import type { BillingStore } from "../server/billing";
import type {
  BillingProvider,
  BillingProviderSubscriptionPage,
  BillingProviderSubscriptionSummary,
} from "../server/billing-provider";
import {
  billingProviderReconciliationAlarm,
  billingProviderReconciliationExitCode,
  formatBillingProviderReconciliation,
  formatBillingProviderReconciliationJson,
  runBillingProviderReconciliation,
  type BillingProviderOrphan,
  type BillingProviderReconciliationReport,
} from "../server/billing-reconcile";
import { createStripeBillingProvider } from "../server/stripe-billing";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const CHECKED_AT = "2026-12-01T00:00:00.000Z";
const PERIOD_END = "2026-12-31T00:00:00.000Z";

function summary(
  id: string,
  overrides: Partial<BillingProviderSubscriptionSummary> = {},
): BillingProviderSubscriptionSummary {
  return {
    providerSubscriptionId: id,
    livemode: false,
    status: "active",
    ownerId: OWNER_ID,
    currentPeriodEnd: PERIOD_END,
    ...overrides,
  };
}

function page(
  subscriptions: BillingProviderSubscriptionSummary[],
  nextCursor: string | null = null,
): BillingProviderSubscriptionPage {
  return { subscriptions, nextCursor };
}

function reconcileReport(
  overrides: Partial<BillingProviderReconciliationReport> = {},
): BillingProviderReconciliationReport {
  return {
    checkedAt: CHECKED_AT,
    finishedAt: CHECKED_AT,
    durationMs: 0,
    scanned: 0,
    linked: 0,
    tombstoned: 0,
    ignored: 0,
    findings: [],
    nextCursor: null,
    restarted: false,
    ...overrides,
  };
}

function orphan(
  providerSubscriptionId: string,
  overrides: Partial<BillingProviderOrphan> = {},
): BillingProviderOrphan {
  return {
    providerSubscriptionId,
    status: "active",
    livemode: false,
    ownerId: OWNER_ID,
    currentPeriodEnd: PERIOD_END,
    ...overrides,
  };
}

function reconcileStore(localIds: string[] = [], tombstones: string[] = []) {
  const local = new Set(localIds);
  const tombstoned = new Set(tombstones);
  return {
    findSubscriptionByProviderId: async (id: string) =>
      local.has(id) ? ({ providerSubscriptionId: id } as never) : null,
    isOrphanedProviderSubscription: async (_provider: string, id: string) => tombstoned.has(id),
  } as unknown as BillingStore;
}

function pagedProvider(pages: Map<string, BillingProviderSubscriptionPage>) {
  const calls: (string | null)[] = [];
  const provider = {
    name: "stripe",
    async listSubscriptions(input: { cursor?: string | null } = {}) {
      const cursor = input.cursor ?? null;
      calls.push(cursor);
      return pages.get(cursor ?? "START") ?? page([]);
    },
  } as unknown as BillingProvider;
  return { provider, calls };
}

describe("provider-first billing reconciliation", () => {
  it("finds only active subscriptions with no local row and no tombstone", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["START", page([summary("sub_linked"), summary("sub_orphan")], "sub_orphan")],
      [
        "sub_orphan",
        page([summary("sub_tombstoned"), summary("sub_canceled", { status: "canceled" })]),
      ],
    ]);
    const { provider } = pagedProvider(pages);
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_linked"], ["sub_tombstoned"]),
      provider,
      livemode: false,
      limit: 10,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(report).toMatchObject({
      checkedAt: CHECKED_AT,
      scanned: 4,
      linked: 1,
      tombstoned: 1,
      ignored: 1,
      nextCursor: null,
    });
    expect(report.findings).toEqual([
      {
        providerSubscriptionId: "sub_orphan",
        status: "active",
        livemode: false,
        ownerId: OWNER_ID,
        currentPeriodEnd: PERIOD_END,
      },
    ]);
    expect(billingProviderReconciliationExitCode(report)).toBe(1);
  });

  it("ignores other-mode and non-active subscriptions", async () => {
    const { provider } = pagedProvider(
      new Map([
        [
          "START",
          page([
            summary("sub_live", { livemode: true }),
            summary("sub_past_due", { status: "past_due" }),
            summary("sub_active"),
          ]),
        ],
      ]),
    );
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(),
      provider,
      livemode: false,
      limit: 10,
    });

    expect(report.findings.map((finding) => finding.providerSubscriptionId)).toEqual([
      "sub_active",
    ]);
    expect(report.scanned).toBe(3);
    expect(report.ignored).toBe(2);
  });

  it("keeps a cursor when the subscription cap stops a page and resumes from it", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["START", page([summary("sub_a"), summary("sub_b"), summary("sub_c")])],
      ["sub_b", page([summary("sub_c")])],
    ]);
    const { provider } = pagedProvider(pages);
    const first = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a", "sub_b", "sub_c"]),
      provider,
      livemode: false,
      limit: 10,
      maxSubscriptions: 2,
    });
    expect(first).toMatchObject({ scanned: 2, nextCursor: "sub_b", findings: [] });
    expect(formatBillingProviderReconciliation(first)).toContain("INCOMPLETE");
    expect(billingProviderReconciliationExitCode(first)).toBe(1);

    const resumed = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a", "sub_b", "sub_c"]),
      provider,
      livemode: false,
      limit: 10,
      maxSubscriptions: 2,
      cursor: first.nextCursor,
    });
    expect(resumed.scanned).toBe(1);
    expect(resumed.nextCursor).toBeNull();
    expect(billingProviderReconciliationExitCode(resumed)).toBe(0);
  });

  it("stops after a full page without fetching the next one at the cap", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["START", page([summary("sub_a"), summary("sub_b")], "sub_b")],
      ["sub_b", page([summary("sub_c")])],
    ]);
    const { provider, calls } = pagedProvider(pages);
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a", "sub_b", "sub_c"]),
      provider,
      livemode: false,
      limit: 10,
      maxSubscriptions: 2,
    });

    expect(calls).toEqual([null]);
    expect(report.nextCursor).toBe("sub_b");
  });

  it("reports complete when the list ends exactly at the subscription cap", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["START", page([summary("sub_a"), summary("sub_b")])],
    ]);
    const { provider, calls } = pagedProvider(pages);
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a", "sub_b"]),
      provider,
      livemode: false,
      limit: 10,
      maxSubscriptions: 2,
    });

    expect(calls).toEqual([null]);
    expect(report).toMatchObject({ scanned: 2, nextCursor: null, findings: [], restarted: false });
    expect(formatBillingProviderReconciliation(report)).toContain("PASS no active provider");
    expect(billingProviderReconciliationExitCode(report)).toBe(0);
  });

  it("keeps carried findings on a resumed tail until a full pass clears them", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["sub_tail", page([summary("sub_tail")])],
      ["START", page([summary("sub_tail")])],
    ]);
    const { provider, calls } = pagedProvider(pages);
    const resumed = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_tail"]),
      provider,
      livemode: false,
      limit: 10,
      cursor: "sub_tail",
      previousFindings: [orphan("sub_old")],
    });

    expect(resumed.findings.map((finding) => finding.providerSubscriptionId)).toEqual([
      "sub_old",
    ]);
    expect(resumed.nextCursor).toBeNull();
    expect(billingProviderReconciliationExitCode(resumed)).toBe(1);
    expect(billingProviderReconciliationAlarm(resumed, { resumed: true })).toEqual([
      "findings",
    ]);

    const full = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_tail"]),
      provider,
      livemode: false,
      limit: 10,
      previousFindings: resumed.findings,
    });
    expect(calls).toEqual(["sub_tail", null]);
    expect(full.findings).toEqual([]);
    expect(full.nextCursor).toBeNull();
    expect(billingProviderReconciliationExitCode(full)).toBe(0);
  });

  it("keeps carried findings when a fresh pass stops at the cap", async () => {
    const pages = new Map<string, BillingProviderSubscriptionPage>([
      ["START", page([summary("sub_a"), summary("sub_b")], "sub_b")],
    ]);
    const { provider } = pagedProvider(pages);
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a", "sub_b"]),
      provider,
      livemode: false,
      limit: 10,
      maxSubscriptions: 1,
      previousFindings: [orphan("sub_old")],
    });

    expect(report).toMatchObject({ scanned: 1, nextCursor: "sub_a" });
    expect(report.findings.map((finding) => finding.providerSubscriptionId)).toEqual([
      "sub_old",
    ]);
  });

  it("updates a carried finding when a full pass sees it", async () => {
    const { provider } = pagedProvider(
      new Map([
        [
          "START",
          page([
            summary("sub_old", {
              ownerId: null,
              currentPeriodEnd: "2027-01-01T00:00:00.000Z",
            }),
          ]),
        ],
      ]),
    );
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(),
      provider,
      livemode: false,
      limit: 10,
      previousFindings: [orphan("sub_old")],
    });

    expect(report.findings).toEqual([
      orphan("sub_old", { ownerId: null, currentPeriodEnd: "2027-01-01T00:00:00.000Z" }),
    ]);
  });

  it("clears carried findings when a restart completes a full pass", async () => {
    const calls: (string | null)[] = [];
    const provider = {
      name: "stripe",
      async listSubscriptions(input: { cursor?: string | null } = {}) {
        const cursor = input.cursor ?? null;
        calls.push(cursor);
        if (cursor === "sub_stale") throw new Error("No such subscription");
        return page([summary("sub_linked")]);
      },
    } as unknown as BillingProvider;

    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_linked"]),
      provider,
      livemode: false,
      limit: 10,
      cursor: "sub_stale",
      previousFindings: [orphan("sub_old")],
    });

    expect(calls).toEqual(["sub_stale", null]);
    expect(report).toMatchObject({ restarted: true, scanned: 1, findings: [] });
  });

  it("restarts once from the beginning when a resumed cursor is rejected", async () => {
    const calls: (string | null)[] = [];
    const provider = {
      name: "stripe",
      async listSubscriptions(input: { cursor?: string | null } = {}) {
        const cursor = input.cursor ?? null;
        calls.push(cursor);
        if (cursor === "sub_deleted") throw new Error("No such subscription");
        return page([summary("sub_orphan")]);
      },
    } as unknown as BillingProvider;

    const report = await runBillingProviderReconciliation({
      store: reconcileStore(),
      provider,
      livemode: false,
      limit: 10,
      cursor: "sub_deleted",
    });

    expect(calls).toEqual(["sub_deleted", null]);
    expect(report).toMatchObject({ restarted: true, scanned: 1, nextCursor: null });
    expect(report.findings.map((finding) => finding.providerSubscriptionId)).toEqual([
      "sub_orphan",
    ]);
    expect(formatBillingProviderReconciliation(report)).toContain("RESTART");
    expect(billingProviderReconciliationExitCode(report)).toBe(1);
  });

  it("discards partial results when a later page is rejected", async () => {
    let freshCalls = 0;
    const calls: (string | null)[] = [];
    const provider = {
      name: "stripe",
      async listSubscriptions(input: { cursor?: string | null } = {}) {
        const cursor = input.cursor ?? null;
        calls.push(cursor);
        if (cursor === "sub_page") throw new Error("No such subscription");
        freshCalls += 1;
        return freshCalls === 1
          ? page([summary("sub_orphan"), summary("sub_page")], "sub_page")
          : page([summary("sub_linked")]);
      },
    } as unknown as BillingProvider;

    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_linked"]),
      provider,
      livemode: false,
      limit: 10,
    });

    expect(calls).toEqual([null, "sub_page", null]);
    expect(report).toMatchObject({
      restarted: true,
      scanned: 1,
      linked: 1,
      findings: [],
      nextCursor: null,
    });
    expect(billingProviderReconciliationExitCode(report)).toBe(0);
  });

  it("does not restart when the first page from the beginning fails", async () => {
    const calls: (string | null)[] = [];
    const provider = {
      name: "stripe",
      async listSubscriptions(input: { cursor?: string | null } = {}) {
        calls.push(input.cursor ?? null);
        throw new Error("provider unavailable");
      },
    } as unknown as BillingProvider;

    await expect(
      runBillingProviderReconciliation({
        store: reconcileStore(),
        provider,
        livemode: false,
        limit: 10,
      }),
    ).rejects.toThrow("provider unavailable");
    expect(calls).toEqual([null]);
  });

  it("fails instead of restarting a second time", async () => {
    const calls: (string | null)[] = [];
    const provider = {
      name: "stripe",
      async listSubscriptions(input: { cursor?: string | null } = {}) {
        calls.push(input.cursor ?? null);
        throw new Error("provider unavailable");
      },
    } as unknown as BillingProvider;

    await expect(
      runBillingProviderReconciliation({
        store: reconcileStore(),
        provider,
        livemode: false,
        limit: 10,
        cursor: "sub_deleted",
      }),
    ).rejects.toThrow("provider unavailable");
    expect(calls).toEqual(["sub_deleted", null]);
  });

  it("records timing from the injected clock", async () => {
    const startedMs = Date.parse(CHECKED_AT);
    let calls = 0;
    const { provider } = pagedProvider(
      new Map([["START", page([summary("sub_a")])]]),
    );
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_a"]),
      provider,
      livemode: false,
      limit: 10,
      now: () => (calls++ === 0 ? startedMs : startedMs + 750),
    });

    expect(report).toMatchObject({
      checkedAt: CHECKED_AT,
      finishedAt: new Date(startedMs + 750).toISOString(),
      durationMs: 750,
    });
  });

  it("rejects a provider without enumeration and invalid bounds before listing", async () => {
    const { provider } = pagedProvider(new Map());
    await expect(
      runBillingProviderReconciliation({
        store: reconcileStore(),
        provider: { ...provider, listSubscriptions: undefined },
        livemode: false,
      }),
    ).rejects.toThrow("cannot enumerate");

    const { provider: valid, calls } = pagedProvider(new Map());
    await expect(
      runBillingProviderReconciliation({
        store: reconcileStore(),
        provider: valid,
        livemode: false,
        limit: 101,
      }),
    ).rejects.toThrow("limit must be a whole number from 1 to 100");
    await expect(
      runBillingProviderReconciliation({
        store: reconcileStore(),
        provider: valid,
        livemode: false,
        maxSubscriptions: 0,
      }),
    ).rejects.toThrow("maxSubscriptions must be a whole number");
    expect(calls).toEqual([]);
  });

  it("formats a finding, a clean pass, and the JSON envelope", async () => {
    const { provider } = pagedProvider(
      new Map([["START", page([summary("sub_orphan")])]]),
    );
    const report = await runBillingProviderReconciliation({
      store: reconcileStore(),
      provider,
      livemode: false,
      limit: 10,
      now: () => Date.parse(CHECKED_AT),
    });
    const text = formatBillingProviderReconciliation(report);
    expect(text).toContain("StoryFrame provider-first billing audit (read-only)");
    expect(text).toContain("ORPHAN sub_orphan");
    expect(text).toContain(`owner=${OWNER_ID}`);
    expect(text).toContain("FAIL active provider subscriptions");

    const parsed = JSON.parse(formatBillingProviderReconciliationJson(report, "test"));
    expect(parsed).toMatchObject({
      mode: "test",
      restarted: false,
      counts: { scanned: 1, linked: 0, tombstoned: 0, ignored: 0, findings: 1 },
      nextCursor: null,
    });
    expect(parsed.findings[0].providerSubscriptionId).toBe("sub_orphan");

    const clean = await runBillingProviderReconciliation({
      store: reconcileStore(["sub_orphan"]),
      provider,
      livemode: false,
      limit: 10,
    });
    expect(formatBillingProviderReconciliation(clean)).toContain("PASS no active provider");
    expect(billingProviderReconciliationExitCode(clean)).toBe(0);
  });

  it("alarms on findings, an incomplete run, or a fresh run that scanned nothing", () => {
    expect(billingProviderReconciliationAlarm(reconcileReport(), { resumed: false })).toEqual([
      "no subscriptions scanned",
    ]);
    expect(billingProviderReconciliationAlarm(reconcileReport(), { resumed: true })).toEqual([]);
    expect(
      billingProviderReconciliationAlarm(reconcileReport({ restarted: true }), { resumed: true }),
    ).toEqual(["no subscriptions scanned"]);
    expect(
      billingProviderReconciliationAlarm(reconcileReport({ scanned: 2, linked: 2 }), {
        resumed: false,
      }),
    ).toEqual([]);
    expect(
      billingProviderReconciliationAlarm(
        reconcileReport({
          scanned: 1,
          findings: [
            {
              providerSubscriptionId: "sub_orphan",
              status: "active",
              livemode: false,
              ownerId: OWNER_ID,
              currentPeriodEnd: PERIOD_END,
            },
          ],
        }),
        { resumed: true },
      ),
    ).toEqual(["findings"]);
    expect(
      billingProviderReconciliationAlarm(
        reconcileReport({ scanned: 2, nextCursor: "sub_page_1" }),
        { resumed: false },
      ),
    ).toEqual(["incomplete"]);
  });
});

describe("Stripe subscription listing", () => {
  it("pages read-only subscriptions and preserves the cursor", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return new Response(
        JSON.stringify({
          object: "list",
          has_more: true,
          data: [
            {
              id: "sub_page_1",
              object: "subscription",
              status: "active",
              livemode: false,
              metadata: { owner_id: OWNER_ID },
              items: { data: [{ current_period_end: 1_800_000_000 }] },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: "",
      appOrigin: "http://localhost:8787",
      timeoutMs: 1_000,
      fetchImpl,
    });

    const first = await provider.listSubscriptions!({ limit: 1 });
    expect(first.subscriptions).toEqual([
      {
        providerSubscriptionId: "sub_page_1",
        livemode: false,
        status: "active",
        ownerId: OWNER_ID,
        currentPeriodEnd: new Date(1_800_000_000 * 1000).toISOString(),
      },
    ]);
    expect(first.nextCursor).toBe("sub_page_1");
    expect(calls[0]).toContain("/v1/subscriptions?");
    expect(calls[0]).toContain("limit=1");
    expect(calls[0]).toContain("status=all");

    await provider.listSubscriptions!({ cursor: "sub_page_1", limit: 1 });
    expect(calls[1]).toContain("starting_after=sub_page_1");
  });

  it("rejects a page limit above Stripe's maximum before fetching", async () => {
    const provider = createStripeBillingProvider({
      secretKey: "sk_test_stub",
      webhookSecret: "",
      appOrigin: "http://localhost:8787",
      timeoutMs: 1_000,
      fetchImpl: (async () => {
        throw new Error("should not fetch");
      }) as typeof fetch,
    });
    await expect(provider.listSubscriptions!({ limit: 101 })).rejects.toThrow("1 to 100");
  });
});
