import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../server/api-error";
import {
  nextYouTubeQuotaResetMs,
  sweepAmbiguousPublications,
} from "../server/publication-sweep";
import type { StudioRow, StudioStore } from "../server/studio-store";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const MINUTE = 60_000;

function publicationRow(
  id: string,
  data: Record<string, unknown> = {},
  version = 1,
): StudioRow {
  return {
    id,
    ownerId: "owner-1",
    kind: "publication",
    recordKey: id,
    data: {
      projectId: "project-1",
      title: "A live publication",
      status: "ambiguous",
      publishAttemptedAt: new Date(NOW - 5 * MINUTE).toISOString(),
      ...data,
    },
    version,
    createdAt: "2026-12-06T11:00:00.000Z",
    updatedAt: "2026-12-06T11:55:00.000Z",
  } as StudioRow;
}

/** Only the row operations the sweep uses; versions behave like the real store. */
function fakeStore(initial: StudioRow[]) {
  const rows = initial.map((row) => ({ ...row, data: { ...row.data } }));
  const copy = (row: StudioRow): StudioRow => ({ ...row, data: { ...row.data } });
  const listAll = vi.fn(async (
    _kind: string,
    options: { limit?: number; afterId?: string } = {},
  ) => {
    const after = options.afterId;
    return rows
      .filter((row) => !after || row.id > after)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, options.limit ?? 500)
      .map(copy);
  });
  const get = vi.fn(async (_ownerId: string, _kind: string, id: string) => {
    const found = rows.find((row) => row.id === id);
    return found ? copy(found) : null;
  });
  const update = vi.fn(async (
    _ownerId: string,
    _kind: string,
    id: string,
    data: Record<string, unknown>,
    version: number,
  ) => {
    const index = rows.findIndex((row) => row.id === id);
    const found = rows[index];
    if (!found) throw new ApiError(404, "STUDIO_RECORD_NOT_FOUND", "missing");
    if (found.version !== version) throw new ApiError(409, "STUDIO_RECORD_STALE", "stale");
    rows[index] = { ...found, data, version: version + 1 };
    return copy(rows[index]!);
  });
  return { store: { listAll, get, update } as unknown as StudioStore, rows, listAll, get, update };
}

const ambiguous = () =>
  new ApiError(409, "PUBLICATION_AMBIGUOUS", "No matching upload was found.");

describe("ambiguous publication sweep", () => {
  it("reconciles a due ambiguous publication and leaves drafts and future retries alone", async () => {
    const due = publicationRow("row-due");
    const draft = publicationRow("row-draft", { status: "draft", publishAttemptedAt: null });
    const future = publicationRow("row-future", {
      reconcileNextAttemptAt: new Date(NOW + MINUTE).toISOString(),
    });
    const { store } = fakeStore([due, draft, future]);
    const reconcile = vi.fn(async (_row: StudioRow) => ({ reconciled: "published" as const }));

    const result = await sweepAmbiguousPublications({
      store,
      reconcile,
      now: () => NOW,
    });

    expect(result).toEqual({ checked: 1, resolved: 1, retried: 0, notified: 0 });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0]![0]).toMatchObject({ id: due.id });
  });

  it("backs off exponentially after an unresolved attempt", async () => {
    const { store, rows } = fakeStore([publicationRow("row-due")]);
    const reconcile = vi.fn(async (_row: StudioRow) => {
      throw ambiguous();
    });
    const options = {
      store,
      reconcile,
      now: () => NOW,
      baseDelayMs: 2 * MINUTE,
      maxDelayMs: 30 * MINUTE,
    };

    expect(await sweepAmbiguousPublications(options)).toEqual({
      checked: 1,
      resolved: 0,
      retried: 1,
      notified: 0,
    });
    expect(rows[0]!.data.reconcileAttempts).toBe(1);
    expect(rows[0]!.data.reconcileNextAttemptAt).toBe(new Date(NOW + 2 * MINUTE).toISOString());

    // Not due yet: the pass neither calls the provider nor consumes an attempt.
    const early = await sweepAmbiguousPublications({ ...options, now: () => NOW + MINUTE });
    expect(early.checked).toBe(0);
    expect(reconcile).toHaveBeenCalledTimes(1);

    const later = await sweepAmbiguousPublications({
      ...options,
      now: () => NOW + 2 * MINUTE + 1,
    });
    expect(later.retried).toBe(1);
    expect(rows[0]!.data.reconcileAttempts).toBe(2);
    expect(rows[0]!.data.reconcileNextAttemptAt).toBe(
      new Date(NOW + 2 * MINUTE + 1 + 4 * MINUTE).toISOString(),
    );
  });

  it("parks a quota-refused lookup until the Pacific reset without spending an attempt", async () => {
    const { store, rows } = fakeStore([
      publicationRow("row-due", { reconcileAttempts: 2 }),
    ]);
    const reconcile = vi.fn<
      (row: StudioRow) => Promise<{ reconciled: "published" | "not-uploaded" }>
    >(async () => {
      throw new ApiError(
        429,
        "YOUTUBE_QUOTA_EXCEEDED",
        "The YouTube lookup quota is exhausted for today.",
      );
    });
    const notify = vi.fn(
      async (_input: { ownerId: string; row: StudioRow; reason: string }) => undefined,
    );
    const options = { store, reconcile, notify, now: () => NOW };

    const result = await sweepAmbiguousPublications(options);

    // The row is due again after the reset, not through the retry budget, and
    // the owner is not told that reconciliation failed.
    expect(result).toEqual({ checked: 1, resolved: 0, retried: 1, notified: 0 });
    expect(notify).not.toHaveBeenCalled();
    expect(rows[0]!.data.reconcileAttempts).toBe(2);
    expect(rows[0]!.data.reconcileTerminalReason).toBeUndefined();
    expect(rows[0]!.data.reconcileNotifiedAt).toBeUndefined();
    // Noon UTC on 2026-12-06 is 04:00 PST: the reset is midnight Pacific.
    expect(rows[0]!.data.reconcileNextAttemptAt).toBe("2026-12-07T08:00:00.000Z");

    // The short backoff has passed, but the quota has not reset yet.
    const early = await sweepAmbiguousPublications({ ...options, now: () => NOW + 60 * MINUTE });
    expect(early.checked).toBe(0);
    expect(reconcile).toHaveBeenCalledTimes(1);

    // After the reset the channel is checked again and can settle the row.
    reconcile.mockImplementation(async () => ({ reconciled: "published" as const }));
    const after = await sweepAmbiguousPublications({
      ...options,
      now: () => Date.parse("2026-12-07T08:00:01.000Z"),
    });
    expect(after).toEqual({ checked: 1, resolved: 1, retried: 0, notified: 0 });
  });

  it("resets the quota at midnight Pacific, not midnight UTC", () => {
    const reset = (at: string) => new Date(nextYouTubeQuotaResetMs(Date.parse(at))).toISOString();
    expect(reset("2026-12-06T12:00:00.000Z")).toBe("2026-12-07T08:00:00.000Z");
    // Pacific Daylight Time resets at 07:00 UTC.
    expect(reset("2026-07-01T12:00:00.000Z")).toBe("2026-07-02T07:00:00.000Z");
    // The wait is the remainder of the Pacific day, not always a full day.
    expect(reset("2026-12-07T07:59:00.000Z")).toBe("2026-12-07T08:00:00.000Z");
    expect(() => nextYouTubeQuotaResetMs(Number.NaN)).toThrow(/finite timestamp/);
  });

  it("does not re-check a publication paused after its owner released a video", async () => {
    const { store } = fakeStore([
      publicationRow("row-paused", {
        reconcilePausedAt: new Date(NOW - MINUTE).toISOString(),
      }),
    ]);
    const reconcile = vi.fn(async (_row: StudioRow) => ({ reconciled: "published" as const }));
    const notify = vi.fn(
      async (_input: { ownerId: string; row: StudioRow; reason: string }) => undefined,
    );

    const result = await sweepAmbiguousPublications({ store, reconcile, notify, now: () => NOW });

    // The released upload still exists in the channel, so a pass here would
    // attach it back. Only an explicit owner action may resume checks.
    expect(result).toEqual({ checked: 0, resolved: 0, retried: 0, notified: 0 });
    expect(reconcile).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("notifies the owner once the attempts run out and keeps the publication ambiguous", async () => {
    const { store, rows } = fakeStore([publicationRow("row-due", { title: "Episode 9" })]);
    const reconcile = vi.fn(async (_row: StudioRow) => {
      throw ambiguous();
    });
    const notify = vi.fn(async (_input: { ownerId: string; row: StudioRow }) => undefined);
    const options = {
      store,
      reconcile,
      notify,
      now: () => NOW,
      maxAttempts: 1,
    };

    const result = await sweepAmbiguousPublications(options);
    expect(result).toEqual({ checked: 1, resolved: 0, retried: 0, notified: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({
      ownerId: "owner-1",
      row: { id: "row-due", data: { title: "Episode 9" } },
    });
    expect(rows[0]!.data.status).toBe("ambiguous");
    expect(rows[0]!.data.reconcileAttempts).toBe(1);
    expect(rows[0]!.data.reconcileNotifiedAt).toBe(new Date(NOW).toISOString());

    // A later pass does not retry a row whose owner already knows.
    const again = await sweepAmbiguousPublications({ ...options, now: () => NOW + 60 * MINUTE });
    expect(again.checked).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("retries a failed owner notice on the backoff instead of dropping it", async () => {
    const { store, rows } = fakeStore([publicationRow("row-due")]);
    const reconcile = vi.fn(async (_row: StudioRow) => {
      throw ambiguous();
    });
    const notify = vi.fn<(input: { ownerId: string; row: StudioRow }) => Promise<void>>(
      async () => {
        throw new Error("Resend is down");
      },
    );
    const options = {
      store,
      reconcile,
      notify,
      now: () => NOW,
      maxAttempts: 1,
      baseDelayMs: 2 * MINUTE,
    };

    const first = await sweepAmbiguousPublications(options);
    expect(first.notified).toBe(0);
    expect(rows[0]!.data.reconcileNotifiedAt).toBeUndefined();
    expect(rows[0]!.data.reconcileNextAttemptAt).toBe(new Date(NOW + 2 * MINUTE).toISOString());

    notify.mockImplementation(async () => undefined);
    const second = await sweepAmbiguousPublications({
      ...options,
      now: () => NOW + 2 * MINUTE + 1,
    });
    expect(second.notified).toBe(1);
    expect(rows[0]!.data.reconcileNotifiedAt).toBe(
      new Date(NOW + 2 * MINUTE + 1).toISOString(),
    );
    // The notice path does not look at the channel again.
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["YOUTUBE_REAUTH_REQUIRED", "reauth"],
    ["YOUTUBE_NOT_CONNECTED", "connect"],
    ["YOUTUBE_CHANNEL_CHANGED", "channel-changed"],
    ["PUBLICATION_MULTIPLE_MATCHES", "multiple"],
  ] as const)(
    "reports %s to the owner with the right action and no attempt spent",
    async (code, reason) => {
      const { store, rows } = fakeStore([publicationRow("row-due")]);
      const reconcile = vi.fn(async (_row: StudioRow) => {
        throw new ApiError(409, code, "This failure cannot heal by retrying.");
      });
      const notify = vi.fn(
        async (_input: { ownerId: string; row: StudioRow; reason: string }) => undefined,
      );
      const options = { store, reconcile, notify, now: () => NOW };

      const result = await sweepAmbiguousPublications(options);

      expect(result).toEqual({ checked: 1, resolved: 0, retried: 0, notified: 1 });
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: "owner-1",
          reason,
          row: expect.objectContaining({ id: "row-due" }),
        }),
      );
      // The row stays ambiguous for a manual reconcile, but the sweep has
      // recorded why it stopped and spent none of the retry budget.
      expect(rows[0]!.data.status).toBe("ambiguous");
      expect(rows[0]!.data.reconcileAttempts).toBe(0);
      expect(rows[0]!.data.reconcileTerminalReason).toBe(reason);
      expect(rows[0]!.data.reconcileNextAttemptAt).toBeNull();
      expect(rows[0]!.data.reconcileNotifiedAt).toBe(new Date(NOW).toISOString());

      const again = await sweepAmbiguousPublications({ ...options, now: () => NOW + 60 * MINUTE });
      expect(again.checked).toBe(0);
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledTimes(1);
    },
  );

  it("retries a terminal notice without checking the channel again", async () => {
    const { store, rows } = fakeStore([publicationRow("row-due")]);
    const reconcile = vi.fn(async (_row: StudioRow) => {
      throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "Connect the channel again.");
    });
    const notify = vi.fn<
      (input: { ownerId: string; row: StudioRow; reason: string }) => Promise<void>
    >(async () => {
      throw new Error("Resend is down");
    });
    const options = {
      store,
      reconcile,
      notify,
      now: () => NOW,
      baseDelayMs: 2 * MINUTE,
    };

    const first = await sweepAmbiguousPublications(options);
    expect(first.notified).toBe(0);
    expect(rows[0]!.data.reconcileAttempts).toBe(0);
    expect(rows[0]!.data.reconcileTerminalReason).toBe("reauth");
    expect(rows[0]!.data.reconcileNextAttemptAt).toBe(new Date(NOW + 2 * MINUTE).toISOString());

    notify.mockImplementation(async () => undefined);
    const second = await sweepAmbiguousPublications({
      ...options,
      now: () => NOW + 2 * MINUTE + 1,
    });
    expect(second.notified).toBe(1);
    expect(rows[0]!.data.reconcileNotifiedAt).toBe(
      new Date(NOW + 2 * MINUTE + 1).toISOString(),
    );
    // The second pass only retried the notice; the channel was not checked.
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("does not consume an attempt while another reconciliation holds the claim", async () => {
    const { store, rows } = fakeStore([publicationRow("row-due")]);
    const reconcile = vi.fn(async (_row: StudioRow) => {
      throw new ApiError(
        409,
        "PUBLICATION_RECONCILIATION_IN_PROGRESS",
        "Another reconciliation is already checking this publication.",
      );
    });

    const result = await sweepAmbiguousPublications({ store, reconcile, now: () => NOW });

    expect(result).toEqual({ checked: 1, resolved: 0, retried: 0, notified: 0 });
    expect(rows[0]!.data.reconcileAttempts).toBeUndefined();
    expect(rows[0]!.version).toBe(1);
  });
});
