import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BillingProviderReconciliationReport } from "../server/billing-reconcile";
import {
  assertBillingProviderCursorStateMatches,
  nextBillingProviderCursorState,
  parseBillingProviderCursorState,
  readBillingProviderCursorState,
  writeBillingProviderCursorState,
  type BillingProviderCursorState,
} from "../server/billing-provider-state";

const CHECKED_AT = "2026-12-01T00:00:00.000Z";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";

function state(overrides: Partial<BillingProviderCursorState> = {}): BillingProviderCursorState {
  return {
    version: 1,
    provider: "stripe",
    mode: "test",
    cursor: "sub_page_1",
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
  it("parses a valid cursor state", () => {
    expect(parseBillingProviderCursorState(state())).toEqual(state());
    expect(parseBillingProviderCursorState(state({ cursor: null }))).toEqual(
      state({ cursor: null }),
    );
  });

  it("rejects malformed state instead of silently restarting", () => {
    expect(() => parseBillingProviderCursorState(null)).toThrow("JSON object");
    expect(() => parseBillingProviderCursorState({ ...state(), version: 2 })).toThrow(
      "version must be 1",
    );
    expect(() => parseBillingProviderCursorState({ ...state(), provider: "" })).toThrow(
      "provider",
    );
    expect(() => parseBillingProviderCursorState({ ...state(), mode: "prod" })).toThrow("mode");
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: "" })).toThrow("cursor");
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: 42 })).toThrow("cursor");
    expect(() => parseBillingProviderCursorState({ ...state(), cursor: "x".repeat(256) })).toThrow(
      "cursor",
    );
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

  it("advances or clears the cursor from the reconciliation itself", () => {
    expect(
      nextBillingProviderCursorState({
        report: report({ nextCursor: "sub_page_1", finishedAt: "2026-12-01T01:00:00.000Z" }),
        provider: "stripe",
        mode: "test",
      }),
    ).toEqual({
      version: 1,
      provider: "stripe",
      mode: "test",
      cursor: "sub_page_1",
      updatedAt: "2026-12-01T01:00:00.000Z",
    });

    expect(
      nextBillingProviderCursorState({
        report: report({ nextCursor: null, finishedAt: "2026-12-02T01:00:00.000Z" }),
        provider: "stripe",
        mode: "test",
      }),
    ).toEqual({
      version: 1,
      provider: "stripe",
      mode: "test",
      cursor: null,
      updatedAt: "2026-12-02T01:00:00.000Z",
    });
  });

  it("rejects a state file from another provider or mode", () => {
    expect(() => assertBillingProviderCursorStateMatches(state(), "stripe", "test")).not.toThrow();
    expect(() => assertBillingProviderCursorStateMatches(state(), "stripe", "live")).toThrow(
      "stripe/test",
    );
    expect(() =>
      assertBillingProviderCursorStateMatches(state({ provider: "fake" }), "stripe", "test"),
    ).toThrow("fake/test");
  });

  it("reads and atomically rewrites the state file", async () => {
    const dir = await tempDir();
    const path = join(dir, "nested", "state.json");
    await expect(readBillingProviderCursorState(path)).resolves.toBeNull();

    await writeBillingProviderCursorState(path, state());
    await expect(readBillingProviderCursorState(path)).resolves.toEqual(state());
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
