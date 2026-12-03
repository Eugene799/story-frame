import type { MediaRecord } from "./media-contract";
import type {
  VideoExportStatus,
  VideoFailureCode,
  VideoProviderStatus,
  VideoResolution,
} from "./video-contract";

/**
 * Phase 12D/12E: reviewed transcript ranges become real captioned clips.
 *
 * The server never accepts model-authored seconds or words here. A proposal is
 * pinned to one transcript revision; the reviewer may only move the edges to
 * cue ids inside that proposal, and the server derives the source range,
 * captions, and manifest from those cues.
 */

export const CLIP_EXPORT_SCHEMA_VERSION = 1;
export const CLIP_EXPORT_MAX_BATCH = 3;
export const CLIP_EXPORT_MIN_SECONDS = 2;
/**
 * One rendered clip is one JSON2Video movie, so the free plan's 60-second
 * per-movie ceiling bounds it as well. Raise this with the plan.
 */
export const CLIP_EXPORT_MAX_SECONDS = 60;
export const CLIP_EXPORT_MAX_CAPTION_CHARS = 2 * 1024 * 1024;

export const CLIP_EXPORT_FRAMINGS = [
  "source",
  "vertical",
  "square",
  "horizontal",
] as const;
export type ClipExportFraming = (typeof CLIP_EXPORT_FRAMINGS)[number];

export interface ClipExportCreateInput {
  proposalId: string;
  /** The transcript revision the reviewer saw when choosing the proposal. */
  baseTranscriptRevision: number;
  /** Optional trim edges; both must stay inside the proposal's cue span. */
  startCueId?: string;
  endCueId?: string;
  framing?: ClipExportFraming;
  captions?: boolean;
}

export interface ClipExportBatchInput {
  proposalIds: string[];
  baseTranscriptRevision: number;
  framing?: ClipExportFraming;
  captions?: boolean;
}

export interface ClipExportManifest {
  schemaVersion: typeof CLIP_EXPORT_SCHEMA_VERSION;
  proposalId: string;
  footageId: string;
  transcriptId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  sourceSha256: string;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  startCueId: string;
  endCueId: string;
  cueIds: string[];
  quote: string;
  framing: ClipExportFraming;
  resolution: VideoResolution;
  captions: {
    enabled: boolean;
    format: "srt";
    sha256: string | null;
    cueCount: number;
  };
  provider: {
    name: "json2video";
    rateVersion: string;
    estimatedCredits: number;
  };
  generatedAt: string;
}

export interface ClipExportRecord {
  id: string;
  projectId: string;
  footageId: string;
  proposalId: string;
  transcriptRevision: number;
  status: VideoExportStatus;
  providerStatus: VideoProviderStatus | null;
  jobId: string | null;
  mediaId: string | null;
  outputKey: string | null;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number | null;
  framing: ClipExportFraming;
  captionsEnabled: boolean;
  creditsEstimate: number;
  creditsConsumed: number | null;
  failureCode: VideoFailureCode | null;
  failureMessage: string | null;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClipExportDetailResponse {
  ok: true;
  export: ClipExportRecord;
  media: MediaRecord | null;
  manifest: ClipExportManifest;
  captionsSrt: string | null;
}

export interface ClipExportListResponse {
  ok: true;
  exports: ClipExportRecord[];
}

export interface ClipExportResponse {
  ok: true;
  export: ClipExportRecord;
  replayed: boolean;
  usage: {
    windowHours: number;
    creditsUsed: number;
    creditsLimit: number | null;
    resetAt: string | null;
  };
}

export interface ClipExportBatchResult {
  proposalId: string;
  export?: ClipExportRecord;
  error?: { code: string; message: string };
}

export interface ClipExportBatchResponse {
  ok: true;
  results: ClipExportBatchResult[];
  usage: {
    windowHours: number;
    creditsUsed: number;
    creditsLimit: number | null;
    resetAt: string | null;
  };
}

export interface ClipExportPlaybackResponse {
  ok: true;
  url: string;
  expiresAt: string;
  contentType: string;
  byteSize: number;
}
