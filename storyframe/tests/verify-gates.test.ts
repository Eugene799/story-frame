import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GATE_IDS,
  validateGateLedger,
  type GateEvidence,
  type GateLedger,
} from "../scripts/verify-gates";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function projectRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "storyframe-gates-"));
  temporary.push(dir);
  await mkdir(path.join(dir, "docs/evidence"), { recursive: true });
  return dir;
}

function ledger(): GateLedger {
  return {
    release: "a".repeat(40),
    liveCommit: "b".repeat(40),
    updatedAt: "2026-12-07",
    gates: GATE_IDS.map((id) => ({
      id,
      title: `Gate ${id}`,
      status: "open" as const,
      evidence: [],
      waiver: null,
      notes: "",
    })),
  };
}

function evidence(overrides: Partial<GateEvidence> = {}): GateEvidence {
  return {
    record: "docs/evidence/p1-models.md",
    release: "a".repeat(40),
    recordedAt: "2026-12-07",
    owner: "owner",
    ...overrides,
  };
}

describe("gate ledger validator", () => {
  it("accepts a ledger whose gates are all open", async () => {
    const result = validateGateLedger(ledger(), { root: await projectRoot() });
    expect(result.problems).toEqual([]);
    expect(result.counts).toEqual({ open: 16, pass: 0, waived: 0 });
  });

  it("accepts a pass with a record file and matching application release", async () => {
    const root = await projectRoot();
    await writeFile(path.join(root, "docs/evidence/p1-models.md"), "# P1\n");
    const value = ledger();
    value.gates[0]!.status = "pass";
    value.gates[0]!.evidence = [evidence()];
    const result = validateGateLedger(value, { root });
    expect(result.problems).toEqual([]);
    expect(result.counts).toEqual({ open: 15, pass: 1, waived: 0 });
  });

  it("keeps evidence valid across a documentation-only deploy", async () => {
    const root = await projectRoot();
    await writeFile(path.join(root, "docs/evidence/p1-models.md"), "# P1\n");
    const value = ledger();
    value.gates[0]!.status = "pass";
    value.gates[0]!.evidence = [evidence()];
    value.liveCommit = "c".repeat(40);
    expect(validateGateLedger(value, { root }).problems).toEqual([]);
  });

  it("rejects a malformed release or live commit", async () => {
    const root = await projectRoot();
    const value = ledger();
    value.release = "ed1f65c";
    expect(validateGateLedger(value, { root }).problems).toContain(
      "ledger.release: expected a full 40-character lowercase application commit SHA",
    );

    const shortLive = ledger();
    shortLive.liveCommit = "1e326f0";
    expect(validateGateLedger(shortLive, { root }).problems).toContain(
      "ledger.liveCommit: expected a full 40-character lowercase commit SHA when present",
    );
  });

  it("requires every gate id and rejects duplicates", async () => {
    const root = await projectRoot();
    const value = ledger();
    value.gates.pop();
    expect(validateGateLedger(value, { root }).problems).toContain('gates: missing gate "scope"');

    const duplicate = ledger();
    duplicate.gates[1]!.id = "p1";
    expect(validateGateLedger(duplicate, { root }).problems).toContain(
      'gate p1: duplicate gate id "p1"',
    );
  });

  it("rejects unknown gate ids", async () => {
    const value = ledger();
    value.gates[0]!.id = "p99" as never;
    expect(validateGateLedger(value, { root: await projectRoot() }).problems).toContain(
      'gate p99: unknown gate id "p99"',
    );
  });

  it("rejects a pass with no evidence", async () => {
    const value = ledger();
    value.gates[0]!.status = "pass";
    expect(validateGateLedger(value, { root: await projectRoot() }).problems).toContain(
      'gate p1: status "pass" needs at least one evidence entry',
    );
  });

  it("rejects a missing evidence record", async () => {
    const value = ledger();
    value.gates[0]!.status = "pass";
    value.gates[0]!.evidence = [evidence()];
    expect(validateGateLedger(value, { root: await projectRoot() }).problems).toContain(
      "gate p1 evidence[0]: evidence record not found: docs/evidence/p1-models.md",
    );
  });

  it("rejects a record outside docs/evidence or outside the project", async () => {
    const root = await projectRoot();
    const escaping = ledger();
    escaping.gates[0]!.status = "pass";
    escaping.gates[0]!.evidence = [evidence({ record: "docs/evidence/../secrets.md" })];
    expect(validateGateLedger(escaping, { root }).problems).toContain(
      'gate p1 evidence[0]: record must stay under docs/evidence/, got "docs/evidence/../secrets.md"',
    );

    const outside = ledger();
    outside.gates[0]!.status = "pass";
    outside.gates[0]!.evidence = [evidence({ record: "notes/p1.md" })];
    expect(validateGateLedger(outside, { root }).problems).toContain(
      'gate p1 evidence[0]: record must be a Markdown file under docs/evidence/, got "notes/p1.md"',
    );
  });

  it("rejects evidence from a different application release", async () => {
    const root = await projectRoot();
    await writeFile(path.join(root, "docs/evidence/p1-models.md"), "# P1\n");
    const value = ledger();
    value.gates[0]!.status = "pass";
    value.gates[0]!.evidence = [evidence({ release: "b".repeat(40) })];
    expect(validateGateLedger(value, { root }).problems).toContain(
      `gate p1 evidence[0]: release must match the ledger release ${"a".repeat(40)}, got "${"b".repeat(40)}"`,
    );
  });

  it("requires a waiver with an owner, date, and rationale", async () => {
    const root = await projectRoot();
    const value = ledger();
    value.gates[0]!.status = "waived";
    expect(validateGateLedger(value, { root }).problems).toContain(
      'gate p1: status "waived" needs a waiver',
    );

    value.gates[0]!.waiver = { owner: "", date: "not-a-date", rationale: "" };
    const problems = validateGateLedger(value, { root }).problems;
    expect(problems).toContain("gate p1: waiver.owner is required");
    expect(problems).toContain("gate p1: waiver.date must be a real YYYY-MM-DD date");
    expect(problems).toContain("gate p1: waiver.rationale is required");
  });

  it("rejects a waiver on an open gate and a non-date record", async () => {
    const value = ledger();
    value.gates[0]!.waiver = { owner: "owner", date: "2026-12-07", rationale: "deferred" };
    expect(validateGateLedger(value, { root: await projectRoot() }).problems).toContain(
      "gate p1: only a waived gate may carry a waiver",
    );

    const invalid = ledger();
    invalid.gates[0]!.status = "pass";
    invalid.gates[0]!.evidence = [evidence({ recordedAt: "2026-02-30" })];
    expect(
      validateGateLedger(invalid, { root: await projectRoot() }).problems,
    ).toContain("gate p1 evidence[0]: recordedAt must be a real YYYY-MM-DD date");
  });

  it("warns when an open gate carries evidence", async () => {
    const root = await projectRoot();
    await writeFile(path.join(root, "docs/evidence/p1-models.md"), "# P1\n");
    const value = ledger();
    value.gates[0]!.evidence = [evidence()];
    const result = validateGateLedger(value, { root });
    expect(result.problems).toEqual([]);
    expect(result.warnings).toContain("gate p1: open gate has evidence; mark it pass or remove the entry");
  });

  it("ignores unknown fields so the schema can grow", async () => {
    const value = ledger() as GateLedger & { extra?: boolean };
    value.extra = true;
    expect(validateGateLedger(value, { root: await projectRoot() }).problems).toEqual([]);
  });
});
