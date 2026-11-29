/** Phase 18 fake long-form production: chapter plans, scripts, and assembly. */

export const LONG_FORM_CHAPTER_STATUSES = ["planned", "scripted"] as const;
export type LongFormChapterStatus = (typeof LONG_FORM_CHAPTER_STATUSES)[number];

export const LONG_FORM_PLAN_STATUSES = ["draft", "approved", "assembled"] as const;
export type LongFormPlanStatus = (typeof LONG_FORM_PLAN_STATUSES)[number];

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
  demo: true;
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
