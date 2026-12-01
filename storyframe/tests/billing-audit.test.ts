import { describe, expect, it, vi } from "vitest";
import type {
  BillingStore,
  BillingSubscriptionDrift,
  BillingSubscriptionPageRequest,
} from "../server/billing";
import type { BillingProvider } from "../server/billing-provider";
import { createStripeBillingProvider } from "../server/stripe-billing";
import {
  billingAuditExitCode,
  billingAuditSweepAlarm,
  billingAuditSweepExitCode,
  formatBillingAudit,
  formatBillingAuditSweep,
  formatBillingAuditSweepJson,
  parseBillingAuditArguments,
  runBillingAuditSweep,
  runBillingDriftAudit,
  stripeKeyMode,
  type BillingAuditSweepReport,
} from "../server/billing-audit";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_OWNER_ID = "22222222-2222-4222-8222-222222222222";
const SUBSCRIPTION_ID = "sub_audit_123";
const CHECKED_AT = "2026-11-30T12:00:00.000Z";
const LOCAL_START = "2026-11-01T00:00:00.000Z";
const LOCAL_END = "2026-12-01T00:00:00.000Z";

type SubscriptionRow = Parameters<BillingStore["upsertSubscription"]>[0];

function report(
  overrides: Partial<BillingSubscriptionDrift> = {},
): BillingSubscriptionDrift {
  return {
    checkedAt: CHECKED_AT,
    subscriptionId: SUBSCRIPTION_ID,
    drift: false,
    reason: null,
    differences: [],
    ...overrides,
  };
}

function row(ownerId: string, overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
  return {
    ownerId,
    planId: "creator",
    term: "month",
    status: "active",
    seats: 1,
    currentPeriodStart: LOCAL_START,
    currentPeriodEnd: LOCAL_END,
    cancelAtPeriodEnd: false,
    provider: "stripe",
    livemode: false,
    providerCustomerId: null,
    providerSubscriptionId: `sub_${ownerId}`,
    createdAt: LOCAL_START,
    updatedAt: LOCAL_START,
    ...overrides,
  };
}

const unused = (): never => {
  throw new Error("not used by the audit");
};

function providerFor(
  rows: SubscriptionRow[],
  options: { drift?: ReadonlySet<string>; fail?: ReadonlySet<string> } = {},
): BillingProvider {
  const bySubscription = new Map(
    rows.map((entry) => [entry.providerSubscriptionId, entry] as const),
  );
  return {
    name: "stripe",
    webhookSignatureHeader: "stripe-signature",
    createCheckout: unused,
    checkoutUrl: unused,
    async retrieveSubscription(providerSubscriptionId) {
      const entry = bySubscription.get(providerSubscriptionId);
      if (!entry) return null;
      if (options.fail?.has(entry.ownerId)) throw new Error("Stripe read failed.");
      return {
        providerSubscriptionId,
        livemode: entry.livemode,
        status: options.drift?.has(entry.ownerId) ? "past_due" : entry.status,
        cancelAtPeriodEnd: entry.cancelAtPeriodEnd,
        currentPeriodStart: entry.currentPeriodStart,
        currentPeriodEnd: entry.currentPeriodEnd,
        planId: entry.planId,
        term: entry.term,
        seats: entry.seats,
      };
    },
    cancelSubscription: unused,
    closeCheckout: unused,
    verifyWebhook: unused,
  };
}

/** In-memory page read mirroring the Supabase store's cursor contract. */
function sweepStore(rows: SubscriptionRow[]) {
  const sorted = [...rows].sort((left, right) =>
    left.ownerId < right.ownerId ? -1 : left.ownerId > right.ownerId ? 1 : 0,
  );
  const listSubscriptions = vi.fn(async (input: BillingSubscriptionPageRequest = {}) => {
    const after = input.after ?? null;
    const limit = input.limit ?? 50;
    const matched = sorted.filter(
      (entry) =>
        (after === null || entry.ownerId > after) &&
        (input.provider === undefined || entry.provider === input.provider) &&
        (input.livemode === undefined || entry.livemode === input.livemode),
    );
    const page = matched.slice(0, limit);
    return {
      rows: page,
      nextOwnerId: page.length === limit ? page[page.length - 1]!.ownerId : null,
    };
  });
  const store = {
    listSubscriptions,
    getSubscription: async (ownerId: string) =>
      sorted.find((entry) => entry.ownerId === ownerId) ?? null,
  } as unknown as BillingStore;
  return { store, listSubscriptions };
}

describe("billing drift audit Stripe configuration", () => {
  it("classifies secret and restricted keys and rejects other key types", () => {
    expect(stripeKeyMode("sk_test_123")).toBe("test");
    expect(stripeKeyMode("sk_live_123")).toBe("live");
    expect(stripeKeyMode("rk_test_123")).toBe("test");
    expect(stripeKeyMode("rk_live_123")).toBe("live");
    expect(stripeKeyMode("pk_test_123")).toBeNull();
    expect(stripeKeyMode("sk_test_")).toBeNull();
    expect(stripeKeyMode("not-a-key")).toBeNull();
  });
});

describe("billing drift audit arguments", () => {
  it("accepts one owner as a separate value or an equals argument", () => {
    expect(parseBillingAuditArguments(["--owner", OWNER_ID])).toEqual({
      mode: "owner",
      ownerId: OWNER_ID,
    });
    expect(parseBillingAuditArguments([`--owner=${OWNER_ID}`])).toEqual({
      mode: "owner",
      ownerId: OWNER_ID,
    });
    expect(parseBillingAuditArguments([`--owner=${OWNER_ID.toUpperCase()}`])).toEqual({
      mode: "owner",
      ownerId: OWNER_ID,
    });
  });

  it("defaults a bounded sweep and accepts explicit paging flags", () => {
    expect(parseBillingAuditArguments(["--all"])).toEqual({
      mode: "sweep",
      after: null,
      limit: 50,
      maxAccounts: 100,
      maxRuntimeMs: 300_000,
      stateFile: null,
      coverageAlarm: false,
      json: false,
    });
    expect(
      parseBillingAuditArguments([
        "--all",
        "--limit",
        "10",
        "--max-accounts=25",
        "--max-runtime",
        "120",
        "--after",
        OWNER_ID,
        "--json",
      ]),
    ).toEqual({
      mode: "sweep",
      after: OWNER_ID,
      limit: 10,
      maxAccounts: 25,
      maxRuntimeMs: 120_000,
      stateFile: null,
      coverageAlarm: false,
      json: true,
    });
  });

  it("accepts a resumable coverage configuration", () => {
    expect(
      parseBillingAuditArguments([
        "--all",
        "--state-file",
        ".billing-audit-state.json",
        "--coverage-alarm",
      ]),
    ).toEqual({
      mode: "sweep",
      after: null,
      limit: 50,
      maxAccounts: 100,
      maxRuntimeMs: 300_000,
      stateFile: ".billing-audit-state.json",
      coverageAlarm: true,
      json: false,
    });
  });

  it("accepts provider-first with JSON, a cursor, cap, state, or an alarm", () => {
    expect(parseBillingAuditArguments(["--provider-first"])).toEqual({
      mode: "provider",
      cursor: null,
      maxSubscriptions: null,
      stateFile: null,
      coverageAlarm: false,
      json: false,
    });
    expect(parseBillingAuditArguments(["--provider-first", "--json"])).toEqual({
      mode: "provider",
      cursor: null,
      maxSubscriptions: null,
      stateFile: null,
      coverageAlarm: false,
      json: true,
    });
    expect(
      parseBillingAuditArguments(["--provider-first", "--cursor", "sub_123", "--json"]),
    ).toEqual({
      mode: "provider",
      cursor: "sub_123",
      maxSubscriptions: null,
      stateFile: null,
      coverageAlarm: false,
      json: true,
    });
    expect(
      parseBillingAuditArguments(["--provider-first", "--max-subscriptions", "2"]),
    ).toEqual({
      mode: "provider",
      cursor: null,
      maxSubscriptions: 2,
      stateFile: null,
      coverageAlarm: false,
      json: false,
    });
    expect(
      parseBillingAuditArguments([
        "--provider-first",
        "--state-file",
        ".billing-provider-state.json",
        "--coverage-alarm",
        "--json",
      ]),
    ).toEqual({
      mode: "provider",
      cursor: null,
      maxSubscriptions: null,
      stateFile: ".billing-provider-state.json",
      coverageAlarm: true,
      json: true,
    });
  });

  it("rejects provider-first combinations that imply another mode or two cursors", () => {
    for (const argv of [
      ["--provider-first", "--all"],
      ["--provider-first", "--owner", OWNER_ID],
      ["--provider-first", "--limit", "10"],
      ["--provider-first", "--max-accounts", "10"],
      ["--provider-first", "--after", OWNER_ID],
    ]) {
      expect(() => parseBillingAuditArguments(argv)).toThrow("cannot be combined");
    }
    expect(() =>
      parseBillingAuditArguments([
        "--provider-first",
        "--cursor",
        "sub_123",
        "--state-file",
        ".billing-provider-state.json",
      ]),
    ).toThrow("cannot be combined");
    expect(() =>
      parseBillingAuditArguments(["--provider-first", "--max-subscriptions", "0"]),
    ).toThrow("1 to 10000");
    expect(() =>
      parseBillingAuditArguments(["--provider-first", "--max-subscriptions", "10001"]),
    ).toThrow("1 to 10000");
    expect(() =>
      parseBillingAuditArguments(["--provider-first", "--max-subscriptions", "1.5"]),
    ).toThrow("whole number");
    expect(() =>
      parseBillingAuditArguments(["--provider-first", "--max-subscriptions"]),
    ).toThrow("requires a value");
    expect(() => parseBillingAuditArguments(["--provider-first=1"])).toThrow(
      "does not take a value",
    );
    expect(() => parseBillingAuditArguments(["--provider-first", "--provider-first"])).toThrow(
      "only be given once",
    );
  });

  it("rejects missing, duplicate, unknown, and malformed arguments", () => {
    expect(() => parseBillingAuditArguments([])).toThrow("--owner or --all is required");
    expect(() => parseBillingAuditArguments(["--owner"])).toThrow("requires a value");
    expect(() => parseBillingAuditArguments(["--owner", OWNER_ID, "--owner", OWNER_ID])).toThrow(
      "only be given once",
    );
    expect(() => parseBillingAuditArguments(["--unknown", OWNER_ID])).toThrow("Unknown argument");
    expect(() => parseBillingAuditArguments(["--owner", "not-a-uuid"])).toThrow("must be a UUID");
    expect(() => parseBillingAuditArguments(["--owner", OWNER_ID, "--all"])).toThrow(
      "cannot be combined",
    );
    expect(() => parseBillingAuditArguments(["--all", "--all"])).toThrow("only be given once");
    expect(() => parseBillingAuditArguments(["--all=1"])).toThrow("does not take a value");
    expect(() => parseBillingAuditArguments(["--limit", "10"])).toThrow("requires --all");
    expect(() => parseBillingAuditArguments(["--all", "--cursor", "sub_123"])).toThrow(
      "requires --provider-first",
    );
    expect(() => parseBillingAuditArguments(["--all", "--max-subscriptions", "2"])).toThrow(
      "requires --provider-first",
    );
    expect(() => parseBillingAuditArguments(["--provider-first", "--cursor"])).toThrow(
      "requires a value",
    );
    expect(() => parseBillingAuditArguments(["--all", "--limit", "0"])).toThrow("1 to 200");
    expect(() => parseBillingAuditArguments(["--all", "--limit", "201"])).toThrow("1 to 200");
    expect(() => parseBillingAuditArguments(["--all", "--limit", "1.5"])).toThrow("whole number");
    expect(() => parseBillingAuditArguments(["--all", "--max-accounts", "0"])).toThrow("1 to 1000");
    expect(() => parseBillingAuditArguments(["--all", "--max-accounts", "1001"])).toThrow(
      "1 to 1000",
    );
    expect(() => parseBillingAuditArguments(["--all", "--after", "nope"])).toThrow("must be a UUID");
    expect(() => parseBillingAuditArguments(["--owner", OWNER_ID, "--json"])).toThrow(
      "requires --all",
    );
    expect(() => parseBillingAuditArguments(["--all", "--json", "--json"])).toThrow(
      "only be given once",
    );
    expect(() => parseBillingAuditArguments(["--all", "--json=1"])).toThrow(
      "does not take a value",
    );
    expect(() => parseBillingAuditArguments(["--max-runtime", "60"])).toThrow("requires --all");
    expect(() => parseBillingAuditArguments(["--all", "--max-runtime", "0"])).toThrow(
      "1 to 3600",
    );
    expect(() => parseBillingAuditArguments(["--all", "--max-runtime", "3601"])).toThrow(
      "1 to 3600",
    );
    expect(() => parseBillingAuditArguments(["--all", "--max-runtime", "1.5"])).toThrow(
      "whole number",
    );
    expect(() => parseBillingAuditArguments(["--state-file", "state.json"])).toThrow(
      "requires --all",
    );
    expect(() => parseBillingAuditArguments(["--coverage-alarm"])).toThrow("requires --all");
    expect(() =>
      parseBillingAuditArguments(["--all", "--state-file", "state.json", "--after", OWNER_ID]),
    ).toThrow("cannot be combined");
    expect(() =>
      parseBillingAuditArguments(["--all", "--state-file", "a.json", "--state-file", "b.json"]),
    ).toThrow("only be given once");
    expect(() => parseBillingAuditArguments(["--all", "--coverage-alarm=1"])).toThrow(
      "does not take a value",
    );
  });
});

describe("billing drift audit coverage alarm", () => {
  const base = (): BillingAuditSweepReport => ({
    checkedAt: CHECKED_AT,
    finishedAt: CHECKED_AT,
    durationMs: 0,
    checked: 1,
    clean: 1,
    drifted: 0,
    failed: 0,
    entries: [],
    nextOwnerId: null,
  });

  it("stays quiet for a clean, complete, non-empty run", () => {
    expect(billingAuditSweepAlarm(base())).toEqual([]);
  });

  it("reports drift, errors, incomplete coverage, and an empty sweep", () => {
    expect(billingAuditSweepAlarm({ ...base(), checked: 2, clean: 1, drifted: 1 })).toEqual([
      "drift",
    ]);
    expect(billingAuditSweepAlarm({ ...base(), checked: 2, clean: 1, failed: 1 })).toEqual([
      "errors",
    ]);
    expect(billingAuditSweepAlarm({ ...base(), nextOwnerId: OWNER_ID })).toEqual(["incomplete"]);
    expect(billingAuditSweepAlarm({ ...base(), checked: 0, clean: 0 })).toEqual([
      "no accounts checked",
    ]);
    expect(
      billingAuditSweepAlarm({
        ...base(),
        checked: 0,
        clean: 0,
        drifted: 1,
        failed: 1,
        nextOwnerId: OWNER_ID,
      }),
    ).toEqual(["drift", "errors", "incomplete", "no accounts checked"]);
  });
});

describe("billing drift audit report", () => {
  it("prints a compact clean report and exits zero", () => {
    const text = formatBillingAudit(report(), OWNER_ID);

    expect(text).toContain("StoryFrame billing audit (read-only)");
    expect(text).toContain(`owner: ${OWNER_ID}`);
    expect(text).toContain(`checked: ${CHECKED_AT}`);
    expect(text).toContain(`subscription: ${SUBSCRIPTION_ID}`);
    expect(text).toContain("PASS no drift.");
    expect(billingAuditExitCode(report())).toBe(0);
  });

  it("distinguishes an account with no local subscription", () => {
    const text = formatBillingAudit(
      report({ subscriptionId: null, reason: "no_subscription" }),
      OWNER_ID,
    );

    expect(text).toContain("subscription: none");
    expect(text).toContain("PASS no local subscription; nothing to compare.");
  });

  it("prints drift reasons and field differences, then exits one", () => {
    const modeMismatch = formatBillingAudit(
      report({
        drift: true,
        reason: "mode_mismatch",
        differences: [{ field: "livemode", local: true, provider: false }],
      }),
      OWNER_ID,
    );

    expect(modeMismatch).toContain("FAIL test/live mode mismatch. Nothing was changed.");
    expect(modeMismatch).toContain("reason: mode_mismatch");
    expect(modeMismatch).toContain("livemode: local=true provider=false");

    const fieldDrift = formatBillingAudit(
      report({
        drift: true,
        differences: [{ field: "status", local: "active", provider: "past_due" }],
      }),
      OWNER_ID,
    );
    expect(fieldDrift).toContain("FAIL subscription field drift. Nothing was changed.");
    expect(fieldDrift).toContain("status: local=active provider=past_due");
    expect(billingAuditExitCode(report({ drift: true }))).toBe(1);
  });
});

describe("billing drift audit runner", () => {
  it("uses the existing comparison core for one owner", async () => {
    const store = {
      getSubscription: async () => row(OWNER_ID, { providerSubscriptionId: SUBSCRIPTION_ID }),
    } as unknown as BillingStore;
    const provider = providerFor([row(OWNER_ID, { providerSubscriptionId: SUBSCRIPTION_ID })]);

    const result = await runBillingDriftAudit({
      ownerId: OWNER_ID,
      store,
      provider,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(result).toMatchObject({
      checkedAt: CHECKED_AT,
      subscriptionId: SUBSCRIPTION_ID,
      drift: false,
      reason: null,
      differences: [],
    });
  });
});

describe("billing drift audit sweep", () => {
  const OWNERS = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000004",
    "00000000-0000-4000-8000-000000000005",
  ];

  it("checks every cursor page and exits zero when all accounts are clean", async () => {
    const rows = OWNERS.map((owner) => row(owner));
    const { store, listSubscriptions } = sweepStore(rows);
    const sweep = await runBillingAuditSweep({
      store,
      provider: providerFor(rows),
      livemode: false,
      limit: 2,
      maxAccounts: 100,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(sweep).toMatchObject({
      checkedAt: CHECKED_AT,
      checked: 5,
      clean: 5,
      drifted: 0,
      failed: 0,
      entries: [],
      nextOwnerId: null,
    });
    expect(listSubscriptions).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 2, provider: "stripe", livemode: false }),
    );
    expect(billingAuditSweepExitCode(sweep)).toBe(0);
  });

  it("records when the sweep started, finished, and how long it ran", async () => {
    const rows = [row(OWNERS[0]!)];
    const startedMs = Date.parse(CHECKED_AT);
    let calls = 0;
    const sweep = await runBillingAuditSweep({
      store: sweepStore(rows).store,
      provider: providerFor(rows),
      livemode: false,
      limit: 10,
      maxAccounts: 10,
      now: () => (calls++ === 0 ? startedMs : startedMs + 1500),
    });

    expect(sweep).toMatchObject({
      checkedAt: CHECKED_AT,
      finishedAt: new Date(startedMs + 1500).toISOString(),
      durationMs: 1500,
    });
  });

  it("stops cleanly at the wall-clock budget and resumes from that cursor", async () => {
    const rows = OWNERS.slice(0, 3).map((owner) => row(owner));
    const startedMs = Date.parse(CHECKED_AT);
    let now = startedMs;
    const base = providerFor(rows);
    const slowProvider: BillingProvider = {
      ...base,
      async retrieveSubscription(id) {
        const result = await base.retrieveSubscription!(id);
        // The first provider read consumes the whole budget.
        now += 2_000;
        return result;
      },
    };

    const first = await runBillingAuditSweep({
      store: sweepStore(rows).store,
      provider: slowProvider,
      livemode: false,
      limit: 10,
      maxAccounts: 10,
      maxRuntimeMs: 1_000,
      now: () => now,
    });

    expect(first).toMatchObject({
      checked: 1,
      clean: 1,
      nextOwnerId: OWNERS[0],
      durationMs: 2_000,
    });
    expect(billingAuditSweepExitCode(first)).toBe(1);
    expect(formatBillingAuditSweep(first)).toContain(`--all --after ${OWNERS[0]}`);

    const resumed = await runBillingAuditSweep({
      store: sweepStore(rows).store,
      provider: providerFor(rows),
      livemode: false,
      limit: 10,
      maxAccounts: 10,
      after: first.nextOwnerId,
      maxRuntimeMs: 60_000,
      now: () => startedMs,
    });
    expect(resumed).toMatchObject({ checked: 2, clean: 2, nextOwnerId: null });
    expect(billingAuditSweepExitCode(resumed)).toBe(0);
  });

  it("only keeps a cursor when rows remain after the budget ends", async () => {
    const startedMs = Date.parse(CHECKED_AT);
    const run = async (rows: SubscriptionRow[], limit: number) => {
      let now = startedMs;
      const base = providerFor(rows);
      const slowProvider: BillingProvider = {
        ...base,
        async retrieveSubscription(id) {
          const result = await base.retrieveSubscription!(id);
          now += 2_000;
          return result;
        },
      };
      return runBillingAuditSweep({
        store: sweepStore(rows).store,
        provider: slowProvider,
        livemode: false,
        limit,
        maxAccounts: 10,
        maxRuntimeMs: 1_000,
        now: () => now,
      });
    };

    // The budget ends at a page boundary: the next page has a row, so it is
    // the proof that coverage is incomplete and the cursor is the last check.
    const more = await run([row(OWNERS[0]!), row(OWNERS[1]!)], 1);
    expect(more).toMatchObject({ checked: 1, nextOwnerId: OWNERS[0] });
    expect(billingAuditSweepExitCode(more)).toBe(1);

    // The same budget over a table that ended exactly on the checked row is
    // complete: checking an extra page is what avoids a false resume cursor.
    const done = await run([row(OWNERS[0]!)], 1);
    expect(done).toMatchObject({ checked: 1, nextOwnerId: null });
    expect(billingAuditSweepExitCode(done)).toBe(0);
  });

  it("survives a transient Stripe 429 while sweeping", async () => {
    const rows = [row(OWNERS[0]!)];
    const { store } = sweepStore(rows);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
        });
      }
      return new Response(
        JSON.stringify({
          id: rows[0]!.providerSubscriptionId,
          object: "subscription",
          status: "active",
          livemode: false,
          cancel_at_period_end: false,
          metadata: { plan_id: "creator", term: "month", seats: "1" },
          items: {
            object: "list",
            data: [
              {
                current_period_start: Date.parse(LOCAL_START) / 1000,
                current_period_end: Date.parse(LOCAL_END) / 1000,
              },
            ],
          },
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
      retryDelaysMs: [0],
      sleep: async () => {},
    });

    const sweep = await runBillingAuditSweep({
      store,
      provider,
      livemode: false,
      limit: 10,
      maxAccounts: 10,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(calls).toBe(2);
    expect(sweep).toMatchObject({ checked: 1, clean: 1, drifted: 0, failed: 0 });
    expect(billingAuditSweepExitCode(sweep)).toBe(0);
  });

  it("reports drift and a failed read without stopping the sweep", async () => {
    const rows = OWNERS.slice(0, 4).map((owner) => row(owner));
    const { store } = sweepStore(rows);
    const sweep = await runBillingAuditSweep({
      store,
      provider: providerFor(rows, {
        drift: new Set([OWNERS[1]!]),
        fail: new Set([OWNERS[3]!]),
      }),
      livemode: false,
      limit: 10,
      maxAccounts: 10,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(sweep).toMatchObject({
      checked: 4,
      clean: 2,
      drifted: 1,
      failed: 1,
      nextOwnerId: null,
    });
    expect(sweep.entries).toEqual([
      expect.objectContaining({
        ownerId: OWNERS[1],
        error: null,
        report: expect.objectContaining({ drift: true }),
      }),
      expect.objectContaining({
        ownerId: OWNERS[3],
        report: null,
        error: "Stripe read failed.",
      }),
    ]);
    expect(billingAuditSweepExitCode(sweep)).toBe(1);
  });

  it("stops at the account limit and resumes from the printed cursor", async () => {
    const rows = OWNERS.map((owner) => row(owner));
    const first = await runBillingAuditSweep({
      store: sweepStore(rows).store,
      provider: providerFor(rows),
      livemode: false,
      limit: 2,
      maxAccounts: 3,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(first).toMatchObject({ checked: 3, clean: 3, nextOwnerId: OWNERS[2] });
    expect(billingAuditSweepExitCode(first)).toBe(1);
    expect(formatBillingAuditSweep(first)).toContain(`--all --after ${OWNERS[2]}`);

    const resumed = await runBillingAuditSweep({
      store: sweepStore(rows).store,
      provider: providerFor(rows),
      livemode: false,
      limit: 2,
      maxAccounts: 10,
      after: first.nextOwnerId,
      now: () => Date.parse(CHECKED_AT),
    });
    expect(resumed).toMatchObject({ checked: 2, clean: 2, nextOwnerId: null });
    expect(billingAuditSweepExitCode(resumed)).toBe(0);
  });

  it("rejects invalid limits before reading", async () => {
    const rows = OWNERS.map((owner) => row(owner));
    const { store, listSubscriptions } = sweepStore(rows);
    const base = { store, provider: providerFor(rows), livemode: false };

    await expect(
      runBillingAuditSweep({ ...base, limit: 0, maxAccounts: 10 }),
    ).rejects.toThrow("limit must be a whole number from 1 to 200");
    await expect(
      runBillingAuditSweep({ ...base, limit: 201, maxAccounts: 10 }),
    ).rejects.toThrow("limit must be a whole number from 1 to 200");
    await expect(
      runBillingAuditSweep({ ...base, limit: 1.5, maxAccounts: 10 }),
    ).rejects.toThrow("limit must be a whole number");
    await expect(
      runBillingAuditSweep({ ...base, limit: 2, maxAccounts: 0 }),
    ).rejects.toThrow("maxAccounts must be a whole number from 1 to 1000");
    await expect(
      runBillingAuditSweep({ ...base, limit: 2, maxAccounts: 1001 }),
    ).rejects.toThrow("maxAccounts must be a whole number from 1 to 1000");
    await expect(
      runBillingAuditSweep({ ...base, limit: 2, maxAccounts: 10, maxRuntimeMs: 0 }),
    ).rejects.toThrow("maxRuntimeMs must be a whole number");
    await expect(
      runBillingAuditSweep({ ...base, limit: 2, maxAccounts: 10, maxRuntimeMs: 3_600_001 }),
    ).rejects.toThrow("maxRuntimeMs must be a whole number");
    expect(listSubscriptions).not.toHaveBeenCalled();
  });

  it("confirms an exactly full last page instead of reporting a false resume", async () => {
    const rows = OWNERS.slice(0, 4).map((owner) => row(owner));
    const { store, listSubscriptions } = sweepStore(rows);
    const sweep = await runBillingAuditSweep({
      store,
      provider: providerFor(rows),
      livemode: false,
      limit: 2,
      maxAccounts: 4,
      now: () => Date.parse(CHECKED_AT),
    });

    expect(sweep).toMatchObject({ checked: 4, clean: 4, nextOwnerId: null });
    expect(listSubscriptions).toHaveBeenLastCalledWith({
      after: OWNERS[3],
      limit: 1,
      provider: "stripe",
      livemode: false,
    });
    expect(billingAuditSweepExitCode(sweep)).toBe(0);
  });
});

describe("billing drift audit sweep report", () => {
  it("prints counts, failures, and a nonzero exit", () => {
    const sweep: BillingAuditSweepReport = {
      checkedAt: CHECKED_AT,
      finishedAt: "2026-11-30T12:00:02.500Z",
      durationMs: 2500,
      checked: 2,
      clean: 1,
      drifted: 1,
      failed: 0,
      entries: [
        {
          ownerId: OWNER_ID,
          report: report({
            drift: true,
            reason: "mode_mismatch",
            differences: [{ field: "livemode", local: true, provider: false }],
          }),
          error: null,
        },
      ],
      nextOwnerId: null,
    };

    const text = formatBillingAuditSweep(sweep);
    expect(text).toContain("StoryFrame billing audit sweep (read-only)");
    expect(text).toContain("checked: 2  clean: 1  drift: 1  errors: 0");
    expect(text).toContain(`FAIL ${OWNER_ID} test/live mode mismatch.`);
    expect(text).toContain("livemode: local=true provider=false");
    expect(text).toContain("FAIL the sweep found drift or errors. Nothing was changed.");
    expect(billingAuditSweepExitCode(sweep)).toBe(1);
  });

  it("prints one machine-readable object with counts, failures, cursor, and timing", () => {
    const sweep: BillingAuditSweepReport = {
      checkedAt: CHECKED_AT,
      finishedAt: "2026-11-30T12:00:02.500Z",
      durationMs: 2500,
      checked: 3,
      clean: 1,
      drifted: 1,
      failed: 1,
      entries: [
        {
          ownerId: OWNER_ID,
          report: report({
            drift: true,
            differences: [{ field: "status", local: "active", provider: "past_due" }],
          }),
          error: null,
        },
        { ownerId: SECOND_OWNER_ID, report: null, error: "Stripe read failed." },
      ],
      nextOwnerId: SECOND_OWNER_ID,
    };

    const parsed = JSON.parse(formatBillingAuditSweepJson(sweep, "test"));
    expect(parsed).toEqual({
      mode: "test",
      checkedAt: CHECKED_AT,
      finishedAt: "2026-11-30T12:00:02.500Z",
      durationMs: 2500,
      counts: { checked: 3, clean: 1, drifted: 1, errors: 1 },
      failures: [
        {
          ownerId: OWNER_ID,
          kind: "drift",
          subscriptionId: SUBSCRIPTION_ID,
          reason: "field_drift",
          checkedAt: CHECKED_AT,
          differences: [{ field: "status", local: "active", provider: "past_due" }],
        },
        { ownerId: SECOND_OWNER_ID, kind: "error", error: "Stripe read failed." },
      ],
      nextOwnerId: SECOND_OWNER_ID,
    });
  });

  it("prints the resume cursor for an incomplete sweep", () => {
    const sweep: BillingAuditSweepReport = {
      checkedAt: CHECKED_AT,
      finishedAt: CHECKED_AT,
      durationMs: 0,
      checked: 1,
      clean: 1,
      drifted: 0,
      failed: 0,
      entries: [],
      nextOwnerId: OWNER_ID,
    };

    expect(formatBillingAuditSweep(sweep)).toContain(`--all --after ${OWNER_ID}`);
    expect(billingAuditSweepExitCode(sweep)).toBe(1);
    expect(billingAuditSweepExitCode({ ...sweep, nextOwnerId: null })).toBe(0);
  });

  it("prints a pass when nothing matched", () => {
    const sweep: BillingAuditSweepReport = {
      checkedAt: CHECKED_AT,
      finishedAt: CHECKED_AT,
      durationMs: 0,
      checked: 0,
      clean: 0,
      drifted: 0,
      failed: 0,
      entries: [],
      nextOwnerId: null,
    };

    expect(formatBillingAuditSweep(sweep)).toContain("PASS no subscriptions matched");
    expect(billingAuditSweepExitCode(sweep)).toBe(0);
  });
});
