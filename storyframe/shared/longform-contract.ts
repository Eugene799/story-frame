import type { BillingPlanId, BillingStatus } from "./billing-contract";

/** Phase 18 long-form production: chapter plans, scripts, narration, and assembly. */

export const LONG_FORM_CHAPTER_STATUSES = ["planned", "scripted"] as const;
export type LongFormChapterStatus = (typeof LONG_FORM_CHAPTER_STATUSES)[number];

export const LONG_FORM_PLAN_STATUSES = ["draft", "approved", "assembled"] as const;
export type LongFormPlanStatus = (typeof LONG_FORM_PLAN_STATUSES)[number];

export type LongFormRenderStatus = "pending" | "running" | "ready" | "failed";

/** One scene draft inside a chapter. No media ids are invented here. */
export interface LongFormSceneDraft {
  heading: string;
  narration: string;
  visualDirection: string;
  onScreenText: string;
  durationSeconds: number;
}

export interface LongFormChapter {
  id: string;
  title: string;
  summary: string;
  targetDurationSeconds: number;
  status: LongFormChapterStatus;
  /** A scripted chapter must be explicitly reviewed before assembly. */
  reviewed: boolean;
  script: string;
  scenes: LongFormSceneDraft[];
  generatedAt: string | null;
}

/** Real audio produced from the reviewed chapter scripts. */
export interface LongFormNarration {
  mediaId: string;
  contentType: string;
  durationSeconds: number;
  characters: number;
  costUsd: number;
  voiceModel: string;
  rateVersion: string;
}

/** The durable render row the long-form assembly submitted. */
export interface LongFormRender {
  exportId: string;
  status: LongFormRenderStatus;
  mediaId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
}

export interface LongFormPlan {
  id: string;
  projectId: string;
  /** The project version this plan was built against. */
  projectVersion: number;
  outline: string;
  continuityNotes: string;
  chapters: LongFormChapter[];
  outlineApproved: boolean;
  status: LongFormPlanStatus;
  totalDurationSeconds: number;
  /** True when the project has moved past projectVersion. */
  stale: boolean;
  /** Optimistic concurrency for plan edits. */
  version: number;
  createdAt: string;
  updatedAt: string;
  assembledAt: string | null;
  manifestHash: string | null;
  /** True for the deterministic provider used by tests. */
  demo: boolean;
  narration: LongFormNarration | null;
  render: LongFormRender | null;
}

export interface LongFormPlanResponse {
  ok: true;
  plan: LongFormPlan | null;
}

export interface LongFormPlanInput {
  projectVersion: number;
  chapterCount?: number;
  targetDurationSeconds?: number;
}

export interface LongFormPlanVersionInput {
  planVersion: number;
}

export interface LongFormAssembleInput extends LongFormPlanVersionInput {
  /** Optional Deepgram voice for the real narration path. */
  voiceModel?: string;
}

/** Why the project owner's subscription cannot use long-form production. */
export type LongFormEntitlementReason = "creator" | "past_due" | "inactive";

/** The project owner's plan projection; safe to show to workspace members. */
export interface LongFormEntitlement {
  allowed: boolean;
  planId: BillingPlanId | null;
  planName: string | null;
  status: BillingStatus | null;
  reason: LongFormEntitlementReason | null;
}

export interface LongFormEntitlementResponse {
  ok: true;
  entitlement: LongFormEntitlement;
  /** True when the signed-in caller owns the project and can change its plan. */
  callerOwnsProject: boolean;
}
