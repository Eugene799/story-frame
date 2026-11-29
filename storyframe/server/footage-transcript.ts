import { createHash } from "node:crypto";
import { ApiError } from "./api-error";
import {
  TRANSCRIPT_MAX_CUE_CHARS,
  TRANSCRIPT_MAX_CUES,
  TRANSCRIPT_MAX_SPEAKER_CHARS,
  TRANSCRIPT_SCHEMA_VERSION,
  type FootageTranscript,
  type TranscriptBody,
  type TranscriptCorrectionInput,
  type TranscriptRevision,
} from "../shared/transcript-contract";

/**
 * Persistence for Phase 12B. The database owns the revision counter and the
 * append-only trigger; this store only calls the two transactional RPCs and
 * reads full snapshots. It never updates a revision row.
 */

const TRANSCRIPT_COLUMNS =
  "id,owner_id,project_id,footage_id,source_sha256,current_revision,current_sha256,created_at,updated_at";
const REVISION_COLUMNS =
  "id,transcript_id,revision,origin,parent_revision,body,content_sha256,created_at";
const USAGE_COLUMNS =
  "id,footage_id,status,request_sha256,estimated_seconds,channels,estimated_cost_usd,actual_seconds,actual_channels,actual_cost_usd,rate_version,created_at";

export interface TranscriptionReservation {
  usageId: string | null;
  allowed: boolean;
  existing: boolean;
  status: string | null;
  requestSha256: string | null;
  minutesUsed: number;
  spentUsd: number;
}

export interface TranscriptionUsageRecord {
  id: string;
  footageId: string;
  status: string;
  requestSha256: string;
  estimatedSeconds: number;
  channels: number;
  estimatedCostUsd: number;
}

export interface TranscriptionSettlement {
  status: "succeeded" | "failed" | "unknown";
  actualSeconds?: number;
  actualChannels?: number;
  actualCostUsd?: number;
  providerRequestId?: string | null;
}

export interface FootageTranscriptStore {
  get(ownerId: string, projectId: string, footageId: string): Promise<FootageTranscript | null>;
  getRevision(ownerId: string, transcriptId: string, revision: number): Promise<TranscriptRevision | null>;
  createOriginal(write: {
    transcriptId: string;
    revisionId: string;
    ownerId: string;
    projectId: string;
    footageId: string;
    sourceSha256: string;
    body: TranscriptBody;
    contentSha256: string;
  }): Promise<FootageTranscript>;
  appendCorrection(write: {
    transcriptId: string;
    revisionId: string;
    ownerId: string;
    baseRevision: number;
    body: TranscriptBody;
    contentSha256: string;
    requestSha256: string;
    idempotencyKey: string;
  }): Promise<FootageTranscript>;
  reserve(write: {
    ownerId: string;
    projectId: string;
    footageId: string;
    idempotencyKey: string;
    requestSha256: string;
    estimatedSeconds: number;
    channels: number;
    estimatedCostUsd: number;
    dailyMinutes: number;
    dailyUsd: number;
    windowSeconds: number;
  }): Promise<TranscriptionReservation>;
  getUsage(ownerId: string, idempotencyKey: string): Promise<TranscriptionUsageRecord | null>;
  settle(ownerId: string, usageId: string, settlement: TranscriptionSettlement): Promise<void>;
}

interface SupabaseFootageTranscriptOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowText(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(503, "TRANSCRIPT_STORE_CORRUPT", `The transcript store returned a malformed row (${name}).`);
  }
  return value;
}

function rowNumber(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    throw new ApiError(503, "TRANSCRIPT_STORE_CORRUPT", `The transcript store returned a malformed row (${name}).`);
  }
  return number;
}

function rowBody(value: unknown): TranscriptBody {
  if (!isRecord(value) || value.schemaVersion !== TRANSCRIPT_SCHEMA_VERSION || !Array.isArray(value.cues)) {
    throw new ApiError(503, "TRANSCRIPT_STORE_CORRUPT", "The transcript store returned a malformed snapshot body.");
  }
  return value as unknown as TranscriptBody;
}

export function transcriptContentSha256(body: TranscriptBody): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export function transcriptionRequestSha256(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

export function correctionRequestSha256(input: TranscriptCorrectionInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function toRevision(row: Record<string, unknown>): TranscriptRevision {
  const origin = row.origin === "original" || row.origin === "correction" ? row.origin : null;
  if (origin === null) {
    throw new ApiError(503, "TRANSCRIPT_STORE_CORRUPT", "The transcript store returned an unknown revision origin.");
  }
  const parent = row.parent_revision;
  return {
    id: rowText(row, "id"),
    transcriptId: rowText(row, "transcript_id"),
    revision: rowNumber(row, "revision"),
    origin,
    parentRevision: parent === null || parent === undefined ? null : rowNumber(row, "parent_revision"),
    body: rowBody(row.body),
    contentSha256: rowText(row, "content_sha256"),
    createdAt: rowText(row, "created_at"),
  };
}

function toTranscript(
  head: Record<string, unknown>,
  revision: Record<string, unknown>,
): FootageTranscript {
  return {
    id: rowText(head, "id"),
    projectId: rowText(head, "project_id"),
    footageId: rowText(head, "footage_id"),
    sourceSha256: rowText(head, "source_sha256"),
    currentRevision: rowNumber(head, "current_revision"),
    currentSha256: rowText(head, "current_sha256"),
    current: toRevision(revision),
    createdAt: rowText(head, "created_at"),
    updatedAt: rowText(head, "updated_at"),
  };
}

/**
 * Validates a correction against the current snapshot. Only text and speaker
 * labels may change. Every original cue id and timestamp must remain, and the
 * returned body drops word alignments because those no longer describe the text.
 */
export function applyTranscriptCorrection(
  current: TranscriptBody,
  input: TranscriptCorrectionInput,
): TranscriptBody {
  if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
    throw new ApiError(400, "TRANSCRIPT_INVALID", "baseRevision must be a positive integer.");
  }
  if (!Array.isArray(input.cues) || input.cues.length === 0 || input.cues.length > TRANSCRIPT_MAX_CUES) {
    throw new ApiError(400, "TRANSCRIPT_INVALID", "A correction must include every cue.");
  }
  if (input.cues.length !== current.cues.length) {
    throw new ApiError(422, "TRANSCRIPT_CUES_CHANGED", "Corrections cannot add or remove cues; edit cue text only.");
  }

  const originals = new Map(current.cues.map((cue) => [cue.id, cue]));
  const seen = new Set<string>();
  const cues = input.cues.map((candidate) => {
    if (!isRecord(candidate) || typeof candidate.id !== "string") {
      throw new ApiError(400, "TRANSCRIPT_INVALID", "Every correction cue needs an id.");
    }
    if (seen.has(candidate.id)) {
      throw new ApiError(400, "TRANSCRIPT_INVALID", "Correction cue ids must be unique.");
    }
    seen.add(candidate.id);
    const original = originals.get(candidate.id);
    if (original === undefined) {
      throw new ApiError(422, "TRANSCRIPT_CUES_CHANGED", "Corrections cannot add cues; keep the original cue ids.");
    }
    if (typeof candidate.text !== "string") {
      throw new ApiError(400, "TRANSCRIPT_INVALID", "Every cue needs text.");
    }
    const text = candidate.text.trim();
    if (text.length === 0 || text.length > TRANSCRIPT_MAX_CUE_CHARS) {
      throw new ApiError(400, "TRANSCRIPT_INVALID", `Cue text must be 1-${TRANSCRIPT_MAX_CUE_CHARS} characters.`);
    }
    const speaker = candidate.speaker === null || candidate.speaker === undefined
      ? null
      : candidate.speaker.trim();
    if (speaker !== null && (speaker.length === 0 || speaker.length > TRANSCRIPT_MAX_SPEAKER_CHARS)) {
      throw new ApiError(400, "TRANSCRIPT_INVALID", `Speaker labels must be 1-${TRANSCRIPT_MAX_SPEAKER_CHARS} characters.`);
    }
    return { ...original, text, speaker };
  });

  if (seen.size !== current.cues.length) {
    throw new ApiError(422, "TRANSCRIPT_CUES_CHANGED", "Corrections cannot remove cues; keep the original cue ids.");
  }

  const byId = new Map(cues.map((cue) => [cue.id, cue]));
  const ordered = current.cues.map((original) => {
    const updated = byId.get(original.id);
    if (updated === undefined) {
      throw new ApiError(422, "TRANSCRIPT_CUES_CHANGED", "Corrections must cover the original cue set.");
    }
    return updated;
  });

  return {
    schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
    language: current.language,
    durationSeconds: current.durationSeconds,
    channels: current.channels,
    cues: ordered,
    // Text edits invalidate word-level timing. Do not carry stale words forward.
    words: [],
  };
}

function rows(payload: unknown): Record<string, unknown>[] {
  if (!Array.isArray(payload)) {
    throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcript store returned an unreadable response.");
  }
  return payload.map((row) => (isRecord(row) ? row : {}));
}

function one(payload: unknown): Record<string, unknown> {
  // PostgREST returns an array for table queries and a single object for a
  // scalar composite RPC; accept both shapes.
  const found = Array.isArray(payload) ? rows(payload)[0] : isRecord(payload) ? payload : null;
  if (found === undefined || found === null) {
    throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcript store returned no row.");
  }
  return found;
}

export function createSupabaseFootageTranscriptStore(
  options: SupabaseFootageTranscriptOptions,
): FootageTranscriptStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1`;
  const authHeaders = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  };
  const readHeaders = { ...authHeaders, Accept: "application/json" };
  const writeHeaders = {
    ...authHeaders,
    "Content-Type": "application/json",
    Accept: "application/json",
    Prefer: "return=representation",
  };

  async function request(target: string, init: RequestInit, action: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(options.timeoutMs) });
    } catch {
      throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcript store is unreachable.");
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as unknown;
      const code = isRecord(detail) && typeof detail.code === "string" ? detail.code : null;
      if (code === "40001") {
        throw new ApiError(409, "TRANSCRIPT_REVISION_CONFLICT", "This transcript changed since it was loaded. Reload it and try the correction again.");
      }
      if (code === "22000") {
        throw new ApiError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was used for a different correction.");
      }
      if (code === "P0002" || response.status === 404) {
        throw new ApiError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this footage source.");
      }
      if (code === "23505") {
        throw new ApiError(409, "TRANSCRIPT_EXISTS", "A transcript already exists for this footage source.");
      }
      throw new ApiError(
        503,
        "TRANSCRIPT_STORE_UNAVAILABLE",
        `The transcript store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  async function readTranscript(
    ownerId: string,
    projectId: string,
    footageId: string,
  ): Promise<FootageTranscript | null> {
    const query = new URLSearchParams({
      select: TRANSCRIPT_COLUMNS,
      owner_id: `eq.${ownerId}`,
      project_id: `eq.${projectId}`,
      footage_id: `eq.${footageId}`,
      limit: "1",
    });
    const heads = rows(
      await request(`${base}/footage_transcripts?${query}`, { headers: readHeaders }, "the transcript read"),
    );
    if (heads.length === 0) return null;
    const head = heads[0];
    return loadRevision(ownerId, head);
  }

  async function loadRevision(
    ownerId: string,
    head: Record<string, unknown>,
  ): Promise<FootageTranscript> {
    const query = new URLSearchParams({
      select: REVISION_COLUMNS,
      transcript_id: `eq.${rowText(head, "id")}`,
      revision: `eq.${String(rowNumber(head, "current_revision"))}`,
      owner_id: `eq.${ownerId}`,
      limit: "1",
    });
    const revisions = rows(
      await request(`${base}/footage_transcript_revisions?${query}`, { headers: readHeaders }, "the transcript revision read"),
    );
    if (revisions.length === 0) {
      throw new ApiError(503, "TRANSCRIPT_STORE_CORRUPT", "The transcript head points at a missing revision.");
    }
    return toTranscript(head, revisions[0]);
  }

  return {
    get(ownerId, projectId, footageId) {
      return readTranscript(ownerId, projectId, footageId);
    },

    async getRevision(ownerId, transcriptId, revision) {
      const query = new URLSearchParams({
        select: REVISION_COLUMNS,
        transcript_id: `eq.${transcriptId}`,
        revision: `eq.${String(revision)}`,
        owner_id: `eq.${ownerId}`,
        limit: "1",
      });
      const found = rows(
        await request(
          `${base}/footage_transcript_revisions?${query}`,
          { headers: readHeaders },
          "the transcript revision read",
        ),
      );
      return found.length === 0 ? null : toRevision(found[0]);
    },

    async createOriginal(write) {
      const payload = await request(
        `${base}/rpc/create_footage_transcript`,
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({
            p_transcript_id: write.transcriptId,
            p_revision_id: write.revisionId,
            p_owner_id: write.ownerId,
            p_project_id: write.projectId,
            p_footage_id: write.footageId,
            p_source_sha256: write.sourceSha256,
            p_body: write.body,
            p_content_sha256: write.contentSha256,
          }),
        },
        "the transcript creation",
      );
      one(payload);
      const created = await readTranscript(write.ownerId, write.projectId, write.footageId);
      if (created === null) {
        throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcript store did not confirm the transcript.");
      }
      return created;
    },

    async appendCorrection(write) {
      const payload = await request(
        `${base}/rpc/append_footage_transcript_revision`,
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({
            p_transcript_id: write.transcriptId,
            p_revision_id: write.revisionId,
            p_owner_id: write.ownerId,
            p_base_revision: write.baseRevision,
            p_request_sha256: write.requestSha256,
            p_body: write.body,
            p_content_sha256: write.contentSha256,
            p_idempotency_key: write.idempotencyKey,
          }),
        },
        "the transcript correction",
      );
      one(payload);
      const query = new URLSearchParams({
        select: TRANSCRIPT_COLUMNS,
        id: `eq.${write.transcriptId}`,
        owner_id: `eq.${write.ownerId}`,
        limit: "1",
      });
      const heads = rows(
        await request(`${base}/footage_transcripts?${query}`, { headers: readHeaders }, "the transcript head read"),
      );
      if (heads.length === 0) {
        throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcript store did not confirm the correction.");
      }
      return loadRevision(write.ownerId, heads[0]);
    },

    async reserve(write) {
      const payload = await request(
        `${base}/rpc/reserve_footage_transcription`,
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({
            p_owner_id: write.ownerId,
            p_project_id: write.projectId,
            p_footage_id: write.footageId,
            p_idempotency_key: write.idempotencyKey,
            p_request_sha256: write.requestSha256,
            p_estimated_seconds: write.estimatedSeconds,
            p_channels: write.channels,
            p_estimated_cost_usd: write.estimatedCostUsd,
            p_daily_minutes: write.dailyMinutes,
            p_daily_usd: write.dailyUsd,
            p_window_seconds: write.windowSeconds,
          }),
        },
        "the transcription reservation",
      );
      const row = one(payload);
      if (typeof row.allowed !== "boolean") {
        throw new ApiError(503, "TRANSCRIPT_STORE_UNAVAILABLE", "The transcription ledger did not confirm the reservation.");
      }
      return {
        usageId: typeof row.usage_id === "string" ? row.usage_id : null,
        allowed: row.allowed,
        existing: row.existing === true,
        status: typeof row.status === "string" ? row.status : null,
        requestSha256: typeof row.request_sha256 === "string" ? row.request_sha256 : null,
        minutesUsed: Number(row.minutes_used ?? 0),
        spentUsd: Number(row.spent_usd ?? 0),
      };
    },

    async getUsage(ownerId, idempotencyKey) {
      const query = new URLSearchParams({
        select: USAGE_COLUMNS,
        owner_id: `eq.${ownerId}`,
        idempotency_key: `eq.${idempotencyKey}`,
        limit: "1",
      });
      const found = rows(
        await request(
          `${base}/footage_transcription_usage?${query}`,
          { headers: readHeaders },
          "the transcription usage read",
        ),
      );
      if (found.length === 0) return null;
      const row = found[0];
      return {
        id: rowText(row, "id"),
        footageId: rowText(row, "footage_id"),
        status: rowText(row, "status"),
        requestSha256: rowText(row, "request_sha256"),
        estimatedSeconds: rowNumber(row, "estimated_seconds"),
        channels: rowNumber(row, "channels"),
        estimatedCostUsd: rowNumber(row, "estimated_cost_usd"),
      };
    },

    async settle(ownerId, usageId, settlement) {
      const body: Record<string, unknown> = {
        status: settlement.status,
        updated_at: new Date().toISOString(),
      };
      if (settlement.actualSeconds !== undefined) body.actual_seconds = settlement.actualSeconds;
      if (settlement.actualChannels !== undefined) body.actual_channels = settlement.actualChannels;
      if (settlement.actualCostUsd !== undefined) body.actual_cost_usd = settlement.actualCostUsd;
      if (settlement.providerRequestId !== undefined) body.provider_request_id = settlement.providerRequestId;
      await request(
        `${base}/footage_transcription_usage?${new URLSearchParams({
          id: `eq.${usageId}`,
          owner_id: `eq.${ownerId}`,
        })}`,
        { method: "PATCH", headers: writeHeaders, body: JSON.stringify(body) },
        "the transcription settlement",
      );
    },
  };
}
