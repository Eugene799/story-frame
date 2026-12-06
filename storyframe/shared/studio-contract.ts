/**
 * Phases 16, 18–21 and D1–D5 public contracts.
 *
 * Everything here is fake-backed for local testing. Demo content is labeled;
 * no provider is called and no publication is sent to a real account.
 */

import type { LongFormChapter, LongFormPlanStatus } from "./longform-contract";
import { SHORT_FORM_MAX_SECONDS, SHORT_FORM_MIN_SECONDS } from "./project-contract";

/**
 * Re-exported so discovery and project briefs share one short-form range: the
 * plan's 60-second per-movie cap.
 */
export { SHORT_FORM_MAX_SECONDS, SHORT_FORM_MIN_SECONDS };

export type DiscoveryFormat = "short" | "long";
export type IdeaState = "new" | "saved" | "dismissed" | "used";

export interface DiscoveryPreferences {
  niche: string;
  subniches: string[];
  audience: string;
  region: string;
  language: string;
  platforms: string[];
  contentGoal: string;
  tone: string;
  shortFormDurationSeconds: number;
  longFormDurationSeconds: number;
  avoidTopics: string[];
}

export interface DiscoveryEvidence {
  id: string;
  provider: string;
  sourceUrl: string;
  sourceId: string;
  title: string;
  publishedAt: string | null;
  retrievedAt: string;
  region: string;
  language: string;
  metrics: Record<string, number>;
  metricObservedAt: string | null;
  expiresAt: string;
  demo: boolean;
}

export interface DiscoveryIdea {
  id: string;
  format: DiscoveryFormat;
  title: string;
  hook: string;
  angle: string;
  audienceFit: string | null;
  durationSeconds: number;
  contentGoal: string;
  prompt: string;
  outline: string[];
  evidenceIds: string[];
  evidenceClass: "demo" | "none";
  limitations: string[];
  state: IdeaState;
  projectId: string | null;
  createdAt: string;
  demo: boolean;
}

/**
 * The reviewed summary a client accepts when a card becomes a project. Every
 * field is explicit so the accepted view, not the original card, creates the
 * project and its brief.
 */
export interface IdeaProjectDraft {
  title: string;
  topic: string;
  audience: string;
  goal: string;
  tone: string;
  durationSeconds: number;
  summary: string;
  outline: string[];
}

export interface DiscoveryQuotaBucketView {
  bucket: "search" | "units";
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
}

export type DiscoveryQuotaReason =
  | "demo"
  | "search-exhausted"
  | "insufficient-units"
  | "ledger-unavailable";

export interface DiscoveryAccountView {
  batchesUsed: number;
  batchesLimit: number;
  refreshesUsed: number;
  refreshesLimit: number;
  /** ISO timestamp when another new batch may start, or null when ready. */
  nextBatchAt: string | null;
  searchInFlight: boolean;
}

export interface DiscoveryQuotaView {
  status: "demo" | "ok" | "unavailable";
  day: string | null;
  buckets: DiscoveryQuotaBucketView[];
  /** Cost of one new evidence batch: one search and one videos.list call. */
  batchCost: { search: number; units: number };
  /** Cost of refreshing a saved batch from its stored video ids. */
  refreshCost: { search: number; units: number };
  canRefresh: boolean;
  /** A saved-id refresh needs only one data-pool unit, not a search. */
  canRefreshSaved: boolean;
  reason: DiscoveryQuotaReason | null;
}

export interface DiscoveryStateResponse {
  ok: true;
  demo: boolean;
  preferences: DiscoveryPreferences | null;
  format: DiscoveryFormat;
  ideas: DiscoveryIdea[];
  evidence: DiscoveryEvidence[];
  needsPreferences: boolean;
  /** GET is read-only; the refresh route creates a new batch. */
  needsBatch: boolean;
  /** True when refresh can reuse saved evidence ids instead of searching. */
  savedBatch: boolean;
  staleBatch: boolean;
  /** Per-account caps when a live ledger is active; null in demo mode. */
  account: DiscoveryAccountView | null;
  quota: DiscoveryQuotaView;
}

export interface IdeaFeedbackInput {
  action: "save" | "more_like_this" | "not_relevant" | "already_covered" | "too_similar" | "avoid_topic";
}

export interface BrandRecipe {
  id: string;
  name: string;
  fonts: { heading: string; body: string };
  colors: { background: string; foreground: string; accent: string };
  textStyles: { headline: string; caption: string };
  narrationVoice: string;
  pacing: "calm" | "balanced" | "fast";
  intro: string;
  outro: string;
  createdAt: string;
}

/**
 * Maximum JSON envelope accepted by import. Exports stay below this bound by
 * excluding media they cannot carry instead of producing an unimportable file.
 */
export const BACKUP_BUNDLE_MAX_BYTES = 32 * 1024 * 1024;

export interface BackupMediaReference {
  id: string;
  source: "scene-asset" | "product-logo";
  kind: "image" | "video" | "audio";
  contentType: string;
  byteSize: number;
  sha256: string;
  /** Null when the object was unreadable or too large for the bundle budget. */
  dataBase64: string | null;
  included: boolean;
}

export interface BackupLongFormPlan {
  outline: string;
  continuityNotes: string;
  chapters: LongFormChapter[];
  outlineApproved: boolean;
  status: LongFormPlanStatus;
  totalDurationSeconds: number;
  assembledAt: string | null;
  manifestHash: string | null;
  /** Absent in backups created before the real provider slice. */
  demo?: boolean;
}

export interface BackupBundle {
  schemaVersion: 1;
  exportedAt: string;
  /** Covers the project and long-form plan; pre-Phase 18 backups use the project-only form. */
  checksum: string;
  appVersion: string;
  project: {
    title: string;
    projectType: "story" | "product-ad" | "repurpose";
    schemaVersion: number;
    document: Record<string, unknown>;
  };
  media: BackupMediaReference[];
  mediaBytesIncluded: boolean;
  /** Phase 18 plan content. Absent in backups created before long-form support. */
  longForm?: BackupLongFormPlan | null;
  warnings: string[];
}

export type TeamRole = "admin" | "editor" | "reviewer";

export type InvitationEmailDelivery = "sent" | "not_configured" | "failed";

export interface TeamMember {
  id: string;
  email: string;
  role: TeamRole;
  status: "active" | "invited" | "revoked";
  invitedAt: string;
  expiresAt: string | null;
}

export interface ProjectComment {
  id: string;
  projectId: string;
  body: string;
  authorRole: "owner" | TeamRole;
  fingerprint: string;
  reviewStatus: "open" | "resolved";
  createdAt: string;
}

export interface ProjectApproval {
  id: string;
  projectId: string;
  fingerprint: string;
  approvedAt: string;
}

export interface ProjectApprovalState {
  /** Fingerprint of the project content as it exists now. */
  currentFingerprint: string;
  /** The most recent approval, even if it was for an earlier fingerprint. */
  approval: ProjectApproval | null;
}

export interface FormatPlan {
  id: string;
  projectId: string;
  format: "vertical" | "square" | "horizontal";
  aspectRatio: "9:16" | "1:1" | "16:9";
  width: number;
  height: number;
  scenePlans: {
    sceneId: string;
    crop: "center";
    textMaxChars: number;
    productVisible: boolean;
  }[];
  warnings: string[];
  fingerprint: string;
  createdAt: string;
}

export interface LanguageVariant {
  id: string;
  projectId: string;
  language: string;
  translator: "fake";
  voice: string;
  originalPreserved: true;
  scenes: { sceneId: string; text: string; timingSeconds: number }[];
  glossary: string[];
  warnings: string[];
  createdAt: string;
}

export interface PublishingAccount {
  id: string;
  provider: "fake";
  accountRef: string;
  displayName: string;
  scopes: string[];
  connectedAt: string;
}

export interface YouTubeConnectionStatus {
  connected: boolean;
  channel: { id: string; title: string } | null;
  scopes: string[];
  expiresAt: string | null;
  needsReauth: boolean;
  revocationPending: boolean;
}

/** Why automatic reconciliation stopped; each names the owner's next action. */
export type PublicationTerminalReason =
  | "reauth"
  | "connect"
  | "channel-changed"
  | "multiple";

export interface Publication {
  id: string;
  projectId: string;
  accountId: string;
  title: string;
  description: string;
  visibility: "private" | "unlisted" | "public";
  scheduledAt: string;
  timezone: string;
  projectVersion: number;
  renderFingerprint: string;
  status: "draft" | "published" | "ambiguous" | "canceled";
  providerPostId: string | null;
  providerUrl: string | null;
  confirmedAt: string | null;
  /** False only for a publication confirmed by a live provider. */
  demo: boolean;
  /** Automatic reconciliation state; zeroed once the outcome is known. */
  reconcileAttempts: number;
  reconcileNextAttemptAt: string | null;
  reconcileNotifiedAt: string | null;
  /** Set when automatic reconciliation stopped for a reason retrying cannot fix. */
  reconcileTerminalReason: PublicationTerminalReason | null;
  /**
   * Set when the owner released a linked video. Automatic checks stay paused
   * until the owner reconciles or publishes again, so the sweep cannot attach
   * the same released upload back to this publication.
   */
  reconcilePausedAt: string | null;
}

/** The draft metadata the project owner can correct before confirmation. */
export interface PublicationDraftUpdate {
  title: string;
  visibility: Publication["visibility"];
  scheduledAt: string;
  timezone: string;
}

export interface PublicationCandidate {
  videoId: string;
  title: string;
  publishedAt: string;
  url: string;
}

export interface AnalyticsObservation {
  metric: "views" | "likes" | "comments";
  value: number;
  definition: string;
  windowStart: string;
  windowEnd: string;
  observedAt: string;
  /** False only for a verified YouTube Analytics report. */
  demo: boolean;
}

export interface ApiKeyView {
  id: string;
  label: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ApiKeyCreated extends ApiKeyView {
  token: string;
  webhookSecret: string | null;
}

export interface PublicJob {
  id: string;
  projectId: string;
  kind: "render" | "clip" | "image";
  status: "succeeded";
  demo: true;
  result: { demo: true; message: string };
  webhook: {
    url: string;
    signature: string;
    status: "queued" | "retrying" | "delivered" | "failed";
    attempts: number;
    nextAttemptAt: string | null;
    deliveredAt: string | null;
    lastStatusCode: number | null;
    lastError: string | null;
  } | null;
  createdAt: string;
}

/**
 * One scene's removed asset references. The template keeps the slot count so a
 * new project knows how many empty media slots to fill without retaining any
 * private asset id.
 */
export interface StudioTemplateAssetSlot {
  /** Id of the scene inside the stored template snapshot. */
  sceneId: string;
  sceneHeading: string;
  /** Number of asset references stripped from that scene when it was captured. */
  count: number;
}

export interface StudioTemplate {
  id: string;
  name: string;
  projectType: "story" | "product-ad" | "repurpose";
  sceneCount: number;
  /** Revision of the sanitized snapshot; starts at 1 and advances on refresh. */
  version: number;
  /** Explicit empty asset slots the applied project must fill. */
  placeholderAssetSlots: StudioTemplateAssetSlot[];
  createdAt: string;
}
