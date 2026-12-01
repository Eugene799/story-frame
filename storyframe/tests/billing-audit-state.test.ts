import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BillingAuditSweepReport } from "../server/billing-audit";
import {
  assertBillingAuditStateMatches,
  nextBillingAuditState,
  parseBillingAuditState,
  readBillingAuditState,
  writeBillingAuditState,
  type BillingAuditState,
} from "../server/billing-audit-state";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const CHECKED_AT = "2026-12-01T00:00:00.000Z";

function state(overrides: Partial<BillingAuditState> = {}): BillingAuditState {
  return {
    version: 1,
    provider: "stripe",
    mode: "test",
    after: OWNER_ID,
    updatedAt: CHECKED_AT,
    lastCompletedAt: null,
    ...overrides,
  };
}

function report(overrides: Partial<BillingAuditSweepReport> = {}): BillingAuditSweepReport {
  return {
    checkedAt: CHECKED_AT,
    finishedAt: CHECKED_AT,
    durationMs: 0,
    checked: 1,
    clean: 1,
    drifted: 0,
    failed: 0,
    entries: [],
    nextOwnerId: null,
    ...overrides,
  };
}

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "billing-audit-state-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("billing audit state", () => {
  it("parses and normalizes a valid cursor state", () => {
    expect(parseBillingAuditState(state({ after: OWNER_ID.toUpperCase() }))).toEqual(state());
  });

  it("rejects malformed state instead of silently restarting", () => {
    expect(() => parseBillingAuditState(null)).toThrow("JSON object");
    expect(() => parseBillingAuditState({ ...state(), version: 2 })).toThrow("version must be 1");
    expect(() => parseBillingAuditState({ ...state(), provider: "" })).toThrow("provider");
    expect(() => parseBillingAuditState({ ...state(), mode: "prod" })).toThrow("mode");
    expect(() => parseBillingAuditState({ ...state(), after: "not-a-uuid" })).toThrow("cursor");
    expect(() => parseBillingAuditState({ ...state(), updatedAt: "not-a-time" })).toThrow(
      "updatedAt",
    );
    expect(() => parseBillingAuditState({ ...state(), lastCompletedAt: "not-a-time" })).toThrow(
      "lastCompletedAt",
    );
  });

  it("advances the cursor and records the last completed pass", () => {
    const previous = state({ lastCompletedAt: "2026-11-30T00:00:00.000Z" });
    const incomplete = nextBillingAuditState({
      previous,
      report: report({ nextOwnerId: OWNER_ID }),
      provider: "stripe",
      mode: "test",
      now: Date.parse("2026-12-01T01:00:00.000Z"),
    });
    expect(incomplete).toEqual({
      version: 1,
      provider: "stripe",
      mode: "test",
      after: OWNER_ID,
      updatedAt: "2026-12-01T01:00:00.000Z",
      lastCompletedAt: "2026-11-30T00:00:00.000Z",
    });

    const complete = nextBillingAuditState({
      previous: incomplete,
      report: report({ nextOwnerId: null }),
      provider: "stripe",
      mode: "test",
      now: Date.parse("2026-12-02T01:00:00.000Z"),
    });
    expect(complete).toEqual({
      version: 1,
      provider: "stripe",
      mode: "test",
      after: null,
      updatedAt: "2026-12-02T01:00:00.000Z",
      lastCompletedAt: "2026-12-02T01:00:00.000Z",
    });
  });

  it("rejects a state file from another provider or mode", () => {
    expect(() => assertBillingAuditStateMatches(state(), "stripe", "test")).not.toThrow();
    expect(() => assertBillingAuditStateMatches(state(), "stripe", "live")).toThrow("stripe/test");
    expect(() =>
      assertBillingAuditStateMatches(state({ provider: "fake" }), "stripe", "test"),
    ).toThrow("fake/test");
  });

  it("reads and atomically rewrites the state file", async () => {
    const dir = await tempDir();
    const path = join(dir, "nested", "state.json");
    await expect(readBillingAuditState(path)).resolves.toBeNull();

    await writeBillingAuditState(path, state());
    await expect(readBillingAuditState(path)).resolves.toEqual(state());
    expect((await readdir(join(dir, "nested"))).sort()).toEqual(["state.json"]);

    await writeBillingAuditState(path, state({ after: null, lastCompletedAt: CHECKED_AT }));
    await expect(readBillingAuditState(path)).resolves.toEqual(
      state({ after: null, lastCompletedAt: CHECKED_AT }),
    );
    expect((await readdir(join(dir, "nested"))).sort()).toEqual(["state.json"]);
  });

  it("reports unreadable JSON instead of overwriting it", async () => {
    const dir = await tempDir();
    const path = join(dir, "state.json");
    await writeFile(path, "{ not json", "utf8");

    await expect(readBillingAuditState(path)).rejects.toThrow("not valid JSON");
    expect(await readFile(path, "utf8")).toBe("{ not json");
  });
});
