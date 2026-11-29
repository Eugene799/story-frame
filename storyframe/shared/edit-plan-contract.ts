/**
 * Phase 13: validated, scoped edit plans.
 *
 * A plan is a bounded list of allowlisted commands over one saved project
 * revision. The server derives the resulting document, lock conflicts, timing,
 * provider work and cost before the client may apply it. A model may suggest
 * these commands, but it never receives a database write path.
 */

export const EDIT_PLAN_SCHEMA_VERSION = 1;
export const EDIT_PLAN_MAX_COMMANDS = 12;
export const EDIT_PLAN_TTL_MS = 15 * 60 * 1000;
export const EDIT_PLAN_MAX_TEXT = 4_000;
export const EDIT_PLAN_MAX_CTA = 120;

export type EditCommand =
  | {
      type: "rewrite_scene_narration";
      sceneId: string;
      narration: string;
    }
  | {
      type: "keep_visuals_change_narration";
      sceneId: string;
      narration: string;
    }
  | {
      type: "rewrite_hook";
      narration: string;
    }
  | {
      type: "adjust_scene_duration";
      sceneId: string;
      durationSeconds: number;
    }
  | {
      type: "replace_scene_image";
      sceneId: string;
      mediaId: string;
    }
  | {
      type: "update_cta";
      cta: string;
    };

export type EditCommandType = EditCommand["type"];

export const EDIT_COMMAND_TYPES: readonly EditCommandType[] = [
  "rewrite_scene_narration",
  "keep_visuals_change_narration",
  "rewrite_hook",
  "adjust_scene_duration",
  "replace_scene_image",
  "update_cta",
];

export interface EditPlanRequest {
  version: number;
  commands: EditCommand[];
}

export interface EditPlanLockConflict {
  sceneId: string;
  sceneHeading: string;
  component: "narration" | "visualDirection" | "duration";
  message: string;
}

export interface EditPlanTimingChange {
  sceneId: string;
  sceneHeading: string;
  beforeSeconds: number;
  afterSeconds: number;
  deltaSeconds: number;
}

export interface EditPlanCost {
  currency: "USD" | "CREDITS";
  amount: number;
  rateVersion: string;
}

export interface EditPlanProviderJob {
  kind: "narration" | "video-render";
  provider: "deepgram" | "json2video";
  reason: string;
  /** Present when the job can be priced from a verified application rate. */
  estimate: EditPlanCost | null;
}

export interface EditPlan {
  schemaVersion: 1;
  id: string;
  projectId: string;
  baseVersion: number;
  baseFingerprint: string;
  status: "proposed" | "applied" | "discarded";
  commands: EditCommand[];
  affectedComponents: string[];
  preservedComponents: string[];
  lockConflicts: EditPlanLockConflict[];
  timingChanges: EditPlanTimingChange[];
  providerJobs: EditPlanProviderJob[];
  estimatedCosts: EditPlanCost[];
  blockedReasons: string[];
  canApply: boolean;
  undoRevision: number;
  createdAt: string;
  expiresAt: string;
}

export interface EditPlanResponse {
  ok: true;
  plan: EditPlan;
}

export interface EditPlanApplyRequest {
  version: number;
  fingerprint: string;
}

export interface EditPlanApplyResponse {
  ok: true;
  planId: string;
  project: unknown;
  undoRevision: number;
}
