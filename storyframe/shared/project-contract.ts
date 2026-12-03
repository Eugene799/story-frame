import type { CampaignAspectRatio } from "./product-contract";

/** Version of the stored project document shape. Bump this when the shape changes. */
export const PROJECT_SCHEMA_VERSION = 2;

export type ProjectType = "story" | "product-ad" | "repurpose";
export type BriefMode = "factual" | "fiction";
export type VoicePreference = "warm" | "energetic" | "neutral" | "none";
/** Durable short/long classification stored on every project brief. */
export type BriefFormat = "short" | "long";

/** Short-form planning floor: one minute, never lower. */
export const SHORT_FORM_MIN_SECONDS = 60;
/** Absolute long-form floor. A deployment may configure a higher long-form minimum. */
export const LONG_FORM_ABSOLUTE_MIN_SECONDS = 120;

/** The floor a brief of this format must meet on every write. */
export function minimumBriefSeconds(format: BriefFormat): number {
  return format === "short" ? SHORT_FORM_MIN_SECONDS : LONG_FORM_ABSOLUTE_MIN_SECONDS;
}

/** The story brief. Empty draft values are allowed; the server bounds them. */
export interface ProjectBrief {
  topic: string;
  audience: string;
  goal: string;
  mode: BriefMode;
  /**
   * Short-form briefs are floored at SHORT_FORM_MIN_SECONDS and long-form
   * briefs at LONG_FORM_ABSOLUTE_MIN_SECONDS on every write. Rows written
   * before this field existed are read as short-form.
   */
  format: BriefFormat;
  targetDurationSeconds: number;
  tone: string;
  preset: string;
  voicePreference: VoicePreference;
  /** Planning allowance in US dollars; no purchase is made in Phase 4. */
  planningBudgetUsd: number;
}

/** Locks for the components that a later generation step must not overwrite. */
export interface SceneLocks {
  narration: boolean;
  visualDirection: boolean;
  onScreenText: boolean;
  duration: boolean;
}

export interface ProjectScene {
  id: string;
  heading: string;
  /** The script wording. The script and storyboard both read this one field. */
  body: string;
  visualDirection: string;
  assetIds: string[];
  onScreenText: string;
  durationSeconds: number;
  approved: boolean;
  /** Fingerprint of the exact content that was approved. Null when not approved. */
  approvedFingerprint: string | null;
  locks: SceneLocks;
}

/** Optional Phase 10 notes that must survive script and storyboard changes. */
export interface ProjectStoryNotes {
  characters: string;
  setting: string;
  continuity: string;
}

/**
 * Phase 11 ad metadata applied with a selected manifest. It carries the frozen
 * facts the render needs but the scenes cannot express: the campaign ratio, the
 * exact price/currency, and the product logo that must overlay the video.
 */
export interface ProjectProductAd {
  conceptId: string;
  productId: string;
  campaignId: string;
  snapshotHash: string;
  logoMediaId: string | null;
  price: number;
  currency: string;
  aspectRatio: CampaignAspectRatio;
  cta: string;
}

/** Document v2: Phase 4 brief, scenes, locks, approvals, and optional story notes. */
export interface ProjectDocumentV2 {
  schemaVersion: 2;
  summary: string;
  brief: ProjectBrief;
  scenes: ProjectScene[];
  /** Fiction notes are optional so existing schema 2 rows stay readable. */
  storyNotes?: ProjectStoryNotes;
  /** Present only on a project that rendered an applied product-ad manifest. */
  productAd?: ProjectProductAd;
}

/** Document v1, kept so rows written before Phase 4 remain readable. */
export interface ProjectDocumentV1 {
  schemaVersion: 1;
  summary: string;
  scenes: { id: string; heading: string; body: string }[];
}

export type ProjectDocument = ProjectDocumentV2;

/** List view: everything except the document. */
export interface ProjectSummary {
  id: string;
  projectType: ProjectType;
  title: string;
  schemaVersion: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord extends ProjectSummary {
  document: ProjectDocumentV2;
}

export interface ProjectListResponse {
  ok: true;
  projects: ProjectSummary[];
}

export interface ProjectResponse {
  ok: true;
  project: ProjectRecord;
}

export interface ProjectDeletedResponse {
  ok: true;
  deletedId: string;
}

export interface ProjectRevisionSummary {
  revision: number;
  title: string;
  schemaVersion: number;
  createdAt: string;
}

export interface ProjectRevisionListResponse {
  ok: true;
  revisions: ProjectRevisionSummary[];
}

/** Restoring a saved revision appends a new version; it never rewrites history. */
export interface ProjectRevisionRestoreResponse extends ProjectResponse {
  restoredFrom: number;
}
