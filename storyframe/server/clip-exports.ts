import { randomUUID } from "node:crypto";
import type { ClipExportFraming, ClipExportManifest, ClipExportRecord } from "../shared/clip-export-contract";
import type { MediaRecord } from "../shared/media-contract";
import {
  JSON2VIDEO_RATE_VERSION,
  VIDEO_CREDITS_PER_SECOND,
  VIDEO_PROVIDER,
  type VideoExportStatus,
  type VideoFailureCode,
  type VideoProviderStatus,
} from "../shared/video-contract";
import { ApiError } from "./api-error";
import type { ClipExportPlan } from "./clip-export";
import { buildClipMovie } from "./clip-export";
import type { Json2VideoMovieStatus, Json2VideoRequestOptions, Json2VideoSettings } from "./json2video";
import {
  deleteMovie,
  getMovie,
  Json2VideoError,
  submitMovie,
} from "./json2video";
import type { RowClaim } from "./job-lease";
import {
  detectMediaType,
  mediaObjectKey,
  mediaTypeMatches,
  newMediaId,
  type MediaLimits,
  type MediaStore,
} from "./media";
import type { ProjectStore } from "./projects";
import type { R2Client } from "./r2";
import { R2Error } from "./r2";
import type { VideoLimits } from "./video-exports";

/**
 * Phase 12D/12E: durable clip exports.
 *
 * The existing render/job/usage tables are reused, with kind `footage-clip`, so
 * a restart resumes a paid render and the existing account credit window still
 * applies. A clip export is tied to one reviewed proposal, one transcript
 * revision, and one cue-derived source range.
 */

const CLIP_KIND = "footage-clip";
const OUTPUT_HOSTS = new Set(["assets.json2video.com"]);
const OUTPUT_CDN_HOST = /^json2video-cdn\d+\.s3\.amazonaws\.com$/;
const COPY_ATTEMPT_LIMIT = 3;

const FAILURE_CODES: readonly VideoFailureCode[] = [
  "VIDEO_SCRIPT_NOT_APPROVED",
  "VIDEO_NARRATION_STALE",
  "VIDEO_NARRATION_OVERFLOW",
  "VIDEO_MEDIA_NOT_READY",
  "VIDEO_RENDER_TIMEOUT",
  "VIDEO_RENDER_ABANDONED",
  "VIDEO_JOB_NOT_FOUND",
  "VIDEO_PROVIDER_REJECTED",
  "VIDEO_PROVIDER_QUOTA",
  "VIDEO_PROVIDER_UNAVAILABLE",
  "VIDEO_OUTPUT_INVALID",
  "VIDEO_OUTPUT_COPY_FAILED",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

function corrupt(field: string): never {
  throw new ApiError(503, "CLIP_STORE_CORRUPT", `The clip export store returned a malformed row (${field}).`);
}

function text(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  return typeof value === "string" ? value : corrupt(name);
}

function nullableText(row: Record<string, unknown>, name: string): string | null {
  const value = row[name];
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : corrupt(name);
}

function nullableNumber(row: Record<string, unknown>, name: string): number | null {
  const value = row[name];
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : corrupt(name);
}

function numberValue(row: Record<string, unknown>, name: string): number {
  const value = nullableNumber(row, name);
  return value === null ? corrupt(name) : value;
}

function isFailureCode(value: string): value is VideoFailureCode {
  return (FAILURE_CODES as readonly string[]).includes(value);
}

function isStatus(value: unknown): value is VideoExportStatus {
  return value === "pending" || value === "ready" || value === "failed";
}

function isProviderStatus(value: unknown): value is VideoProviderStatus {
  return value === "pending" || value === "running" || value === "done" || value === "error" || value === "timeout";
}

function isFraming(value: unknown): value is ClipExportFraming {
  return value === "source" || value === "vertical" || value === "square" || value === "horizontal";
}

function manifestValue(value: unknown): ClipExportManifest {
  if (!isRecord(value)) corrupt("manifest");
  return value as unknown as ClipExportManifest;
}

export interface ClipExportJobRow {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  externalId: string | null;
  createdAt: string;
  request: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

export interface ClipExportRow {
  id: string;
  ownerId: string;
  projectId: string;
  projectRevision: number;
  status: VideoExportStatus;
  providerStatus: VideoProviderStatus | null;
  mediaId: string | null;
  outputKey: string | null;
  failureCode: VideoFailureCode | null;
  failureMessage: string | null;
  durationSeconds: number | null;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  creditsEstimate: number;
  creditsConsumed: number | null;
  createdAt: string;
  updatedAt: string;
  footageId: string;
  proposalId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  startSeconds: number;
  endSeconds: number;
  framing: ClipExportFraming;
  captionsEnabled: boolean;
  captionsSrt: string | null;
  manifest: ClipExportManifest;
  job: ClipExportJobRow | null;
}

export interface ClipExportCursor {
  id: string;
  ownerId: string;
  projectId: string;
  createdAt: string;
  creditsEstimate: number;
  creditsConsumed: number | null;
  projectRevision: number;
  job: ClipExportJobRow | null;
}

export interface ClipExportWrite {
  id: string;
  projectRevision: number;
  footageId: string;
  proposalId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  startSeconds: number;
  endSeconds: number;
  framing: ClipExportFraming;
  captionsEnabled: boolean;
  captionsSrt: string | null;
  manifest: ClipExportManifest;
  creditsEstimate: number;
  idempotencyKey: string;
}

export interface ClipExportUpdate {
  status?: VideoExportStatus;
  providerStatus?: VideoProviderStatus | null;
  mediaId?: string | null;
  outputKey?: string | null;
  failureCode?: VideoFailureCode | null;
  failureMessage?: string | null;
  durationSeconds?: number | null;
  byteSize?: number | null;
  width?: number | null;
  height?: number | null;
  creditsConsumed?: number | null;
}

export interface ClipExportUsage {
  windowHours: number;
  creditsUsed: number;
  creditsLimit: number | null;
  resetAt: string | null;
}

export interface ClipExportStore {
  findByIdempotencyKey(ownerId: string, key: string): Promise<ClipExportRecord | null>;
  create(ownerId: string, projectId: string, write: ClipExportWrite): Promise<ClipExportRecord>;
  get(ownerId: string, projectId: string, exportId: string): Promise<ClipExportRecord>;
  captions(ownerId: string, projectId: string, exportId: string): Promise<string | null>;
  manifest(ownerId: string, projectId: string, exportId: string): Promise<ClipExportManifest>;
  list(ownerId: string, projectId: string, footageId: string): Promise<ClipExportRecord[]>;
  update(ownerId: string, exportId: string, patch: ClipExportUpdate): Promise<void>;
  live(limit: number): Promise<ClipExportCursor[]>;
  createJob(
    ownerId: string,
    projectId: string,
    write: { request: Record<string, unknown>; externalId: string | null },
  ): Promise<ClipExportJobRow>;
  attachJob(ownerId: string, exportId: string, jobId: string): Promise<void>;
  updateJob(
    ownerId: string,
    jobId: string,
    patch: { status: ClipExportJobRow["status"]; externalId?: string | null; result?: Record<string, unknown> | null },
  ): Promise<void>;
  remove(ownerId: string, projectId: string, exportId: string): Promise<ClipExportJobRow | null>;
  reserve(
    ownerId: string,
    projectId: string,
    exportId: string,
    credits: number,
    limits: { creditLimit: number; windowSeconds: number },
  ): Promise<{ allowed: boolean; creditsUsed: number; oldestAt: string | null }>;
  settleUsage(
    ownerId: string,
    exportId: string,
    write: { status: "succeeded" | "failed"; creditsCounted: number; durationSeconds: number | null },
  ): Promise<void>;
  usageSince(ownerId: string, sinceIso: string): Promise<{ creditsUsed: number; oldestAt: string | null }>;
}

const RENDER_COLUMNS =
  "id,owner_id,project_id,project_revision,status,provider_status,media_id,job_id,output_key,failure_code," +
  "failure_message,duration_seconds,byte_size,width,height,credits_estimate,credits_consumed,created_at,updated_at," +
  "footage_id,proposal_id,transcript_revision,transcript_sha256,start_seconds,end_seconds,framing,captions_enabled," +
  "captions_srt,manifest";
const JOB_COLUMNS = "id,status,external_id,request,result,created_at";

function toJob(row: Record<string, unknown>): ClipExportJobRow {
  const status = row.status;
  if (status !== "queued" && status !== "running" && status !== "succeeded" && status !== "failed") {
    corrupt("job.status");
  }
  return {
    id: text(row, "id"),
    status,
    externalId: nullableText(row, "external_id"),
    createdAt: text(row, "created_at"),
    request: isRecord(row.request) ? row.request : null,
    result: isRecord(row.result) ? row.result : null,
  };
}

function toRow(row: Record<string, unknown>, job: ClipExportJobRow | null): ClipExportRow {
  const status = row.status;
  if (!isStatus(status)) corrupt("status");
  const providerStatus = row.provider_status;
  if (providerStatus !== null && providerStatus !== undefined && !isProviderStatus(providerStatus)) {
    corrupt("provider_status");
  }
  const failureCode = nullableText(row, "failure_code");
  if (failureCode !== null && !isFailureCode(failureCode)) corrupt("failure_code");
  const framing = row.framing;
  if (!isFraming(framing)) corrupt("framing");
  return {
    id: text(row, "id"),
    ownerId: text(row, "owner_id"),
    projectId: text(row, "project_id"),
    projectRevision: numberValue(row, "project_revision"),
    status,
    providerStatus: providerStatus === null || providerStatus === undefined ? null : providerStatus,
    mediaId: nullableText(row, "media_id"),
    outputKey: nullableText(row, "output_key"),
    failureCode,
    failureMessage: nullableText(row, "failure_message"),
    durationSeconds: nullableNumber(row, "duration_seconds"),
    byteSize: nullableNumber(row, "byte_size"),
    width: nullableNumber(row, "width"),
    height: nullableNumber(row, "height"),
    creditsEstimate: numberValue(row, "credits_estimate"),
    creditsConsumed: nullableNumber(row, "credits_consumed"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    footageId: text(row, "footage_id"),
    proposalId: text(row, "proposal_id"),
    transcriptRevision: numberValue(row, "transcript_revision"),
    transcriptSha256: text(row, "transcript_sha256"),
    startSeconds: numberValue(row, "start_seconds"),
    endSeconds: numberValue(row, "end_seconds"),
    framing,
    captionsEnabled: row.captions_enabled === true,
    captionsSrt: nullableText(row, "captions_srt"),
    manifest: manifestValue(row.manifest),
    job,
  };
}

function toRecord(row: ClipExportRow): ClipExportRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    footageId: row.footageId,
    proposalId: row.proposalId,
    transcriptRevision: row.transcriptRevision,
    status: row.status,
    providerStatus: row.providerStatus,
    jobId: row.job?.id ?? null,
    mediaId: row.mediaId,
    outputKey: row.outputKey,
    startSeconds: row.startSeconds,
    endSeconds: row.endSeconds,
    durationSeconds: row.durationSeconds,
    framing: row.framing,
    captionsEnabled: row.captionsEnabled,
    creditsEstimate: row.creditsEstimate,
    creditsConsumed: row.creditsConsumed,
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    byteSize: row.byteSize,
    width: row.width,
    height: row.height,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toCursor(row: ClipExportRow): ClipExportCursor {
  return {
    id: row.id,
    ownerId: row.ownerId,
    projectId: row.projectId,
    createdAt: row.createdAt,
    creditsEstimate: row.creditsEstimate,
    creditsConsumed: row.creditsConsumed,
    projectRevision: row.projectRevision,
    job: row.job,
  };
}

interface SupabaseClipStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

export function createSupabaseClipExportStore(options: SupabaseClipStoreOptions): ClipExportStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1`;
  const authHeaders = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  };
  const readHeaders = { ...authHeaders, Accept: "application/json" };
  const jsonHeaders = { ...authHeaders, "Content-Type": "application/json", Accept: "application/json" };
  const writeHeaders = { ...jsonHeaders, Prefer: "return=representation" };

  async function raw(target: string, init: RequestInit, action: string): Promise<{ status: number; payload: unknown }> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(options.timeoutMs) });
    } catch {
      throw new ApiError(503, "CLIP_STORE_UNAVAILABLE", "The clip export store is unreachable.");
    }
    return { status: response.status, payload: await response.json().catch(() => null) };
  }

  async function request(target: string, init: RequestInit, action: string): Promise<unknown> {
    const { status, payload } = await raw(target, init, action);
    if (status >= 200 && status < 300) return payload;
    const detail = isRecord(payload) ? payload : null;
    const code = detail && typeof detail.code === "string" ? detail.code : null;
    if (status === 404 || code === "PGRST205") {
      throw new ApiError(
        503,
        "CLIP_SCHEMA_OUTDATED",
        "The clip export database is not available. Apply migration 20261128150000_add_footage_clip_exports.sql.",
      );
    }
    if (code === "23505" || status === 409) {
      throw new ApiError(
        429,
        "CLIP_EXPORT_IN_FLIGHT",
        "A clip export is already running for this proposal. Wait for it to finish.",
      );
    }
    if (code === "23503") {
      throw new ApiError(409, "CLIP_EXPORT_STALE", "The source or proposal changed before the export could be stored.");
    }
    throw new ApiError(
      503,
      "CLIP_STORE_UNAVAILABLE",
      `The clip export store rejected ${action} (HTTP ${status}).`,
    );
  }

  function rows(payload: unknown): Record<string, unknown>[] {
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "CLIP_STORE_UNAVAILABLE", "The clip export store returned an unreadable response.");
    }
    return payload.map((row) => (isRecord(row) ? row : {}));
  }

  function url(table: string, query: Record<string, string> = {}): string {
    return `${base}/${table}?${new URLSearchParams(query)}`;
  }

  async function jobsFor(renderRows: Record<string, unknown>[]): Promise<Map<string, ClipExportJobRow>> {
    const ids = renderRows.map((row) => row.job_id).filter((id): id is string => typeof id === "string");
    const jobs = new Map<string, ClipExportJobRow>();
    if (ids.length === 0) return jobs;
    const found = rows(
      await request(
        url("provider_jobs", {
          select: JOB_COLUMNS,
          owner_id: `eq.${text(renderRows[0], "owner_id")}`,
          id: `in.(${ids.join(",")})`,
          limit: "100",
        }),
        { headers: readHeaders },
        "the clip job read",
      ),
    );
    for (const job of found.map(toJob)) jobs.set(job.id, job);
    return jobs;
  }

  function withJobs(renderRows: Record<string, unknown>[], jobs: Map<string, ClipExportJobRow>): ClipExportRow[] {
    return renderRows.map((row) => {
      const jobId = typeof row.job_id === "string" ? row.job_id : null;
      return toRow(row, jobId === null ? null : (jobs.get(jobId) ?? null));
    });
  }

  async function load(query: Record<string, string>, action: string): Promise<ClipExportRow[]> {
    const found = rows(
      await request(
        url("render_snapshots", {
          select: RENDER_COLUMNS,
          kind: `eq.${CLIP_KIND}`,
          ...query,
        }),
        { headers: readHeaders },
        action,
      ),
    );
    if (found.length === 0) return [];
    return withJobs(found, await jobsFor(found));
  }

  function updateBody(patch: ClipExportUpdate): Record<string, unknown> {
    const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const map: Record<keyof ClipExportUpdate, string> = {
      status: "status",
      providerStatus: "provider_status",
      mediaId: "media_id",
      outputKey: "output_key",
      failureCode: "failure_code",
      failureMessage: "failure_message",
      durationSeconds: "duration_seconds",
      byteSize: "byte_size",
      width: "width",
      height: "height",
      creditsConsumed: "credits_consumed",
    };
    for (const [field, column] of Object.entries(map) as [keyof ClipExportUpdate, string][]) {
      if (patch[field] !== undefined) body[column] = patch[field];
    }
    return body;
  }

  return {
    async findByIdempotencyKey(ownerId, key) {
      const found = await load(
        { owner_id: `eq.${ownerId}`, idempotency_key: `eq.${key}`, order: "created_at.asc", limit: "1" },
        "the clip replay read",
      );
      return found.length === 0 ? null : toRecord(found[0]);
    },

    async create(ownerId, projectId, write) {
      const { status, payload } = await raw(
        url("render_snapshots"),
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({
            id: write.id,
            owner_id: ownerId,
            project_id: projectId,
            project_revision: write.projectRevision,
            status: "pending",
            kind: CLIP_KIND,
            credits_estimate: write.creditsEstimate,
            idempotency_key: write.idempotencyKey,
            footage_id: write.footageId,
            proposal_id: write.proposalId,
            transcript_revision: write.transcriptRevision,
            transcript_sha256: write.transcriptSha256,
            start_seconds: write.startSeconds,
            end_seconds: write.endSeconds,
            framing: write.framing,
            captions_enabled: write.captionsEnabled,
            captions_srt: write.captionsSrt,
            manifest: write.manifest,
            updated_at: new Date().toISOString(),
          }),
        },
        "the clip export save",
      );
      if (status < 200 || status >= 300) {
        const detail = isRecord(payload) ? payload : null;
        const code = detail && typeof detail.code === "string" ? detail.code : null;
        if (code === "23505" || status === 409) {
          throw new ApiError(429, "CLIP_EXPORT_IN_FLIGHT", "A clip export is already running for this proposal.");
        }
        throw new ApiError(
          503,
          "CLIP_STORE_UNAVAILABLE",
          `The clip export store rejected the export save (HTTP ${status}).`,
        );
      }
      const created = rows(payload);
      if (created.length === 0) {
        throw new ApiError(503, "CLIP_STORE_UNAVAILABLE", "The clip export store did not confirm the export.");
      }
      return toRecord(toRow(created[0], null));
    },

    async get(ownerId, projectId, exportId) {
      const found = await load(
        { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, project_id: `eq.${projectId}`, limit: "1" },
        "the clip export read",
      );
      if (found.length === 0) {
        throw new ApiError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
      }
      return toRecord(found[0]);
    },

    async captions(ownerId, projectId, exportId) {
      const found = await load(
        { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, project_id: `eq.${projectId}`, limit: "1" },
        "the clip captions read",
      );
      if (found.length === 0) {
        throw new ApiError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
      }
      return found[0].captionsSrt;
    },

    async manifest(ownerId, projectId, exportId) {
      const found = await load(
        { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, project_id: `eq.${projectId}`, limit: "1" },
        "the clip manifest read",
      );
      if (found.length === 0) {
        throw new ApiError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
      }
      return found[0].manifest;
    },

    async list(ownerId, projectId, footageId) {
      const found = await load(
        {
          owner_id: `eq.${ownerId}`,
          project_id: `eq.${projectId}`,
          footage_id: `eq.${footageId}`,
          order: "created_at.desc",
          limit: "50",
        },
        "the clip export list",
      );
      return found.map(toRecord);
    },

    async update(ownerId, exportId, patch) {
      await request(
        url("render_snapshots", { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, kind: `eq.${CLIP_KIND}` }),
        { method: "PATCH", headers: writeHeaders, body: JSON.stringify(updateBody(patch)) },
        "the clip export update",
      );
    },

    async live(limit) {
      const found = await load(
        { status: "eq.pending", order: "created_at.asc", limit: String(limit) },
        "the live clip export list",
      );
      return found.map(toCursor);
    },

    async createJob(ownerId, projectId, write) {
      const created = rows(
        await request(
          url("provider_jobs"),
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify({
              owner_id: ownerId,
              project_id: projectId,
              provider: VIDEO_PROVIDER,
              kind: CLIP_KIND,
              status: "queued",
              external_id: write.externalId,
              request: write.request,
            }),
          },
          "the clip job save",
        ),
      );
      if (created.length === 0) {
        throw new ApiError(503, "CLIP_STORE_UNAVAILABLE", "The clip export store did not confirm the job.");
      }
      return toJob(created[0]);
    },

    async attachJob(ownerId, exportId, jobId) {
      await request(
        url("render_snapshots", { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, kind: `eq.${CLIP_KIND}` }),
        { method: "PATCH", headers: writeHeaders, body: JSON.stringify({ job_id: jobId }) },
        "the clip job link",
      );
    },

    async updateJob(ownerId, jobId, patch) {
      const body: Record<string, unknown> = { status: patch.status, updated_at: new Date().toISOString() };
      if (patch.externalId !== undefined) body.external_id = patch.externalId;
      if (patch.result !== undefined) body.result = patch.result;
      await request(
        url("provider_jobs", { id: `eq.${jobId}`, owner_id: `eq.${ownerId}`, kind: `eq.${CLIP_KIND}` }),
        { method: "PATCH", headers: writeHeaders, body: JSON.stringify(body) },
        "the clip job update",
      );
    },

    async remove(ownerId, projectId, exportId) {
      const found = await load(
        { id: `eq.${exportId}`, owner_id: `eq.${ownerId}`, project_id: `eq.${projectId}`, limit: "1" },
        "the clip removal read",
      );
      if (found.length === 0) {
        throw new ApiError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
      }
      const job = found[0].job ?? null;
      const removed = rows(
        await request(
          url("render_snapshots", {
            id: `eq.${exportId}`,
            owner_id: `eq.${ownerId}`,
            project_id: `eq.${projectId}`,
            kind: `eq.${CLIP_KIND}`,
          }),
          { method: "DELETE", headers: { ...readHeaders, Prefer: "return=representation" } },
          "the clip removal",
        ),
      );
      if (removed.length === 0) {
        throw new ApiError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
      }
      if (job) {
        await request(
          url("provider_jobs", { id: `eq.${job.id}`, owner_id: `eq.${ownerId}`, kind: `eq.${CLIP_KIND}` }),
          { method: "DELETE", headers: readHeaders },
          "the clip job removal",
        ).catch(() => undefined);
      }
      return job;
    },

    async reserve(ownerId, projectId, exportId, credits, limits) {
      const payload = await request(
        `${base}/rpc/reserve_video_usage`,
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({
            p_owner_id: ownerId,
            p_project_id: projectId,
            p_render_id: exportId,
            p_credits_estimate: credits,
            p_rate_version: JSON2VIDEO_RATE_VERSION,
            p_credit_limit: limits.creditLimit,
            p_window_seconds: limits.windowSeconds,
          }),
        },
        "the clip usage reservation",
      );
      const row = rows(payload)[0];
      if (!row || typeof row.allowed !== "boolean") {
        throw new ApiError(503, "CLIP_STORE_UNAVAILABLE", "The video usage ledger did not confirm the reservation.");
      }
      return {
        allowed: row.allowed,
        creditsUsed: nullableNumber(row, "credits_used") ?? 0,
        oldestAt: nullableText(row, "oldest_at"),
      };
    },

    async settleUsage(ownerId, exportId, write) {
      await request(
        url("video_usage", { owner_id: `eq.${ownerId}`, render_id: `eq.${exportId}` }),
        {
          method: "PATCH",
          headers: writeHeaders,
          body: JSON.stringify({
            status: write.status,
            credits_counted: write.creditsCounted,
            duration_seconds: write.durationSeconds,
            updated_at: new Date().toISOString(),
          }),
        },
        "the clip usage settlement",
      );
    },

    async usageSince(ownerId, sinceIso) {
      const found = rows(
        await request(
          url("video_usage", {
            select: "credits_counted,created_at",
            owner_id: `eq.${ownerId}`,
            created_at: `gte.${sinceIso}`,
            order: "created_at.asc",
            limit: "2000",
          }),
          { headers: readHeaders },
          "the clip usage total",
        ),
      );
      let creditsUsed = 0;
      let oldestAt: string | null = null;
      for (const row of found) {
        creditsUsed += nullableNumber(row, "credits_counted") ?? 0;
        if (oldestAt === null) oldestAt = nullableText(row, "created_at");
      }
      return { creditsUsed: round3(creditsUsed), oldestAt };
    },
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface ClipExportDeps {
  store: ClipExportStore;
  media: MediaStore;
  projects: ProjectStore;
  objects: R2Client;
  settings: Json2VideoSettings;
  limits: VideoLimits;
  mediaLimits: MediaLimits;
  claimRow: RowClaim;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: { error(message: string): void };
}

export interface ClipExportSubmitResult {
  record: ClipExportRecord;
  usage: ClipExportUsage;
  replayed: boolean;
}

export interface ClipExportDetail {
  record: ClipExportRecord;
  media: MediaRecord | null;
  manifest: ClipExportManifest;
  captionsSrt: string | null;
}

export interface ClipExportPlayback {
  url: string;
  expiresAt: string;
  contentType: string;
  byteSize: number;
}

export interface ClipExportService {
  submit(ownerId: string, projectId: string, plan: ClipExportPlan, idempotencyKey: string): Promise<ClipExportSubmitResult>;
  list(ownerId: string, projectId: string, footageId: string): Promise<ClipExportRecord[]>;
  get(ownerId: string, projectId: string, exportId: string): Promise<ClipExportDetail>;
  playback(ownerId: string, projectId: string, exportId: string): Promise<ClipExportPlayback>;
  remove(ownerId: string, projectId: string, exportId: string): Promise<void>;
  usage(ownerId: string): Promise<ClipExportUsage>;
  sweep(): Promise<void>;
}

interface FinishedRender {
  url: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  consumedCredits: number | null;
}

function finishedRender(status: Json2VideoMovieStatus): FinishedRender {
  return {
    url: status.url ?? "",
    durationSeconds: status.durationSeconds,
    width: status.width,
    height: status.height,
    consumedCredits: status.consumedCredits,
  };
}

function deferredCopyOf(job: ClipExportJobRow | null): FinishedRender | null {
  const copy = job?.result?.providerCopy;
  if (!isRecord(copy) || typeof copy.url !== "string" || copy.url.length === 0) return null;
  return {
    url: copy.url,
    durationSeconds: nullableNumber(copy, "durationSeconds"),
    width: nullableNumber(copy, "width"),
    height: nullableNumber(copy, "height"),
    consumedCredits: nullableNumber(copy, "consumedCredits"),
  };
}

export function createClipExportService(deps: ClipExportDeps): ClipExportService {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const log = deps.logger ?? console;
  const limits = deps.limits;
  const submitting = new Set<string>();
  let sweeping: Promise<void> | null = null;

  function providerOptions(signal?: AbortSignal): Json2VideoRequestOptions {
    return {
      settings: deps.settings,
      fetchImpl,
      timeoutMs: limits.timeoutMs,
      ...(signal ? { signal } : {}),
    };
  }

  async function usageSummary(ownerId: string): Promise<ClipExportUsage> {
    const since = new Date(now() - limits.spendWindowMs).toISOString();
    const totals = await deps.store.usageSince(ownerId, since);
    return {
      windowHours: limits.spendWindowMs / (60 * 60 * 1000),
      creditsUsed: totals.creditsUsed,
      creditsLimit: limits.dailyCreditsLimit > 0 ? limits.dailyCreditsLimit : null,
      resetAt:
        totals.oldestAt === null
          ? null
          : new Date(Date.parse(totals.oldestAt) + limits.spendWindowMs).toISOString(),
    };
  }

  function outputUrl(url: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new ApiError(422, "VIDEO_OUTPUT_INVALID", "The provider returned an unreadable output URL.");
    }
    if (parsed.protocol !== "https:" || (!OUTPUT_HOSTS.has(parsed.hostname) && !OUTPUT_CDN_HOST.test(parsed.hostname))) {
      throw new ApiError(
        422,
        "VIDEO_OUTPUT_INVALID",
        "The provider returned an output URL outside its own delivery hosts; nothing was downloaded.",
      );
    }
    return parsed;
  }

  async function downloadOutput(url: string, signal: AbortSignal): Promise<Buffer> {
    const target = outputUrl(url);
    let response: Response;
    try {
      response = await fetchImpl(target, {
        redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(limits.downloadTimeoutMs), signal]),
      });
    } catch {
      throw new ApiError(502, "VIDEO_OUTPUT_COPY_FAILED", "The provider output could not be downloaded.");
    }
    if (!response.ok || response.body === null) {
      throw new ApiError(502, "VIDEO_OUTPUT_COPY_FAILED", `The provider output download failed (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limits.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(422, "VIDEO_OUTPUT_INVALID", `The provider output is larger than ${limits.maxBytes} bytes.`);
      }
      chunks.push(Buffer.from(value));
    }
    if (total === 0) {
      throw new ApiError(422, "VIDEO_OUTPUT_INVALID", "The provider output was empty.");
    }
    return Buffer.concat(chunks);
  }

  async function bucketCall<T>(action: () => Promise<T>): Promise<T> {
    return action().catch((error: unknown) => {
      if (error instanceof R2Error) {
        throw new ApiError(503, "MEDIA_STORAGE_UNAVAILABLE", "The private media bucket is temporarily unavailable.");
      }
      throw error;
    });
  }

  async function storeOutput(
    ownerId: string,
    projectId: string,
    bytes: Buffer,
    contentType: string,
    signal: AbortSignal,
  ): Promise<{ mediaId: string; objectKey: string; byteSize: number }> {
    const used = await deps.media.usedBytes(ownerId);
    if (used + bytes.length > deps.mediaLimits.ownerStorageBytes) {
      throw new ApiError(
        413,
        "VIDEO_OUTPUT_COPY_FAILED",
        `This account's media storage limit is ${deps.mediaLimits.ownerStorageBytes} bytes; the clip was not stored.`,
      );
    }
    const mediaId = newMediaId();
    const objectKey = mediaObjectKey(ownerId, mediaId);
    const upload = deps.objects.presignPut(objectKey, deps.mediaLimits.uploadUrlSeconds);
    const uploadExpiresAt = new Date(
      now() + Math.min(deps.mediaLimits.uploadTtlMs, deps.mediaLimits.uploadUrlSeconds * 1000),
    ).toISOString();
    await deps.media.createPending(ownerId, projectId, {
      id: mediaId,
      kind: "video",
      contentType,
      byteSize: bytes.length,
      sceneKey: null,
      objectKey,
      uploadExpiresAt,
    });
    try {
      const put = await fetchImpl(upload.url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: new Uint8Array(bytes),
        signal: AbortSignal.any([AbortSignal.timeout(limits.downloadTimeoutMs), signal]),
      });
      if (!put.ok) {
        throw new ApiError(502, "VIDEO_OUTPUT_COPY_FAILED", "Private storage rejected the finished clip.");
      }
      const head = await bucketCall(() => deps.objects.head(objectKey));
      if (head === null) {
        throw new ApiError(502, "VIDEO_OUTPUT_COPY_FAILED", "The finished clip was not found in the bucket.");
      }
      const ready = await deps.media.markReady(ownerId, projectId, mediaId, {
        contentType,
        byteSize: head.byteSize,
      });
      if (!ready) {
        throw new ApiError(409, "VIDEO_OUTPUT_COPY_FAILED", "The stored clip changed while it was saved.");
      }
      return { mediaId, objectKey, byteSize: head.byteSize };
    } catch (error) {
      await deps.media.markDeleted(ownerId, projectId, mediaId).catch(() => false);
      await deps.objects.delete(objectKey).catch(() => false);
      throw error;
    }
  }

  async function settle(
    ownerId: string,
    exportId: string,
    status: "succeeded" | "failed",
    creditsCounted: number,
    durationSeconds: number | null,
  ): Promise<void> {
    await deps.store
      .settleUsage(ownerId, exportId, { status, creditsCounted: round3(Math.max(0, creditsCounted)), durationSeconds })
      .catch(() => log.error("[clip] CLIP_USAGE_SETTLE_FAILED"));
  }

  async function failExport(
    cursor: ClipExportCursor,
    code: VideoFailureCode,
    message: string,
    settlement: "zero" | "estimate",
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const credits = settlement === "zero" ? 0 : (cursor.creditsConsumed ?? cursor.creditsEstimate);
    await deps.store.update(cursor.ownerId, cursor.id, {
      status: "failed",
      failureCode: code,
      failureMessage: message.slice(0, 500),
      creditsConsumed: credits,
    });
    if (cursor.job) {
      await deps.store
        .updateJob(cursor.ownerId, cursor.job.id, {
          status: "failed",
          result: { ...(cursor.job.result ?? {}), failureCode: code, ...details },
        })
        .catch(() => log.error("[clip] CLIP_JOB_SETTLE_FAILED"));
    }
    await settle(cursor.ownerId, cursor.id, "failed", credits, null);
  }

  async function deleteProviderCopy(externalId: string | null): Promise<void> {
    if (externalId === null) return;
    try {
      await deleteMovie(providerOptions(), externalId);
    } catch {
      log.error("[clip] CLIP_PROVIDER_DELETE_FAILED");
    }
  }

  async function copyFinished(cursor: ClipExportCursor, finished: FinishedRender, signal: AbortSignal): Promise<void> {
    const bytes = await downloadOutput(finished.url, signal);
    const detected = detectMediaType(bytes);
    if (!detected || !mediaTypeMatches("video", detected)) {
      throw new ApiError(422, "VIDEO_OUTPUT_INVALID", "The provider output is not a supported video file; nothing was stored.");
    }
    const stored = await storeOutput(cursor.ownerId, cursor.projectId, bytes, detected.contentType, signal);
    const credits =
      finished.consumedCredits !== null
        ? finished.consumedCredits
        : Math.ceil(finished.durationSeconds ?? cursor.creditsEstimate);
    await deps.store.update(cursor.ownerId, cursor.id, {
      status: "ready",
      providerStatus: "done",
      mediaId: stored.mediaId,
      outputKey: stored.objectKey,
      failureCode: null,
      failureMessage: null,
      durationSeconds: finished.durationSeconds,
      byteSize: stored.byteSize,
      width: finished.width,
      height: finished.height,
      creditsConsumed: credits,
    });
    if (cursor.job) {
      await deps.store.updateJob(cursor.ownerId, cursor.job.id, {
        status: "succeeded",
        result: {
          ...(cursor.job.result ?? {}),
          providerStatus: "done",
          durationSeconds: finished.durationSeconds,
          byteSize: bytes.length,
          width: finished.width,
          height: finished.height,
          consumedCredits: finished.consumedCredits,
          providerUrl: finished.url,
        },
      });
    }
    await settle(cursor.ownerId, cursor.id, "succeeded", credits, finished.durationSeconds);
    await deps.media
      .addReference(cursor.ownerId, cursor.projectId, stored.mediaId, {
        refKind: "other",
        refId: `clip:${cursor.id}`,
      })
      .catch(() => log.error("[clip] CLIP_MEDIA_REFERENCE_FAILED"));
    await deleteProviderCopy(cursor.job?.externalId ?? null);
  }

  async function attemptCopy(cursor: ClipExportCursor, finished: FinishedRender, signal: AbortSignal): Promise<void> {
    try {
      await copyFinished(cursor, finished, signal);
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof ApiError && isFailureCode(error.code) ? error.code : "VIDEO_OUTPUT_COPY_FAILED";
      const message = error instanceof ApiError ? error.message : "The finished clip could not be copied into storage.";
      const attempts = (nullableNumber(cursor.job?.result ?? {}, "copyAttempts") ?? 0) + 1;
      const permanent = error instanceof ApiError && (error.code === "VIDEO_OUTPUT_INVALID" || error.status === 413);
      if (cursor.job === null || permanent || attempts >= COPY_ATTEMPT_LIMIT) {
        await failExport(cursor, code, message, "estimate", {
          providerStatus: "done",
          providerCopy: finished,
        });
        return;
      }
      await deps.store
        .updateJob(cursor.ownerId, cursor.job.id, {
          status: "running",
          result: { ...(cursor.job.result ?? {}), providerCopy: finished, copyAttempts: attempts },
        })
        .catch(() => log.error("[clip] CLIP_JOB_UPDATE_FAILED"));
      log.error("[clip] CLIP_OUTPUT_COPY_DEFERRED");
    }
  }

  async function advance(cursor: ClipExportCursor, signal: AbortSignal): Promise<void> {
    const job = cursor.job;
    const startedAt = Date.parse(job?.createdAt ?? cursor.createdAt);
    const age = Number.isFinite(startedAt) ? now() - startedAt : 0;

    if (age > limits.abandonAfterMs) {
      await deleteProviderCopy(job?.externalId ?? null);
      await failExport(
        cursor,
        "VIDEO_RENDER_ABANDONED",
        "This clip did not report back in time and was settled as abandoned.",
        "estimate",
      );
      return;
    }
    if (job === null || job.externalId === null) return;

    const deferred = deferredCopyOf(job);
    if (deferred !== null) {
      await attemptCopy(cursor, deferred, signal);
      return;
    }
    if (age > limits.renderTimeoutMs) {
      await deleteProviderCopy(job.externalId);
      await failExport(cursor, "VIDEO_RENDER_TIMEOUT", "The clip passed the provider's time limit before it finished.", "estimate");
      return;
    }

    let status: Json2VideoMovieStatus;
    try {
      status = await getMovie(providerOptions(signal), job.externalId, now());
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof Json2VideoError)) throw error;
      if (error.code === "VIDEO_PROVIDER_DISABLED") return;
      if (error.code === "VIDEO_JOB_NOT_FOUND") {
        await failExport(cursor, "VIDEO_JOB_NOT_FOUND", "JSON2Video does not know this clip job any more.", "estimate");
        return;
      }
      if (error.retryable) {
        log.error("[clip] CLIP_POLL_DEFERRED");
        return;
      }
      await failExport(
        cursor,
        error.code === "VIDEO_PROVIDER_QUOTA" ? "VIDEO_PROVIDER_QUOTA" : "VIDEO_PROVIDER_UNAVAILABLE",
        error.message,
        "estimate",
      );
      return;
    }

    if (status.status === "pending" || status.status === "running") {
      await deps.store.update(cursor.ownerId, cursor.id, { providerStatus: status.status });
      if (cursor.job) {
        await deps.store
          .updateJob(cursor.ownerId, cursor.job.id, {
            status: "running",
            result: { ...(cursor.job.result ?? {}), providerStatus: status.status, createdAt: status.createdAt },
          })
          .catch(() => log.error("[clip] CLIP_JOB_UPDATE_FAILED"));
      }
      return;
    }
    if (status.status === "error") {
      await failExport(
        cursor,
        "VIDEO_PROVIDER_REJECTED",
        status.message.length > 0 ? `JSON2Video could not render this clip: ${status.message}` : "JSON2Video could not render this clip.",
        "zero",
      );
      return;
    }
    if (status.status === "timeout") {
      await deleteProviderCopy(job.externalId);
      await failExport(cursor, "VIDEO_RENDER_TIMEOUT", "The clip passed the provider's time limit before it finished.", "estimate");
      return;
    }
    if (status.url === null) {
      await failExport(cursor, "VIDEO_OUTPUT_INVALID", "JSON2Video reported the clip as done without an output file.", "estimate");
      return;
    }
    await attemptCopy(cursor, finishedRender(status), signal);
  }

  function sweep(): Promise<void> {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      try {
        const live = await deps.store.live(25);
        for (const cursor of live) {
          await deps.claimRow(cursor.id, async (signal) => {
            try {
              await advance(cursor, signal);
            } catch {
              log.error("[clip] CLIP_EXPORT_ADVANCE_FAILED");
            }
          });
        }
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  }

  async function submit(
    ownerId: string,
    projectId: string,
    plan: ClipExportPlan,
    idempotencyKey: string,
  ): Promise<ClipExportSubmitResult> {
    const replay = await deps.store.findByIdempotencyKey(ownerId, idempotencyKey);
    if (replay) {
      if (replay.projectId !== projectId || replay.proposalId !== plan.proposal.id) {
        throw new ApiError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key belongs to a different clip export.");
      }
      return { record: replay, usage: await usageSummary(ownerId), replayed: true };
    }
    if (!deps.settings.apiKey) {
      throw new ApiError(
        503,
        "VIDEO_PROVIDER_DISABLED",
        "Clip export is disabled because JSON2VIDEO_API_KEY is not configured.",
      );
    }
    if (submitting.has(ownerId)) {
      throw new ApiError(429, "CLIP_EXPORT_IN_FLIGHT", "A clip export is already being submitted for this account.");
    }
    submitting.add(ownerId);
    try {
      const project = await deps.projects.get(ownerId, projectId);
      if (project.version !== plan.projectRevision) {
        throw new ApiError(
          409,
          "PROJECT_REVISION_NOT_FOUND",
          "projectRevision must name the project's saved revision. Save the project, then export the clip.",
        );
      }
      const source = await deps.media.get(ownerId, projectId, plan.source.id);
      if (!source || source.media.status !== "ready" || source.media.kind !== "video") {
        throw new ApiError(409, "VIDEO_MEDIA_NOT_READY", "The footage source is not a ready video.");
      }
      const sourceUrl = deps.objects.presignGet(source.objectKey, limits.inputUrlSeconds);
      const exportId = randomUUID();
      const creditsEstimate = Math.ceil(plan.durationSeconds * VIDEO_CREDITS_PER_SECOND);
      const movie = buildClipMovie({
        plan,
        sourceUrl: sourceUrl.url,
        renderId: exportId,
        projectRevision: plan.projectRevision,
      });
      await deps.store.create(ownerId, projectId, {
        id: exportId,
        projectRevision: plan.projectRevision,
        footageId: plan.source.id,
        proposalId: plan.proposal.id,
        transcriptRevision: plan.transcript.currentRevision,
        transcriptSha256: plan.transcript.currentSha256,
        startSeconds: plan.startSeconds,
        endSeconds: plan.endSeconds,
        framing: plan.framing,
        captionsEnabled: plan.captionsSrt !== null,
        captionsSrt: plan.captionsSrt,
        manifest: { ...plan.manifest, provider: { ...plan.manifest.provider, estimatedCredits: creditsEstimate } },
        creditsEstimate,
        idempotencyKey,
      });
      let reservation: Awaited<ReturnType<typeof deps.store.reserve>>;
      try {
        reservation = await deps.store.reserve(ownerId, projectId, exportId, creditsEstimate, {
          creditLimit: limits.dailyCreditsLimit,
          windowSeconds: Math.floor(limits.spendWindowMs / 1000),
        });
      } catch (error) {
        await deps.store.remove(ownerId, projectId, exportId).catch(() => undefined);
        throw error;
      }
      if (!reservation.allowed) {
        await deps.store.remove(ownerId, projectId, exportId).catch(() => undefined);
        throw new ApiError(
          429,
          "VIDEO_BUDGET_EXCEEDED",
          `This account has used ${round3(reservation.creditsUsed)} of ${limits.dailyCreditsLimit} video credits in the last ` +
            `${limits.spendWindowMs / (60 * 60 * 1000)} hours; this clip needs ${creditsEstimate} more.`,
        );
      }

      let attempted = false;
      let settled = false;
      try {
        const job = await deps.store.createJob(ownerId, projectId, {
          externalId: null,
          request: {
            kind: CLIP_KIND,
            projectRevision: plan.projectRevision,
            footageId: plan.source.id,
            proposalId: plan.proposal.id,
            transcriptRevision: plan.transcript.currentRevision,
            transcriptSha256: plan.transcript.currentSha256,
            startSeconds: plan.startSeconds,
            endSeconds: plan.endSeconds,
            framing: plan.framing,
            resolution: plan.resolution,
            captionsEnabled: plan.captionsSrt !== null,
            captionsSha256: plan.manifest.captions.sha256,
            movieBytes: movie.byteSize,
          },
        });
        await deps.store.attachJob(ownerId, exportId, job.id);

        let submitted: { project: string } | null = null;
        let lastError: Json2VideoError | null = null;
        for (let attempt = 1; attempt <= 3 && submitted === null; attempt += 1) {
          attempted = true;
          try {
            submitted = await submitMovie(providerOptions(), movie.movie);
          } catch (error) {
            if (!(error instanceof Json2VideoError)) throw error;
            lastError = error;
            if (!error.retryable) break;
            if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
          }
        }
        if (submitted === null) {
          const error =
            lastError ??
            new Json2VideoError(502, "VIDEO_PROVIDER_UNAVAILABLE", "JSON2Video did not accept the clip.", true);
          const definite = !error.retryable;
          const failureCode: VideoFailureCode =
            error.code === "VIDEO_PROVIDER_QUOTA"
              ? "VIDEO_PROVIDER_QUOTA"
              : definite
                ? "VIDEO_PROVIDER_REJECTED"
                : "VIDEO_PROVIDER_UNAVAILABLE";
          const billed = definite ? 0 : creditsEstimate;
          await deps.store.update(ownerId, exportId, {
            status: "failed",
            failureCode,
            failureMessage: error.message.slice(0, 500),
            creditsConsumed: billed,
          });
          await deps.store
            .updateJob(ownerId, job.id, {
              status: "failed",
              result: { submission: definite ? "rejected" : "ambiguous", failureCode },
            })
            .catch(() => undefined);
          await settle(ownerId, exportId, "failed", billed, null);
          settled = true;
          throw error;
        }

        await deps.store.update(ownerId, exportId, { providerStatus: "running" });
        await deps.store.updateJob(ownerId, job.id, {
          status: "running",
          externalId: submitted.project,
          result: { providerStatus: "running", acceptedAt: new Date(now()).toISOString() },
        });
      } catch (error) {
        if (!settled) {
          // A local failure before the provider never spent a credit. A
          // provider failure that was not already settled above may have, so
          // keep its estimate counted rather than silently treating it as free.
          const billed = attempted ? creditsEstimate : 0;
          await deps.store
            .update(ownerId, exportId, {
              status: "failed",
              failureCode: "VIDEO_PROVIDER_UNAVAILABLE",
              failureMessage: (error instanceof Error ? error.message : "The clip could not be submitted.").slice(0, 500),
              creditsConsumed: billed,
            })
            .catch(() => undefined);
          await settle(ownerId, exportId, "failed", billed, null);
        }
        throw error;
      }
      const record = await deps.store.get(ownerId, projectId, exportId);
      return { record, usage: await usageSummary(ownerId), replayed: false };
    } finally {
      submitting.delete(ownerId);
    }
  }

  async function get(ownerId: string, projectId: string, exportId: string): Promise<ClipExportDetail> {
    const record = await deps.store.get(ownerId, projectId, exportId);
    const media =
      record.mediaId === null
        ? null
        : await deps.media.get(ownerId, projectId, record.mediaId).then((stored) => stored?.media ?? null).catch(() => null);
    return {
      record,
      media,
      manifest: await deps.store.manifest(ownerId, projectId, exportId),
      captionsSrt: await deps.store.captions(ownerId, projectId, exportId),
    };
  }

  async function playback(ownerId: string, projectId: string, exportId: string): Promise<ClipExportPlayback> {
    const record = await deps.store.get(ownerId, projectId, exportId);
    if (record.status !== "ready" || record.mediaId === null) {
      throw new ApiError(409, "VIDEO_RENDER_NOT_READY", "This clip export is not ready for playback yet.");
    }
    const stored = await deps.media.get(ownerId, projectId, record.mediaId);
    if (!stored || stored.media.status !== "ready") {
      throw new ApiError(409, "VIDEO_RENDER_NOT_READY", "The stored clip is no longer available.");
    }
    const head = await bucketCall(() => deps.objects.head(stored.objectKey));
    if (head === null) {
      throw new ApiError(409, "VIDEO_RENDER_NOT_READY", "The stored clip is missing from the bucket.");
    }
    const presigned = deps.objects.presignGet(stored.objectKey, deps.mediaLimits.downloadUrlSeconds);
    return {
      url: presigned.url,
      expiresAt: presigned.expiresAt,
      contentType: stored.media.contentType,
      byteSize: head.byteSize,
    };
  }

  async function remove(ownerId: string, projectId: string, exportId: string): Promise<void> {
    const record = await deps.store.get(ownerId, projectId, exportId);
    const job = await deps.store.remove(ownerId, projectId, exportId);
    if (record.mediaId !== null) {
      const references = await deps.media.listReferences(ownerId, projectId, record.mediaId).catch(() => []);
      for (const reference of references) {
        if (reference.refKind !== "other" || reference.refId !== `clip:${exportId}`) continue;
        await deps.media.removeReference(ownerId, projectId, record.mediaId, reference.id).catch(() => false);
      }
      const stored = await deps.media.get(ownerId, projectId, record.mediaId).catch(() => null);
      if (stored) {
        await deps.media.markDeleted(ownerId, projectId, record.mediaId).catch(() => false);
        await deps.objects.delete(stored.objectKey).catch(() => log.error("[clip] R2_DELETE_FAILED"));
      }
    }
    await deleteProviderCopy(job?.externalId ?? null);
  }

  return {
    submit,
    list: (ownerId, projectId, footageId) => deps.store.list(ownerId, projectId, footageId),
    get,
    playback,
    remove,
    usage: usageSummary,
    sweep,
  };
}
