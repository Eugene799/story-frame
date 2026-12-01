import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { BillingProviderReconciliationReport } from "./billing-reconcile";

/**
 * The small, Git-ignored file that lets a scheduled provider-first audit
 * resume after the subscription id where the previous run stopped. It is audit
 * metadata only: no billing state is written.
 */
export interface BillingProviderCursorState {
  version: 1;
  provider: string;
  mode: "test" | "live";
  /** Provider subscription id of the last scanned row; null when complete. */
  cursor: string | null;
  updatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Billing provider state ${field} must be an ISO timestamp.`);
  }
  return value;
}

/** Parses persisted cursor metadata and fails closed on an incompatible file. */
export function parseBillingProviderCursorState(value: unknown): BillingProviderCursorState {
  if (!isRecord(value)) throw new Error("Billing provider state must be a JSON object.");
  if (value.version !== 1) throw new Error("Billing provider state version must be 1.");

  const provider = typeof value.provider === "string" ? value.provider.trim() : "";
  if (provider.length === 0 || provider.length > 64) {
    throw new Error("Billing provider state provider must be 1 to 64 characters.");
  }

  const mode = value.mode;
  if (mode !== "test" && mode !== "live") {
    throw new Error("Billing provider state mode must be test or live.");
  }

  const rawCursor = value.cursor;
  let cursor: string | null;
  if (rawCursor === null) {
    cursor = null;
  } else if (
    typeof rawCursor === "string" &&
    rawCursor.length > 0 &&
    rawCursor.length <= 255
  ) {
    cursor = rawCursor;
  } else {
    throw new Error("Billing provider state cursor must be a provider subscription id or null.");
  }

  return {
    version: 1,
    provider,
    mode,
    cursor,
    updatedAt: timestamp(value.updatedAt, "updatedAt"),
  };
}

/** Reads the cursor state; a missing file means this is the first run. */
export async function readBillingProviderCursorState(
  path: string,
): Promise<BillingProviderCursorState | null> {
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
    throw new Error(`The billing provider state file at ${path} is not valid JSON.`);
  }
  return parseBillingProviderCursorState(parsed);
}

/** Replaces the state file atomically so a crash cannot leave half a cursor. */
export async function writeBillingProviderCursorState(
  path: string,
  state: BillingProviderCursorState,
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

/** The state a completed or partially completed reconciliation should persist. */
export function nextBillingProviderCursorState(input: {
  report: BillingProviderReconciliationReport;
  provider: string;
  mode: "test" | "live";
}): BillingProviderCursorState {
  return {
    version: 1,
    provider: input.provider,
    mode: input.mode,
    cursor: input.report.nextCursor,
    updatedAt: input.report.finishedAt,
  };
}

/** Refuses to resume a cursor recorded for a different provider or key mode. */
export function assertBillingProviderCursorStateMatches(
  state: BillingProviderCursorState,
  provider: string,
  mode: "test" | "live",
): void {
  if (state.provider !== provider || state.mode !== mode) {
    throw new Error(
      `The billing provider state belongs to ${state.provider}/${state.mode}; this run is ${provider}/${mode}.`,
    );
  }
}
