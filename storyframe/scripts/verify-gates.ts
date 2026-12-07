import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Validate the gate-evidence ledger in `docs/evidence/gates.json`.
 *
 * The ledger is the single record of which development-complete gates have
 * current-build evidence. Evidence is pinned to the application-code commit,
 * not the deployed `/api/version` commit, so a documentation-only deploy does
 * not invalidate every gate. `liveCommit` records what `/api/version` served
 * when the ledger was last updated.
 *
 * This check rejects the failure modes that make such a ledger untrustworthy:
 * a gate marked passing with no evidence, evidence recorded against a different
 * application commit, a missing record file, a waiver with no owner or
 * rationale, and drift between the gate list and the ledger.
 *
 * It is offline and reads only the working tree, so CI can run it before any
 * hosted check.
 *
 * Usage: npm run verify:gates
 * Exit codes: 0 the ledger is valid, 1 it is not.
 */

export const GATE_IDS = [
  "p1",
  "p2",
  "p3",
  "p8-p12b",
  "p6-p7",
  "p9-p16d",
  "p10-p11",
  "p14-p15",
  "p16a-p16b",
  "p18",
  "d1-d6",
  "p20",
  "p21",
  "p17",
  "p22",
  "scope",
] as const;

export type GateId = (typeof GATE_IDS)[number];
export type GateStatus = "open" | "pass" | "waived";

export interface GateEvidence {
  record: string;
  release: string;
  environment: string;
  recordedAt: string;
  owner: string;
  artifact: string;
}

export interface GateWaiver {
  owner: string;
  date: string;
  rationale: string;
}

export interface GateEntry {
  id: GateId;
  title: string;
  status: GateStatus;
  evidence: GateEvidence[];
  waiver: GateWaiver | null;
  notes: string;
}

export interface GateLedger {
  version: 1;
  /** Full application-code commit every evidence entry is tied to. */
  release: string;
  /** `/api/version` commit that was live when the ledger was updated. */
  liveCommit?: string;
  deployId?: string;
  updatedAt: string;
  gates: GateEntry[];
}

export interface GateValidation {
  problems: string[];
  warnings: string[];
  counts: Record<GateStatus, number>;
}

const STATUSES: readonly GateStatus[] = ["open", "pass", "waived"];

const LEDGER_KEYS = new Set([
  "version",
  "release",
  "liveCommit",
  "deployId",
  "updatedAt",
  "gates",
]);
const GATE_KEYS = new Set(["id", "title", "status", "evidence", "waiver", "notes"]);
const EVIDENCE_KEYS = new Set([
  "record",
  "release",
  "environment",
  "recordedAt",
  "owner",
  "artifact",
]);
const WAIVER_KEYS = new Set(["owner", "date", "rationale"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function unknownKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  where: string,
  problems: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) problems.push(`${where}: unknown field "${key}"`);
  }
}

function validateEvidence(
  raw: unknown,
  where: string,
  release: string,
  root: string,
  problems: string[],
): void {
  if (!isRecord(raw)) {
    problems.push(`${where}: expected an object`);
    return;
  }
  unknownKeys(raw, EVIDENCE_KEYS, where, problems);

  if (!isText(raw.record)) {
    problems.push(`${where}: record is required`);
  } else if (
    !raw.record.startsWith("docs/evidence/") ||
    !raw.record.endsWith(".md") ||
    raw.record.includes("\\") ||
    raw.record.split("/").includes("..")
  ) {
    problems.push(`${where}: record must be a Markdown file under docs/evidence/, got "${raw.record}"`);
  } else {
    const rootPath = path.resolve(root);
    const recordPath = path.resolve(rootPath, raw.record);
    if (!recordPath.startsWith(`${rootPath}${path.sep}`)) {
      problems.push(`${where}: record escapes the project, got "${raw.record}"`);
    } else if (!existsSync(recordPath)) {
      problems.push(`${where}: evidence record not found: ${raw.record}`);
    }
  }

  if (raw.release !== release) {
    problems.push(
      `${where}: release must match the ledger release ${release}, got ${
        isText(raw.release) ? `"${raw.release}"` : "nothing"
      }`,
    );
  }
  if (!isText(raw.environment)) problems.push(`${where}: environment is required`);
  if (!isDate(raw.recordedAt)) problems.push(`${where}: recordedAt must be a real YYYY-MM-DD date`);
  if (!isText(raw.owner)) problems.push(`${where}: owner is required`);
  if (!isText(raw.artifact)) problems.push(`${where}: artifact is required`);
}

function validateWaiver(
  raw: unknown,
  where: string,
  problems: string[],
): void {
  if (!isRecord(raw)) {
    problems.push(`${where}: waived needs a waiver object`);
    return;
  }
  unknownKeys(raw, WAIVER_KEYS, where, problems);
  if (!isText(raw.owner)) problems.push(`${where}: waiver.owner is required`);
  if (!isDate(raw.date)) problems.push(`${where}: waiver.date must be a real YYYY-MM-DD date`);
  if (!isText(raw.rationale)) problems.push(`${where}: waiver.rationale is required`);
}

export function validateGateLedger(
  input: unknown,
  options: { root: string },
): GateValidation {
  const problems: string[] = [];
  const warnings: string[] = [];
  const counts: Record<GateStatus, number> = { open: 0, pass: 0, waived: 0 };

  if (!isRecord(input)) {
    return { problems: ["ledger: expected a JSON object"], warnings, counts };
  }
  unknownKeys(input, LEDGER_KEYS, "ledger", problems);

  if (input.version !== 1) problems.push("ledger.version: expected 1");
  const release = input.release;
  if (typeof release !== "string" || !/^[0-9a-f]{40}$/.test(release)) {
    problems.push("ledger.release: expected a full 40-character lowercase commit SHA");
  }
  if (
    input.liveCommit !== undefined &&
    (typeof input.liveCommit !== "string" || !/^[0-9a-f]{40}$/.test(input.liveCommit))
  ) {
    problems.push("ledger.liveCommit: expected a full 40-character lowercase commit SHA when present");
  }
  if (input.deployId !== undefined && !isText(input.deployId)) {
    problems.push("ledger.deployId: expected a non-empty string when present");
  }
  if (!isDate(input.updatedAt)) {
    problems.push("ledger.updatedAt: expected a real YYYY-MM-DD date");
  }
  if (!Array.isArray(input.gates)) {
    problems.push("ledger.gates: expected an array");
    return { problems, warnings, counts };
  }

  const seen = new Set<string>();
  for (const [index, raw] of input.gates.entries()) {
    if (!isRecord(raw)) {
      problems.push(`gates[${index}]: expected an object`);
      continue;
    }
    const label = isText(raw.id) ? `gate ${raw.id}` : `gates[${index}]`;
    unknownKeys(raw, GATE_KEYS, label, problems);

    if (!isText(raw.id)) {
      problems.push(`${label}: id is required`);
    } else if (!(GATE_IDS as readonly string[]).includes(raw.id)) {
      problems.push(`${label}: unknown gate id "${raw.id}"`);
    } else if (seen.has(raw.id)) {
      problems.push(`${label}: duplicate gate id "${raw.id}"`);
    } else {
      seen.add(raw.id);
    }

    if (!isText(raw.title)) problems.push(`${label}: title is required`);

    const status = raw.status;
    if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) {
      problems.push(`${label}: status must be one of ${STATUSES.join(", ")}`);
      continue;
    }
    const gateStatus = status as GateStatus;
    counts[gateStatus] += 1;

    if (!Array.isArray(raw.evidence)) {
      problems.push(`${label}: evidence must be an array`);
      continue;
    }
    raw.evidence.forEach((entry, entryIndex) => {
      validateEvidence(
        entry,
        `${label} evidence[${entryIndex}]`,
        typeof release === "string" ? release : "",
        options.root,
        problems,
      );
    });

    if (raw.notes !== undefined && typeof raw.notes !== "string") {
      problems.push(`${label}: notes must be a string when present`);
    }

    if (gateStatus === "pass" && raw.evidence.length === 0) {
      problems.push(`${label}: status "pass" needs at least one evidence entry`);
    }
    if (gateStatus === "waived") {
      if (raw.waiver === null || raw.waiver === undefined) {
        problems.push(`${label}: status "waived" needs a waiver`);
      } else {
        validateWaiver(raw.waiver, label, problems);
      }
    } else if (raw.waiver !== null && raw.waiver !== undefined) {
      problems.push(`${label}: only a waived gate may carry a waiver`);
    }
    if (gateStatus === "open" && raw.evidence.length > 0) {
      warnings.push(`${label}: open gate has evidence; mark it pass or remove the entry`);
    }
  }

  for (const id of GATE_IDS) {
    if (!seen.has(id)) problems.push(`gates: missing gate "${id}"`);
  }

  return { problems, warnings, counts };
}

async function main(): Promise<number> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const ledgerPath = path.join(root, "docs/evidence/gates.json");
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(ledgerPath, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    console.error(`FAIL  could not read docs/evidence/gates.json: ${detail}`);
    return 1;
  }

  const result = validateGateLedger(raw, { root });
  for (const warning of result.warnings) console.log(`WARN  ${warning}`);
  for (const problem of result.problems) console.log(`FAIL  ${problem}`);

  if (result.problems.length > 0) {
    console.error(`FAIL  gate ledger has ${result.problems.length} problem(s)`);
    return 1;
  }

  const total = result.counts.open + result.counts.pass + result.counts.waived;
  console.log(
    `PASS  gate ledger: ${total} gates (${result.counts.pass} pass, ${result.counts.waived} waived, ${result.counts.open} open)`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exitCode = await main();
}
