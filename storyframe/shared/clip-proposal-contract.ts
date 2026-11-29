/**
 * Phase 12C: reviewable clip proposals derived from one stored transcript
 * revision.
 *
 * A proposal never carries a model-authored quote. The model selects a
 * contiguous range of transcript cue ids; the server copies the cue text into
 * `quote` and derives the exact source times from the first and last cue. This
 * makes invented spoken words impossible to persist, while still letting a
 * reviewer see the exact words and source range.
 */

export const CLIP_PROPOSAL_SCHEMA_VERSION = 1;
export const CLIP_PROPOSAL_MAX = 6;
export const CLIP_PROPOSAL_MIN_SECONDS = 2;
export const CLIP_PROPOSAL_MAX_SECONDS = 90;
export const CLIP_PROPOSAL_MAX_QUOTE_CHARS = 12_000;
export const CLIP_PROPOSAL_MAX_HEADING_CHARS = 160;
export const CLIP_PROPOSAL_MAX_RATIONALE_CHARS = 800;
export const CLIP_PROPOSAL_MAX_INSTRUCTION_CHARS = 500;
/** A pause this long at either edge is worth a reviewer's attention. */
export const CLIP_PROPOSAL_SILENCE_GAP_SECONDS = 1.5;

export type ClipContextWarningCode =
  | "STARTS_MID_SENTENCE"
  | "ENDS_MID_SENTENCE"
  | "SPEAKER_CHANGE_AT_START"
  | "SPEAKER_CHANGE_AT_END"
  | "SILENCE_AT_START"
  | "SILENCE_AT_END"
  | "MULTIPLE_SPEAKERS"
  | "SHORT_CLIP"
  | "LONG_CLIP"
  | "TRANSCRIPT_REVISION_CHANGED";

export interface ClipContextWarning {
  code: ClipContextWarningCode;
  severity: "info" | "warning";
  message: string;
}

export interface FootageClipProposal {
  id: string;
  projectId: string;
  footageId: string;
  transcriptId: string;
  /** The immutable transcript revision this proposal cites. */
  transcriptRevision: number;
  transcriptSha256: string;
  /** Exact cue boundaries selected by the model. */
  startCueId: string;
  endCueId: string;
  /** Derived from the cue boundaries, never from model-authored seconds. */
  startSeconds: number;
  endSeconds: number;
  /** Exact text copied from the selected cues, in source order. */
  quote: string;
  heading: string;
  /** Editorial context only; the server rejects virality/performance promises. */
  rationale: string;
  warnings: ClipContextWarning[];
  modelId: string;
  createdAt: string;
}

export interface ClipProposalGenerationRequest {
  /** The transcript revision the reviewer loaded. */
  baseRevision: number;
  /** Optional steer for the model, never a source of new transcript text. */
  instruction?: string;
}

export interface ClipProposalResponse {
  ok: true;
  transcriptId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  /** True when a later correction has moved the transcript head. */
  stale: boolean;
  repairAttempted: boolean;
  proposals: FootageClipProposal[];
}

export interface ClipProposalListResponse {
  ok: true;
  transcriptId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  stale: boolean;
  proposals: FootageClipProposal[];
}
