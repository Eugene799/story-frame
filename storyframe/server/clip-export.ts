import { createHash } from "node:crypto";
import type { FootageSource } from "../shared/footage-contract";
import type { FootageClipProposal } from "../shared/clip-proposal-contract";
import {
  CLIP_EXPORT_MAX_BATCH,
  CLIP_EXPORT_MAX_CAPTION_CHARS,
  CLIP_EXPORT_MAX_SECONDS,
  CLIP_EXPORT_MIN_SECONDS,
  CLIP_EXPORT_SCHEMA_VERSION,
  type ClipExportBatchInput,
  type ClipExportCreateInput,
  type ClipExportFraming,
  type ClipExportManifest,
} from "../shared/clip-export-contract";
import {
  JSON2VIDEO_RATE_VERSION,
  VIDEO_CREDITS_PER_SECOND,
  type VideoResolution,
} from "../shared/video-contract";
import type { FootageTranscript, TranscriptBody, TranscriptCue } from "../shared/transcript-contract";
import { ApiError } from "./api-error";
import {
  assertMovieFits,
  type Json2VideoMovie,
  type Json2VideoElement,
  type Json2VideoVisualElement,
} from "./json2video";

/**
 * Phase 12D: one reviewed proposal becomes one contiguous source range.
 *
 * There are no model-provided seconds here. The proposal and transcript pin the
 * cue ids; a reviewer may trim to a smaller cue suffix/prefix inside that
 * proposal, but cannot jump to unrelated content. The server derives the exact
 * source times, the quote, the captions, and the manifest from those cues.
 */

export interface ClipExportPlan {
  projectRevision: number;
  source: FootageSource;
  proposal: FootageClipProposal;
  transcript: FootageTranscript;
  startCueId: string;
  endCueId: string;
  cueIds: string[];
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  quote: string;
  captionsSrt: string | null;
  manifest: ClipExportManifest;
  resolution: VideoResolution;
  framing: ClipExportFraming;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", `${label} must be a non-empty string.`);
  }
  const result = value.trim();
  if (result.length > max) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", `${label} must be at most ${max} characters.`);
  }
  return result;
}

function optionalText(value: unknown, label: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return text(value, label, max);
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", `${label} must be a positive integer.`);
  }
  return value;
}

function readObject(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(input)) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", "Request body must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new ApiError(400, "UNEXPECTED_FIELD", `Request body may not contain "${key}".`);
    }
  }
  return input;
}

function framingValue(value: unknown): ClipExportFraming {
  if (value === undefined || value === null) return "source";
  if (value !== "source" && value !== "vertical" && value !== "square" && value !== "horizontal") {
    throw new ApiError(
      400,
      "INVALID_CLIP_EXPORT",
      "framing must be source, vertical, square, or horizontal.",
    );
  }
  return value;
}

function captionsValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", "captions must be a boolean.");
  }
  return value;
}

export function parseClipExportInput(input: unknown): ClipExportCreateInput {
  const record = readObject(input, [
    "proposalId",
    "baseTranscriptRevision",
    "startCueId",
    "endCueId",
    "framing",
    "captions",
  ]);
  const startCueId = optionalText(record.startCueId, "startCueId", 128);
  const endCueId = optionalText(record.endCueId, "endCueId", 128);
  if ((startCueId === undefined) !== (endCueId === undefined)) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", "startCueId and endCueId must be provided together.");
  }
  return {
    proposalId: text(record.proposalId, "proposalId", 128),
    baseTranscriptRevision: positiveInteger(record.baseTranscriptRevision, "baseTranscriptRevision"),
    ...(startCueId ? { startCueId } : {}),
    ...(endCueId ? { endCueId } : {}),
    framing: framingValue(record.framing),
    captions: captionsValue(record.captions),
  };
}

export function parseClipExportBatchInput(input: unknown): ClipExportBatchInput {
  const record = readObject(input, [
    "proposalIds",
    "baseTranscriptRevision",
    "framing",
    "captions",
  ]);
  if (!Array.isArray(record.proposalIds)) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", "proposalIds must be an array.");
  }
  if (record.proposalIds.length < 1 || record.proposalIds.length > CLIP_EXPORT_MAX_BATCH) {
    throw new ApiError(
      400,
      "INVALID_CLIP_EXPORT",
      `A clip batch must contain between 1 and ${CLIP_EXPORT_MAX_BATCH} proposals.`,
    );
  }
  const proposalIds = record.proposalIds.map((value, index) =>
    text(value, `proposalIds[${index}]`, 128),
  );
  if (new Set(proposalIds).size !== proposalIds.length) {
    throw new ApiError(400, "INVALID_CLIP_EXPORT", "proposalIds must not contain duplicates.");
  }
  return {
    proposalIds,
    baseTranscriptRevision: positiveInteger(record.baseTranscriptRevision, "baseTranscriptRevision"),
    framing: framingValue(record.framing),
    captions: captionsValue(record.captions),
  };
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function cueIndex(transcript: TranscriptBody): Map<string, number> {
  const index = new Map<string, number>();
  transcript.cues.forEach((cue, position) => {
    if (typeof cue.id === "string" && cue.id.length > 0 && !index.has(cue.id)) {
      index.set(cue.id, position);
    }
  });
  return index;
}

function selectedCues(
  transcript: TranscriptBody,
  proposal: FootageClipProposal,
  input: ClipExportCreateInput,
): { cues: TranscriptCue[]; startIndex: number; endIndex: number } {
  if (transcript.cues.length === 0) {
    throw new ApiError(422, "CLIP_TRANSCRIPT_EMPTY", "This transcript has no cues to export.");
  }
  const index = cueIndex(transcript);
  const proposalStart = index.get(proposal.startCueId);
  const proposalEnd = index.get(proposal.endCueId);
  if (proposalStart === undefined || proposalEnd === undefined || proposalStart > proposalEnd) {
    throw new ApiError(
      409,
      "CLIP_PROPOSAL_STALE",
      "The proposal no longer maps to cues in the current transcript. Reload the proposals.",
    );
  }
  const startIndex = input.startCueId === undefined ? proposalStart : index.get(input.startCueId);
  const endIndex = input.endCueId === undefined ? proposalEnd : index.get(input.endCueId);
  if (startIndex === undefined || endIndex === undefined) {
    throw new ApiError(422, "CLIP_RANGE_INVALID", "A selected trim cue does not exist in this transcript.");
  }
  if (startIndex < proposalStart || endIndex > proposalEnd || startIndex > endIndex) {
    throw new ApiError(
      422,
      "CLIP_RANGE_INVALID",
      "Trim edges must stay inside the proposal's cue range and in source order.",
    );
  }
  return { cues: transcript.cues.slice(startIndex, endIndex + 1), startIndex, endIndex };
}

function srtTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const secs = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  const pad = (value: number, width: number): string => String(value).padStart(width, "0");
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)},${pad(millis, 3)}`;
}

/**
 * Builds deterministic SRT from the selected transcript cues. Times are clipped
 * to the clip, so the result never contains a cue outside the exported range.
 * Speaker labels are display text, not provider-authored timing.
 */
export function buildClipCaptions(
  cues: readonly TranscriptCue[],
  clipStart: number,
  clipEnd: number,
): string {
  const duration = clipEnd - clipStart;
  const lines: string[] = [];
  let number = 0;
  for (const cue of cues) {
    const start = Math.max(0, cue.startSeconds - clipStart);
    const end = Math.min(duration, cue.endSeconds - clipStart);
    if (end <= start) continue;
    number += 1;
    const speaker =
      typeof cue.speaker === "string" && cue.speaker.trim().length > 0
        ? `${cue.speaker.trim()}: `
        : "";
    lines.push(
      String(number),
      `${srtTimestamp(start)} --> ${srtTimestamp(end)}`,
      `${speaker}${cue.text}`,
      "",
    );
  }
  return lines.join("\n").trimEnd();
}

export function resolutionForFraming(
  framing: ClipExportFraming,
  width: number,
  height: number,
): VideoResolution {
  if (framing === "vertical") return "instagram-story";
  if (framing === "square") return "squared";
  if (framing === "horizontal") return "full-hd";
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  if (ratio >= 1.2) return "full-hd";
  if (ratio <= 0.8) return "instagram-story";
  return "squared";
}

export function planClipExport(input: {
  projectRevision: number;
  source: FootageSource;
  proposal: FootageClipProposal;
  transcript: FootageTranscript;
  request: ClipExportCreateInput;
  generatedAt?: number;
}): ClipExportPlan {
  const { proposal, transcript, request, source } = input;
  if (request.baseTranscriptRevision !== transcript.currentRevision) {
    throw new ApiError(
      409,
      "TRANSCRIPT_REVISION_CONFLICT",
      "The transcript changed since it was loaded. Reload the transcript and proposals before exporting.",
    );
  }
  if (proposal.transcriptRevision !== transcript.currentRevision) {
    throw new ApiError(
      409,
      "CLIP_PROPOSAL_STALE",
      "This proposal cites an older transcript revision. Generate or reload proposals before exporting.",
    );
  }
  if (proposal.footageId !== source.id) {
    throw new ApiError(409, "CLIP_PROPOSAL_STALE", "This proposal belongs to another footage source.");
  }

  const selected = selectedCues(transcript.current.body, proposal, request);
  const first = selected.cues[0];
  const last = selected.cues[selected.cues.length - 1];
  if (!first || !last) {
    throw new ApiError(422, "CLIP_RANGE_INVALID", "The selected clip has no cues.");
  }
  const startSeconds = round3(first.startSeconds);
  const endSeconds = round3(last.endSeconds);
  const durationSeconds = round3(endSeconds - startSeconds);
  if (durationSeconds < CLIP_EXPORT_MIN_SECONDS) {
    throw new ApiError(
      422,
      "CLIP_RANGE_TOO_SHORT",
      `A clip must be at least ${CLIP_EXPORT_MIN_SECONDS} seconds; this range is ${durationSeconds}s.`,
    );
  }
  if (durationSeconds > CLIP_EXPORT_MAX_SECONDS) {
    throw new ApiError(
      422,
      "CLIP_RANGE_TOO_LONG",
      `A clip must be at most ${CLIP_EXPORT_MAX_SECONDS} seconds; this range is ${durationSeconds}s.`,
    );
  }
  if (endSeconds > source.durationSeconds) {
    throw new ApiError(422, "CLIP_RANGE_INVALID", "The selected range exceeds the source duration.");
  }

  const quote = selected.cues.map((cue) => cue.text.trim()).filter(Boolean).join(" ");
  const captionsSrt = request.captions === false
    ? null
    : buildClipCaptions(selected.cues, startSeconds, endSeconds);
  if (captionsSrt !== null && captionsSrt.length > CLIP_EXPORT_MAX_CAPTION_CHARS) {
    throw new ApiError(422, "CLIP_CAPTIONS_TOO_LARGE", "The generated caption file is too large.");
  }
  const resolution = resolutionForFraming(request.framing ?? "source", source.width, source.height);
  const cueIds = selected.cues.map((cue) => cue.id);
  const manifest: ClipExportManifest = {
    schemaVersion: CLIP_EXPORT_SCHEMA_VERSION,
    proposalId: proposal.id,
    footageId: source.id,
    transcriptId: transcript.id,
    transcriptRevision: transcript.currentRevision,
    transcriptSha256: transcript.currentSha256,
    sourceSha256: source.sha256,
    startSeconds,
    endSeconds,
    durationSeconds,
    startCueId: cueIds[0]!,
    endCueId: cueIds[cueIds.length - 1]!,
    cueIds,
    quote,
    framing: request.framing ?? "source",
    resolution,
    captions: {
      enabled: captionsSrt !== null,
      format: "srt",
      sha256: captionsSrt === null ? null : hash(captionsSrt),
      cueCount: captionsSrt === null ? 0 : selected.cues.length,
    },
    provider: {
      name: "json2video",
      rateVersion: JSON2VIDEO_RATE_VERSION,
      estimatedCredits: Math.ceil(durationSeconds * VIDEO_CREDITS_PER_SECOND),
    },
    generatedAt: new Date(input.generatedAt ?? Date.now()).toISOString(),
  };

  return {
    projectRevision: input.projectRevision,
    source,
    proposal,
    transcript,
    startCueId: cueIds[0]!,
    endCueId: cueIds[cueIds.length - 1]!,
    cueIds,
    startSeconds,
    endSeconds,
    durationSeconds,
    quote,
    captionsSrt,
    manifest,
    resolution,
    framing: request.framing ?? "source",
  };
}

export interface BuiltClipMovie {
  movie: Json2VideoMovie;
  byteSize: number;
}

/**
 * Builds one JSON2Video movie. `seek` & `duration` trim the source; the source
 * audio is not muted. Captions are supplied as SRT to the movie-level subtitles
 * element rather than re-transcribed by the provider.
 */
export function buildClipMovie(input: {
  plan: ClipExportPlan;
  sourceUrl: string;
  renderId: string;
  projectRevision: number;
}): BuiltClipMovie {
  let parsed: URL;
  try {
    parsed = new URL(input.sourceUrl);
  } catch {
    throw new ApiError(422, "CLIP_INPUT_INVALID", "The source playback URL is not valid.");
  }
  if (parsed.protocol !== "https:") {
    throw new ApiError(422, "CLIP_INPUT_INVALID", "The source playback URL must use https.");
  }

  const video: Json2VideoVisualElement = {
    type: "video",
    src: input.sourceUrl,
    seek: input.plan.startSeconds,
    duration: input.plan.durationSeconds,
    resize: "cover",
    position: "center-center",
  };
  const elements: Json2VideoElement[] = [video];
  const movieElements: Json2VideoElement[] = [];
  if (input.plan.captionsSrt !== null) {
    movieElements.push({
      type: "subtitles",
      captions: input.plan.captionsSrt,
      language: "en",
    });
  }

  const movie: Json2VideoMovie = {
    resolution: input.plan.resolution,
    quality: "high",
    "client-data": { renderId: input.renderId, projectRevision: input.projectRevision },
    scenes: [{ duration: input.plan.durationSeconds, elements }],
    ...(movieElements.length > 0 ? { elements: movieElements } : {}),
  };
  const byteSize = Buffer.byteLength(JSON.stringify(movie), "utf8");
  assertMovieFits(byteSize);
  return { movie, byteSize };
}

/** A stable SHA-256 over the manifest, used to prove what an export references. */
export function clipManifestSha256(manifest: ClipExportManifest): string {
  return hash(JSON.stringify(manifest));
}
