import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BillingProviderOrphan,
  BillingProviderReconciliationReport,
} from "../server/billing-reconcile";
import {
  nextBillingProviderCursorState,
  parseBillingProviderCursorState,
  readBillingProviderCursorState,
  writeBillingProviderCursorState,
  type BillingProviderCursorState,
} from "../server/billing-audit-state";

const CHECKED_AT = "2026-12-01T00:00:00.000Z";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";

function finding(overrides: Partial<BillingProviderOrphan> = {}): BillingProviderOrphan {
  return {
    providerSubscriptionId: "sub_orphan",
    status: "active",
    livemode: false,
    ownerId: OWNER_ID,
    currentPeriodEnd: null,
    ...overrides,
  };
}

function state(overrides: Partial<BillingProviderCursorState> = {}): BillingProviderCursorState {
  return {
    version: 1,
    cursor: "sub_page_1",
    findings: [],
    updatedAt: CHECKED_AT,
    ...overrides,
  };
}

function report(
  overrides: Partial<BillingProviderReconciliationReport> = {},
): BillingProviderReconciliationReport {
  return {
    checkedAt: CHECKED_AT,
    finishedAt: CHECKED_AT,
    durationMs: 0,
    scanned: 1,
    linked: 1,
    tombstoned: 0,
    ignored: 0,
    findings: [],
    nextCursor: null,
    restarted: false,
    ...overrides,
  };
}

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "billing-provider-state-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("billing provider cursor state", () => {
  it("parses a valid cursor state with findings", () => {
    expect(parseBillingProviderCursorState(state({ findings: [finding()] }))).toEqual(
      state({ findings: [finding()] }),
    );
    expect(parseBillingProviderCursorState(state({ cursor: null }))).toEqual(
      state({ cursor: null }),
    );
  });

  it("defaults missing findings to an empty list", () => {
    expect(
      parseBillingProviderCursorState({
        version: 1,
        cursor: "sub_page_1",
        updatedAt: CHECKED_AT,
      }),
    ).toEqual(state());
  });

  it("rejects malformed state instead of silently restarting", () => {
    expect(() => parseBillingProviderCursorState(null)).toThrow("JSON object");
    expect(() => parseBillingProviderCursorState({ ...state(), version: 2 })).toThrow(
      "version must be 1",
    );
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: "" })).toThrow("cursor");
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: 42 })).toThrow("cursor");
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: "x".repeat(256) })).toThrow(
      "cursor",
    );
    expect(() => parseBillingProviderCursorState({ ...state(), findings: "nope" })).toThrow(
      "findings",
    );
    expect(() => parseBillingProviderCursorState({ ...state(), findings: [null] })).toThrow(
      "finding",
    );
    expect(() =>
      parseBillingProviderCursorState({
        ...state(),
        findings: [{ ...finding(), status: "canceled" }],
      }),
    ).toThrow("status");
    expect(() =>
      parseBillingProviderCursorState({
        ...state(),
        findings: [{ ...finding(), providerSubscriptionId: "" }],
      }),
    ).toThrow("subscription id");
    expect(() =>
      parseBillingProviderCursorState({
        ...state(),
        findings: [{ ...finding(), livemode: "yes" }],
      }),
    ).toThrow("livemode");
    expect(() =>
      parseBillingProviderCursorState({
        ...state(),
        findings: [{ ...finding(), ownerId: 42 }],
      }),
    ).toThrow("ownerId");
    expect(() =>
      parseBillingProviderCursorState({
        ...state(),
        findings: [{ ...finding(), currentPeriodEnd: 42 }],
      }),
    ).toThrow("currentPeriodEnd");
    expect(() =>
      parseBillingProviderCursorState({ ...state(), findings: [finding(), finding()] }),
    ).toThrow("unique");
    expect(() => parseBillingProviderCursorState({ ...state(), updatedAt: "not-a-time" })).toThrow(
      "updatedAt",
    );
  });

  it("rejects a sweep state file that has no provider cursor", () => {
    expect(() =>
      parseBillingProviderCursorState({
        version: 1,
        provider: "stripe",
        mode: "test",
        after: OWNER_ID,
        updatedAt: CHECKED_AT,
      }),
    ).toThrow("cursor");
  });

  it("advances or clears the cursor while keeping findings", () => {
    expect(
      nextBillingProviderCursorState(
        report({
          nextCursor: "sub_page_1",
          findings: [finding()],
          finishedAt: "2026-12-01T01:00:00.000Z",
        }),
      ),
    ).toEqual({
      version: 1,
      cursor: "sub_page_1",
      findings: [finding()],
      updatedAt: "2026-12-01T01:00:00.000Z",
    });

    expect(
      nextBillingProviderCursorState(
        report({ nextCursor: null, finishedAt: "2026-12-02T01:00:00.000Z" }),
      ),
    ).toEqual({
      version: 1,
      cursor: null,
      findings: [],
      updatedAt: "2026-12-02T01:00:00.000Z",
    });

    expect(
      nextBillingProviderCursorState(
        report({ nextCursor: null, findings: [finding()] }),
      ),
    ).toMatchObject({ cursor: null, findings: [finding()] });
  });

  it("reads and atomically rewrites findings with the state", async () => {
    const dir = await tempDir();
    const path = join(dir, "nested", "state.json");
    await expect(readBillingProviderCursorState(path)).resolves.toBeNull();

    const withFinding = state({ findings: [finding()] });
    await writeBillingProviderCursorState(path, withFinding);
    await expect(readBillingProviderCursorState(path)).resolves.toEqual(withFinding);
    expect((await readdir(join(dir, "nested"))).sort()).toEqual(["state.json"]);

    await writeBillingProviderCursorState(path, state({ cursor: null }));
    await expect(readBillingProviderCursorState(path)).resolves.toEqual(state({ cursor: null }));
    expect((await readdir(join(dir, "nested"))).sort()).toEqual(["state.json"]);
  });

  it("reports unreadable JSON instead of overwriting it", async () => {
    const dir = await tempDir();
    const path = join(dir, "state.json");
    await writeFile(path, "{ not json", "utf8");

    await expect(readBillingProviderCursorState(path)).rejects.toThrow("not valid JSON");
    expect(await readFile(path, "utf8")).toBe("{ not json");
  });
});
