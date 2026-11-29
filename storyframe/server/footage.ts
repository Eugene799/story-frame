import { createHash } from "node:crypto";
import {
  FOOTAGE_CONTENT_TYPES,
  FOOTAGE_RANGE_CHECK_BYTES,
  FOOTAGE_REFERENCE_PREFIX,
  type FootageContentType,
  type FootageLimitsView,
  type FootageSource,
} from "../shared/footage-contract";
import { ApiError } from "./api-error";
import { probeMp4, type Mp4Probe } from "./mp4-probe";
import type { R2Client } from "./r2";

/**
 * Phase 12A: ingest an original recording once, then never change it.
 *
 * The upload lands on the normal pending media key. After the object is
 * measured, it is copied server-side to `footage/<owner>/<id>/source`, which no
 * presigned PUT addresses, and the media row is pointed at that copy. A short
 * lived capability can therefore no longer replace the bytes a source row
 * describes.
 *
 * `footage_sources` is written only after a full read, a fingerprint, and a
 * comparative range read succeed. Migration 29 refuses updates to the row, and
 * this module only ever inserts or rolls one back.
 */

const FOOTAGE_COLUMNS =
  "id,project_id,filename,content_type,byte_size,sha256,duration_seconds," +
  "width,height,frame_rate,video_codec,audio_channels,range_verified_at," +
  "range_check_offset,range_check_bytes,created_at";

/** H.264 sample entries. HEVC, AV1, and ProRes are deliberately not accepted. */
const SUPPORTED_VIDEO_CODECS = new Set(["avc1", "avc3"]);

export interface FootageStore {
  insert(write: FootageSourceWrite): Promise<FootageSource>;
  get(ownerId: string, projectId: string, footageId: string): Promise<FootageSource | null>;
  findBySha(ownerId: string, projectId: string, sha256: string): Promise<FootageSource | null>;
  list(ownerId: string, projectId: string, limit: number): Promise<FootageSource[]>;
  /** Rollback for a row created by this request; never used to edit a source. */
  remove(ownerId: string, projectId: string, footageId: string): Promise<void>;
}

/** The measured fields plus the owner; ids and timestamps stay server-side. */
export type FootageSourceWrite = Omit<FootageSource, "createdAt"> & { ownerId: string };

export interface FootageLimits {
  maxSeconds: number;
  maxBytes: number;
  streamTimeoutMs: number;
}

export interface FootageInitiate {
  contentType: FootageContentType;
  byteSize: number;
}

export interface FootageMeasurement {
  sha256: string;
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number;
  videoCodec: string;
  audioChannels: number;
  rangeCheckOffset: number;
  rangeCheckBytes: number;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBody(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(input)) {
    throw new ApiError(400, "INVALID_FOOTAGE", "Request body must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new ApiError(400, "UNEXPECTED_FIELD", `Request body may only contain ${allowed.join(", ")}.`);
    }
  }
  return input;
}

function normalizeContentType(value: unknown): FootageContentType {
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_FOOTAGE", "contentType must be a string.");
  }
  const contentType = value.trim().toLowerCase().split(";")[0].trim();
  if (!FOOTAGE_CONTENT_TYPES.includes(contentType as FootageContentType)) {
    throw new ApiError(
      400,
      "INVALID_FOOTAGE",
      `contentType must be one of ${FOOTAGE_CONTENT_TYPES.join(", ")}.`,
    );
  }
  return contentType as FootageContentType;
}

export function isFootageContentType(value: string): value is FootageContentType {
  return FOOTAGE_CONTENT_TYPES.includes(value as FootageContentType);
}

export function footageLimitsView(limits: FootageLimits): FootageLimitsView {
  return {
    maxSeconds: limits.maxSeconds,
    maxBytes: limits.maxBytes,
    contentTypes: FOOTAGE_CONTENT_TYPES,
  };
}

/** A filename is a label only: keep one path segment and drop control bytes. */
export function normalizeFootageFilename(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_FOOTAGE", "filename must be a string.");
  }
  const segment = value.trim().split(/[\\/]/).pop() ?? "";
  const filename = segment.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (filename.length === 0 || filename.length > 255) {
    throw new ApiError(400, "INVALID_FOOTAGE", "filename must be 1-255 characters.");
  }
  return filename;
}

export function parseFootageInitiate(input: unknown, limits: FootageLimits): FootageInitiate {
  const record = readBody(input, ["contentType", "byteSize"]);
  const contentType = normalizeContentType(record.contentType);
  const byteSize = record.byteSize;
  if (typeof byteSize !== "number" || !Number.isInteger(byteSize) || byteSize <= 0) {
    throw new ApiError(400, "INVALID_FOOTAGE", "byteSize must be a positive integer.");
  }
  if (byteSize > limits.maxBytes) {
    throw new ApiError(413, "FOOTAGE_TOO_LARGE", `Footage uploads are limited to ${limits.maxBytes} bytes.`);
  }
  return { contentType, byteSize };
}

export function parseFootageComplete(input: unknown): { filename: string } {
  const record = readBody(input, ["filename"]);
  return { filename: normalizeFootageFilename(record.filename) };
}

/** The final, non-overwritable object key. No presigned PUT is issued for it. */
export function footageObjectKey(ownerId: string, footageId: string): string {
  return `footage/${ownerId}/${footageId}/source`;
}

// ---- Measurement ------------------------------------------------------------

function codecLabel(codec: string): string {
  if (codec === "hvc1" || codec === "hev1" || codec === "dvh1" || codec === "dvhe") {
    return "HEVC/H.265 video";
  }
  if (codec === "av01") return "AV1 video";
  if (codec === "vp09") return "VP9 video";
  return `${codec} video`;
}

/** Every reason a probe result fails the clip-export compatibility policy. */
export function footageCompatibilityIssues(probe: Mp4Probe): string[] {
  const reasons: string[] = [];
  if (probe.videoCodec === null) {
    reasons.push("no readable video codec");
  } else if (!SUPPORTED_VIDEO_CODECS.has(probe.videoCodec)) {
    reasons.push(`${codecLabel(probe.videoCodec)} (H.264 is required)`);
  }
  if (!probe.hasAudio) reasons.push("no audio track");
  else if (!Number.isInteger(probe.audioChannels) || probe.audioChannels < 1) {
    reasons.push("audio with an unreadable channel count");
  }
  if (probe.rotationDegrees !== 0) {
    reasons.push(
      probe.rotationDegrees > 0
        ? `${probe.rotationDegrees}° rotation`
        : "an unsupported display matrix",
    );
  }
  if (probe.variableFrameRate) reasons.push("variable frame rate");
  if (probe.hdr) reasons.push("HDR color");
  return reasons;
}

/**
 * Rejects recordings whose timing or framing would change silently when clip
 * export encodes a fixed 25 fps H.264/SDR movie. HEVC, variable frame rate,
 * display rotation, HDR, and silent video all need a normalization step that
 * does not exist yet; accepting them would produce wrong output later.
 *
 * Returns the video codec so callers get a non-null, allowlisted value.
 */
function assertFootageCompatible(probe: Mp4Probe): string {
  const reasons = footageCompatibilityIssues(probe);
  const codec = probe.videoCodec;

  if (reasons.length === 0) return codec as string;

  throw new ApiError(
    422,
    "FOOTAGE_INCOMPATIBLE",
    `This recording needs normalization before clip export: ${reasons.join("; ")}. ` +
      "Re-export it as H.264, constant frame rate, SDR, with audio, or add an approved normalization step.",
  );
}

/**
 * Probes the container by range, hashes the whole object as a stream, and then
 * re-reads a slice at a nonzero offset to prove range access returns the same
 * bytes. Nothing is trusted from the upload request.
 */
export async function measureFootage(
  objects: R2Client,
  objectKey: string,
  expectedBytes: number,
  limits: FootageLimits,
): Promise<FootageMeasurement> {
  const probe = await probeMp4({
    byteSize: expectedBytes,
    read: async (offset, length) => {
      if (length <= 0 || offset + length > expectedBytes) return null;
      const ranged = await objects.readRangeAt(objectKey, offset, length, limits.streamTimeoutMs);
      return ranged?.bytes ?? null;
    },
  });

  const videoCodec = assertFootageCompatible(probe);
  if (probe.durationSeconds > limits.maxSeconds) {
    throw new ApiError(
      422,
      "FOOTAGE_TOO_LONG",
      `This source is ${probe.durationSeconds}s; footage is limited to ${limits.maxSeconds}s.`,
    );
  }

  const streamed = await objects.stream(objectKey, limits.streamTimeoutMs);
  if (streamed === null) {
    throw new ApiError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
  }
  if (streamed.byteSize !== null && streamed.byteSize !== expectedBytes) {
    throw new ApiError(409, "MEDIA_SIZE_MISMATCH", "The stored object changed size before it was measured.");
  }

  const captureBytes = Math.min(FOOTAGE_RANGE_CHECK_BYTES, expectedBytes);
  const captureOffset = expectedBytes - captureBytes;
  const captured = Buffer.alloc(captureBytes);
  let capturedFilled = 0;
  let total = 0;
  const hash = createHash("sha256");

  for await (const chunk of streamed.body) {
    const bytes = Buffer.from(chunk);
    const chunkStart = total;
    total += bytes.length;
    if (total > limits.maxBytes || total > expectedBytes) {
      throw new ApiError(413, "FOOTAGE_TOO_LARGE", "The stored object is larger than the declared source size.");
    }
    hash.update(bytes);

    const from = Math.max(0, captureOffset - chunkStart);
    const to = Math.min(bytes.length, captureOffset + captureBytes - chunkStart);
    if (to > from) {
      bytes.copy(captured, capturedFilled, from, to);
      capturedFilled += to - from;
    }
  }

  if (total !== expectedBytes || capturedFilled !== captureBytes) {
    throw new ApiError(409, "FOOTAGE_OBJECT_CHANGED", "The stored object changed while it was being measured.");
  }

  const ranged = await objects.readRangeAt(
    objectKey,
    captureOffset,
    captureBytes,
    limits.streamTimeoutMs,
  );
  if (ranged === null) {
    throw new ApiError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
  }
  if (!ranged.bytes.equals(captured)) {
    throw new ApiError(
      502,
      "FOOTAGE_RANGE_CHECK_FAILED",
      "A byte-range read did not return the same bytes as the full object read.",
    );
  }

  return {
    sha256: hash.digest("hex"),
    durationSeconds: probe.durationSeconds,
    width: probe.width,
    height: probe.height,
    frameRate: probe.frameRate,
    videoCodec,
    audioChannels: probe.audioChannels,
    rangeCheckOffset: captureOffset,
    rangeCheckBytes: captureBytes,
  };
}

// ---- Supabase store ---------------------------------------------------------

interface SupabaseFootageStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

function corrupt(field: string): never {
  throw new ApiError(503, "FOOTAGE_STORE_CORRUPT", `The footage store returned a malformed row (${field}).`);
}

function rowText(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  return typeof value === "string" ? value : corrupt(name);
}

function rowNumber(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(numeric) ? numeric : corrupt(name);
}

function toSource(row: Record<string, unknown>): FootageSource {
  const contentType = rowText(row, "content_type");
  if (!isFootageContentType(contentType)) corrupt("content_type");
  const sha256 = rowText(row, "sha256");
  if (!SHA256_PATTERN.test(sha256)) corrupt("sha256");
  const durationSeconds = rowNumber(row, "duration_seconds");
  const width = rowNumber(row, "width");
  const height = rowNumber(row, "height");
  const frameRate = rowNumber(row, "frame_rate");
  const rawAudioChannels = row.audio_channels;
  // A source from before migration 30 has no measured value. Keep it readable
  // and let the transcription route refuse it with a re-ingest instruction.
  const audioChannels =
    rawAudioChannels === null || rawAudioChannels === undefined ? 0 : rowNumber(row, "audio_channels");
  if (durationSeconds <= 0 || width <= 0 || height <= 0 || frameRate <= 0) {
    corrupt("measurements");
  }
  if (!Number.isInteger(audioChannels) || audioChannels < 0 || audioChannels > 32) {
    corrupt("audio_channels");
  }
  const videoCodec = rowText(row, "video_codec");
  if (!SUPPORTED_VIDEO_CODECS.has(videoCodec)) corrupt("video_codec");
  return {
    id: rowText(row, "id"),
    projectId: rowText(row, "project_id"),
    filename: rowText(row, "filename"),
    contentType,
    byteSize: rowNumber(row, "byte_size"),
    sha256,
    durationSeconds,
    width,
    height,
    frameRate,
    videoCodec,
    audioChannels,
    rangeVerifiedAt: rowText(row, "range_verified_at"),
    rangeCheckOffset: rowNumber(row, "range_check_offset"),
    rangeCheckBytes: rowNumber(row, "range_check_bytes"),
    createdAt: rowText(row, "created_at"),
  };
}

export function createSupabaseFootageStore(
  options: SupabaseFootageStoreOptions,
): FootageStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1/footage_sources`;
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
      throw new ApiError(503, "FOOTAGE_STORE_UNAVAILABLE", "The footage store is unreachable.");
    }
    if (response.status === 409) {
      const detail = await response.json().catch(() => null);
      const code = isRecord(detail) && typeof detail.code === "string" ? detail.code : null;
      if (code === "23505") {
        throw new ApiError(409, "FOOTAGE_DUPLICATE", "These bytes are already an ingested source in this project.");
      }
      throw new ApiError(503, "FOOTAGE_STORE_UNAVAILABLE", `The footage store rejected ${action}.`);
    }
    if (!response.ok) {
      throw new ApiError(
        503,
        "FOOTAGE_STORE_UNAVAILABLE",
        `The footage store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  function rows(payload: unknown): Record<string, unknown>[] {
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "FOOTAGE_STORE_UNAVAILABLE", "The footage store returned an unreadable response.");
    }
    return payload.map((row) => (isRecord(row) ? row : {}));
  }

  function tableUrl(query: Record<string, string> = {}): string {
    return `${base}?${new URLSearchParams(query)}`;
  }

  async function find(
    ownerId: string,
    projectId: string,
    filter: Record<string, string>,
  ): Promise<FootageSource | null> {
    const found = rows(
      await request(
        tableUrl({
          select: FOOTAGE_COLUMNS,
          owner_id: `eq.${ownerId}`,
          project_id: `eq.${projectId}`,
          ...filter,
          limit: "1",
        }),
        { headers: readHeaders },
        "the footage read",
      ),
    );
    return found.length === 0 ? null : toSource(found[0]);
  }

  return {
    async insert(write) {
      const created = rows(
        await request(
          base,
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify({
              id: write.id,
              owner_id: write.ownerId,
              project_id: write.projectId,
              filename: write.filename,
              content_type: write.contentType,
              byte_size: write.byteSize,
              sha256: write.sha256,
              duration_seconds: write.durationSeconds,
              width: write.width,
              height: write.height,
              frame_rate: write.frameRate,
              video_codec: write.videoCodec,
              audio_channels: write.audioChannels,
              range_verified_at: write.rangeVerifiedAt,
              range_check_offset: write.rangeCheckOffset,
              range_check_bytes: write.rangeCheckBytes,
            }),
          },
          "the footage insert",
        ),
      );
      if (created.length === 0) {
        throw new ApiError(503, "FOOTAGE_STORE_UNAVAILABLE", "The footage store did not confirm the source.");
      }
      return toSource(created[0]);
    },

    async get(ownerId, projectId, footageId) {
      return find(ownerId, projectId, { id: `eq.${footageId}` });
    },

    async findBySha(ownerId, projectId, sha256) {
      return find(ownerId, projectId, { sha256: `eq.${sha256}` });
    },

    async list(ownerId, projectId, limit) {
      const found = rows(
        await request(
          tableUrl({
            select: FOOTAGE_COLUMNS,
            owner_id: `eq.${ownerId}`,
            project_id: `eq.${projectId}`,
            order: "created_at.desc",
            limit: String(limit),
          }),
          { headers: readHeaders },
          "the footage list",
        ),
      );
      return found.map(toSource);
    },

    async remove(ownerId, projectId, footageId) {
      await request(
        tableUrl({ id: `eq.${footageId}`, owner_id: `eq.${ownerId}`, project_id: `eq.${projectId}` }),
        { method: "DELETE", headers: { ...readHeaders, Prefer: "return=minimal" } },
        "the footage rollback",
      );
    },
  };
}

export function footageReferenceId(footageId: string): string {
  return `${FOOTAGE_REFERENCE_PREFIX}${footageId}`;
}
