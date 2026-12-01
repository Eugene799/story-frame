import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { BillingAuditSweepReport } from "./billing-audit";
import type {
  BillingProviderOrphan,
  BillingProviderReconciliationReport,
} from "./billing-reconcile";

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
}

/**
 * The small, Git-ignored file that lets a scheduled provider-first audit
 * resume after the subscription id where the previous run stopped.
 */
export interface BillingProviderCursorState {
  version: 1;
  /** Provider subscription id of the last scanned row; null when complete. */
  cursor: string | null;
  /** Orphans still visible; a full pass clears those it no longer sees. */
  findings: BillingProviderOrphan[];
  updatedAt: string;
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

/** Reads audit metadata; a missing file means this is the first run. */
async function readJsonState(path: string, label: string): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`The ${label} file at ${path} is not valid JSON.`);
  }
}

/** Replaces the state file atomically so a crash cannot leave half a cursor. */
async function writeJsonState(path: string, state: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Parses persisted sweep metadata and fails closed on an incompatible file. */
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
  };
}

/** Reads the sweep cursor state; a missing file means this is the first run. */
export async function readBillingAuditState(path: string): Promise<BillingAuditState | null> {
  const parsed = await readJsonState(path, "billing audit state");
  return parsed === null ? null : parseBillingAuditState(parsed);
}

/** Replaces the sweep state file atomically. */
export async function writeBillingAuditState(
  path: string,
  state: BillingAuditState,
): Promise<void> {
  await writeJsonState(path, state);
}

/** The state a completed or partially completed sweep should persist. */
export function nextBillingAuditState(input: {
  report: BillingAuditSweepReport;
  provider: string;
  mode: BillingAuditStateMode;
}): BillingAuditState {
  return {
    version: 1,
    provider: input.provider,
    mode: input.mode,
    after: input.report.nextOwnerId,
    updatedAt: input.report.finishedAt,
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

function providerFinding(value: unknown): BillingProviderOrphan {
  if (!isRecord(value)) {
    throw new Error("Billing provider state finding must be a JSON object.");
  }
  const providerSubscriptionId =
    typeof value.providerSubscriptionId === "string" ? value.providerSubscriptionId.trim() : "";
  if (providerSubscriptionId.length === 0 || providerSubscriptionId.length > 255) {
    throw new Error("Billing provider state finding must have a provider subscription id.");
  }
  if (value.status !== "active") {
    throw new Error("Billing provider state finding status must be active.");
  }
  const livemode = value.livemode;
  if (typeof livemode !== "boolean") {
    throw new Error("Billing provider state finding livemode must be a boolean.");
  }
  let ownerId: string | null;
  if (value.ownerId === null) {
    ownerId = null;
  } else if (typeof value.ownerId === "string" && value.ownerId.length > 0) {
    ownerId = value.ownerId;
  } else {
    throw new Error("Billing provider state finding ownerId must be a string or null.");
  }
  let currentPeriodEnd: string | null;
  if (value.currentPeriodEnd === null) {
    currentPeriodEnd = null;
  } else if (typeof value.currentPeriodEnd === "string" && value.currentPeriodEnd.length > 0) {
    currentPeriodEnd = value.currentPeriodEnd;
  } else {
    throw new Error(
      "Billing provider state finding currentPeriodEnd must be a string or null.",
    );
  }
  return {
    providerSubscriptionId,
    status: "active",
    livemode,
    ownerId,
    currentPeriodEnd,
  };
}

function providerFindings(value: unknown): BillingProviderOrphan[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("Billing provider state findings must be an array.");
  }
  const findings = value.map(providerFinding);
  const ids = new Set<string>();
  for (const finding of findings) {
    if (ids.has(finding.providerSubscriptionId)) {
      throw new Error("Billing provider state findings must have unique subscription ids.");
    }
    ids.add(finding.providerSubscriptionId);
  }
  return findings;
}

/** Parses persisted provider metadata and fails closed on an incompatible file. */
export function parseBillingProviderCursorState(value: unknown): BillingProviderCursorState {
  if (!isRecord(value)) throw new Error("Billing provider state must be a JSON object.");
  if (value.version !== 1) throw new Error("Billing provider state version must be 1.");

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
    cursor,
    findings: providerFindings(value.findings),
    updatedAt: timestamp(value.updatedAt, "updatedAt"),
  };
}

/** Reads the provider cursor state; a missing file means this is the first run. */
export async function readBillingProviderCursorState(
  path: string,
): Promise<BillingProviderCursorState | null> {
  const parsed = await readJsonState(path, "billing provider state");
  return parsed === null ? null : parseBillingProviderCursorState(parsed);
}

/** Replaces the provider state file atomically. */
export async function writeBillingProviderCursorState(
  path: string,
  state: BillingProviderCursorState,
): Promise<void> {
  await writeJsonState(path, state);
}

/** The state a completed or partially completed reconciliation should persist. */
export function nextBillingProviderCursorState(
  report: BillingProviderReconciliationReport,
): BillingProviderCursorState {
  return {
    version: 1,
    cursor: report.nextCursor,
    findings: report.findings,
    updatedAt: report.finishedAt,
  };
}
