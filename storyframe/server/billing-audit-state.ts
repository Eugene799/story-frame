import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { BillingAuditSweepReport } from "./billing-audit";

const OWNER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BillingAuditStateMode = "test" | "live";

/**
 * The small, Git-ignored file that lets a scheduled sweep resume where the
 * previous run stopped. It is audit metadata only: no billing state is written.
 */
export interface BillingAuditState {
  version: 1;
  provider: string;
  mode: BillingAuditStateMode;
  /** Owner id of the last fully checked row; null when the last pass finished. */
  after: string | null;
  updatedAt: string;
  /** Last time a sweep reached the end of its filtered rows. */
  lastCompletedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Billing audit state ${field} must be an ISO timestamp.`);
  }
  return value;
}

/** Parses persisted audit metadata and fails closed on an incompatible file. */
export function parseBillingAuditState(value: unknown): BillingAuditState {
  if (!isRecord(value)) throw new Error("Billing audit state must be a JSON object.");
  if (value.version !== 1) throw new Error("Billing audit state version must be 1.");

  const provider = typeof value.provider === "string" ? value.provider.trim() : "";
  if (provider.length === 0 || provider.length > 64) {
    throw new Error("Billing audit state provider must be 1 to 64 characters.");
  }

  const mode = value.mode;
  if (mode !== "test" && mode !== "live") {
    throw new Error("Billing audit state mode must be test or live.");
  }

  const after = value.after;
  if (after !== null && (typeof after !== "string" || !OWNER_ID_PATTERN.test(after))) {
    throw new Error("Billing audit state cursor must be an owner id or null.");
  }

  return {
    version: 1,
    provider,
    mode,
    after: typeof after === "string" ? after.toLowerCase() : null,
    updatedAt: timestamp(value.updatedAt, "updatedAt"),
    lastCompletedAt:
      value.lastCompletedAt === null ? null : timestamp(value.lastCompletedAt, "lastCompletedAt"),
  };
}

/** Reads the cursor state; a missing file means this is the first run. */
export async function readBillingAuditState(path: string): Promise<BillingAuditState | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`The billing audit state file at ${path} is not valid JSON.`);
  }
  return parseBillingAuditState(parsed);
}

/** Replaces the state file atomically so a crash cannot leave half a cursor. */
export async function writeBillingAuditState(
  path: string,
  state: BillingAuditState,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The state a completed or partially completed sweep should persist. */
export function nextBillingAuditState(input: {
  previous: BillingAuditState | null;
  report: BillingAuditSweepReport;
  provider: string;
  mode: BillingAuditStateMode;
  now: number;
}): BillingAuditState {
  const at = new Date(input.now).toISOString();
  return {
    version: 1,
    provider: input.provider,
    mode: input.mode,
    after: input.report.nextOwnerId,
    updatedAt: at,
    lastCompletedAt:
      input.report.nextOwnerId === null ? at : input.previous?.lastCompletedAt ?? null,
  };
}

/** Refuses to resume a cursor recorded for a different provider or key mode. */
export function assertBillingAuditStateMatches(
  state: BillingAuditState,
  provider: string,
  mode: BillingAuditStateMode,
): void {
  if (state.provider !== provider || state.mode !== mode) {
    throw new Error(
      `The billing audit state belongs to ${state.provider}/${state.mode}; this run is ${provider}/${mode}.`,
    );
  }
}
