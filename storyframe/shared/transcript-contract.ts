/**
 * Phase 12B: transcript snapshots for immutable footage sources.
 *
 * A transcript revision is a full snapshot, not a patch. The original revision
 * is written once from the provider response. Corrections append a new snapshot
 * with the same cue ids and timings and replace cue text/speaker labels only.
 * Word timings belong to the original provider output; a correction deliberately
 * drops them rather than pretending changed text is still word-aligned.
 */

export const TRANSCRIPT_SCHEMA_VERSION = 1;
export const TRANSCRIPT_MAX_CUES = 5000;
export const TRANSCRIPT_MAX_WORDS = 20_000;
export const TRANSCRIPT_MAX_CUE_CHARS = 2000;
export const TRANSCRIPT_MAX_SPEAKER_CHARS = 80;
export const TRANSCRIPT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export const DEEPGRAM_STT_MODEL = "nova-3";
export const DEEPGRAM_STT_RATE_VERSION = "deepgram-nova-3-prerecorded-2026-11-28";
/** Published Nova-3 monolingual pre-recorded PAYG promo rate on 2026-11-28; rechecked the same day. */
export const DEEPGRAM_STT_USD_PER_MINUTE = 0.0043;
export const DEEPGRAM_STT_LANGUAGE = "en";

export type TranscriptOrigin = "original" | "correction";

export interface TranscriptCue {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
  /** Display label only; the provider's numeric speaker id is normalized here. */
  speaker: string | null;
  confidence: number | null;
}

export interface TranscriptWord {
  id: string;
  cueId: string;
  text: string;
  /** Punctuated/capitalized form when Deepgram supplies it. */
  punctuated: string | null;
  startSeconds: number;
  endSeconds: number;
  speaker: string | null;
  confidence: number | null;
}

export interface TranscriptBody {
  schemaVersion: typeof TRANSCRIPT_SCHEMA_VERSION;
  language: string;
  durationSeconds: number;
  /** Processed channels reported by the provider; billing multiplies by this. */
  channels: number;
  cues: TranscriptCue[];
  /**
   * Original provider word timings. Corrections intentionally store an empty
   * list because changing text invalidates those alignments.
   */
  words: TranscriptWord[];
}

export interface TranscriptRevision {
  id: string;
  transcriptId: string;
  revision: number;
  origin: TranscriptOrigin;
  parentRevision: number | null;
  body: TranscriptBody;
  contentSha256: string;
  createdAt: string;
}

export interface FootageTranscript {
  id: string;
  projectId: string;
  footageId: string;
  sourceSha256: string;
  currentRevision: number;
  currentSha256: string;
  current: TranscriptRevision;
  createdAt: string;
  updatedAt: string;
}

export interface FootageTranscriptResponse {
  ok: true;
  transcript: FootageTranscript;
}

export interface TranscribeFootageResponse {
  ok: true;
  transcript: FootageTranscript;
  reused: boolean;
  billingSettled?: boolean;
}

export interface TranscriptCorrectionInput {
  baseRevision: number;
  cues: {
    id: string;
    text: string;
    speaker: string | null;
  }[];
}
