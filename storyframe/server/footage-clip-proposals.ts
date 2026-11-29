import {
  type ClipContextWarning,
  type ClipContextWarningCode,
  type FootageClipProposal,
} from "../shared/clip-proposal-contract";
import { ApiError } from "./api-error";
import type { ValidatedClipProposal } from "./clip-proposals";

/**
 * Persistence for Phase 12C. A proposal row is immutable and pinned to the
 * transcript revision it was generated from. The transcript revision's
 * content hash is copied into the row, so a later correction cannot silently
 * change what the quote means.
 */

const COLUMNS = [
  "id",
  "project_id",
  "footage_id",
  "transcript_id",
  "transcript_revision",
  "transcript_sha256",
  "start_cue_id",
  "end_cue_id",
  "start_seconds",
  "end_seconds",
  "quote",
  "heading",
  "rationale",
  "warnings",
  "model_id",
  "created_at",
].join(",");

const WARNING_CODES: readonly ClipContextWarningCode[] = [
  "STARTS_MID_SENTENCE",
  "ENDS_MID_SENTENCE",
  "SPEAKER_CHANGE_AT_START",
  "SPEAKER_CHANGE_AT_END",
  "SILENCE_AT_START",
  "SILENCE_AT_END",
  "MULTIPLE_SPEAKERS",
  "SHORT_CLIP",
  "LONG_CLIP",
  "TRANSCRIPT_REVISION_CHANGED",
];

export interface ClipProposalBatchWrite {
  projectId: string;
  footageId: string;
  transcriptId: string;
  transcriptRevision: number;
  transcriptSha256: string;
  modelId: string;
  proposals: readonly ValidatedClipProposal[];
}

export interface ClipProposalStore {
  list(ownerId: string, projectId: string, footageId: string): Promise<FootageClipProposal[]>;
  get(ownerId: string, projectId: string, footageId: string, proposalId: string): Promise<FootageClipProposal | null>;
  createBatch(ownerId: string, write: ClipProposalBatchWrite): Promise<FootageClipProposal[]>;
}

interface SupabaseClipProposalOptions {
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
    throw new ApiError(503, "CLIP_PROPOSAL_STORE_CORRUPT", `The clip-proposal store returned a malformed row (${name}).`);
  }
  return value;
}

function rowNumber(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    throw new ApiError(503, "CLIP_PROPOSAL_STORE_CORRUPT", `The clip-proposal store returned a malformed row (${name}).`);
  }
  return number;
}

function rowWarnings(value: unknown): ClipContextWarning[] {
  if (!Array.isArray(value)) {
    throw new ApiError(503, "CLIP_PROPOSAL_STORE_CORRUPT", "The clip-proposal store returned malformed warnings.");
  }
  return value.map((warning) => {
    if (
      !isRecord(warning) ||
      typeof warning.code !== "string" ||
      !WARNING_CODES.includes(warning.code as ClipContextWarningCode) ||
      (warning.severity !== "info" && warning.severity !== "warning") ||
      typeof warning.message !== "string"
    ) {
      throw new ApiError(503, "CLIP_PROPOSAL_STORE_CORRUPT", "The clip-proposal store returned a malformed warning.");
    }
    return {
      code: warning.code as ClipContextWarningCode,
      severity: warning.severity,
      message: warning.message,
    };
  });
}

function toProposal(row: Record<string, unknown>): FootageClipProposal {
  return {
    id: rowText(row, "id"),
    projectId: rowText(row, "project_id"),
    footageId: rowText(row, "footage_id"),
    transcriptId: rowText(row, "transcript_id"),
    transcriptRevision: rowNumber(row, "transcript_revision"),
    transcriptSha256: rowText(row, "transcript_sha256"),
    startCueId: rowText(row, "start_cue_id"),
    endCueId: rowText(row, "end_cue_id"),
    startSeconds: rowNumber(row, "start_seconds"),
    endSeconds: rowNumber(row, "end_seconds"),
    quote: rowText(row, "quote"),
    heading: rowText(row, "heading"),
    rationale: rowText(row, "rationale"),
    warnings: rowWarnings(row.warnings),
    modelId: rowText(row, "model_id"),
    createdAt: rowText(row, "created_at"),
  };
}

function rows(payload: unknown): Record<string, unknown>[] {
  if (!Array.isArray(payload)) {
    throw new ApiError(503, "CLIP_PROPOSAL_STORE_UNAVAILABLE", "The clip-proposal store returned an unreadable response.");
  }
  return payload.map((row) => (isRecord(row) ? row : {}));
}

export function createSupabaseClipProposalStore(
  options: SupabaseClipProposalOptions,
): ClipProposalStore {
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
      throw new ApiError(503, "CLIP_PROPOSAL_STORE_UNAVAILABLE", "The clip-proposal store is unreachable.");
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as unknown;
      const code = isRecord(detail) && typeof detail.code === "string" ? detail.code : null;
      if (code === "P0002") {
        throw new ApiError(404, "CLIP_PROPOSAL_NOT_FOUND", "No clip proposals exist for this footage source.");
      }
      if (response.status === 404) {
        throw new ApiError(
          503,
          "CLIP_PROPOSAL_STORE_UNAVAILABLE",
          "The clip-proposal store is not available. Apply the Phase 12C migration and try again.",
        );
      }
      if (code === "23503") {
        throw new ApiError(
          409,
          "TRANSCRIPT_REVISION_CONFLICT",
          "The transcript revision changed before the proposal could be stored. Reload it and try again.",
        );
      }
      throw new ApiError(
        503,
        "CLIP_PROPOSAL_STORE_UNAVAILABLE",
        `The clip-proposal store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  return {
    async list(ownerId, projectId, footageId) {
      const query = new URLSearchParams({
        select: COLUMNS,
        owner_id: `eq.${ownerId}`,
        project_id: `eq.${projectId}`,
        footage_id: `eq.${footageId}`,
        order: "created_at.asc",
        limit: "100",
      });
      return rows(
        await request(
          `${base}/footage_clip_proposals?${query}`,
          { headers: readHeaders },
          "the clip-proposal list",
        ),
      ).map(toProposal);
    },

    async get(ownerId, projectId, footageId, proposalId) {
      const query = new URLSearchParams({
        select: COLUMNS,
        owner_id: `eq.${ownerId}`,
        project_id: `eq.${projectId}`,
        footage_id: `eq.${footageId}`,
        id: `eq.${proposalId}`,
        limit: "1",
      });
      const found = rows(
        await request(
          `${base}/footage_clip_proposals?${query}`,
          { headers: readHeaders },
          "the clip-proposal read",
        ),
      );
      return found.length === 0 ? null : toProposal(found[0]);
    },

    async createBatch(ownerId, write) {
      const created = rows(
        await request(
          `${base}/footage_clip_proposals`,
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify(
              write.proposals.map((proposal) => ({
                owner_id: ownerId,
                project_id: write.projectId,
                footage_id: write.footageId,
                transcript_id: write.transcriptId,
                transcript_revision: write.transcriptRevision,
                transcript_sha256: write.transcriptSha256,
                start_cue_id: proposal.startCueId,
                end_cue_id: proposal.endCueId,
                start_seconds: proposal.startSeconds,
                end_seconds: proposal.endSeconds,
                quote: proposal.quote,
                heading: proposal.heading,
                rationale: proposal.rationale,
                warnings: proposal.warnings,
                model_id: write.modelId,
              })),
            ),
          },
          "the clip-proposal save",
        ),
      );
      if (created.length !== write.proposals.length) {
        throw new ApiError(
          503,
          "CLIP_PROPOSAL_STORE_UNAVAILABLE",
          "The clip-proposal store did not confirm every proposal.",
        );
      }
      return created.map(toProposal);
    },
  };
}
