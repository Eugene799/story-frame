/**
 * Automatic reconciliation for publications whose upload outcome is unknown.
 *
 * The sweep owns only the retry bookkeeping: the service hands it the same
 * claimed reconcile an owner action runs, so a pass can never race a manual
 * one. A row is retried with exponential backoff after the grace period, and
 * once the attempts run out the owner is told instead of the row being
 * reconciled forever. A notice failure only delays the notice: it is retried
 * on the same backoff, because an unresolved publication should not silently
 * disappear. A failure no retry can heal (a revoked token, no connected
 * channel, several matching uploads) is reported immediately with the action
 * the owner must take, and it never spends the retry budget. An exhausted
 * provider quota is not a failure at all: the lookup works again after the
 * daily reset, so the row is parked until then without spending an attempt or
 * telling the owner that reconciliation stopped. A row the owner paused by
 * releasing its linked video is skipped entirely until an explicit reconcile
 * or a new publish attempt, because the released upload is still in the
 * channel and an automatic pass would attach it straight back.
 */

import { ApiError } from "./api-error";
import type { StudioRow, StudioStore } from "./studio-store";

export interface PublicationSweepResult {
  /** Rows whose grace period ended and that were due for a pass. */
  checked: number;
  /** Rows a pass found uploaded. */
  resolved: number;
  /** Rows still unresolved and scheduled for another pass. */
  retried: number;
  /** Owners told that a publication stayed unresolved. */
  notified: number;
}

/** Why the owner is being told; each names the action that can settle the row. */
export type PublicationNoticeReason =
  | "unresolved"
  | "reauth"
  | "connect"
  | "channel-changed"
  | "multiple";

export interface PublicationSweepOptions {
  store: StudioStore;
  /** The service's claimed reconcile; it throws when the row stays unresolved. */
  reconcile: (row: StudioRow) => Promise<{ reconciled: "published" | "not-uploaded" }>;
  /** Sends the one notice. Absent leaves the row ambiguous. */
  notify?: (input: {
    ownerId: string;
    row: StudioRow;
    reason: PublicationNoticeReason;
  }) => Promise<void>;
  now?: () => number;
  limit?: number;
  graceMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export const PUBLICATION_SWEEP_LIMIT = 25;
export const PUBLICATION_SWEEP_PAGE_SIZE = 100;
export const PUBLICATION_SWEEP_MAX_PAGES = 5;
export const PUBLICATION_SWEEP_MAX_ATTEMPTS = 5;
export const PUBLICATION_SWEEP_BASE_DELAY_MS = 2 * 60_000;
export const PUBLICATION_SWEEP_MAX_DELAY_MS = 30 * 60_000;
const QUOTA_RESET_TIME_ZONE = "America/Los_Angeles";
const PACIFIC_DAY_MS = 24 * 60 * 60_000;

function attemptsFrom(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * Reconcile failures a retry cannot heal. Each needs an owner action, so the
 * sweep reports it once instead of spending the ambiguous budget on it.
 */
function terminalReasonFor(
  error: unknown,
): Exclude<PublicationNoticeReason, "unresolved"> | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === "YOUTUBE_REAUTH_REQUIRED") return "reauth";
  if (error.code === "YOUTUBE_NOT_CONNECTED") return "connect";
  if (error.code === "YOUTUBE_CHANNEL_CHANGED") return "channel-changed";
  if (error.code === "PUBLICATION_MULTIPLE_MATCHES") return "multiple";
  return null;
}

function storedTerminalReason(
  value: unknown,
): Exclude<PublicationNoticeReason, "unresolved"> | null {
  return value === "reauth" ||
    value === "connect" ||
    value === "channel-changed" ||
    value === "multiple"
    ? value
    : null;
}

/** Delay before the next pass: 2, 4, 8, 16 minutes, then the cap. */
function delayFor(attempts: number, baseDelayMs: number, maxDelayMs: number): number {
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempts - 1));
}

/**
 * The instant YouTube restores the daily Data API quota: the next midnight in
 * Pacific Time. The wall-clock remainder is used rather than a fixed UTC hour,
 * because the provider resets on its own day, not UTC. A fall-back DST day can
 * make this an hour early; the next pass then simply sees quota still spent
 * and parks again without spending an attempt.
 */
export function nextYouTubeQuotaResetMs(now: number): number {
  if (!Number.isFinite(now)) {
    throw new RangeError("A finite timestamp is required to resolve the quota reset.");
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: QUOTA_RESET_TIME_ZONE,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(now));
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((entry) => entry.type === type)?.value ?? "0");
  const elapsedMs =
    ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + (now % 1000);
  return now + PACIFIC_DAY_MS - elapsedMs;
}

/**
 * One bounded pass across owners. Rows without a valid attempt timestamp are
 * left alone: their grace period cannot be computed, and a manual reconcile
 * remains the only safe action.
 */
export async function sweepAmbiguousPublications(
  options: PublicationSweepOptions,
): Promise<PublicationSweepResult> {
  const now = options.now ?? (() => Date.now());
  const limit = Math.max(1, Math.min(200, options.limit ?? PUBLICATION_SWEEP_LIMIT));
  const graceMs = options.graceMs ?? 60_000;
  const maxAttempts = Math.max(1, options.maxAttempts ?? PUBLICATION_SWEEP_MAX_ATTEMPTS);
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? PUBLICATION_SWEEP_BASE_DELAY_MS);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? PUBLICATION_SWEEP_MAX_DELAY_MS);

  const dueRows: StudioRow[] = [];
  let afterId: string | undefined;
  for (let page = 0; page < PUBLICATION_SWEEP_MAX_PAGES && dueRows.length < limit; page += 1) {
    const rows = await options.store.listAll("publication", {
      limit: PUBLICATION_SWEEP_PAGE_SIZE,
      afterId,
    });
    if (rows.length === 0) break;
    afterId = rows[rows.length - 1]!.id;
    for (const row of rows) {
      if (row.data.status !== "ambiguous") continue;
      if (typeof row.data.reconcileNotifiedAt === "string") continue;
      // A released video is still in the channel, so an automatic pass would
      // attach it straight back. Only an explicit owner action resumes checks.
      if (typeof row.data.reconcilePausedAt === "string") continue;
      const attemptedMs = Date.parse(String(row.data.publishAttemptedAt ?? ""));
      if (!Number.isFinite(attemptedMs) || attemptedMs + graceMs > now()) continue;
      const nextAttemptMs = Date.parse(String(row.data.reconcileNextAttemptAt ?? ""));
      if (Number.isFinite(nextAttemptMs) && nextAttemptMs > now()) continue;
      dueRows.push(row);
      if (dueRows.length >= limit) break;
    }
    if (rows.length < PUBLICATION_SWEEP_PAGE_SIZE) break;
  }

  const result: PublicationSweepResult = { checked: 0, resolved: 0, retried: 0, notified: 0 };
  /** Writes bookkeeping over the latest row, never over a stale snapshot. */
  const mark = async (
    row: StudioRow,
    patch: Record<string, unknown>,
  ): Promise<boolean> => {
    const current = await options.store.get(row.ownerId, "publication", row.id);
    if (!current || current.data.status !== "ambiguous") return false;
    try {
      await options.store.update(
        row.ownerId,
        "publication",
        row.id,
        { ...current.data, ...patch },
        current.version,
      );
      return true;
    } catch {
      // A concurrent confirm or reconcile won the version; the next pass
      // re-reads the row and decides again.
      return false;
    }
  };

  /**
   * Sends one notice and records its outcome. A failed send is retried on the
   * backoff; with no notifier the row is parked instead of re-checked, because
   * a terminal failure has nothing left to discover.
   */
  const sendNotice = async (
    row: StudioRow,
    reason: PublicationNoticeReason,
    attemptCount: number,
  ): Promise<boolean> => {
    const terminal = reason === "unresolved" ? {} : { reconcileTerminalReason: reason };
    if (!options.notify) {
      await mark(row, {
        reconcileAttempts: attemptCount,
        ...terminal,
        reconcileNextAttemptAt: null,
      });
      return false;
    }
    try {
      await options.notify({ ownerId: row.ownerId, row, reason });
    } catch {
      await mark(row, {
        reconcileAttempts: attemptCount,
        ...terminal,
        reconcileNextAttemptAt: new Date(
          now() + delayFor(Math.max(1, attemptCount), baseDelayMs, maxDelayMs),
        ).toISOString(),
      });
      return false;
    }
    return mark(row, {
      reconcileAttempts: attemptCount,
      ...terminal,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: new Date(now()).toISOString(),
    });
  };

  for (const row of dueRows) {
    const attempts = attemptsFrom(row.data.reconcileAttempts);
    const nextAttemptMs = Date.parse(String(row.data.reconcileNextAttemptAt ?? ""));
    if (Number.isFinite(nextAttemptMs) && nextAttemptMs > now()) continue;

    result.checked += 1;

    const storedReason = storedTerminalReason(row.data.reconcileTerminalReason);
    if (storedReason) {
      // A previous pass already learned this cannot heal; retry only the notice.
      if (!options.notify) continue;
      const marked = await sendNotice(row, storedReason, attempts);
      if (marked) result.notified += 1;
      continue;
    }

    if (attempts >= maxAttempts) {
      if (!options.notify) continue;
      try {
        await options.notify({ ownerId: row.ownerId, row, reason: "unresolved" });
        const marked = await mark(row, {
          reconcileAttempts: attempts,
          reconcileNextAttemptAt: null,
          reconcileNotifiedAt: new Date(now()).toISOString(),
        });
        if (marked) result.notified += 1;
      } catch {
        await mark(row, {
          reconcileAttempts: attempts,
          reconcileNextAttemptAt: new Date(now() + delayFor(attempts, baseDelayMs, maxDelayMs)).toISOString(),
        });
      }
      continue;
    }

    let resolved = false;
    try {
      const outcome = await options.reconcile(row);
      resolved = outcome.reconciled === "published";
    } catch (error) {
      // A concurrent pass owns the row; skipping it consumes no attempt.
      if (error instanceof ApiError && error.code === "PUBLICATION_RECONCILIATION_IN_PROGRESS") continue;
      if (error instanceof ApiError && error.code === "YOUTUBE_QUOTA_EXCEEDED") {
        // The lookup is only blocked until the daily quota resets. Spending an
        // attempt here would exhaust the budget in half an hour and send the
        // generic unresolved notice long before the channel can answer again.
        const marked = await mark(row, {
          reconcileNextAttemptAt: new Date(nextYouTubeQuotaResetMs(now())).toISOString(),
        });
        if (marked) result.retried += 1;
        continue;
      }
      const terminal = terminalReasonFor(error);
      if (terminal) {
        // Retrying cannot heal this; the owner must reconnect, connect, or
        // choose the video, so report it once without spending an attempt.
        const marked = await sendNotice(row, terminal, attempts);
        if (marked) result.notified += 1;
        continue;
      }
      // Any other failure keeps the row ambiguous and is retried on backoff.
    }
    if (resolved) {
      result.resolved += 1;
      continue;
    }
    const fresh = await options.store.get(row.ownerId, "publication", row.id);
    if (!fresh || fresh.data.status !== "ambiguous") continue;

    const nextAttempts = attempts + 1;
    let noticeFailed = false;
    if (nextAttempts >= maxAttempts && options.notify) {
      try {
        await options.notify({ ownerId: row.ownerId, row: fresh, reason: "unresolved" });
        const marked = await mark(fresh, {
          reconcileAttempts: nextAttempts,
          reconcileNextAttemptAt: null,
          reconcileNotifiedAt: new Date(now()).toISOString(),
        });
        if (marked) result.notified += 1;
        continue;
      } catch {
        // Retry the notice on the same backoff instead of dropping it.
        noticeFailed = true;
      }
    }
    const marked = await mark(fresh, {
      reconcileAttempts: nextAttempts,
      reconcileNextAttemptAt:
        nextAttempts < maxAttempts || noticeFailed
          ? new Date(now() + delayFor(nextAttempts, baseDelayMs, maxDelayMs)).toISOString()
          : null,
    });
    if (marked) result.retried += 1;
  }

  return result;
}
