import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { ApiError } from "./api-error";
import { isPrivateAddress, isUnsafeHostname } from "./host-safety";
import { defaultBriefFor, emptyDocument } from "../shared/project-defaults";
import {
  BACKUP_BUNDLE_MAX_BYTES,
  SHORT_FORM_MAX_SECONDS,
  SHORT_FORM_MIN_SECONDS,
} from "../shared/studio-contract";
import type {
  AnalyticsObservation,
  ApiKeyCreated,
  ApiKeyView,
  BackupBundle,
  BackupLongFormPlan,
  BrandRecipe,
  DiscoveryEvidence,
  DiscoveryFormat,
  DiscoveryIdea,
  DiscoveryPreferences,
  DiscoveryQuotaView,
  DiscoveryAccountView,
  DiscoveryStateResponse,
  FormatPlan,
  IdeaProjectDraft,
  LanguageVariant,
  ProjectApproval,
  ProjectApprovalState,
  ProjectComment,
  PublicJob,
  Publication,
  PublicationCandidate,
  PublishingAccount,
  StudioTemplate,
  StudioTemplateAssetSlot,
  TeamMember,
  TeamRole,
} from "../shared/studio-contract";
import {
  maximumBriefSeconds,
  minimumBriefSeconds,
  type ProjectDocumentV2,
  type ProjectRecord,
  type ProjectType,
} from "../shared/project-contract";
import type {
  LongFormChapter,
  LongFormEntitlement,
  LongFormNarration,
  LongFormPlan,
  LongFormPlanStatus,
  LongFormRender,
  LongFormSceneDraft,
} from "../shared/longform-contract";
import {
  LONG_FORM_LIMITS,
  LONG_FORM_TOTAL_MAX_SECONDS,
  parseLongFormAssembleInput,
  parseLongFormPlanInput,
  reviewLongFormChapter,
  parseLongFormVersionInput,
  type LongFormPlanData,
  type LongFormPlanLimits,
  type LongFormProduction,
} from "./longform";
import type { StudioKind, StudioRow, StudioStore } from "./studio-store";
import type { VideoExportService } from "./video-exports";
import { projectAccessContext } from "./project-access";
import type { ProjectAccessContext, ProjectAccessResolver } from "./project-access";
import type { IdeaDraft, StudioEvidenceMode, StudioProviders } from "./fake-studio";
import { withCorrelationToken } from "./publication-token";
import { sweepAmbiguousPublications } from "./publication-sweep";
import { matchesReconcileInput, youTubeVideoId } from "./youtube-reconcile";
import type { PublicationNoticeReason, PublicationSweepResult } from "./publication-sweep";
import type { YouTubeReconcileOutcome } from "./youtube-reconcile";

const SUPPORTED_LANGUAGES = ["es", "fr", "de", "ja"] as const;
const TEAM_ROLES: TeamRole[] = ["admin", "editor", "reviewer"];
const FORMAT_SPECS = {
  vertical: { aspectRatio: "9:16", width: 1080, height: 1920, textMaxChars: 40 },
  square: { aspectRatio: "1:1", width: 1080, height: 1080, textMaxChars: 60 },
  horizontal: { aspectRatio: "16:9", width: 1920, height: 1080, textMaxChars: 90 },
} as const;
/** A confirmation owns its draft for this long; an expired claim is ambiguous. */
const PUBLICATION_CLAIM_MS = 10 * 60_000;
/** Let a completed upload appear in the channel listing before declaring it absent. */
const PUBLICATION_RECONCILE_GRACE_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string, max = 500): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new ApiError(400, "INVALID_STUDIO_INPUT", `${field} must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

function optionalText(value: unknown, field: string, max = 500): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) {
    throw new ApiError(400, "INVALID_STUDIO_INPUT", `${field} must be a string of at most ${max} characters.`);
  }
  return value.trim();
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, "INVALID_STUDIO_INPUT", `${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new ApiError(400, "INVALID_STUDIO_INPUT", `${field} must be one of ${allowed.join(", ")}.`);
  }
  return value as T;
}

function stringList(value: unknown, field: string, maxItems: number, maxLength = 80): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new ApiError(400, "INVALID_STUDIO_INPUT", `${field} must be an array of at most ${maxItems} values.`);
  }
  return value.map((item, index) => text(item, `${field}[${index}]`, maxLength));
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

/** Stable fingerprint of the effective discovery preferences. */
export function discoveryPreferencesFingerprint(preferences: DiscoveryPreferences): string {
  return fingerprint(preferences);
}

/** Binds the restorable project state to one checksum for new exports. */
function backupChecksum(project: unknown, longForm: unknown): string {
  return fingerprint({ project, longForm: longForm ?? null });
}

function formatBackupLimit(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function defaultPreferences(): DiscoveryPreferences {
  return {
    niche: "",
    subniches: [],
    audience: "",
    region: "US",
    language: "en",
    platforms: ["youtube"],
    contentGoal: "educate",
    tone: "clear",
    shortFormDurationSeconds: SHORT_FORM_MIN_SECONDS,
    longFormDurationSeconds: 600,
    avoidTopics: [],
  };
}

function storedPreferencesFrom(value: unknown): DiscoveryPreferences {
  // Preferences saved on a wider plan may still hold a short-form value outside
  // the current 60-second range. Normalize that single field on read; writes
  // still reject it.
  if (isRecord(value) && typeof value.shortFormDurationSeconds === "number") {
    const clamped = Math.min(
      SHORT_FORM_MAX_SECONDS,
      Math.max(SHORT_FORM_MIN_SECONDS, value.shortFormDurationSeconds),
    );
    if (clamped !== value.shortFormDurationSeconds) {
      return preferencesFrom({ ...value, shortFormDurationSeconds: clamped });
    }
  }
  return preferencesFrom(value);
}

function preferencesFrom(value: unknown): DiscoveryPreferences {
  if (!isRecord(value)) {
    throw new ApiError(400, "INVALID_DISCOVERY_PREFERENCES", "Preferences must be a JSON object.");
  }
  return {
    niche: text(value.niche, "niche", 80),
    subniches: stringList(value.subniches, "subniches", 5, 60),
    audience: optionalText(value.audience, "audience", 160),
    region: text(value.region, "region", 32),
    language: text(value.language, "language", 16),
    platforms: stringList(value.platforms, "platforms", 5, 40),
    contentGoal: text(value.contentGoal, "contentGoal", 80),
    tone: text(value.tone, "tone", 80),
    shortFormDurationSeconds: integer(
      value.shortFormDurationSeconds,
      "shortFormDurationSeconds",
      SHORT_FORM_MIN_SECONDS,
      SHORT_FORM_MAX_SECONDS,
    ),
    longFormDurationSeconds: integer(value.longFormDurationSeconds, "longFormDurationSeconds", 120, 3600),
    avoidTopics: stringList(value.avoidTopics, "avoidTopics", 20, 100),
  };
}

/**
 * The summary a client accepted before creating a project from a card. A
 * body-less request keeps the legacy behavior and uses the idea's own fields;
 * a body is validated field by field so the stored project matches the
 * reviewed view exactly.
 */
function parseIdeaProjectDraft(
  input: unknown,
  idea: { title: string; angle: string; durationSeconds: number; outline: string[] },
  preferences: DiscoveryPreferences,
): IdeaProjectDraft {
  if (input === undefined) {
    return {
      title: idea.title,
      topic: idea.title,
      audience: preferences.audience,
      goal: preferences.contentGoal,
      tone: preferences.tone,
      durationSeconds: idea.durationSeconds,
      summary: idea.angle,
      outline: idea.outline,
    };
  }
  if (!isRecord(input)) {
    throw new ApiError(400, "INVALID_IDEA_PROJECT", "A project summary must be a JSON object.");
  }
  return {
    title: text(input.title, "project.title", 240),
    topic: text(input.topic, "project.topic", 240),
    audience: optionalText(input.audience, "project.audience", 500),
    goal: optionalText(input.goal, "project.goal", 120),
    tone: optionalText(input.tone, "project.tone", 120),
    durationSeconds: integer(input.durationSeconds, "project.durationSeconds", 15, 3600),
    summary: optionalText(input.summary, "project.summary", 1000),
    outline: stringList(input.outline, "project.outline", 20, 1000),
  };
}

function ideaFrom(row: StudioRow): DiscoveryIdea {
  const data = row.data;
  const format = data.format === "long" ? "long" : "short";
  const state =
    data.state === "saved" || data.state === "dismissed" || data.state === "used" ? data.state : "new";
  return {
    id: row.id,
    format,
    title: text(data.title, "idea.title", 240),
    hook: text(data.hook, "idea.hook", 500),
    angle: text(data.angle, "idea.angle", 1000),
    // Absence is null on the wire, not an empty string, so a client can tell
    // "the provider offered no audience fit" apart from a real value.
    audienceFit: optionalText(data.audienceFit, "idea.audienceFit", 500) || null,
    durationSeconds: integer(data.durationSeconds, "idea.durationSeconds", 15, 3600),
    contentGoal: optionalText(data.contentGoal, "idea.contentGoal", 120),
    prompt: text(data.prompt, "idea.prompt", 4000),
    outline: stringList(data.outline, "idea.outline", 20, 1000),
    evidenceIds: stringList(data.evidenceIds, "idea.evidenceIds", 20, 200),
    evidenceClass: data.evidenceClass === "demo" ? "demo" : "none",
    limitations: stringList(data.limitations, "idea.limitations", 10, 500),
    state,
    projectId: typeof data.projectId === "string" ? data.projectId : null,
    createdAt: row.createdAt,
    demo: data.demo !== false,
  };
}

function evidenceFrom(row: StudioRow): DiscoveryEvidence {
  const data = row.data;
  return {
    id: typeof data.id === "string" ? data.id : row.id,
    provider: optionalText(data.provider, "evidence.provider", 80),
    sourceUrl: text(data.sourceUrl, "evidence.sourceUrl", 1000),
    sourceId: optionalText(data.sourceId, "evidence.sourceId", 200),
    title: text(data.title, "evidence.title", 500),
    publishedAt: typeof data.publishedAt === "string" ? data.publishedAt : null,
    retrievedAt: text(data.retrievedAt, "evidence.retrievedAt", 80),
    region: optionalText(data.region, "evidence.region", 32),
    language: optionalText(data.language, "evidence.language", 16),
    metrics: isRecord(data.metrics) ? (data.metrics as Record<string, number>) : {},
    metricObservedAt: typeof data.metricObservedAt === "string" ? data.metricObservedAt : null,
    expiresAt: text(data.expiresAt, "evidence.expiresAt", 80),
    demo: data.demo !== false,
  };
}

function evidenceIsFresh(row: StudioRow, at: number): boolean {
  if (typeof row.data.expiresAt !== "string") return false;
  const expiresAt = Date.parse(row.data.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > at;
}

/**
 * A response is demo when any displayed layer is demo, or when there is no
 * batch to describe. An empty response is not evidence that a live provider ran.
 */
function isDemoBatch(ideas: DiscoveryIdea[], evidence: DiscoveryEvidence[]): boolean {
  if (ideas.length === 0 || evidence.length === 0) return true;
  return ideas.some((idea) => idea.demo) || evidence.some((item) => item.demo);
}

export interface BackupMediaAdapter {
  read(
    ownerId: string,
    projectId: string,
    mediaId: string,
    maxBytes?: number,
  ): Promise<{
    kind: "image" | "video" | "audio";
    contentType: string;
    byteSize: number;
    sha256: string;
    /** Null when the object is larger than maxBytes; it is never encoded. */
    dataBase64: string | null;
  } | null>;
  write(
    ownerId: string,
    projectId: string,
    media: {
      kind: "image" | "video" | "audio";
      contentType: string;
      byteSize: number;
      sha256: string;
      dataBase64: string;
    },
  ): Promise<string>;
}

export interface StudioPublicationChannel {
  id: string;
  title: string;
}

export interface StudioPublicationDeps {
  videoExports: Pick<VideoExportService, "list" | "playback">;
  accessToken(ownerId: string): Promise<string>;
  /** The channel the current token belongs to; reconcile refuses another one. */
  channel(ownerId: string): Promise<StudioPublicationChannel>;
}

export interface PublicationReconciliation {
  publication: Publication;
  /** `not-uploaded` is returned only after the owner explicitly confirms it. */
  reconciled: "published" | "not-uploaded";
}

export interface BackupImportResult {
  project: ProjectRecord;
  warnings: string[];
}

export type InvitationActor = {
  id: string;
  email?: string;
  emailVerified?: boolean;
};

export type DiscoveryRefreshAction = "all" | "ideas" | "evidence";

export function isDiscoveryRefreshAction(value: unknown): value is DiscoveryRefreshAction {
  return value === "all" || value === "ideas" || value === "evidence";
}

export interface StudioService {
  preferences(ownerId: string): Promise<DiscoveryPreferences | null>;
  putPreferences(ownerId: string, input: unknown): Promise<DiscoveryPreferences>;
  discover(ownerId: string, format: DiscoveryFormat): Promise<DiscoveryStateResponse>;
  refresh(
    ownerId: string,
    format: DiscoveryFormat,
    action?: DiscoveryRefreshAction,
  ): Promise<DiscoveryStateResponse>;
  savedIdeas(ownerId: string): Promise<DiscoveryIdea[]>;
  feedback(ownerId: string, ideaId: string, input: unknown): Promise<DiscoveryIdea>;
  replaceIdea(ownerId: string, ideaId: string): Promise<DiscoveryIdea>;
  createProjectFromIdea(
    ownerId: string,
    ideaId: string,
    draft?: unknown,
  ): Promise<{ project: ProjectRecord; idea: DiscoveryIdea }>;
  brands(ownerId: string): Promise<BrandRecipe[]>;
  createBrand(ownerId: string, input: unknown): Promise<BrandRecipe>;
  deleteBrand(ownerId: string, id: string): Promise<void>;
  exportBackup(access: ProjectAccessContext, projectId: string): Promise<BackupBundle>;
  importBackup(ownerId: string, input: unknown): Promise<BackupImportResult>;
  team(ownerId: string): Promise<TeamMember[]>;
  invite(ownerId: string, input: unknown): Promise<TeamMember & { inviteToken: string }>;
  acceptInvitation(
    actor: InvitationActor,
    input: unknown,
  ): Promise<{ workspaceOwnerId: string; member: TeamMember }>;
  revokeMember(ownerId: string, id: string): Promise<void>;
  comments(access: ProjectAccessContext, projectId: string): Promise<ProjectComment[]>;
  addComment(access: ProjectAccessContext, projectId: string, input: unknown): Promise<ProjectComment>;
  approvalState(access: ProjectAccessContext, projectId: string): Promise<ProjectApprovalState>;
  approve(access: ProjectAccessContext, projectId: string, input: unknown): Promise<ProjectApproval>;
  formats(access: ProjectAccessContext, projectId: string): Promise<FormatPlan[]>;
  planFormat(access: ProjectAccessContext, projectId: string, input: unknown): Promise<FormatPlan>;
  languages(access: ProjectAccessContext, projectId: string): Promise<LanguageVariant[]>;
  createLanguage(access: ProjectAccessContext, projectId: string, input: unknown): Promise<LanguageVariant>;
  longForm(access: ProjectAccessContext, projectId: string): Promise<LongFormPlan | null>;
  longFormEntitlement(
    access: ProjectAccessContext,
    projectId: string,
  ): Promise<{ entitlement: LongFormEntitlement; callerOwnsProject: boolean }>;
  planLongForm(access: ProjectAccessContext, projectId: string, input: unknown): Promise<LongFormPlan>;
  approveLongForm(access: ProjectAccessContext, projectId: string, input: unknown): Promise<LongFormPlan>;
  generateLongFormChapter(
    access: ProjectAccessContext,
    projectId: string,
    chapterId: string,
    input: unknown,
  ): Promise<LongFormPlan>;
  reviewLongFormChapter(
    access: ProjectAccessContext,
    projectId: string,
    chapterId: string,
    input: unknown,
  ): Promise<LongFormPlan>;
  assembleLongForm(access: ProjectAccessContext, projectId: string, input: unknown): Promise<LongFormPlan>;
  publishingAccounts(ownerId: string): Promise<PublishingAccount[]>;
  connectAccount(ownerId: string, input: unknown): Promise<PublishingAccount>;
  publications(ownerId: string): Promise<Publication[]>;
  draftPublication(accessForProject: ProjectAccessResolver, input: unknown): Promise<Publication>;
  updatePublicationDraft(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<Publication>;
  cancelPublicationDraft(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<Publication>;
  confirmPublication(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    input: unknown,
  ): Promise<Publication>;
  reconcilePublication(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    input?: unknown,
  ): Promise<PublicationReconciliation>;
  /** Matching channel uploads the owner can attach to an ambiguous publication. */
  publicationCandidates(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<PublicationCandidate[]>;
  /** Unlinks a mistakenly attached live video so the intended publication can claim it. */
  releasePublicationVideo(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<Publication>;
  /** Auto-reconciles due ambiguous publications and notices expiries. */
  sweepPublications(limit?: number): Promise<PublicationSweepResult>;
  analytics(ownerId: string, id: string): Promise<AnalyticsObservation[]>;
  apiKeys(ownerId: string): Promise<ApiKeyView[]>;
  createApiKey(ownerId: string, input: unknown): Promise<ApiKeyCreated>;
  revokeApiKey(ownerId: string, id: string): Promise<void>;
  verifyApiToken(token: string): Promise<{
    ownerId: string;
    scopes: string[];
    apiKeyId: string;
    dailyQuota: number;
  }>;
  createPublicJob(
    access: ProjectAccessContext,
    apiKeyId: string,
    input: unknown,
    dailyQuota: number,
  ): Promise<PublicJob>;
  getPublicJob(ownerId: string, id: string): Promise<PublicJob>;
  templates(ownerId: string): Promise<StudioTemplate[]>;
  createTemplate(accessForProject: ProjectAccessResolver, input: unknown): Promise<StudioTemplate>;
  refreshTemplate(
    accessForProject: ProjectAccessResolver,
    id: string,
    input: unknown,
  ): Promise<StudioTemplate>;
  applyTemplate(ownerId: string, id: string): Promise<ProjectRecord>;
}

export function createStudioService(input: {
  store: StudioStore;
  projects: {
    get(ownerId: string, projectId: string): Promise<ProjectRecord>;
    create(ownerId: string, write: { projectType: ProjectType; title: string; document: ProjectDocumentV2 }): Promise<ProjectRecord>;
    update(
      ownerId: string,
      projectId: string,
      update: { title: string; document: ProjectDocumentV2; version: number },
    ): Promise<ProjectRecord>;
    remove(ownerId: string, projectId: string): Promise<void>;
    /** Workspace owners whose shared publications this actor may see. */
    workspacesFor?(userId: string): Promise<string[]>;
  };
  /** Raw owner-scoped projects for public API keys, which never resolve memberships. */
  ownerProjects: {
    get(ownerId: string, projectId: string): Promise<ProjectRecord>;
  };
  providers: StudioProviders;
  longFormProduction: LongFormProduction;
  /** Duration/chapter bounds for a long-form plan request. */
  longFormLimits?: LongFormPlanLimits;
  /** Plan-tier gate for creating or generating long-form content. */
  assertLongFormAllowed?: (ownerId: string) => Promise<void>;
  /** The project owner's plan projection for the long-form panel. */
  longFormEntitlement: (ownerId: string) => Promise<LongFormEntitlement>;
  backupMedia?: BackupMediaAdapter;
  /** Bounds the whole JSON envelope; import refuses anything larger. */
  backupMaxBytes?: number;
  /** Render lookup and channel token used only when the publisher is live. */
  publication?: StudioPublicationDeps;
  /** One notice per publication that automatic reconciliation could not settle. */
  notifyPublicationUnresolved?: (input: {
    ownerId: string;
    publication: Publication;
    reason: PublicationNoticeReason;
  }) => Promise<void>;
  now?: () => number;
}): StudioService {
  const now = input.now ?? (() => Date.now());
  const backupMaxBytes = input.backupMaxBytes ?? BACKUP_BUNDLE_MAX_BYTES;
  // A restored plan must satisfy the same duration bounds as a new plan request.
  const longFormMinimumSeconds = input.longFormLimits?.targetDurationMin ?? LONG_FORM_LIMITS.targetDurationMin;
  const longFormMaximumSeconds = input.longFormLimits?.targetDurationMax ?? LONG_FORM_LIMITS.targetDurationMax;
  const stamp = (): string => new Date(now()).toISOString();

  // Quota visibility must never make discovery unreadable. A ledger read
  // failure is reported as unknown while the page still renders.
  async function quotaView(): Promise<DiscoveryQuotaView> {
    try {
      return await input.providers.discoveryQuota(now());
    } catch {
      return {
        status: "unavailable",
        day: null,
        buckets: [],
        batchCost: { search: 1, units: 1 },
        refreshCost: { search: 0, units: 1 },
        canRefresh: false,
        canRefreshSaved: false,
        reason: "ledger-unavailable",
      };
    }
  }

  async function accountView(ownerId: string): Promise<DiscoveryAccountView | null> {
    try {
      return await input.providers.discoveryAccount(ownerId, now());
    } catch {
      return null;
    }
  }

  async function list(ownerId: string, kind: StudioKind): Promise<StudioRow[]> {
    return input.store.list(ownerId, kind);
  }

  async function prefsRow(ownerId: string): Promise<StudioRow | null> {
    return input.store.findByKey(ownerId, "preference", "default");
  }

  async function currentPreferences(ownerId: string): Promise<DiscoveryPreferences | null> {
    const row = await prefsRow(ownerId);
    if (!row) return null;
    const preferences = row.data.preferences;
    return isRecord(preferences) ? storedPreferencesFrom(preferences) : null;
  }

  async function setPreferences(ownerId: string, preferences: DiscoveryPreferences): Promise<DiscoveryPreferences> {
    const row = await prefsRow(ownerId);
    if (row) {
      await input.store.update(ownerId, "preference", row.id, { preferences }, row.version);
    } else {
      await input.store.create(ownerId, "preference", "default", { preferences });
    }
    // A preference change must not delete saved ideas, but pending batches from
    // the old niche are marked stale so they cannot be presented as current.
    const nextFingerprint = discoveryPreferencesFingerprint(preferences);
    for (const batch of await list(ownerId, "idea_batch")) {
      if (batch.data.preferencesFingerprint !== nextFingerprint && batch.data.stale !== true) {
        try {
          await input.store.update(ownerId, "idea_batch", batch.id, { ...batch.data, stale: true }, batch.version);
        } catch {
          // A concurrent refresh already changed the batch; its own fingerprint
          // remains authoritative.
        }
      }
    }
    return preferences;
  }

  async function ideasFor(ownerId: string, batchId: string): Promise<DiscoveryIdea[]> {
    return (await list(ownerId, "idea"))
      .filter((row) => row.data.batchId === batchId)
      .sort((a, b) => String(a.data.index ?? 0).localeCompare(String(b.data.index ?? 0)))
      .map(ideaFrom);
  }

  async function evidenceFor(ownerId: string, ids: string[]): Promise<DiscoveryEvidence[]> {
    const at = now();
    const wanted = new Set(ids);
    return (await list(ownerId, "evidence"))
      .filter(
        (row) =>
          wanted.has(typeof row.data.id === "string" ? row.data.id : row.id) &&
          evidenceIsFresh(row, at),
      )
      .map(evidenceFrom);
  }

  async function storedEvidenceMode(
    ownerId: string,
    ids: string[],
  ): Promise<StudioEvidenceMode | null> {
    const wanted = new Set(ids);
    const rows = (await list(ownerId, "evidence")).filter((row) =>
      wanted.has(typeof row.data.id === "string" ? row.data.id : row.id),
    );
    if (rows.length === 0) return null;
    const modes = rows.map((row) => (row.data.demo === false ? "youtube" : "demo"));
    return modes.every((mode) => mode === modes[0]) ? modes[0]! : null;
  }

  function evidenceModeOf(evidence: DiscoveryEvidence[]): StudioEvidenceMode | null {
    if (evidence.length === 0) return null;
    if (evidence.every((item) => item.demo)) return "demo";
    if (evidence.every((item) => !item.demo)) return "youtube";
    return null;
  }

  async function storeIdeas(
    ownerId: string,
    batch: { id: string; format: DiscoveryFormat },
    drafts: IdeaDraft[],
  ): Promise<DiscoveryIdea[]> {
    const created: DiscoveryIdea[] = [];
    for (const [index, draft] of drafts.entries()) {
      const id = randomUUID();
      const row = await input.store.create(ownerId, "idea", id, {
        ...draft,
        id,
        batchId: batch.id,
        format: batch.format,
        index,
        state: "new",
        projectId: null,
        createdAt: stamp(),
      });
      created.push(ideaFrom(row));
    }
    return created;
  }

  async function storeEvidence(
    ownerId: string,
    drafts: DiscoveryEvidence[],
    at: number,
    forceRefresh: boolean,
  ): Promise<DiscoveryEvidence[]> {
    const evidence: DiscoveryEvidence[] = [];
    for (const draft of drafts) {
      const existing = await input.store.findByKey(ownerId, "evidence", draft.id);
      if (existing && !forceRefresh && evidenceIsFresh(existing, at)) {
        evidence.push(evidenceFrom(existing));
        continue;
      }
      if (existing) {
        // A refreshed or expired row is updated in place so the citation id
        // stays stable across a saved-ID refresh.
        const updated = await input.store.update(
          ownerId,
          "evidence",
          existing.id,
          { ...draft, id: draft.id },
          existing.version,
        );
        evidence.push(evidenceFrom(updated));
        continue;
      }
      const row = await input.store.create(ownerId, "evidence", draft.id, { ...draft, id: draft.id });
      evidence.push(evidenceFrom(row));
    }
    return evidence;
  }

/** Function words that carry no topic signal when two cards are compared. */
const IDEA_COMPARE_STOPWORDS = new Set([
  "a", "about", "after", "again", "all", "also", "an", "and", "any", "are", "as", "at",
  "be", "because", "been", "before", "being", "both", "but", "by",
  "can", "could", "did", "do", "does",
  "each", "even", "ever", "every",
  "for", "from", "had", "has", "have", "having", "he", "her", "here", "hers", "him", "his", "how",
  "i", "if", "in", "into", "is", "it", "its", "just",
  "may", "me", "might", "more", "most", "much", "must", "my",
  "of", "on", "once", "only", "or", "other", "our", "ours", "out", "over",
  "same", "she", "should", "since", "so", "some", "still", "such",
  "than", "that", "the", "their", "theirs", "them", "then", "there", "these", "they",
  "this", "those", "through", "to", "too", "under", "until", "up", "us", "very",
  "was", "we", "were", "what", "when", "where", "which", "while", "who", "whom", "why",
  "will", "with", "would", "you", "your", "yours",
]);

/**
 * Scripts written without spaces between words. A whole Han or kana run would
 * otherwise be one token, so no rewording of a Japanese or Chinese card could
 * ever collide.
 */
const UNSPACED_SCRIPT_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

/**
 * The Latin diacritics NFKD splits off, so "café" and "cafe" compare equal.
 * Marks in other scripts carry meaning and are left alone.
 */
const LATIN_DIACRITICS = /[\u0300-\u036f]/g;

/**
 * A title or angle compared without case, accents, punctuation, or spacing
 * noise. Letters and digits from every script are kept: an ASCII-only class
 * reduces a Cyrillic, Arabic, or Japanese title to an empty key, so two such
 * cards could never collide and a refresh would hand them back forever. Han
 * and kana runs are split per character because they have no spaces to split
 * on; everything else keeps its whitespace-separated words.
 */
function normalizeIdeaText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(LATIN_DIACRITICS, "")
    .toLowerCase()
    .normalize("NFC")
    .replace(UNSPACED_SCRIPT_RUN, (run) => ` ${[...run].join(" ")} `)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The content words of a title or angle, in no particular order. */
function ideaContentWords(value: string): Set<string> {
  return new Set(
    normalizeIdeaText(value)
      .split(" ")
      .filter((word) => word.length > 0 && !IDEA_COMPARE_STOPWORDS.has(word)),
  );
}

function sharedIdeaWords(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared;
}

/**
 * A title is a near-duplicate when its normalized text matches, or at least
 * 80% of the shorter title's content words appear in the longer one with three
 * shared words as the floor. A niche suffix, reordered words, or a light
 * rewording collide; two different subjects that share a generic word do not.
 */
function titleIsNearDuplicate(left: string, right: string): boolean {
  const leftKey = normalizeIdeaText(left);
  const rightKey = normalizeIdeaText(right);
  if (leftKey.length === 0 || rightKey.length === 0) return false;
  if (leftKey === rightKey) return true;
  const leftWords = ideaContentWords(left);
  const rightWords = ideaContentWords(right);
  const shared = sharedIdeaWords(leftWords, rightWords);
  if (shared < 3) return false;
  return shared / Math.min(leftWords.size, rightWords.size) >= 0.8;
}

/**
 * An angle is a near-duplicate when its normalized text matches, or its
 * content words overlap by at least 80% (Jaccard). Angles are longer and often
 * share a sentence opening, so overlap is measured against the union rather
 * than the shorter text.
 */
function angleIsNearDuplicate(left: string, right: string): boolean {
  const leftKey = normalizeIdeaText(left);
  const rightKey = normalizeIdeaText(right);
  if (leftKey.length === 0 || rightKey.length === 0) return false;
  if (leftKey === rightKey) return true;
  const leftWords = ideaContentWords(left);
  const rightWords = ideaContentWords(right);
  const shared = sharedIdeaWords(leftWords, rightWords);
  if (shared < 3) return false;
  return shared / (leftWords.size + rightWords.size - shared) >= 0.8;
}

/** What a card said, kept so a later batch can compare against it. */
interface IdeaSignature {
  title: string;
  angle: string;
}

function ideaRepeats(
  draft: { title: string; angle: string },
  recent: readonly IdeaSignature[],
): boolean {
  return recent.some(
    (item) =>
      titleIsNearDuplicate(draft.title, item.title) ||
      angleIsNearDuplicate(draft.angle, item.angle),
  );
}

/**
 * Titles and angles from the newest two batches for the same format and
 * preferences. Dedupe is a window, not all history: a card may return much
 * later, but never straight after it was shown. A preference change marks the
 * old batches stale and changes the fingerprint, so a new niche is not
 * compared against the old one's wording; short and long cards are shown in
 * separate tabs, so they keep separate windows too.
 */
async function recentIdeaSignatures(
  ownerId: string,
  preferencesFingerprint: string,
  format: DiscoveryFormat,
): Promise<IdeaSignature[]> {
  const batches = (await list(ownerId, "idea_batch"))
    .filter(
      (row) =>
        row.data.format === format &&
        row.data.preferencesFingerprint === preferencesFingerprint,
    )
    .slice()
    .sort((a, b) => String(b.data.createdAt ?? "").localeCompare(String(a.data.createdAt ?? "")))
    .slice(0, 2);
  if (batches.length === 0) return [];
  const wanted = new Set(
    batches.map((row) => (typeof row.data.id === "string" ? row.data.id : row.id)),
  );
  return (await list(ownerId, "idea"))
    .filter((row) => wanted.has(String(row.data.batchId ?? "")))
    .map((row) => ({
      title: typeof row.data.title === "string" ? row.data.title : "",
      angle: typeof row.data.angle === "string" ? row.data.angle : "",
    }))
    .filter((item) => item.title.length > 0 || item.angle.length > 0);
}

  async function createIdeaBatch(
    ownerId: string,
    preferences: DiscoveryPreferences,
    format: DiscoveryFormat,
    evidence: DiscoveryEvidence[],
  ): Promise<{ ideas: DiscoveryIdea[]; evidence: DiscoveryEvidence[] }> {
    if (evidence.length === 0) {
      throw new ApiError(
        503,
        "DISCOVERY_EVIDENCE_EMPTY",
        "No usable evidence was returned, so no idea batch was created. Try again later.",
      );
    }
    const preferencesFingerprint = discoveryPreferencesFingerprint(preferences);
    const batchId = randomUUID();
    // A new batch must not hand back the cards the account just saw. The
    // provider receives the recent titles and angles as avoided material, and
    // its output is filtered again on normalized and near-duplicate titles and
    // angles so case, punctuation, a niche suffix, or a light rewording cannot
    // slip a repeat through.
    const recent = await recentIdeaSignatures(ownerId, preferencesFingerprint, format);
    const drafts = await input.providers.ideas({
      preferences,
      evidence,
      format,
      count: 6,
      avoid: [
        ...new Set([
          ...preferences.avoidTopics,
          ...recent.map((item) => item.title).filter((title) => title.length > 0),
        ]),
      ].slice(0, 40),
      avoidAngles: [
        ...new Set(recent.map((item) => item.angle).filter((angle) => angle.length > 0)),
      ].slice(0, 40),
    });
    // The provider is told what was recently shown, but a model can still
    // reword a card. Compare normalized titles and angles here as the
    // enforcement point, including duplicates within this batch.
    const seen: IdeaSignature[] = [...recent];
    const distinct = drafts.filter((draft) => {
      if (ideaRepeats(draft, seen)) return false;
      seen.push({ title: draft.title, angle: draft.angle });
      return true;
    });
    if (distinct.length === 0) {
      throw new ApiError(
        409,
        "DISCOVERY_IDEAS_REPEATED",
        "Every generated idea repeated a title or angle from the last two batches, so no new batch was saved. Update the trend data or change the niche, then generate again.",
      );
    }
    await input.store.create(ownerId, "idea_batch", batchId, {
      id: batchId,
      format,
      preferencesFingerprint,
      createdAt: stamp(),
      stale: false,
    });
    return { ideas: await storeIdeas(ownerId, { id: batchId, format }, distinct), evidence };
  }

  async function generateBatch(ownerId: string, preferences: DiscoveryPreferences, format: DiscoveryFormat): Promise<{
    ideas: DiscoveryIdea[];
    evidence: DiscoveryEvidence[];
  }> {
    const at = now();
    const evidenceDrafts = await input.providers.evidence(ownerId, preferences, at);
    const evidence = await storeEvidence(ownerId, evidenceDrafts, at, false);
    return createIdeaBatch(ownerId, preferences, format, evidence);
  }

  async function currentBatch(
    ownerId: string,
    preferences: DiscoveryPreferences,
    format: DiscoveryFormat,
  ): Promise<StudioRow | null> {
    const preferencesFingerprint = discoveryPreferencesFingerprint(preferences);
    return (await list(ownerId, "idea_batch")).find(
      (row) =>
        row.data.format === format &&
        row.data.stale !== true &&
        row.data.preferencesFingerprint === preferencesFingerprint,
    ) ?? null;
  }

  async function discover(ownerId: string, format: DiscoveryFormat): Promise<DiscoveryStateResponse> {
    const preferences = await currentPreferences(ownerId);
    if (!preferences) {
      return {
        ok: true,
        demo: isDemoBatch([], []),
        preferences: null,
        format,
        ideas: [],
        evidence: [],
        needsPreferences: true,
        needsBatch: false,
        savedBatch: false,
        staleBatch: false,
        account: await accountView(ownerId),
        quota: await quotaView(),
      };
    }
    const preferencesFingerprint = discoveryPreferencesFingerprint(preferences);
    const batches = await list(ownerId, "idea_batch");
    let savedBatch = false;
    const current = batches.find(
      (row) =>
        row.data.format === format &&
        row.data.stale !== true &&
        row.data.preferencesFingerprint === preferencesFingerprint,
    );
    if (current) {
      // Ideas store the batch data id, which is not the studio record row id.
      const batchId = typeof current.data.id === "string" ? current.data.id : current.id;
      const ideas = await ideasFor(ownerId, batchId);
      const citedIds = [...new Set(ideas.flatMap((idea) => idea.evidenceIds))];
      const storedMode = await storedEvidenceMode(ownerId, citedIds);
      savedBatch =
        ideas.length > 0 &&
        citedIds.length > 0 &&
        storedMode === input.providers.evidenceMode;
      const evidence = await evidenceFor(ownerId, citedIds);
      // A valid current batch returns its cards. Expired or missing evidence
      // makes the GET report needsBatch; it never regenerates or retires rows.
      if (ideas.length > 0 && evidence.length === citedIds.length) {
        return {
          ok: true,
          demo: isDemoBatch(ideas, evidence),
          preferences,
          format,
          ideas,
          evidence,
          needsPreferences: false,
          needsBatch: false,
          savedBatch: true,
          staleBatch: false,
          account: await accountView(ownerId),
          quota: await quotaView(),
        };
      }
    }
    // GET is read-only. An absent, expired, or incomplete batch waits for the
    // refresh route instead of spending provider quota here.
    return {
      ok: true,
      demo: isDemoBatch([], []),
      preferences,
      format,
      ideas: [],
      evidence: [],
      needsPreferences: false,
      needsBatch: true,
      savedBatch,
      staleBatch: Boolean(current) || batches.some((row) => row.data.stale === true),
      account: await accountView(ownerId),
      quota: await quotaView(),
    };
  }

  async function refresh(
    ownerId: string,
    format: DiscoveryFormat,
    action: DiscoveryRefreshAction = "all",
  ): Promise<DiscoveryStateResponse> {
    const preferences = await currentPreferences(ownerId);
    if (!preferences) throw new ApiError(400, "DISCOVERY_PREFERENCES_REQUIRED", "Set preferences before generating ideas.");
    const current = await currentBatch(ownerId, preferences, format);
    const currentBatchId = current
      ? typeof current.data.id === "string"
        ? current.data.id
        : current.id
      : null;
    const currentIdeas = currentBatchId ? await ideasFor(ownerId, currentBatchId) : [];
    const savedIds = [...new Set(currentIdeas.flatMap((idea) => idea.evidenceIds))];
    const storedMode = savedIds.length > 0 ? await storedEvidenceMode(ownerId, savedIds) : null;
    // A saved-id refresh is only valid for evidence this bundle can re-read:
    // the ids came from the same provider mode the deployment now runs.
    const canReuseSaved =
      currentIdeas.length > 0 &&
      savedIds.length > 0 &&
      storedMode === input.providers.evidenceMode;

    const state = async (
      ideas: DiscoveryIdea[],
      evidence: DiscoveryEvidence[],
      staleBatch: boolean,
    ): Promise<DiscoveryStateResponse> => ({
      ok: true,
      demo: isDemoBatch(ideas, evidence),
      preferences,
      format,
      ideas,
      evidence,
      needsPreferences: false,
      needsBatch: false,
      savedBatch: evidenceModeOf(evidence) === input.providers.evidenceMode,
      staleBatch,
      account: await accountView(ownerId),
      quota: await quotaView(),
    });
    const retireCurrent = async (): Promise<void> => {
      if (!current) return;
      // Keep the old cards saved but stop presenting their batch as current.
      // A concurrent refresh may already have done this; either way the new
      // batch is the newest record and becomes current.
      await input.store
        .update(ownerId, "idea_batch", current.id, { ...current.data, stale: true }, current.version)
        .catch(() => undefined);
    };

    // "Update trend data" re-reads the sources the cards already cite and
    // keeps those cards: no new batch is written, so every citation id stays
    // stable and the cards cannot silently change meaning.
    if (action === "evidence" && canReuseSaved) {
      const at = now();
      const drafts = await input.providers.refreshEvidence(ownerId, savedIds, preferences, at);
      const evidence = await storeEvidence(ownerId, drafts, at, true);
      if (evidence.length > 0) {
        const refreshed = await evidenceFor(ownerId, savedIds);
        return state(currentIdeas, refreshed.length > 0 ? refreshed : evidence, false);
      }
      // Every saved source disappeared; the search below returns usable trend
      // data instead of an action that did nothing.
    }

    // "New ideas" builds the next batch from the evidence already stored, so
    // it makes no provider call and spends no discovery quota.
    if (action === "ideas" && canReuseSaved) {
      const evidence = await evidenceFor(ownerId, savedIds);
      if (evidence.length === savedIds.length) {
        const generated = await createIdeaBatch(ownerId, preferences, format, evidence);
        await retireCurrent();
        return state(generated.ideas, generated.evidence, true);
      }
      // Expired or missing evidence falls through to a new search batch.
    }

    // "all" is the pre-split behavior and the API default: refresh the saved
    // sources, then build the next batch from them.
    if (action === "all" && canReuseSaved) {
      const at = now();
      const drafts = await input.providers.refreshEvidence(ownerId, savedIds, preferences, at);
      const evidence = await storeEvidence(ownerId, drafts, at, true);
      if (evidence.length > 0) {
        const generated = await createIdeaBatch(ownerId, preferences, format, evidence);
        await retireCurrent();
        return state(generated.ideas, generated.evidence, true);
      }
      // The saved videos are gone or private. Fall through to a new search
      // rather than persisting an empty evidence batch.
    }

    const generated = await generateBatch(ownerId, preferences, format);
    await retireCurrent();
    return state(generated.ideas, generated.evidence, true);
  }

  async function ideaRow(ownerId: string, id: string): Promise<StudioRow> {
    const row = await input.store.get(ownerId, "idea", id);
    if (!row) throw new ApiError(404, "IDEA_NOT_FOUND", "No discovery idea with that id belongs to this account.");
    return row;
  }

  async function updateIdea(row: StudioRow, data: Record<string, unknown>): Promise<DiscoveryIdea> {
    return ideaFrom(await input.store.update(row.ownerId, "idea", row.id, data, row.version));
  }

  async function feedback(ownerId: string, id: string, body: unknown): Promise<DiscoveryIdea> {
    const row = await ideaRow(ownerId, id);
    if (!isRecord(body)) throw new ApiError(400, "INVALID_IDEA_FEEDBACK", "Feedback must be a JSON object.");
    const action = oneOf(body.action, "action", [
      "save",
      "more_like_this",
      "not_relevant",
      "already_covered",
      "too_similar",
      "avoid_topic",
    ] as const);
    const data: Record<string, unknown> = { ...row.data, lastFeedback: action, updatedAt: stamp() };
    if (action === "save") {
      data.state = "saved";
    } else if (action === "more_like_this") {
      data.moreLike = Number(row.data.moreLike ?? 0) + 1;
    } else {
      data.state = "dismissed";
    }
    if (action === "avoid_topic") {
      const preferences = await currentPreferences(ownerId);
      if (preferences) {
        const topic = String(row.data.title ?? "").slice(0, 100);
        await setPreferences(ownerId, {
          ...preferences,
          avoidTopics: [...new Set([...preferences.avoidTopics, topic])].slice(0, 20),
        });
      }
    }
    return updateIdea(row, data);
  }

  async function replaceIdea(ownerId: string, id: string): Promise<DiscoveryIdea> {
    const row = await ideaRow(ownerId, id);
    const preferences = await currentPreferences(ownerId);
    if (!preferences) throw new ApiError(400, "DISCOVERY_PREFERENCES_REQUIRED", "Set preferences before replacing ideas.");
    const format: DiscoveryFormat = row.data.format === "long" ? "long" : "short";
    const evidenceIds = [
      ...new Set(stringList(row.data.evidenceIds, "evidenceIds", 20, 200)),
    ];
    const evidence = await evidenceFor(ownerId, evidenceIds);
    if (evidence.length !== evidenceIds.length) {
      throw new ApiError(
        409,
        "EVIDENCE_EXPIRED",
        "The evidence for this idea has expired. Refresh the batch before replacing it.",
      );
    }
    const recent = await recentIdeaSignatures(
      ownerId,
      discoveryPreferencesFingerprint(preferences),
      format,
    );
    const drafts = await input.providers.ideas({
      preferences,
      evidence,
      format,
      count: 6,
      avoid: [
        ...new Set([
          ...preferences.avoidTopics,
          ...recent.map((item) => item.title).filter((title) => title.length > 0),
          String(row.data.title ?? ""),
        ]),
      ]
        .filter((title) => title.length > 0)
        .slice(0, 40),
      avoidAngles: [
        ...new Set([
          ...recent.map((item) => item.angle),
          typeof row.data.angle === "string" ? row.data.angle : "",
        ]),
      ]
        .filter((angle) => angle.length > 0)
        .slice(0, 40),
    });
    // The provider is told which titles and angles the account is looking at,
    // but a model can still reword one of them. The recent window includes this
    // batch, so the same normalized comparison a new batch uses also stops a
    // replacement from bringing back the card being replaced, one of its
    // siblings, or a card from the previous batch.
    const fresh = drafts.find((draft) => !ideaRepeats(draft, recent));
    if (!fresh) {
      throw new ApiError(
        409,
        "DISCOVERY_IDEAS_REPEATED",
        "Every replacement idea repeated a title or angle from the last two batches, so the card was not replaced. Update the trend data or change the niche, then try again.",
      );
    }
    const batchId = String(row.data.batchId ?? "");
    const created = await storeIdeas(ownerId, { id: batchId, format }, [fresh]);
    await input.store.update(ownerId, "idea", row.id, { ...row.data, state: "dismissed" }, row.version);
    return created[0];
  }

  async function createProjectFromIdea(
    ownerId: string,
    id: string,
    draftInput?: unknown,
  ): Promise<{ project: ProjectRecord; idea: DiscoveryIdea }> {
    const row = await ideaRow(ownerId, id);
    if (typeof row.data.projectId === "string") {
      return { project: await input.projects.get(ownerId, row.data.projectId), idea: ideaFrom(row) };
    }
    const preferences = await currentPreferences(ownerId);
    if (!preferences) throw new ApiError(400, "DISCOVERY_PREFERENCES_REQUIRED", "Set preferences before creating a project.");
    const ideaOutline = stringList(row.data.outline, "idea.outline", 20, 1000);
    if (ideaOutline.length === 0) throw new ApiError(422, "IDEA_OUTLINE_MISSING", "This idea has no outline to create scenes from.");
    const ideaFormat: DiscoveryFormat = row.data.format === "long" ? "long" : "short";
    const draft = parseIdeaProjectDraft(
      draftInput,
      {
        title: text(row.data.title, "idea.title", 240),
        angle: optionalText(row.data.angle, "idea.angle", 1000),
        durationSeconds: integer(row.data.durationSeconds, "idea.durationSeconds", 15, 3600),
        outline: ideaOutline,
      },
      preferences,
    );
    if (draft.outline.length === 0) {
      throw new ApiError(422, "IDEA_OUTLINE_MISSING", "A project summary needs at least one outline scene.");
    }
    const document = emptyDocument("story", ideaFormat);
    // New projects start at their format's floor. An accepted summary may be
    // longer than the brief allows, so clamp it to both bounds instead of
    // refusing the conversion. A linked project is returned above and is never
    // rewritten.
    const duration = Math.min(
      maximumBriefSeconds(ideaFormat),
      Math.max(minimumBriefSeconds(ideaFormat), draft.durationSeconds),
    );
    document.summary = draft.summary;
    document.brief = {
      ...defaultBriefFor("story"),
      topic: draft.topic,
      audience: draft.audience,
      goal: draft.goal,
      mode: "factual",
      format: ideaFormat,
      targetDurationSeconds: duration,
      tone: draft.tone,
    };
    document.scenes = draft.outline.map((body, index) => ({
      id: `scene-${randomUUID()}`,
      heading: `Scene ${index + 1}`,
      body,
      visualDirection: "",
      assetIds: [],
      onScreenText: "",
      durationSeconds: Math.max(1, Math.round((duration / draft.outline.length) * 10) / 10),
      approved: false,
      approvedFingerprint: null,
      locks: { narration: false, visualDirection: false, onScreenText: false, duration: false },
    }));
    const project = await input.projects.create(ownerId, {
      projectType: "story",
      title: draft.title.slice(0, 120),
      document,
    });
    const updated = await updateIdea(row, {
      ...row.data,
      state: "used",
      projectId: project.id,
      usedAt: stamp(),
    });
    return { project, idea: updated };
  }

  function brandFrom(row: StudioRow): BrandRecipe {
    const data = row.data;
    const colors = isRecord(data.colors) ? data.colors : {};
    const fonts = isRecord(data.fonts) ? data.fonts : {};
    const textStyles = isRecord(data.textStyles) ? data.textStyles : {};
    return {
      id: row.id,
      name: text(data.name, "brand.name", 100),
      fonts: {
        heading: optionalText(fonts.heading, "brand.fonts.heading", 80),
        body: optionalText(fonts.body, "brand.fonts.body", 80),
      },
      colors: {
        background: optionalText(colors.background, "brand.colors.background", 40),
        foreground: optionalText(colors.foreground, "brand.colors.foreground", 40),
        accent: optionalText(colors.accent, "brand.colors.accent", 40),
      },
      textStyles: {
        headline: optionalText(textStyles.headline, "brand.textStyles.headline", 200),
        caption: optionalText(textStyles.caption, "brand.textStyles.caption", 200),
      },
      narrationVoice: optionalText(data.narrationVoice, "brand.narrationVoice", 80),
      pacing: oneOf(data.pacing ?? "balanced", "brand.pacing", ["calm", "balanced", "fast"] as const),
      intro: optionalText(data.intro, "brand.intro", 500),
      outro: optionalText(data.outro, "brand.outro", 500),
      createdAt: row.createdAt,
    };
  }

  async function createBrand(ownerId: string, body: unknown): Promise<BrandRecipe> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_BRAND", "A brand recipe must be a JSON object.");
    const id = randomUUID();
    const row = await input.store.create(ownerId, "brand", id, {
      name: text(body.name, "name", 100),
      fonts: isRecord(body.fonts) ? body.fonts : {},
      colors: isRecord(body.colors) ? body.colors : {},
      textStyles: isRecord(body.textStyles) ? body.textStyles : {},
      narrationVoice: optionalText(body.narrationVoice, "narrationVoice", 80),
      pacing: oneOf(body.pacing ?? "balanced", "pacing", ["calm", "balanced", "fast"] as const),
      intro: optionalText(body.intro, "intro", 500),
      outro: optionalText(body.outro, "outro", 500),
      createdAt: stamp(),
    });
    return brandFrom(row);
  }

  async function exportBackup(access: ProjectAccessContext, projectId: string): Promise<BackupBundle> {
    access.require("read");
    const project = await input.projects.get(access.ownerId, projectId);
    const planRow = await longFormRow(access.ownerId, projectId);
    const longForm = planRow ? backupLongFormFromPlan(longFormFrom(planRow, project.version)) : null;
    const references: { id: string; source: BackupBundle["media"][number]["source"] }[] = [];
    for (const scene of project.document.scenes) {
      for (const assetId of scene.assetIds) references.push({ id: assetId, source: "scene-asset" });
    }
    if (project.document.productAd?.logoMediaId) {
      references.push({ id: project.document.productAd.logoMediaId, source: "product-logo" });
    }
    const uniqueReferences = [...new Map(references.map((item) => [item.id, item])).values()];
    const media: BackupBundle["media"] = [];
    const warnings: string[] = [];
    const readable = new Map<string, string>();
    // Leave room for base64 expansion and JSON punctuation. The adapter returns
    // metadata without bytes above this cap, so a large video is never encoded
    // only to be discarded by the envelope check below.
    const maxMediaBytes = Math.max(1, Math.floor((backupMaxBytes * 3) / 4) - 8 * 1024);
    for (const reference of uniqueReferences) {
      const bytes = input.backupMedia
        ? await input.backupMedia.read(access.ownerId, projectId, reference.id, maxMediaBytes).catch(() => null)
        : null;
      if (!bytes) {
        media.push({
          ...reference,
          kind: "image",
          contentType: "application/octet-stream",
          byteSize: 0,
          sha256: "",
          dataBase64: null,
          included: false,
        });
        warnings.push(`Media ${reference.id} could not be read; its bytes are not in this backup.`);
        continue;
      }
      media.push({
        ...reference,
        kind: bytes.kind,
        contentType: bytes.contentType,
        byteSize: bytes.byteSize,
        sha256: bytes.sha256,
        dataBase64: null,
        included: false,
      });
      if (bytes.dataBase64 === null) {
        warnings.push(`Media ${reference.id} is too large for the backup bundle limit; its bytes are not included.`);
      } else {
        readable.set(reference.id, bytes.dataBase64);
      }
    }
    const projectPart = {
      title: project.title,
      projectType: project.projectType,
      schemaVersion: project.schemaVersion,
      document: project.document as unknown as Record<string, unknown>,
    };
    const metadataBundle: BackupBundle = {
      schemaVersion: 1,
      exportedAt: stamp(),
      checksum: backupChecksum(projectPart, longForm),
      appVersion: "storyframe-fake-1",
      project: projectPart,
      media,
      mediaBytesIncluded: false,
      longForm,
      warnings: [...warnings],
    };
    const baselineBytes = Buffer.byteLength(JSON.stringify(metadataBundle));
    if (baselineBytes > backupMaxBytes) {
      throw new ApiError(
        413,
        "BACKUP_TOO_LARGE",
        `This project's metadata exceeds the ${formatBackupLimit(backupMaxBytes)} backup bundle limit.`,
      );
    }
    let includedBytes = 0;
    for (const entry of media) {
      const dataBase64 = readable.get(entry.id);
      if (dataBase64 === undefined) continue;
      // The margin covers warning text and punctuation added below; the final
      // serialized check is authoritative.
      if (baselineBytes + includedBytes + dataBase64.length + 512 <= backupMaxBytes) {
        entry.dataBase64 = dataBase64;
        entry.included = true;
        includedBytes += dataBase64.length;
      } else {
        warnings.push(`Media ${entry.id} is too large for the backup bundle limit; its bytes are not included.`);
      }
    }
    let bundle: BackupBundle;
    for (;;) {
      const excluded = media.filter((entry) => !entry.included).length;
      bundle = {
        schemaVersion: 1,
        exportedAt: metadataBundle.exportedAt,
        checksum: metadataBundle.checksum,
        appVersion: metadataBundle.appVersion,
        project: projectPart,
        media,
        mediaBytesIncluded: excluded === 0,
        longForm,
        warnings: [
          ...warnings,
          ...(longForm?.status === "assembled"
            ? [
                "The long-form plan is included, but its fake assembly manifest is cleared on import because it belongs to the source project.",
              ]
            : []),
          ...(excluded > 0
            ? [
                `This backup excludes ${excluded} media file${excluded === 1 ? "" : "s"}; importing it restores the project without those assets.`,
              ]
            : []),
          "Import creates a new project; it never overwrites an existing one.",
        ],
      };
      if (Buffer.byteLength(JSON.stringify(bundle)) <= backupMaxBytes) break;
      const largest = media
        .filter((entry) => entry.included)
        .sort((a, b) => (b.dataBase64?.length ?? 0) - (a.dataBase64?.length ?? 0))[0];
      if (!largest) {
        throw new ApiError(
          413,
          "BACKUP_TOO_LARGE",
          `This backup exceeds the ${formatBackupLimit(backupMaxBytes)} backup bundle limit.`,
        );
      }
      largest.included = false;
      largest.dataBase64 = null;
      warnings.push(`Media ${largest.id} is too large for the backup bundle limit; its bytes are not included.`);
    }
    return bundle;
  }

  function backupLongFormFromPlan(plan: LongFormPlan): BackupLongFormPlan {
    return {
      outline: plan.outline,
      continuityNotes: plan.continuityNotes,
      chapters: plan.chapters,
      outlineApproved: plan.outlineApproved,
      status: plan.status,
      totalDurationSeconds: plan.totalDurationSeconds,
      assembledAt: plan.assembledAt,
      manifestHash: plan.manifestHash,
      demo: plan.demo,
    };
  }

  /** The seconds a restored chapter contributes to the render timeline. */
  function backupChapterSeconds(chapter: LongFormChapter): number {
    return chapter.scenes.length > 0
      ? chapter.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0)
      : chapter.targetDurationSeconds;
  }

  /** Scales integer durations to `target`, keeping every entry at least one second. */
  function scaleDurations(values: readonly number[], target: number): number[] {
    if (values.length === 0) return [];
    const budget = Math.max(target, values.length);
    const total = values.reduce((sum, value) => sum + Math.max(1, value), 0);
    let remaining = budget;
    return values.map((value, index) => {
      if (index === values.length - 1) return remaining;
      const ceiling = remaining - (values.length - index - 1);
      const seconds = Math.min(
        ceiling,
        Math.max(1, Math.round((Math.max(1, value) / total) * budget)),
      );
      remaining -= seconds;
      return seconds;
    });
  }

  /**
   * The renderer builds a long-form movie from its chapter scenes, not from the
   * plan's declared total. Raise a below-floor restored timeline to the floor,
   * but reject an oversized one: shortening only the scene clock leaves the
   * reviewed narration text unchanged, so a real assembly would pay Deepgram
   * for audio that then overflows the shortened timeline.
   */
  function normalizeBackupChapterTimeline(
    chapters: LongFormChapter[],
    minimumSeconds: number,
    maximumSeconds: number,
  ): LongFormChapter[] {
    const timeline = chapters.reduce((sum, chapter) => sum + backupChapterSeconds(chapter), 0);
    if (timeline > maximumSeconds) {
      throw new ApiError(
        400,
        "INVALID_BACKUP",
        `The backup long-form scene timeline is ${timeline} seconds, above the ${maximumSeconds}-second plan maximum. Restore a shorter plan instead.`,
      );
    }
    if (timeline >= minimumSeconds) return chapters;
    const chapterTargets = scaleDurations(
      chapters.map((chapter) => backupChapterSeconds(chapter)),
      minimumSeconds,
    );
    return chapters.map((chapter, index) => {
      const target = chapterTargets[index] ?? 1;
      if (chapter.scenes.length === 0) return { ...chapter, targetDurationSeconds: target };
      const durations = scaleDurations(
        chapter.scenes.map((scene) => scene.durationSeconds),
        target,
      );
      return {
        ...chapter,
        targetDurationSeconds: durations.reduce((sum, seconds) => sum + seconds, 0),
        scenes: chapter.scenes.map((scene, sceneIndex) => ({
          ...scene,
          durationSeconds: durations[sceneIndex] ?? 1,
        })),
      };
    });
  }

  function parseBackupLongForm(
    value: unknown,
    minimumSeconds: number,
    maximumSeconds: number,
  ): BackupLongFormPlan | null {
    if (value === undefined || value === null) return null;
    if (!isRecord(value)) {
      throw new ApiError(400, "INVALID_BACKUP", "The backup long-form plan must be a JSON object.");
    }
    try {
      const chapters = normalizeBackupChapterTimeline(
        Array.isArray(value.chapters) ? value.chapters.map(longFormChapterFrom) : [],
        minimumSeconds,
        maximumSeconds,
      );
      if (chapters.length === 0) {
        throw new ApiError(400, "INVALID_BACKUP", "The backup long-form plan has no chapters.");
      }
      const declaredTotalSeconds = integer(
        value.totalDurationSeconds,
        "longForm.totalDurationSeconds",
        1,
        LONG_FORM_TOTAL_MAX_SECONDS,
      );
      const timelineSeconds = chapters.reduce(
        (sum, chapter) => sum + backupChapterSeconds(chapter),
        0,
      );
      const status: LongFormPlanStatus = oneOf(value.status, "longForm.status", [
        "draft",
        "approved",
        "assembled",
      ] as const);
      return {
        outline: text(value.outline, "longForm.outline", 2000),
        continuityNotes: optionalText(value.continuityNotes, "longForm.continuityNotes", 2000),
        chapters,
        outlineApproved: value.outlineApproved === true || status !== "draft",
        status,
        // A backup is just JSON: clamp an edited total toward the plan bounds
        // and raise a below-floor timeline. An oversized timeline was rejected
        // above instead of shortened, because its narration text is not
        // rescaled. The reader bound remains an outer safety net.
        totalDurationSeconds: Math.min(
          LONG_FORM_TOTAL_MAX_SECONDS,
          maximumSeconds,
          Math.max(minimumSeconds, declaredTotalSeconds, timelineSeconds),
        ),
        assembledAt: typeof value.assembledAt === "string" ? value.assembledAt : null,
        manifestHash: typeof value.manifestHash === "string" ? value.manifestHash : null,
        // Pre-real-slice backups contain only deterministic content.
        demo: value.demo === undefined ? true : value.demo === true,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        throw new ApiError(400, "INVALID_BACKUP", `Long-form backup is invalid: ${error.message}`);
      }
      throw error;
    }
  }

  async function restoreBackupLongForm(
    ownerId: string,
    projectId: string,
    projectVersion: number,
    plan: BackupLongFormPlan | null,
  ): Promise<void> {
    if (!plan) return;
    // The source project's fake assembly belongs to its own project id/version.
    // Restore the reviewed chapter content and approvals, but require assembly
    // to be run again against the new project.
    const assembled = plan.status === "assembled";
    const data: LongFormPlanData = {
      projectId,
      projectVersion,
      outline: plan.outline,
      continuityNotes: plan.continuityNotes,
      chapters: plan.chapters,
      outlineApproved: plan.outlineApproved,
      status: assembled ? "approved" : plan.status,
      totalDurationSeconds: plan.totalDurationSeconds,
      assembledAt: null,
      manifestHash: null,
      demo: plan.demo ?? true,
      narration: null,
      renderExportId: null,
    };
    await input.store.create(ownerId, "long_form", longFormKey(projectId), data as unknown as Record<string, unknown>);
  }

  function decodeBackupMedia(value: unknown): {
    kind: "image" | "video" | "audio";
    contentType: string;
    byteSize: number;
    sha256: string;
    dataBase64: string;
  } | null {
    if (!isRecord(value) || value.included !== true || typeof value.dataBase64 !== "string") return null;
    const kind = oneOf(value.kind, "media.kind", ["image", "video", "audio"] as const);
    const contentType = text(value.contentType, "media.contentType", 200);
    const byteSize = integer(value.byteSize, "media.byteSize", 0, 64 * 1024 * 1024);
    const sha256 = text(value.sha256, "media.sha256", 64);
    const dataBase64 = value.dataBase64;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(dataBase64) || dataBase64.length % 4 !== 0) {
      throw new ApiError(400, "INVALID_BACKUP", "Backup media is not valid base64.");
    }
    const bytes = Buffer.from(dataBase64, "base64");
    if (bytes.length !== byteSize) {
      throw new ApiError(400, "BACKUP_MEDIA_SIZE_MISMATCH", "Backup media size does not match its declared size.");
    }
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      throw new ApiError(400, "BACKUP_MEDIA_CHECKSUM_MISMATCH", "Backup media checksum does not match its bytes.");
    }
    return { kind, contentType, byteSize, sha256, dataBase64 };
  }

  function remapBackupDocument(
    document: ProjectDocumentV2,
    replacements: Map<string, string>,
  ): { document: ProjectDocumentV2; droppedSceneAssets: number; droppedLogo: boolean } {
    const remapped = JSON.parse(JSON.stringify(document)) as ProjectDocumentV2;
    let droppedSceneAssets = 0;
    for (const scene of remapped.scenes) {
      const before = scene.assetIds.length;
      scene.assetIds = scene.assetIds
        .map((id) => replacements.get(id))
        .filter((id): id is string => typeof id === "string");
      droppedSceneAssets += before - scene.assetIds.length;
    }
    let droppedLogo = false;
    if (remapped.productAd?.logoMediaId) {
      const logo = replacements.get(remapped.productAd.logoMediaId);
      if (logo) {
        remapped.productAd.logoMediaId = logo;
      } else {
        remapped.productAd.logoMediaId = null;
        droppedLogo = true;
      }
    }
    return { document: remapped, droppedSceneAssets, droppedLogo };
  }

  function addRestoreWarnings(
    warnings: string[],
    droppedSceneAssets: number,
    droppedLogo: boolean,
  ): void {
    if (droppedSceneAssets > 0) {
      warnings.push(
        `${droppedSceneAssets} scene asset reference${droppedSceneAssets === 1 ? "" : "s"} could not be restored because the media bytes were not in the backup.`,
      );
    }
    if (droppedLogo) {
      warnings.push("The product logo could not be restored because its media bytes were not in the backup.");
    }
  }

  async function importBackup(ownerId: string, body: unknown): Promise<BackupImportResult> {
    if (!isRecord(body) || body.schemaVersion !== 1 || !isRecord(body.project)) {
      throw new ApiError(400, "INVALID_BACKUP", "A schemaVersion 1 backup bundle is required.");
    }
    const projectPart = body.project;
    const checksumMatches = backupChecksum(projectPart, body.longForm) === body.checksum;
    // Exports made before long-form support have no `longForm` field and were
    // checked against the project alone. Keep accepting those downloaded files.
    const projectOnlyChecksumMatches =
      body.longForm === undefined && fingerprint(projectPart) === body.checksum;
    if (!checksumMatches && !projectOnlyChecksumMatches) {
      throw new ApiError(400, "BACKUP_CHECKSUM_MISMATCH", "The backup checksum does not match its project or long-form payload.");
    }
    const projectType = oneOf(projectPart.projectType, "projectType", ["story", "product-ad", "repurpose"] as const);
    const document = projectPart.document;
    if (!isRecord(document) || document.schemaVersion !== 2 || !Array.isArray(document.scenes)) {
      throw new ApiError(400, "INVALID_BACKUP", "The backup document is not schema version 2.");
    }
    const title = text(projectPart.title, "backup.title", 120);
    // Parse the long-form plan before decoding media or creating the project:
    // an invalid or oversized restore must fail without side effects.
    const longForm = parseBackupLongForm(
      body.longForm,
      longFormMinimumSeconds,
      longFormMaximumSeconds,
    );
    const mediaEntries = Array.isArray(body.media) ? body.media : [];
    const decoded = mediaEntries
      .filter(isRecord)
      .map((entry) => ({ id: typeof entry.id === "string" ? entry.id : "", bytes: decodeBackupMedia(entry) }))
      .filter((entry) => entry.id.length > 0);
    if (decoded.some((entry) => entry.bytes !== null) && !input.backupMedia) {
      throw new ApiError(503, "BACKUP_MEDIA_UNAVAILABLE", "This deployment cannot restore backup media bytes.");
    }
    const warnings = decoded
      .filter((entry) => entry.bytes === null)
      .map((entry) => `Media ${entry.id} was not included in the backup; references to it were not restored.`);
    if (decoded.length === 0) {
      const { document: restoredDocument, droppedSceneAssets, droppedLogo } = remapBackupDocument(
        document as unknown as ProjectDocumentV2,
        new Map(),
      );
      const created = await input.projects.create(ownerId, {
        projectType,
        title,
        document: restoredDocument,
      });
      try {
        await restoreBackupLongForm(ownerId, created.id, created.version, longForm);
        addRestoreWarnings(warnings, droppedSceneAssets, droppedLogo);
        return { project: created, warnings };
      } catch (error) {
        await input.projects.remove(ownerId, created.id).catch(() => undefined);
        throw error;
      }
    }

    // A new project is created first so restored media rows have a home. The
    // document is saved without foreign media ids, then remapped after each
    // object is uploaded; a failed restore removes the half-created project.
    const stripped = remapBackupDocument(document as unknown as ProjectDocumentV2, new Map()).document;
    const created = await input.projects.create(ownerId, { projectType, title, document: stripped });
    const replacements = new Map<string, string>();
    try {
      for (const entry of decoded) {
        if (!entry.bytes) continue;
        replacements.set(entry.id, await input.backupMedia!.write(ownerId, created.id, entry.bytes));
      }
      const { document: remapped, droppedSceneAssets, droppedLogo } = remapBackupDocument(
        document as unknown as ProjectDocumentV2,
        replacements,
      );
      const restored = await input.projects.update(ownerId, created.id, {
        title,
        document: remapped,
        version: created.version,
      });
      await restoreBackupLongForm(ownerId, restored.id, restored.version, longForm);
      addRestoreWarnings(warnings, droppedSceneAssets, droppedLogo);
      return { project: restored, warnings };
    } catch (error) {
      await input.projects.remove(ownerId, created.id).catch(() => undefined);
      throw error;
    }
  }

  function memberFrom(row: StudioRow): TeamMember {
    const data = row.data;
    return {
      id: row.id,
      email: optionalText(data.email, "team.email", 254),
      role: oneOf(data.role, "team.role", TEAM_ROLES),
      status: oneOf(data.status ?? "invited", "team.status", ["active", "invited", "revoked"] as const),
      invitedAt: typeof data.invitedAt === "string" ? data.invitedAt : row.createdAt,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : null,
    };
  }

  function normalizedEmail(value: unknown): string {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
  }

  function revocationGenerationOf(data: Record<string, unknown>): number {
    const value = data.revocationGeneration;
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
  }

  async function workspaceRevocationGeneration(ownerId: string): Promise<number> {
    let generation = 0;
    for (const member of await list(ownerId, "team_member")) {
      generation = Math.max(generation, revocationGenerationOf(member.data));
    }
    return generation;
  }

  async function invite(ownerId: string, body: unknown): Promise<TeamMember & { inviteToken: string }> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_INVITATION", "An invitation must be a JSON object.");
    const email = text(body.email, "email", 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, "INVALID_INVITATION", "A valid email address is required.");
    }
    const role = oneOf(body.role, "role", TEAM_ROLES);
    const inviteToken = randomBytes(24).toString("base64url");
    const expiresAt = new Date(now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const revocationGeneration = await workspaceRevocationGeneration(ownerId);
    const row = await input.store.create(
      ownerId,
      "invitation",
      createHash("sha256").update(inviteToken).digest("hex"),
      {
        email,
        role,
        status: "invited",
        invitedAt: stamp(),
        expiresAt,
        revocationGeneration,
      },
    );
    return { ...memberFrom({ ...row, data: row.data }), inviteToken };
  }

  async function revokePendingInvitations(ownerId: string, email: string): Promise<void> {
    const wanted = email.trim().toLowerCase();
    if (!wanted) return;
    for (const invitation of await list(ownerId, "invitation")) {
      if (invitation.data.status !== "invited") continue;
      if (typeof invitation.data.email !== "string") continue;
      if (invitation.data.email.trim().toLowerCase() !== wanted) continue;
      await input.store.update(
        ownerId,
        "invitation",
        invitation.id,
        { ...invitation.data, status: "revoked" },
        invitation.version,
      );
    }
  }

  async function acceptInvitation(
    actor: InvitationActor,
    body: unknown,
  ): Promise<{ workspaceOwnerId: string; member: TeamMember }> {
    const userId = actor.id;
    if (!isRecord(body)) throw new ApiError(400, "INVALID_INVITATION", "An invitation acceptance must be a JSON object.");
    const token = text(body.token ?? body.inviteToken, "token", 200);
    const invitation = await input.store.findByRecordKey(
      "invitation",
      createHash("sha256").update(token).digest("hex"),
    );
    if (!invitation || invitation.data.status !== "invited") {
      throw new ApiError(404, "INVITATION_NOT_FOUND", "That invitation is invalid, expired, or already used.");
    }
    if (typeof invitation.data.expiresAt === "string" && Date.parse(invitation.data.expiresAt) <= now()) {
      await input.store.update(invitation.ownerId, "invitation", invitation.id, {
        ...invitation.data,
        status: "revoked",
      }, invitation.version).catch(() => undefined);
      throw new ApiError(410, "INVITATION_EXPIRED", "That invitation has expired.");
    }
    const invitationEmail = normalizedEmail(invitation.data.email);
    const actorEmail = normalizedEmail(actor.email);
    if (actor.emailVerified !== true || !actorEmail || actorEmail !== invitationEmail) {
      throw new ApiError(
        403,
        "INVITATION_IDENTITY_MISMATCH",
        "Sign in with the verified email address that was invited.",
      );
    }
    const workspaceOwnerId = invitation.ownerId;
    const role = oneOf(invitation.data.role, "role", TEAM_ROLES);
    const email = optionalText(invitation.data.email, "email", 254);
    const existingMembership = await input.store.findByKey(userId, "workspace_member", workspaceOwnerId);
    const existingMember = existingMembership
      ? await input.store.get(workspaceOwnerId, "team_member", String(existingMembership.data.memberId ?? ""))
      : null;
    const memberKey = `member-${userId}`;
    const previous = await input.store.findByKey(workspaceOwnerId, "team_member", memberKey);
    const members = await list(workspaceOwnerId, "team_member");
    // A revoked member can reappear under a new auth id for the same email, so
    // fence the invitation by email as well as by the member key.
    const emailGeneration = members.reduce((generation, member) => {
      return normalizedEmail(member.data.email) === invitationEmail
        ? Math.max(generation, revocationGenerationOf(member.data))
        : generation;
    }, 0);
    const targetGeneration = Math.max(
      emailGeneration,
      revocationGenerationOf(previous?.data ?? {}),
      revocationGenerationOf(existingMember?.data ?? {}),
    );
    if (revocationGenerationOf(invitation.data) < targetGeneration) {
      throw new ApiError(
        403,
        "INVITATION_STALE",
        "That invitation was issued before the member was revoked.",
      );
    }
    if (existingMember?.data.status === "active" && existingMember.data.userId === userId) {
      // Accepting again is idempotent, but the fresh token is still one-time.
      await input.store.remove(workspaceOwnerId, "invitation", invitation.id);
      return { workspaceOwnerId, member: memberFrom(existingMember) };
    }

    // A failed revoke can leave a stale workspace_member row while the
    // authoritative team_member row is revoked. Prepare the member without
    // access, point the membership at it, then activate it. Activating last
    // keeps every earlier failure closed. A failed final invitation delete is
    // safe to retry through the active-member branch above.
    const memberFields = { email, role, userId, expiresAt: null };
    const prepared = previous
      ? previous
      : await input.store.create(workspaceOwnerId, "team_member", memberKey, {
          ...memberFields,
          status: "invited",
          revocationGeneration: 0,
          invitedAt:
            typeof invitation.data.invitedAt === "string" ? invitation.data.invitedAt : invitation.createdAt,
        });
    const membership = { workspaceOwnerId, role, memberId: prepared.id, email };
    if (existingMembership) {
      await input.store.update(
        userId,
        "workspace_member",
        existingMembership.id,
        membership,
        existingMembership.version,
      );
    } else {
      await input.store.create(userId, "workspace_member", workspaceOwnerId, membership);
    }
    const member = await input.store.update(
      workspaceOwnerId,
      "team_member",
      prepared.id,
      { ...prepared.data, ...memberFields, status: "active" },
      prepared.version,
    );
    await input.store.remove(workspaceOwnerId, "invitation", invitation.id);
    return { workspaceOwnerId, member: memberFrom(member) };
  }

  async function comments(access: ProjectAccessContext, projectId: string): Promise<ProjectComment[]> {
    access.require("read");
    await input.projects.get(access.ownerId, projectId);
    return (await list(access.ownerId, "comment"))
      .filter((row) => row.data.projectId === projectId)
      .map((row) => ({
        id: row.id,
        projectId,
        body: text(row.data.body, "comment.body", 4000),
        authorRole: oneOf(row.data.authorRole ?? "owner", "comment.authorRole", ["owner", ...TEAM_ROLES] as const),
        fingerprint: text(row.data.fingerprint, "comment.fingerprint", 64),
        reviewStatus: row.data.reviewStatus === "resolved" ? "resolved" : "open",
        createdAt: row.createdAt,
      }));
  }

  async function addComment(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<ProjectComment> {
    access.require("review");
    if (!isRecord(body)) throw new ApiError(400, "INVALID_COMMENT", "A comment must be a JSON object.");
    const project = await input.projects.get(access.ownerId, projectId);
    const id = randomUUID();
    const row = await input.store.create(access.ownerId, "comment", id, {
      projectId,
      body: text(body.body, "body", 4000),
      authorRole: access.role,
      fingerprint: fingerprint(project.document),
      reviewStatus: "open",
    });
    return {
      id: row.id,
      projectId,
      body: String(row.data.body),
      authorRole: access.role,
      fingerprint: String(row.data.fingerprint),
      reviewStatus: "open",
      createdAt: row.createdAt,
    };
  }

  function approvalFrom(row: StudioRow): ProjectApproval {
    return {
      id: row.id,
      projectId: text(row.data.projectId, "approval.projectId", 80),
      fingerprint: text(row.data.fingerprint, "approval.fingerprint", 64),
      approvedAt: text(row.data.approvedAt, "approval.approvedAt", 40),
    };
  }

  async function approvalState(
    access: ProjectAccessContext,
    projectId: string,
  ): Promise<ProjectApprovalState> {
    access.require("read");
    const project = await input.projects.get(access.ownerId, projectId);
    const latest = (await list(access.ownerId, "approval"))
      .filter((row) => row.data.projectId === projectId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    return {
      currentFingerprint: fingerprint(project.document),
      approval: latest ? approvalFrom(latest) : null,
    };
  }

  async function approve(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<ProjectApproval> {
    access.require("review");
    if (!isRecord(body)) throw new ApiError(400, "INVALID_APPROVAL", "An approval must be a JSON object.");
    const expected = text(body.fingerprint, "fingerprint", 64);
    const project = await input.projects.get(access.ownerId, projectId);
    const current = fingerprint(project.document);
    if (current !== expected) {
      throw new ApiError(409, "APPROVAL_FINGERPRINT_STALE", "The project changed; review the current content before approving.");
    }
    const id = randomUUID();
    const row = await input.store.create(access.ownerId, "approval", id, {
      projectId,
      fingerprint: current,
      approvedAt: stamp(),
    });
    return approvalFrom(row);
  }

  async function planFormat(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<FormatPlan> {
    access.require("edit");
    if (!isRecord(body)) throw new ApiError(400, "INVALID_FORMAT_PLAN", "A format request must be a JSON object.");
    const format = oneOf(body.format, "format", ["vertical", "square", "horizontal"] as const);
    const project = await input.projects.get(access.ownerId, projectId);
    const spec = FORMAT_SPECS[format];
    const warnings: string[] = [];
    const scenePlans = project.document.scenes.map((scene) => {
      if (scene.onScreenText.length > spec.textMaxChars) {
        warnings.push(`Scene "${scene.heading}" has ${scene.onScreenText.length} on-screen characters; ${format} allows ${spec.textMaxChars}.`);
      }
      if (project.projectType === "product-ad" && !project.document.productAd) {
        warnings.push("This product ad has no selected product manifest; product visibility is not established.");
      }
      return {
        sceneId: scene.id,
        crop: "center" as const,
        textMaxChars: spec.textMaxChars,
        productVisible: Boolean(project.document.productAd),
      };
    });
    const id = randomUUID();
    const row = await input.store.create(access.ownerId, "format_plan", id, {
      projectId,
      format,
      aspectRatio: spec.aspectRatio,
      width: spec.width,
      height: spec.height,
      scenePlans,
      warnings,
      fingerprint: fingerprint(project.document),
    });
    return {
      id: row.id,
      projectId,
      format,
      aspectRatio: spec.aspectRatio,
      width: spec.width,
      height: spec.height,
      scenePlans,
      warnings,
      fingerprint: String(row.data.fingerprint),
      createdAt: row.createdAt,
    };
  }

  async function formats(access: ProjectAccessContext, projectId: string): Promise<FormatPlan[]> {
    access.require("read");
    await input.projects.get(access.ownerId, projectId);
    return (await list(access.ownerId, "format_plan"))
      .filter((row) => row.data.projectId === projectId)
      .map((row) => ({
        id: row.id,
        projectId,
        format: oneOf(row.data.format, "format", ["vertical", "square", "horizontal"] as const),
        aspectRatio: oneOf(row.data.aspectRatio, "aspectRatio", ["9:16", "1:1", "16:9"] as const),
        width: integer(row.data.width, "width", 1, 10000),
        height: integer(row.data.height, "height", 1, 10000),
        scenePlans: Array.isArray(row.data.scenePlans) ? (row.data.scenePlans as FormatPlan["scenePlans"]) : [],
        warnings: stringList(row.data.warnings, "warnings", 20, 1000),
        fingerprint: text(row.data.fingerprint, "fingerprint", 64),
        createdAt: row.createdAt,
      }));
  }

  async function createLanguage(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<LanguageVariant> {
    access.require("edit");
    if (!isRecord(body)) throw new ApiError(400, "INVALID_LANGUAGE_VARIANT", "A language request must be a JSON object.");
    const language = oneOf(body.language, "language", SUPPORTED_LANGUAGES);
    const glossary = stringList(body.glossary, "glossary", 50, 100);
    const project = await input.projects.get(access.ownerId, projectId);
    const scenes: LanguageVariant["scenes"] = [];
    const translator = input.providers.translator;
    const warnings = [
      "Fake translation is prefixed with a language label; it is not production-quality copy.",
    ];
    for (const scene of project.document.scenes) {
      let translated: Awaited<ReturnType<typeof input.providers.translate>>;
      try {
        translated = await input.providers.translate({ text: scene.body, language, glossary });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          502,
          "TRANSLATION_PROVIDER_FAILED",
          "The translation provider did not complete this language variant. Retry after checking the provider configuration.",
        );
      }
      scenes.push({ sceneId: scene.id, text: translated.text, timingSeconds: translated.timingSeconds });
      if (translated.timingSeconds > scene.durationSeconds && scene.durationSeconds > 0) {
        warnings.push(`Scene "${scene.heading}" needs ${translated.timingSeconds}s but the original is ${scene.durationSeconds}s.`);
      }
    }
    const id = randomUUID();
    const row = await input.store.create(access.ownerId, "language_variant", id, {
      projectId,
      language,
      translator,
      voice: optionalText(body.voice, "voice", 80) || `${language}-${translator}`,
      originalPreserved: true,
      scenes,
      glossary,
      warnings,
    });
    return {
      id: row.id,
      projectId,
      language,
      translator,
      voice: String(row.data.voice),
      originalPreserved: true,
      scenes,
      glossary,
      warnings,
      createdAt: row.createdAt,
    };
  }

  const longFormKind = "long_form" as const;
  const longFormKey = (projectId: string): string => `project-${projectId}`;

  function longFormSceneFrom(value: unknown): LongFormSceneDraft {
    if (!isRecord(value)) {
      throw new ApiError(503, "LONG_FORM_STORE_CORRUPT", "A stored long-form scene is malformed.");
    }
    return {
      heading: text(value.heading, "scene.heading", 200),
      narration: optionalText(value.narration, "scene.narration", 4000),
      visualDirection: optionalText(value.visualDirection, "scene.visualDirection", 1000),
      onScreenText: optionalText(value.onScreenText, "scene.onScreenText", 300),
      durationSeconds: integer(value.durationSeconds, "scene.durationSeconds", 0, 600),
    };
  }

  function longFormChapterFrom(value: unknown): LongFormChapter {
    if (!isRecord(value)) {
      throw new ApiError(503, "LONG_FORM_STORE_CORRUPT", "A stored long-form chapter is malformed.");
    }
    return {
      id: text(value.id, "chapter.id", 80),
      title: text(value.title, "chapter.title", 120),
      summary: text(value.summary, "chapter.summary", 500),
      targetDurationSeconds: integer(value.targetDurationSeconds, "chapter.targetDurationSeconds", 1, 600),
      status: oneOf(value.status, "chapter.status", ["planned", "scripted"] as const),
      reviewed: value.reviewed === true,
      script: optionalText(value.script, "chapter.script", 8000),
      scenes: Array.isArray(value.scenes)
        ? value.scenes.slice(0, 20).map(longFormSceneFrom)
        : [],
      generatedAt: typeof value.generatedAt === "string" ? value.generatedAt : null,
    };
  }

  function longFormNumber(value: unknown, field: string, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new ApiError(503, "LONG_FORM_STORE_CORRUPT", `A stored long-form field is malformed (${field}).`);
    }
    return value;
  }

  function longFormNarrationFrom(value: unknown): LongFormNarration | null {
    if (value === null || value === undefined) return null;
    if (!isRecord(value)) {
      throw new ApiError(503, "LONG_FORM_STORE_CORRUPT", "A stored long-form narration is malformed.");
    }
    return {
      mediaId: text(value.mediaId, "narration.mediaId", 80),
      contentType: text(value.contentType, "narration.contentType", 120),
      durationSeconds: longFormNumber(value.durationSeconds, "narration.durationSeconds", 0, 86400),
      characters: integer(value.characters, "narration.characters", 0, 10_000_000),
      costUsd: longFormNumber(value.costUsd, "narration.costUsd", 0, 10_000),
      voiceModel: text(value.voiceModel, "narration.voiceModel", 80),
      rateVersion: text(value.rateVersion, "narration.rateVersion", 120),
    };
  }

  function longFormFrom(row: StudioRow, projectVersion: number): LongFormPlan {
    const data = row.data;
    const storedProjectVersion = integer(data.projectVersion, "projectVersion", 1, Number.MAX_SAFE_INTEGER);
    const status: LongFormPlanStatus = oneOf(data.status, "status", ["draft", "approved", "assembled"] as const);
    const renderExportId = typeof data.renderExportId === "string" ? data.renderExportId : null;
    const render: LongFormRender | null = renderExportId
      ? { exportId: renderExportId, status: "pending", mediaId: null, failureCode: null, failureMessage: null }
      : null;
    return {
      id: row.id,
      projectId: text(data.projectId, "projectId", 80),
      projectVersion: storedProjectVersion,
      outline: text(data.outline, "outline", 2000),
      continuityNotes: optionalText(data.continuityNotes, "continuityNotes", 2000),
      chapters: Array.isArray(data.chapters) ? data.chapters.map(longFormChapterFrom) : [],
      outlineApproved: data.outlineApproved === true,
      status,
      totalDurationSeconds: integer(
        data.totalDurationSeconds,
        "totalDurationSeconds",
        1,
        LONG_FORM_TOTAL_MAX_SECONDS,
      ),
      stale: storedProjectVersion !== projectVersion,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      assembledAt: typeof data.assembledAt === "string" ? data.assembledAt : null,
      manifestHash: typeof data.manifestHash === "string" ? data.manifestHash : null,
      // Rows written before the real slice existed were deterministic fakes.
      demo: data.demo !== false,
      narration: longFormNarrationFrom(data.narration),
      render,
    };
  }

  function longFormDataFrom(plan: LongFormPlan): LongFormPlanData {
    return {
      projectId: plan.projectId,
      projectVersion: plan.projectVersion,
      outline: plan.outline,
      continuityNotes: plan.continuityNotes,
      chapters: plan.chapters,
      outlineApproved: plan.outlineApproved,
      status: plan.status,
      totalDurationSeconds: plan.totalDurationSeconds,
      assembledAt: plan.assembledAt,
      manifestHash: plan.manifestHash,
      demo: plan.demo,
      narration: plan.narration,
      renderExportId: plan.render?.exportId ?? null,
    };
  }

  async function longFormRow(ownerId: string, projectId: string): Promise<StudioRow | null> {
    return input.store.findByKey(ownerId, longFormKind, longFormKey(projectId));
  }

  function requireCurrentLongForm(row: StudioRow, projectVersion: number): void {
    if (row.data.projectVersion !== projectVersion) {
      throw new ApiError(
        409,
        "LONG_FORM_STALE",
        "The project changed after this long-form plan was built. Build a new plan before continuing.",
      );
    }
  }

  function requireLongFormVersion(row: StudioRow, planVersion: number): void {
    if (row.version !== planVersion) {
      throw new ApiError(
        409,
        "LONG_FORM_CONFLICT",
        "The long-form plan changed. Reload it before continuing.",
      );
    }
  }

  async function writeLongForm(
    ownerId: string,
    projectId: string,
    data: LongFormPlanData,
    existing: StudioRow | null,
  ): Promise<StudioRow> {
    const stored = data as unknown as Record<string, unknown>;
    if (existing) {
      return input.store.update(ownerId, longFormKind, existing.id, stored, existing.version);
    }
    return input.store.create(ownerId, longFormKind, longFormKey(projectId), stored);
  }

  async function longForm(access: ProjectAccessContext, projectId: string): Promise<LongFormPlan | null> {
    access.require("read");
    const project = await input.projects.get(access.ownerId, projectId);
    const row = await longFormRow(access.ownerId, projectId);
    if (!row) return null;
    const plan = longFormFrom(row, project.version);
    if (!plan.render) return plan;
    const render = await input.longFormProduction.renderStatus(
      access.ownerId,
      projectId,
      plan.render.exportId,
    );
    return render ? { ...plan, render } : plan;
  }

  async function longFormEntitlementForProject(
    access: ProjectAccessContext,
    projectId: string,
  ): Promise<{ entitlement: LongFormEntitlement; callerOwnsProject: boolean }> {
    access.require("read");
    // Resolve the project first so an unknown project is a 404, not a plan
    // projection for an account that merely guessed the id.
    await input.projects.get(access.ownerId, projectId);
    const entitlement = await input.longFormEntitlement(access.ownerId);
    return { entitlement, callerOwnsProject: access.role === "owner" };
  }

  async function planLongForm(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<LongFormPlan> {
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const parsed = parseLongFormPlanInput(body, input.longFormLimits);
    if (parsed.projectVersion !== project.version) {
      throw new ApiError(
        409,
        "LONG_FORM_STALE",
        "Save or reload the project before building a long-form plan from the current version.",
      );
    }
    await input.assertLongFormAllowed?.(access.ownerId);
    const existing = await longFormRow(access.ownerId, projectId);
    const data = await input.longFormProduction.plan(access.ownerId, project, parsed);
    const row = await writeLongForm(access.ownerId, projectId, data, existing);
    return longFormFrom(row, project.version);
  }

  async function approveLongForm(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<LongFormPlan> {
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const row = await longFormRow(access.ownerId, projectId);
    if (!row) throw new ApiError(404, "LONG_FORM_NOT_FOUND", "No long-form plan exists for this project.");
    requireCurrentLongForm(row, project.version);
    const planVersion = parseLongFormVersionInput(body);
    requireLongFormVersion(row, planVersion);
    if (row.data.outlineApproved === true) return longFormFrom(row, project.version);
    if (row.data.status === "assembled") return longFormFrom(row, project.version);
    const updated = await input.store.update(
      access.ownerId,
      longFormKind,
      row.id,
      { ...row.data, outlineApproved: true, status: "approved" },
      row.version,
    );
    return longFormFrom(updated, project.version);
  }

  async function generateLongFormChapterPlan(
    access: ProjectAccessContext,
    projectId: string,
    chapterId: string,
    body: unknown,
  ): Promise<LongFormPlan> {
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const row = await longFormRow(access.ownerId, projectId);
    if (!row) throw new ApiError(404, "LONG_FORM_NOT_FOUND", "No long-form plan exists for this project.");
    requireCurrentLongForm(row, project.version);
    const planVersion = parseLongFormVersionInput(body);
    requireLongFormVersion(row, planVersion);
    const plan = longFormFrom(row, project.version);
    await input.assertLongFormAllowed?.(access.ownerId);
    const chapters = await input.longFormProduction.chapter(
      access.ownerId,
      project,
      longFormDataFrom(plan),
      chapterId,
    );
    if (chapters === plan.chapters) return plan;
    const updated = await input.store.update(
      access.ownerId,
      longFormKind,
      row.id,
      { ...row.data, chapters },
      row.version,
    );
    return longFormFrom(updated, project.version);
  }

  async function reviewLongFormChapterPlan(
    access: ProjectAccessContext,
    projectId: string,
    chapterId: string,
    body: unknown,
  ): Promise<LongFormPlan> {
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const row = await longFormRow(access.ownerId, projectId);
    if (!row) throw new ApiError(404, "LONG_FORM_NOT_FOUND", "No long-form plan exists for this project.");
    requireCurrentLongForm(row, project.version);
    const planVersion = parseLongFormVersionInput(body);
    requireLongFormVersion(row, planVersion);
    const plan = longFormFrom(row, project.version);
    const chapters = reviewLongFormChapter(longFormDataFrom(plan), chapterId);
    if (chapters === plan.chapters) return plan;
    const updated = await input.store.update(
      access.ownerId,
      longFormKind,
      row.id,
      { ...row.data, chapters },
      row.version,
    );
    return longFormFrom(updated, project.version);
  }

  async function assembleLongFormPlanForProject(
    access: ProjectAccessContext,
    projectId: string,
    body: unknown,
  ): Promise<LongFormPlan> {
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const row = await longFormRow(access.ownerId, projectId);
    if (!row) throw new ApiError(404, "LONG_FORM_NOT_FOUND", "No long-form plan exists for this project.");
    requireCurrentLongForm(row, project.version);
    const parsed = parseLongFormAssembleInput(body);
    requireLongFormVersion(row, parsed.planVersion);
    const plan = longFormFrom(row, project.version);
    if (plan.status === "assembled") {
      if (!plan.render) return plan;
      const render = await input.longFormProduction.renderStatus(
        access.ownerId,
        projectId,
        plan.render.exportId,
      );
      return render ? { ...plan, render } : plan;
    }
    // Checkpoint each paid artifact in the plan row as soon as it exists. The
    // patches preserve the caller's plan version, so the same retry can finish
    // after a failed submit or final write without paying twice.
    const data = longFormDataFrom(plan);
    let working = row;
    const checkpoint = async (patch: Record<string, unknown>): Promise<void> => {
      working = await input.store.patch(
        access.ownerId,
        longFormKind,
        row.id,
        { ...working.data, ...patch },
        working.version,
      );
    };
    const assembled = await input.longFormProduction.assemble(
      access.ownerId,
      project,
      data,
      row.id,
      parsed.voiceModel,
      {
        narration: (narration) => checkpoint({ narration }),
        render: (renderExportId) => checkpoint({ renderExportId }),
      },
    );
    // A plan may have been created by the fake provider and assembled after
    // the server switched to real providers. Keep whatever the provider did
    // not create, and never label a plan with paid artifacts as demo-only.
    const narration = assembled.narration ?? data.narration;
    const renderExportId = assembled.renderExportId ?? data.renderExportId;
    const updated = await input.store.update(
      access.ownerId,
      longFormKind,
      row.id,
      {
        ...working.data,
        status: "assembled",
        assembledAt: assembled.assembledAt,
        manifestHash: assembled.manifestHash,
        narration,
        renderExportId,
        demo: data.demo && narration === null && renderExportId === null,
      },
      working.version,
    );
    const result = longFormFrom(updated, project.version);
    if (!renderExportId) return result;
    const render = await input.longFormProduction.renderStatus(
      access.ownerId,
      projectId,
      renderExportId,
    );
    return render ? { ...result, render } : result;
  }

  async function languages(access: ProjectAccessContext, projectId: string): Promise<LanguageVariant[]> {
    access.require("read");
    await input.projects.get(access.ownerId, projectId);
    return (await list(access.ownerId, "language_variant"))
      .filter((row) => row.data.projectId === projectId)
      .map((row) => ({
        id: row.id,
        projectId,
        language: String(row.data.language),
        // Only the deterministic fake translator ships. Older rows that still
        // carry a retired provider label are read as fake so they stay usable.
        translator: "fake" as const,
        voice: String(row.data.voice),
        originalPreserved: true as const,
        scenes: Array.isArray(row.data.scenes) ? (row.data.scenes as LanguageVariant["scenes"]) : [],
        glossary: stringList(row.data.glossary, "glossary", 50, 100),
        warnings: stringList(row.data.warnings, "warnings", 20, 1000),
        createdAt: row.createdAt,
      }));
  }

  function accountFrom(row: StudioRow): PublishingAccount {
    return {
      id: row.id,
      provider: "fake",
      accountRef: text(row.data.accountRef, "accountRef", 200),
      displayName: text(row.data.displayName, "displayName", 100),
      scopes: stringList(row.data.scopes, "scopes", 10, 80),
      connectedAt: row.createdAt,
    };
  }

  async function connectAccount(ownerId: string, body: unknown): Promise<PublishingAccount> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_PUBLISHING_ACCOUNT", "An account request must be a JSON object.");
    const displayName = text(body.displayName, "displayName", 100);
    const id = randomUUID();
    const row = await input.store.create(ownerId, "publish_account", id, {
      provider: "fake",
      accountRef: `fake_account_${id.slice(0, 8)}`,
      displayName,
      scopes: ["publish", "analytics"],
    });
    return accountFrom(row);
  }

  function publicationFrom(row: StudioRow): Publication {
    const data = row.data;
    return {
      id: row.id,
      projectId: text(data.projectId, "publication.projectId", 80),
      accountId: text(data.accountId, "publication.accountId", 80),
      title: text(data.title, "publication.title", 100),
      description: optionalText(data.description, "publication.description", 5000),
      visibility: oneOf(data.visibility, "visibility", ["private", "unlisted", "public"] as const),
      scheduledAt: text(data.scheduledAt, "scheduledAt", 80),
      timezone: text(data.timezone, "timezone", 80),
      projectVersion: integer(data.projectVersion, "projectVersion", 1, 1_000_000),
      renderFingerprint: text(data.renderFingerprint, "renderFingerprint", 64),
      status: oneOf(data.status, "status", ["draft", "published", "ambiguous", "canceled"] as const),
      providerPostId: typeof data.providerPostId === "string" ? data.providerPostId : null,
      providerUrl: typeof data.providerUrl === "string" ? data.providerUrl : null,
      confirmedAt: typeof data.confirmedAt === "string" ? data.confirmedAt : null,
      demo: data.demo !== false,
      reconcileAttempts: integer(
        data.reconcileAttempts ?? 0,
        "publication.reconcileAttempts",
        0,
        1000,
      ),
      reconcileNextAttemptAt:
        typeof data.reconcileNextAttemptAt === "string" ? data.reconcileNextAttemptAt : null,
      reconcileNotifiedAt:
        typeof data.reconcileNotifiedAt === "string" ? data.reconcileNotifiedAt : null,
      reconcileTerminalReason:
        data.reconcileTerminalReason === "reauth" ||
        data.reconcileTerminalReason === "connect" ||
        data.reconcileTerminalReason === "channel-changed" ||
        data.reconcileTerminalReason === "multiple"
          ? data.reconcileTerminalReason
          : null,
      reconcilePausedAt:
        typeof data.reconcilePausedAt === "string" ? data.reconcilePausedAt : null,
    };
  }

  /**
   * Publications belong to the workspace, so their rows live under the project
   * owner even when a member drafted them. Reads resolve the actor's own rows
   * first, then every workspace they accepted, so both sides see one record.
   */
  async function publicationScopes(actorId: string): Promise<string[]> {
    const workspaces = input.projects.workspacesFor
      ? await input.projects.workspacesFor(actorId)
      : [];
    return [actorId, ...workspaces.filter((ownerId) => ownerId !== actorId)];
  }

  /** A publication the actor may see, plus the owner scope its row lives in. */
  async function findPublication(
    actorId: string,
    id: string,
  ): Promise<{ row: StudioRow; ownerId: string } | null> {
    for (const ownerId of await publicationScopes(actorId)) {
      const row = await input.store.get(ownerId, "publication", id);
      if (row) return { row, ownerId };
    }
    return null;
  }

  async function draftPublication(accessForProject: ProjectAccessResolver, body: unknown): Promise<Publication> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_PUBLICATION", "A publication draft must be a JSON object.");
    const projectId = text(body.projectId, "projectId", 80);
    const accountId = text(body.accountId, "accountId", 80);
    const access = await accessForProject(projectId);
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const account = await input.store.get(access.actorId, "publish_account", accountId);
    if (!account) throw new ApiError(404, "PUBLISHING_ACCOUNT_NOT_FOUND", "Connect that publishing account first.");
    const scheduledAt = text(body.scheduledAt, "scheduledAt", 80);
    if (Number.isNaN(Date.parse(scheduledAt))) {
      throw new ApiError(400, "INVALID_PUBLICATION", "scheduledAt must be an ISO timestamp.");
    }
    const id = randomUUID();
    // The workspace owns the publication; createdBy keeps the drafting member
    // for the connected-account lookup and audit after either side reopens it.
    const row = await input.store.create(access.ownerId, "publication", id, {
      projectId,
      accountId,
      createdBy: access.actorId,
      // Minted at confirm, once per upload attempt, so a retry after an
      // ambiguous failure cannot share its marker with the earlier upload.
      correlationToken: null,
      channelId: null,
      channelTitle: null,
      title: text(body.title, "title", 100),
      description: optionalText(body.description, "description", 5000),
      visibility: oneOf(body.visibility, "visibility", ["private", "unlisted", "public"] as const),
      scheduledAt,
      timezone: text(body.timezone, "timezone", 80),
      projectVersion: project.version,
      renderFingerprint: fingerprint({ version: project.version, document: project.document }),
      status: "draft",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      demo: true,
      publishClaimId: null,
      publishClaimExpiresAt: null,
      reconcileClaimId: null,
      reconcileClaimExpiresAt: null,
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: null,
      reconcileTerminalReason: null,
      reconcilePausedAt: null,
    });
    return publicationFrom(row);
  }

  /**
   * A draft can be corrected or retired only by the project owner while no
   * upload has been claimed. The owner check runs first so an editor cannot
   * use the error to learn whether an attempt is in progress.
   */
  async function publicationDraftForOwner(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    action: "edit" | "cancel",
  ): Promise<{ row: StudioRow; ownerId: string }> {
    const found = await findPublication(actorId, id);
    if (!found) {
      throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication draft with that id belongs to this account.");
    }
    const { row, ownerId } = found;
    const projectId = String(row.data.projectId);
    const access = await accessForProject(projectId);
    await input.projects.get(access.ownerId, projectId);
    if (access.role !== "owner") {
      throw new ApiError(
        403,
        action === "edit"
          ? "PUBLICATION_OWNER_EDIT_REQUIRED"
          : "PUBLICATION_OWNER_CANCEL_REQUIRED",
        `Only the project owner can ${action} a publication draft.`,
      );
    }
    if (row.data.status === "canceled") {
      throw new ApiError(409, "PUBLICATION_CANCELED", "This draft was canceled.");
    }
    if (row.data.status !== "draft") {
      throw new ApiError(409, "PUBLICATION_NOT_DRAFT", "Only a draft publication can be edited or canceled.");
    }
    if (row.data.publishClaimId) {
      throw new ApiError(
        409,
        "PUBLICATION_IN_PROGRESS",
        "This draft has an upload attempt in progress; reconcile it instead.",
      );
    }
    return { row, ownerId };
  }

  async function updatePublicationDraft(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    body: unknown,
  ): Promise<Publication> {
    const { row, ownerId } = await publicationDraftForOwner(accessForProject, actorId, id, "edit");
    if (!isRecord(body)) {
      throw new ApiError(400, "INVALID_PUBLICATION", "A publication draft update must be a JSON object.");
    }
    const title = text(body.title, "title", 100);
    const visibility = oneOf(body.visibility, "visibility", ["private", "unlisted", "public"] as const);
    const scheduledAt = text(body.scheduledAt, "scheduledAt", 80);
    if (Number.isNaN(Date.parse(scheduledAt))) {
      throw new ApiError(400, "INVALID_PUBLICATION", "scheduledAt must be an ISO timestamp.");
    }
    const timezone = text(body.timezone, "timezone", 80);
    try {
      const updated = await input.store.update(
        ownerId,
        "publication",
        row.id,
        { ...row.data, title, visibility, scheduledAt, timezone },
        row.version,
      );
      return publicationFrom(updated);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
        throw new ApiError(
          409,
          "PUBLICATION_EDIT_CONFLICT",
          "The draft changed while saving; reload it and try again.",
        );
      }
      throw error;
    }
  }

  async function cancelPublicationDraft(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<Publication> {
    const { row, ownerId } = await publicationDraftForOwner(accessForProject, actorId, id, "cancel");
    try {
      const canceled = await input.store.update(
        ownerId,
        "publication",
        row.id,
        { ...row.data, status: "canceled" },
        row.version,
      );
      return publicationFrom(canceled);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
        throw new ApiError(
          409,
          "PUBLICATION_CANCEL_CONFLICT",
          "The draft changed while canceling; reload it and try again.",
        );
      }
      throw error;
    }
  }

  async function confirmPublication(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    body: unknown,
  ): Promise<Publication> {
    if (!isRecord(body) || body.confirmed !== true) {
      throw new ApiError(400, "PUBLICATION_CONFIRMATION_REQUIRED", "Explicit user confirmation is required before publishing.");
    }
    const expected = text(body.expectedFingerprint, "expectedFingerprint", 64);
    const found = await findPublication(actorId, id);
    if (!found) throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication draft with that id belongs to this account.");
    const { row, ownerId } = found;
    if (row.data.status === "published") return publicationFrom(row);
    if (row.data.status === "ambiguous") {
      throw new ApiError(409, "PUBLICATION_AMBIGUOUS", "This publication's outcome is unknown; reconcile it before retrying.");
    }
    if (row.data.status === "canceled") {
      throw new ApiError(409, "PUBLICATION_CANCELED", "This draft was canceled; start a new draft to publish.");
    }
    const claimExpiresAt =
      typeof row.data.publishClaimExpiresAt === "string"
        ? Date.parse(row.data.publishClaimExpiresAt)
        : Number.NaN;
    if (row.data.publishClaimId) {
      if (Number.isFinite(claimExpiresAt) && claimExpiresAt > now()) {
        throw new ApiError(409, "PUBLICATION_IN_PROGRESS", "Another confirmation is already publishing this draft.");
      }
      // The claim expired without a terminal state. The upload may already
      // have reached YouTube, so require reconciliation instead of retrying.
      const attemptedAt =
        typeof row.data.publishAttemptedAt === "string"
          ? row.data.publishAttemptedAt
          : new Date((Number.isFinite(claimExpiresAt) ? claimExpiresAt : now()) - PUBLICATION_CLAIM_MS).toISOString();
      try {
        await input.store.update(ownerId, "publication", row.id, {
          ...row.data,
          status: "ambiguous",
          publishClaimId: null,
          publishClaimExpiresAt: null,
          publishAttemptedAt: attemptedAt,
        }, row.version);
      } catch {
        const current = await input.store.get(ownerId, "publication", row.id);
        if (current?.data.status === "published") return publicationFrom(current);
      }
      throw new ApiError(409, "PUBLICATION_AMBIGUOUS", "The earlier confirmation did not finish; reconcile it before retrying.");
    }
    const projectId = String(row.data.projectId);
    const access = await accessForProject(projectId);
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const current = fingerprint({ version: project.version, document: project.document });
    if (current !== expected || current !== row.data.renderFingerprint) {
      throw new ApiError(409, "PUBLICATION_STALE", "The project changed after this draft; review it again before publishing.");
    }
    // The account was connected by whoever drafted the publication, which may
    // be a workspace member rather than the project owner.
    const accountOwnerId =
      typeof row.data.createdBy === "string" ? row.data.createdBy : actorId;
    const account = await input.store.get(accountOwnerId, "publish_account", String(row.data.accountId));
    if (!account) throw new ApiError(404, "PUBLISHING_ACCOUNT_NOT_FOUND", "The connected account no longer exists.");
    const live = input.providers.publishMode === "youtube";
    let videoUrl: string | null = null;
    let accessToken: string | null = null;
    let channel: StudioPublicationChannel | null = null;
    if (live) {
      if (!input.publication) {
        throw new ApiError(503, "PUBLISHING_NOT_CONFIGURED", "Live YouTube publishing is not configured.");
      }
      // Check the channel before looking for a render: without an authorized
      // channel there is nothing an upload could do with the playback URL.
      accessToken = await input.publication.accessToken(access.ownerId);
      if (!accessToken.trim()) {
        throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before publishing.");
      }
      // Record the channel this attempt uploads to. A later reconnect must not
      // redirect reconciliation to a different channel's uploads.
      channel = await input.publication.channel(access.ownerId);
      const { exports } = await input.publication.videoExports.list(access.ownerId, projectId);
      const projectVersion = Number(row.data.projectVersion);
      const ready = exports.filter((item) => item.status === "ready");
      const newestReady = ready
        .filter((item) => item.projectRevision === projectVersion)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      if (!newestReady) {
        if (ready.length > 0) {
          throw new ApiError(
            409,
            "PUBLICATION_RENDER_STALE",
            "The finished render is for a different project version; render this version before publishing.",
          );
        }
        throw new ApiError(409, "PUBLICATION_RENDER_REQUIRED", "Render and finish a video before publishing to YouTube.");
      }
      videoUrl = (await input.publication.videoExports.playback(access.ownerId, projectId, newestReady.id)).url;
    }
    // Claim the draft atomically before uploading. The version predicate is the
    // mutex: of two concurrent confirmations, only one can move this draft.
    const claimId = randomUUID();
    let claimed: StudioRow;
    try {
      claimed = await input.store.update(ownerId, "publication", row.id, {
        ...row.data,
        publishClaimId: claimId,
        publishClaimExpiresAt: new Date(now() + PUBLICATION_CLAIM_MS).toISOString(),
        publishAttemptedAt: new Date(now()).toISOString(),
        correlationToken: randomUUID(),
        channelId: channel?.id ?? null,
        channelTitle: channel?.title ?? null,
        // A fresh attempt starts its own automatic reconciliation budget.
        reconcileAttempts: 0,
        reconcileNextAttemptAt: null,
        reconcileNotifiedAt: null,
        reconcileTerminalReason: null,
        reconcilePausedAt: null,
      }, row.version);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
        const current = await input.store.get(ownerId, "publication", row.id);
        if (current?.data.status === "published") return publicationFrom(current);
        if (current?.data.status === "canceled") {
          throw new ApiError(409, "PUBLICATION_CANCELED", "This draft was canceled; start a new draft to publish.");
        }
        if (current?.data.status === "ambiguous") {
          throw new ApiError(409, "PUBLICATION_AMBIGUOUS", "This publication's outcome is unknown; reconcile it before retrying.");
        }
        throw new ApiError(409, "PUBLICATION_IN_PROGRESS", "Another confirmation is already publishing this draft.");
      }
      throw error;
    }
    // The stored description stays clean; only the uploaded copy carries the
    // marker that reconciliation matches on. Read it from the claim, not the
    // draft, so this attempt's marker is always the one just minted.
    const correlationToken =
      typeof claimed.data.correlationToken === "string" ? claimed.data.correlationToken : null;
    const uploadDescription = correlationToken
      ? withCorrelationToken(String(row.data.description ?? ""), correlationToken)
      : String(row.data.description ?? "");
    let providerSettled = false;
    try {
      const published = await input.providers.publish({
        accountRef: String(account.data.accountRef),
        title: String(row.data.title),
        description: uploadDescription,
        visibility: oneOf(row.data.visibility, "publication.visibility", ["private", "unlisted", "public"] as const),
        scheduledAt: String(row.data.scheduledAt),
        timezone: String(row.data.timezone),
        fingerprint: current,
        videoUrl,
        accessToken,
      });
      providerSettled = true;
      const updated = await input.store.update(ownerId, "publication", row.id, {
        ...claimed.data,
        status: "published",
        providerPostId: published.postId,
        providerUrl: published.url,
        confirmedAt: stamp(),
        demo: !live,
        publishClaimId: null,
        publishClaimExpiresAt: null,
        publishAttemptedAt: null,
      }, claimed.version);
      return publicationFrom(updated);
    } catch (error) {
      // A refusal before any provider upload is safe to retry. Release the
      // claim so a retry after fixing the cause remains possible.
      if (!providerSettled && error instanceof ApiError && error.code !== "PUBLICATION_AMBIGUOUS") {
        await input.store.update(ownerId, "publication", row.id, {
          ...claimed.data,
          publishClaimId: null,
          publishClaimExpiresAt: null,
          publishAttemptedAt: null,
        }, claimed.version).catch(() => undefined);
        throw error;
      }
      // The provider may have uploaded. Mark the publication ambiguous so a
      // retry cannot create a second video; reconciliation comes later.
      await input.store.update(ownerId, "publication", row.id, {
        ...claimed.data,
        status: "ambiguous",
        publishClaimId: null,
        publishClaimExpiresAt: null,
      }, claimed.version).catch(() => undefined);
      if (error instanceof ApiError && error.code === "PUBLICATION_AMBIGUOUS") throw error;
      throw new ApiError(502, "PUBLICATION_AMBIGUOUS", "The publishing provider did not confirm the publication; reconcile before retrying.");
    }
  }

  async function reconcilePublication(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
    body: unknown = {},
  ): Promise<PublicationReconciliation> {
    if (!isRecord(body)) {
      throw new ApiError(400, "INVALID_PUBLICATION_RECONCILIATION", "A reconciliation request must be a JSON object.");
    }
    if (body.confirmedNotUploaded !== undefined && typeof body.confirmedNotUploaded !== "boolean") {
      throw new ApiError(
        400,
        "INVALID_PUBLICATION_RECONCILIATION",
        "confirmedNotUploaded must be a boolean when present.",
      );
    }
    const confirmedNotUploaded = body.confirmedNotUploaded === true;
    let chosenVideoId: string | null = null;
    if (body.videoId !== undefined || body.videoUrl !== undefined) {
      if (confirmedNotUploaded) {
        throw new ApiError(
          400,
          "INVALID_PUBLICATION_RECONCILIATION",
          "Choose a video or confirm that none exists, not both.",
        );
      }
      const raw = body.videoId ?? body.videoUrl;
      if (typeof raw !== "string" || !raw.trim()) {
        throw new ApiError(
          400,
          "INVALID_PUBLICATION_RECONCILIATION",
          "videoId must be a YouTube video ID or watch URL.",
        );
      }
      chosenVideoId = youTubeVideoId(raw);
      if (!chosenVideoId) {
        throw new ApiError(
          400,
          "INVALID_PUBLICATION_RECONCILIATION",
          "videoId must be a YouTube video ID or watch URL.",
        );
      }
    }
    const found = await findPublication(actorId, id);
    if (!found) throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication with that id belongs to this account.");
    const { row, ownerId } = found;
    if (row.data.status === "published") {
      return { publication: publicationFrom(row), reconciled: "published" };
    }
    if (row.data.status !== "ambiguous") {
      throw new ApiError(409, "PUBLICATION_NOT_AMBIGUOUS", "Only a publication with an unknown outcome can be reconciled.");
    }
    const projectId = String(row.data.projectId);
    const access = await accessForProject(projectId);
    access.require("edit");
    if (confirmedNotUploaded && access.role !== "owner") {
      throw new ApiError(
        403,
        "PUBLICATION_OWNER_CONFIRMATION_REQUIRED",
        "Only the project owner can confirm that an upload was not created.",
      );
    }
    // Re-resolve the project so a deleted or reassigned project cannot be
    // reconciled from a stale publication row.
    await input.projects.get(access.ownerId, projectId);
    if (
      input.providers.publishMode !== "youtube" ||
      !input.providers.reconcile ||
      !input.publication
    ) {
      throw new ApiError(
        503,
        "PUBLICATION_RECONCILIATION_UNAVAILABLE",
        "Automated reconciling is available only for live YouTube publications.",
      );
    }

    const attemptedAt =
      typeof row.data.publishAttemptedAt === "string" ? row.data.publishAttemptedAt : row.updatedAt;
    const attemptedMs = Date.parse(attemptedAt);
    if (!Number.isFinite(attemptedMs)) {
      throw new ApiError(409, "PUBLICATION_RECONCILIATION_UNAVAILABLE", "The upload attempt has no usable timestamp.");
    }
    const waitMs = attemptedMs + PUBLICATION_RECONCILE_GRACE_MS - now();
    // A chosen video is already listed, so there is nothing to wait for.
    if (!chosenVideoId && waitMs > 0) {
      const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
      throw new ApiError(
        409,
        "PUBLICATION_RECONCILIATION_PENDING",
        `Wait ${retryAfterSeconds} more seconds before reconciling; the upload may still appear.`,
      );
    }

    // Two reconciles of the same row would both list the channel and could
    // disagree about the outcome. Claim the row with its version first, exactly
    // like a confirmation; an expired claim is taken over because the channel
    // lookup has no side effects.
    const claimExpiresAt = Date.parse(String(row.data.reconcileClaimExpiresAt ?? ""));
    if (
      typeof row.data.reconcileClaimId === "string" &&
      Number.isFinite(claimExpiresAt) &&
      claimExpiresAt > now()
    ) {
      throw new ApiError(
        409,
        "PUBLICATION_RECONCILIATION_IN_PROGRESS",
        "Another reconciliation is already checking this publication.",
      );
    }
    let claimed: StudioRow;
    try {
      claimed = await input.store.update(ownerId, "publication", row.id, {
        ...row.data,
        reconcileClaimId: randomUUID(),
        reconcileClaimExpiresAt: new Date(now() + PUBLICATION_CLAIM_MS).toISOString(),
      }, row.version);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
        const current = await input.store.get(ownerId, "publication", row.id);
        if (current?.data.status === "published") {
          return { publication: publicationFrom(current), reconciled: "published" };
        }
        throw new ApiError(
          409,
          "PUBLICATION_RECONCILIATION_IN_PROGRESS",
          "Another reconciliation is already checking this publication.",
        );
      }
      throw error;
    }

    const releaseClaim = async (): Promise<void> => {
      await input.store.update(ownerId, "publication", row.id, {
        ...claimed.data,
        reconcileClaimId: null,
        reconcileClaimExpiresAt: null,
      }, claimed.version).catch(() => undefined);
    };

    // Reconcile against the channel this attempt uploaded to, not whatever
    // channel the owner has connected now: another channel's uploads would
    // produce a false not-found or a false multiple match.
    let accessToken: string;
    let channel: StudioPublicationChannel;
    try {
      accessToken = await input.publication.accessToken(access.ownerId);
      if (!accessToken.trim()) {
        throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before reconciling.");
      }
      channel = await input.publication.channel(access.ownerId);
    } catch (error) {
      await releaseClaim();
      throw error;
    }
    const recordedChannelId =
      typeof claimed.data.channelId === "string" ? claimed.data.channelId : null;
    if (recordedChannelId && channel.id !== recordedChannelId) {
      await releaseClaim();
      throw new ApiError(
        409,
        "YOUTUBE_CHANNEL_CHANGED",
        "The connected YouTube channel is not the one that received this upload; reconnect that channel before reconciling.",
      );
    }

    // A chosen video is positive evidence: it must be one of the channel's
    // recent uploads, and one video may be attached to only one publication.
    if (chosenVideoId) {
      const recent = input.providers.recentUploads;
      if (!recent) {
        await releaseClaim();
        throw new ApiError(
          503,
          "PUBLICATION_RECONCILIATION_UNAVAILABLE",
          "Choosing a video needs the live YouTube uploads lookup.",
        );
      }
      let uploads;
      try {
        uploads = await recent({ accessToken });
      } catch (error) {
        await releaseClaim();
        throw error;
      }
      const chosen = uploads.find((upload) => upload.postId === chosenVideoId);
      if (!chosen) {
        await releaseClaim();
        throw new ApiError(
          409,
          "PUBLICATION_VIDEO_NOT_FOUND",
          "That video is not among the channel's recent uploads.",
        );
      }
      try {
        const updated = await input.store.update(ownerId, "publication", row.id, {
          ...claimed.data,
          status: "published",
          providerPostId: chosen.postId,
          providerUrl: chosen.url,
          confirmedAt: stamp(),
          demo: false,
          publishClaimId: null,
          publishClaimExpiresAt: null,
          publishAttemptedAt: null,
          reconcileClaimId: null,
          reconcileClaimExpiresAt: null,
          reconcileAttempts: 0,
          reconcileNextAttemptAt: null,
          reconcileNotifiedAt: null,
          reconcileTerminalReason: null,
          reconcilePausedAt: null,
        }, claimed.version);
        return { publication: publicationFrom(updated), reconciled: "published" };
      } catch (error) {
        if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
          const current = await input.store.get(ownerId, "publication", row.id);
          if (current?.data.status === "published") {
            return { publication: publicationFrom(current), reconciled: "published" };
          }
        }
        if (error instanceof ApiError && error.code === "STUDIO_STORE_CONFLICT") {
          // The unique index rejected a video another publication already owns.
          await releaseClaim();
          throw new ApiError(
            409,
            "PUBLICATION_VIDEO_ALREADY_LINKED",
            "That video is already attached to another publication.",
          );
        }
        throw error;
      }
    }

    let outcome: YouTubeReconcileOutcome;
    try {
      outcome = await input.providers.reconcile({
        accessToken,
        title: String(row.data.title),
        description: String(row.data.description ?? ""),
        attemptedAt,
        correlationToken:
          typeof row.data.correlationToken === "string" ? row.data.correlationToken : null,
      });
    } catch (error) {
      // A failed lookup has no side effect, so release the claim for a retry.
      await releaseClaim();
      throw error;
    }

    if (outcome.status === "published") {
      try {
        const updated = await input.store.update(ownerId, "publication", row.id, {
          ...claimed.data,
          status: "published",
          providerPostId: outcome.postId,
          providerUrl: outcome.url,
          confirmedAt: stamp(),
          demo: false,
          publishClaimId: null,
          publishClaimExpiresAt: null,
          publishAttemptedAt: null,
          reconcileClaimId: null,
          reconcileClaimExpiresAt: null,
          reconcileAttempts: 0,
          reconcileNextAttemptAt: null,
          reconcileNotifiedAt: null,
          reconcileTerminalReason: null,
          reconcilePausedAt: null,
        }, claimed.version);
        return { publication: publicationFrom(updated), reconciled: "published" };
      } catch (error) {
        if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
          const current = await input.store.get(ownerId, "publication", row.id);
          if (current?.data.status === "published") {
            return { publication: publicationFrom(current), reconciled: "published" };
          }
        }
        throw error;
      }
    }
    if (outcome.status === "not-found") {
      // A missing listing does not prove the upload failed: it may still be
      // processing, or a scheduled video may list a future time. Reopening the
      // draft would allow a retry that creates a duplicate, so it takes an
      // explicit owner confirmation for this attempt.
      if (!confirmedNotUploaded) {
        await releaseClaim();
        throw new ApiError(
          409,
          "PUBLICATION_AMBIGUOUS",
          "No matching upload was found; the publication stays ambiguous so a retry cannot create a duplicate. The owner can reconcile again with confirmedNotUploaded: true if the upload is certain not to exist.",
        );
      }
      try {
        const updated = await input.store.update(ownerId, "publication", row.id, {
          ...claimed.data,
          status: "draft",
          publishClaimId: null,
          publishClaimExpiresAt: null,
          publishAttemptedAt: null,
          reconcileClaimId: null,
          reconcileClaimExpiresAt: null,
          reconcileAttempts: 0,
          reconcileNextAttemptAt: null,
          reconcileNotifiedAt: null,
          reconcileTerminalReason: null,
          reconcilePausedAt: null,
        }, claimed.version);
        return { publication: publicationFrom(updated), reconciled: "not-uploaded" };
      } catch (error) {
        if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
          const current = await input.store.get(ownerId, "publication", row.id);
          if (current?.data.status === "published") {
            return { publication: publicationFrom(current), reconciled: "published" };
          }
        }
        throw error;
      }
    }
    await releaseClaim();
    throw new ApiError(
      409,
      "PUBLICATION_MULTIPLE_MATCHES",
      "More than one recent upload matches this draft; choose the right video before retrying.",
    );
  }

  /**
   * A wrongly attached video can only be corrected by its owner: unlinking
   * returns the publication to ambiguous (never draft) so a retry cannot
   * duplicate the upload, and frees the unique video key for the right
   * publication. The YouTube video itself is untouched.
   */
  async function releasePublicationVideo(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<Publication> {
    const found = await findPublication(actorId, id);
    if (!found) {
      throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication with that id belongs to this account.");
    }
    const { row, ownerId } = found;
    const projectId = String(row.data.projectId);
    const access = await accessForProject(projectId);
    access.require("edit");
    await input.projects.get(access.ownerId, projectId);
    if (access.role !== "owner") {
      throw new ApiError(
        403,
        "PUBLICATION_OWNER_RELEASE_REQUIRED",
        "Only the project owner can release a linked video.",
      );
    }
    if (row.data.status !== "published" || typeof row.data.providerPostId !== "string") {
      throw new ApiError(
        409,
        "PUBLICATION_VIDEO_NOT_LINKED",
        "Only a publication with a linked video can release it.",
      );
    }
    if (row.data.demo !== false) {
      throw new ApiError(
        409,
        "PUBLICATION_VIDEO_NOT_LIVE",
        "Only a live YouTube publication can release its video.",
      );
    }
    const attemptedAt =
      typeof row.data.confirmedAt === "string"
        ? row.data.confirmedAt
        : new Date(now()).toISOString();
    try {
      const updated = await input.store.update(ownerId, "publication", row.id, {
        ...row.data,
        status: "ambiguous",
        providerPostId: null,
        providerUrl: null,
        confirmedAt: null,
        publishClaimId: null,
        publishClaimExpiresAt: null,
        publishAttemptedAt: attemptedAt,
        reconcileClaimId: null,
        reconcileClaimExpiresAt: null,
        reconcileAttempts: 0,
        reconcileNextAttemptAt: null,
        reconcileNotifiedAt: null,
        reconcileTerminalReason: null,
        // The upload is still in the channel, so an automatic pass would
        // immediately re-link the video the owner just released. Wait for an
        // explicit reconcile or a new publish attempt instead.
        reconcilePausedAt: stamp(),
      }, row.version);
      return publicationFrom(updated);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STUDIO_RECORD_STALE") {
        throw new ApiError(
          409,
          "PUBLICATION_RELEASE_CONFLICT",
          "The publication changed while releasing its video; try again.",
        );
      }
      throw error;
    }
  }

  async function publicationCandidates(
    accessForProject: ProjectAccessResolver,
    actorId: string,
    id: string,
  ): Promise<PublicationCandidate[]> {
    const found = await findPublication(actorId, id);
    if (!found) {
      throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication with that id belongs to this account.");
    }
    const { row } = found;
    if (row.data.status !== "ambiguous") {
      throw new ApiError(409, "PUBLICATION_NOT_AMBIGUOUS", "Only a publication with an unknown outcome can be reconciled.");
    }
    const projectId = String(row.data.projectId);
    const access = await accessForProject(projectId);
    access.require("edit");
    await input.projects.get(access.ownerId, projectId);
    const recent = input.providers.recentUploads;
    if (
      input.providers.publishMode !== "youtube" ||
      !input.providers.reconcile ||
      !recent ||
      !input.publication
    ) {
      throw new ApiError(
        503,
        "PUBLICATION_RECONCILIATION_UNAVAILABLE",
        "Candidate videos are available only for live YouTube publications.",
      );
    }
    const attemptedAt =
      typeof row.data.publishAttemptedAt === "string" ? row.data.publishAttemptedAt : row.updatedAt;
    if (!Number.isFinite(Date.parse(attemptedAt))) {
      throw new ApiError(409, "PUBLICATION_RECONCILIATION_UNAVAILABLE", "The upload attempt has no usable timestamp.");
    }
    const accessToken = await input.publication.accessToken(access.ownerId);
    if (!accessToken.trim()) {
      throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before reconciling.");
    }
    const channel = await input.publication.channel(access.ownerId);
    const recordedChannelId =
      typeof row.data.channelId === "string" ? row.data.channelId : null;
    if (recordedChannelId && channel.id !== recordedChannelId) {
      throw new ApiError(
        409,
        "YOUTUBE_CHANNEL_CHANGED",
        "The connected YouTube channel is not the one that received this upload; reconnect that channel before reconciling.",
      );
    }
    const matchInput = {
      accessToken,
      title: String(row.data.title),
      description: String(row.data.description ?? ""),
      attemptedAt,
      correlationToken:
        typeof row.data.correlationToken === "string" ? row.data.correlationToken : null,
    };
    const uploads = await recent({ accessToken });
    return uploads
      .filter((upload) => matchesReconcileInput(matchInput, upload))
      .map((upload) => ({
        videoId: upload.postId,
        title: upload.title,
        publishedAt: upload.publishedAt,
        url: upload.url,
      }));
  }

  /**
   * One background pass over ambiguous publications. The owner actor owns the
   * row scope, so a workspace member's draft is reconciled under the owner's
   * channel and claim exactly like the owner's own click would.
   */
  async function sweepPublications(limit?: number): Promise<PublicationSweepResult> {
    const empty: PublicationSweepResult = { checked: 0, resolved: 0, retried: 0, notified: 0 };
    if (input.providers.publishMode !== "youtube" || !input.providers.reconcile || !input.publication) {
      return empty;
    }
    const notify = input.notifyPublicationUnresolved;
    return sweepAmbiguousPublications({
      store: input.store,
      limit,
      graceMs: PUBLICATION_RECONCILE_GRACE_MS,
      now,
      reconcile: async (row) => {
        const projectId = String(row.data.projectId);
        const ownerId = row.ownerId;
        const accessForProject: ProjectAccessResolver = async () => {
          await input.projects.get(ownerId, projectId);
          return projectAccessContext({ actorId: ownerId, ownerId, role: "owner" });
        };
        const reconciled = await reconcilePublication(accessForProject, ownerId, row.id);
        return { reconciled: reconciled.reconciled };
      },
      notify: notify
        ? async ({ ownerId, row, reason }) => {
            await notify({ ownerId, publication: publicationFrom(row), reason });
          }
        : undefined,
    });
  }

  async function analytics(actorId: string, id: string): Promise<AnalyticsObservation[]> {
    const found = await findPublication(actorId, id);
    if (!found) throw new ApiError(404, "PUBLICATION_NOT_FOUND", "No publication with that id belongs to this account.");
    const row = found.row;
    if (row.data.status !== "published" || typeof row.data.providerPostId !== "string") {
      throw new ApiError(409, "ANALYTICS_NOT_AVAILABLE", "Analytics are available only for a confirmed publication.");
    }
    // A demo confirmation never had a platform video, so it keeps the labeled
    // demo observations even when live analytics are configured.
    if (row.data.demo === false && input.providers.liveAnalytics) {
      if (!input.publication) {
        throw new ApiError(503, "ANALYTICS_UNAVAILABLE", "Live analytics are not configured on the server.");
      }
      const accessToken = await input.publication.accessToken(found.ownerId);
      if (!accessToken.trim()) {
        throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before loading analytics.");
      }
      return input.providers.liveAnalytics({
        accessToken,
        postId: row.data.providerPostId,
        now: now(),
      });
    }
    return input.providers.analytics(row.data.providerPostId, now());
  }

  function keyView(row: StudioRow): ApiKeyView {
    return {
      id: row.id,
      label: text(row.data.label, "apiKey.label", 100),
      scopes: stringList(row.data.scopes, "apiKey.scopes", 10, 80),
      createdAt: row.createdAt,
      lastUsedAt: typeof row.data.lastUsedAt === "string" ? row.data.lastUsedAt : null,
      revokedAt: typeof row.data.revokedAt === "string" ? row.data.revokedAt : null,
    };
  }

  async function createApiKey(ownerId: string, body: unknown): Promise<ApiKeyCreated> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_API_KEY", "An API key request must be a JSON object.");
    const token = `sf_${randomBytes(32).toString("base64url")}`;
    const webhookUrl =
      body.webhookUrl === undefined || body.webhookUrl === null || body.webhookUrl === ""
        ? null
        : text(body.webhookUrl, "webhookUrl", 1000);
    if (webhookUrl) {
      let parsed: URL;
      try {
        parsed = new URL(webhookUrl);
      } catch {
        throw new ApiError(400, "INVALID_API_KEY", "webhookUrl must be an https URL.");
      }
      const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.port !== "" ||
        isUnsafeHostname(hostname) ||
        (isIP(hostname) !== 0 && isPrivateAddress(hostname))
      ) {
        throw new ApiError(
          400,
          "INVALID_API_KEY",
          "webhookUrl must be a public https URL without credentials or a custom port.",
        );
      }
    }
    const webhookSecret = webhookUrl ? `whsec_${randomBytes(24).toString("base64url")}` : null;
    const row = await input.store.create(ownerId, "api_key", createHash("sha256").update(token).digest("hex"), {
      label: text(body.label, "label", 100),
      scopes: stringList(body.scopes, "scopes", 10, 80).length
        ? stringList(body.scopes, "scopes", 10, 80)
        : ["projects:read", "projects:write", "jobs:read", "jobs:write"],
      dailyQuota: integer(body.dailyQuota ?? 20, "dailyQuota", 1, 10000),
      webhookUrl,
      webhookSecret,
      lastUsedAt: null,
      revokedAt: null,
    });
    return { ...keyView(row), token, webhookSecret };
  }

  async function verifyApiToken(token: string): Promise<{
    ownerId: string;
    scopes: string[];
    apiKeyId: string;
    dailyQuota: number;
  }> {
    if (!token.startsWith("sf_")) throw new ApiError(401, "INVALID_API_KEY", "The API key is invalid.");
    const row = await input.store.findByRecordKey("api_key", createHash("sha256").update(token).digest("hex"));
    if (!row || typeof row.data.revokedAt === "string") {
      throw new ApiError(401, "INVALID_API_KEY", "The API key is invalid or revoked.");
    }
    await input.store.update(row.ownerId, "api_key", row.id, { ...row.data, lastUsedAt: stamp() }, row.version).catch(() => undefined);
    return {
      ownerId: row.ownerId,
      scopes: stringList(row.data.scopes, "scopes", 10, 80),
      apiKeyId: row.id,
      dailyQuota: integer(row.data.dailyQuota ?? 20, "dailyQuota", 1, 10000),
    };
  }

  function publicJobFrom(row: StudioRow): PublicJob {
    const result = isRecord(row.data.result) ? row.data.result : {};
    return {
      id: row.id,
      projectId: text(row.data.projectId, "publicJob.projectId", 80),
      kind: oneOf(row.data.kind, "publicJob.kind", ["render", "clip", "image"] as const),
      status: "succeeded",
      demo: true,
      result: {
        demo: true,
        message: optionalText(result.message, "publicJob.result.message", 500) || "Fake job completed locally.",
      },
      webhook: isRecord(row.data.webhook)
        ? {
            url: text(row.data.webhook.url, "publicJob.webhook.url", 1000),
            signature: text(row.data.webhook.signature, "publicJob.webhook.signature", 200),
            status: oneOf(row.data.webhook.status ?? "queued", "publicJob.webhook.status", [
              "queued",
              "retrying",
              "delivered",
              "failed",
            ] as const),
            attempts:
              typeof row.data.webhook.attempts === "number" && row.data.webhook.attempts >= 0
                ? Math.floor(row.data.webhook.attempts)
                : 0,
            nextAttemptAt:
              typeof row.data.webhook.nextAttemptAt === "string"
                ? row.data.webhook.nextAttemptAt
                : null,
            deliveredAt:
              typeof row.data.webhook.deliveredAt === "string" ? row.data.webhook.deliveredAt : null,
            lastStatusCode:
              typeof row.data.webhook.lastStatusCode === "number"
                ? row.data.webhook.lastStatusCode
                : null,
            lastError:
              typeof row.data.webhook.lastError === "string" ? row.data.webhook.lastError : null,
          }
        : null,
      createdAt: row.createdAt,
    };
  }

  async function createPublicJob(
    access: ProjectAccessContext,
    apiKeyId: string,
    body: unknown,
    dailyQuota: number,
  ): Promise<PublicJob> {
    access.require("spend");
    if (!isRecord(body)) throw new ApiError(400, "INVALID_PUBLIC_JOB", "A job request must be a JSON object.");
    const idempotencyKey = text(body.idempotencyKey, "idempotencyKey", 200);
    const kind = oneOf(body.kind, "kind", ["render", "clip", "image"] as const);
    const existing = await input.store.findByKey(access.ownerId, "public_job", idempotencyKey);
    if (existing) return publicJobFrom(existing);
    const projectId = text(body.projectId, "projectId", 80);
    // Public keys never resolve workspace membership; this is the raw owner scope.
    await input.ownerProjects.get(access.ownerId, projectId);
    const today = stamp().slice(0, 10);
    const used = (await list(access.ownerId, "public_job")).filter((row) => row.createdAt.slice(0, 10) === today).length;
    if (used >= dailyQuota) {
      throw new ApiError(429, "PUBLIC_API_QUOTA_EXCEEDED", `This API key has used its ${dailyQuota} daily jobs.`);
    }
    const keyRow = await input.store.get(access.ownerId, "api_key", apiKeyId);
    const webhookUrl = typeof keyRow?.data.webhookUrl === "string" ? keyRow.data.webhookUrl : null;
    const webhookSecret = typeof keyRow?.data.webhookSecret === "string" ? keyRow.data.webhookSecret : null;
    let row = await input.store.create(access.ownerId, "public_job", idempotencyKey, {
      projectId,
      kind,
      status: "succeeded",
      demo: true,
      result: { demo: true, message: "Fake job completed locally; no provider was called." },
      webhook: null,
    });
    if (webhookUrl && webhookSecret) {
      const body = JSON.stringify({ event: "job.succeeded", jobId: row.id, createdAt: row.createdAt });
      const signature = `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`;
      row = await input.store.update(access.ownerId, "public_job", row.id, {
        ...row.data,
        webhook: {
          url: webhookUrl,
          signature,
          body,
          status: "queued",
          attempts: 0,
          nextAttemptAt: stamp(),
          deliveredAt: null,
          lastStatusCode: null,
          lastError: null,
        },
      }, row.version);
    }
    return publicJobFrom(row);
  }

  async function getPublicJob(ownerId: string, id: string): Promise<PublicJob> {
    const row = await input.store.get(ownerId, "public_job", id);
    if (!row) throw new ApiError(404, "PUBLIC_JOB_NOT_FOUND", "No public job with that id belongs to this account.");
    return publicJobFrom(row);
  }

  /**
   * A template captured before versioning existed has no stored revision; it is
   * still the first snapshot, so reads default to 1 instead of failing.
   */
  function templateVersion(data: Record<string, unknown>): number {
    const version = data.version;
    return typeof version === "number" && Number.isInteger(version) && version > 0 ? version : 1;
  }

  /**
   * A row captured before slots existed has no record of what was removed, so it
   * reads as an empty list rather than failing or inventing a count.
   */
  function templateAssetSlots(value: unknown): StudioTemplateAssetSlot[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const { sceneId, sceneHeading, count } = entry;
      if (typeof sceneId !== "string" || sceneId.length === 0) return [];
      if (typeof sceneHeading !== "string") return [];
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1) return [];
      return [{ sceneId, sceneHeading, count }];
    });
  }

  function templateFrom(row: StudioRow): StudioTemplate {
    return {
      id: row.id,
      name: String(row.data.name),
      projectType: row.data.projectType as ProjectType,
      sceneCount: Number(row.data.sceneCount ?? 0),
      version: templateVersion(row.data),
      placeholderAssetSlots: templateAssetSlots(row.data.placeholderAssetSlots),
      createdAt: row.createdAt,
    };
  }

  interface SanitizedTemplate {
    document: ProjectDocumentV2;
    placeholderAssetSlots: StudioTemplateAssetSlot[];
  }

  /**
   * Clears every private reference while recording the explicit asset slots the
   * new project must fill. A scene keeps its own placeholder count when it has
   * no attached media, and a template's stored slots are the fallback for rows
   * captured before scene counts existed. Scene ids are minted here, so each
   * slot points at the stored template's scene, never at the source project's.
   */
  function sanitizeDocument(
    document: ProjectDocumentV2,
    priorSlots: StudioTemplateAssetSlot[] = [],
  ): SanitizedTemplate {
    const copy = JSON.parse(JSON.stringify(document)) as ProjectDocumentV2;
    const inherited = new Map<string, number>();
    for (const slot of priorSlots) {
      inherited.set(slot.sceneId, (inherited.get(slot.sceneId) ?? 0) + slot.count);
    }
    const placeholderAssetSlots: StudioTemplateAssetSlot[] = [];
    for (const scene of copy.scenes) {
      const sourceId = scene.id;
      const count = scene.assetIds.length;
      const required = count > 0 ? count : (scene.placeholderAssetCount ?? inherited.get(sourceId) ?? 0);
      scene.assetIds = [];
      scene.approved = false;
      scene.approvedFingerprint = null;
      if (required > 0) scene.placeholderAssetCount = required;
      else delete scene.placeholderAssetCount;
      scene.id = `scene-${randomUUID()}`;
      if (required > 0) {
        placeholderAssetSlots.push({ sceneId: scene.id, sceneHeading: scene.heading, count: required });
      }
    }
    delete copy.productAd;
    return { document: copy, placeholderAssetSlots };
  }

  async function createTemplate(accessForProject: ProjectAccessResolver, body: unknown): Promise<StudioTemplate> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_TEMPLATE", "A template request must be a JSON object.");
    const projectId = text(body.projectId, "projectId", 80);
    const access = await accessForProject(projectId);
    access.require("edit");
    const project = await input.projects.get(access.ownerId, projectId);
    const id = randomUUID();
    const { document, placeholderAssetSlots } = sanitizeDocument(project.document);
    const row = await input.store.create(access.actorId, "template", id, {
      name: text(body.name, "name", 100),
      projectType: project.projectType,
      document,
      sceneCount: document.scenes.length,
      version: 1,
      placeholderAssetSlots,
    });
    return templateFrom(row);
  }

  /**
   * Re-captures a template from an editable project and advances its revision.
   * The template row belongs to the acting account, so a collaborator can never
   * refresh a template they cannot list.
   */
  async function refreshTemplate(
    accessForProject: ProjectAccessResolver,
    templateId: string,
    body: unknown,
  ): Promise<StudioTemplate> {
    if (!isRecord(body)) throw new ApiError(400, "INVALID_TEMPLATE", "A template request must be a JSON object.");
    const projectId = text(body.projectId, "projectId", 80);
    const access = await accessForProject(projectId);
    access.require("edit");
    const existing = await input.store.get(access.actorId, "template", templateId);
    if (!existing) throw new ApiError(404, "TEMPLATE_NOT_FOUND", "No template with that id belongs to this account.");
    const project = await input.projects.get(access.ownerId, projectId);
    const { document, placeholderAssetSlots } = sanitizeDocument(project.document);
    const row = await input.store.update(
      access.actorId,
      "template",
      templateId,
      {
        ...existing.data,
        projectType: project.projectType,
        document,
        sceneCount: document.scenes.length,
        version: templateVersion(existing.data) + 1,
        placeholderAssetSlots,
      },
      existing.version,
    );
    return templateFrom(row);
  }

  async function applyTemplate(ownerId: string, id: string): Promise<ProjectRecord> {
    const row = await input.store.get(ownerId, "template", id);
    if (!row) throw new ApiError(404, "TEMPLATE_NOT_FOUND", "No template with that id belongs to this account.");
    const { document } = sanitizeDocument(
      row.data.document as unknown as ProjectDocumentV2,
      templateAssetSlots(row.data.placeholderAssetSlots),
    );
    return input.projects.create(ownerId, {
      projectType: row.data.projectType as ProjectType,
      title: `${String(row.data.name)} copy`.slice(0, 120),
      document,
    });
  }

  return {
    preferences: currentPreferences,
    putPreferences: async (ownerId, body) => setPreferences(ownerId, preferencesFrom(body)),
    discover,
    refresh,
    savedIdeas: async (ownerId) =>
      (await list(ownerId, "idea"))
        .filter((row) => row.data.state === "saved")
        .map(ideaFrom),
    feedback,
    replaceIdea,
    createProjectFromIdea,

    brands: async (ownerId) => (await list(ownerId, "brand")).map(brandFrom),
    createBrand,
    deleteBrand: async (ownerId, id) => {
      const row = await input.store.get(ownerId, "brand", id);
      if (!row) throw new ApiError(404, "BRAND_NOT_FOUND", "No brand recipe with that id belongs to this account.");
      await input.store.remove(ownerId, "brand", id);
    },

    exportBackup,
    importBackup,

    team: async (ownerId) => {
      const members = (await list(ownerId, "team_member")).map(memberFrom);
      const pending = (await list(ownerId, "invitation")).map(memberFrom);
      return [...members, ...pending].sort((a, b) => a.invitedAt.localeCompare(b.invitedAt));
    },
    invite,
    acceptInvitation,
    revokeMember: async (ownerId, id) => {
      const member = await input.store.get(ownerId, "team_member", id);
      if (member) {
        // Invalidate pending tokens before revoking the member. If this fails,
        // the member is still active and the whole revoke can be retried; once
        // the status is revoked, no leftover token can revive them.
        await revokePendingInvitations(
          ownerId,
          typeof member.data.email === "string" ? member.data.email : "",
        );
        // Every issued invitation carries at most the current member high-water
        // mark, so +1 fences all earlier tokens. A later invitation starts from
        // the new generation and can revive a member whose email has changed.
        const nextGeneration = (await workspaceRevocationGeneration(ownerId)) + 1;
        // Access resolution refuses a workspace_member row whose team_member is
        // not active, so a failed cleanup delete below cannot leave access.
        await input.store.update(
          ownerId,
          "team_member",
          id,
          { ...member.data, status: "revoked", revocationGeneration: nextGeneration },
          member.version,
        );
        if (typeof member.data.userId === "string") {
          const membership = await input.store.findByKey(member.data.userId, "workspace_member", ownerId);
          if (membership) await input.store.remove(member.data.userId, "workspace_member", membership.id);
        }
        return;
      }
      const invitation = await input.store.get(ownerId, "invitation", id);
      if (!invitation) throw new ApiError(404, "TEAM_MEMBER_NOT_FOUND", "No member with that id belongs to this workspace.");
      await input.store.update(ownerId, "invitation", id, { ...invitation.data, status: "revoked" }, invitation.version);
    },
    comments,
    addComment,
    approvalState,
    approve,

    formats,
    planFormat,
    languages,
    createLanguage,
    longForm,
    longFormEntitlement: longFormEntitlementForProject,
    planLongForm,
    approveLongForm,
    generateLongFormChapter: generateLongFormChapterPlan,
    reviewLongFormChapter: reviewLongFormChapterPlan,
    assembleLongForm: assembleLongFormPlanForProject,

    publishingAccounts: async (ownerId) => (await list(ownerId, "publish_account")).map(accountFrom),
    connectAccount,
    publications: async (actorId) => {
      const scopes = await publicationScopes(actorId);
      const rows = (
        await Promise.all(scopes.map((ownerId) => list(ownerId, "publication")))
      ).flat();
      // An id belongs to one scope; the map only guards a repeated scope.
      const byId = new Map(rows.map((row) => [row.id, row]));
      return [...byId.values()]
        .filter((row) => row.data.status !== "canceled")
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
        .map(publicationFrom);
    },
    draftPublication,
    updatePublicationDraft,
    cancelPublicationDraft,
    confirmPublication,
    reconcilePublication,
    publicationCandidates,
    releasePublicationVideo,
    sweepPublications,
    analytics,

    apiKeys: async (ownerId) => (await list(ownerId, "api_key")).map(keyView),
    createApiKey,
    revokeApiKey: async (ownerId, id) => {
      const row = await input.store.get(ownerId, "api_key", id);
      if (!row) throw new ApiError(404, "API_KEY_NOT_FOUND", "No API key with that id belongs to this account.");
      await input.store.update(ownerId, "api_key", id, { ...row.data, revokedAt: stamp() }, row.version);
    },
    verifyApiToken,
    createPublicJob,
    getPublicJob,

    templates: async (ownerId) => (await list(ownerId, "template")).map(templateFrom),
    createTemplate,
    refreshTemplate,
    applyTemplate,
  };
}
