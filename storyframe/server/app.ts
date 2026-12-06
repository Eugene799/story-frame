import { createHash, randomUUID } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type {
  AiErrorResponse,
  AiStatusResponse,
  AiTestSuccess,
  AiUsageListResponse,
  AiUsageRecord,
} from "../shared/ai-contract";
import { loadConfig, type AppConfig } from "./config";
import {
  providerReadiness as checkProviderReadiness,
  type ProviderReadiness,
} from "./provider-readiness";
import {
  ACCOUNT_EXPORT_MAX_BYTES,
  createSupabaseAccountService,
  listAccountObjectKeys,
  parseAccountDeleteRequest,
  type AccountService,
} from "./account";
import { renderLegalPage, type LegalPage } from "./legal";
import { CATALOG_CHECKED_ON, findModel } from "./models";
import { OLLAMA_BASE_URL, ProviderError, requestChat } from "./ollama";
import {
  SupabaseAuthError,
  createSupabaseAuth,
  type AuthenticatedUser,
  type SupabaseAuth,
} from "./supabase-auth";
import {
  UsageLedgerError,
  createSupabaseUsageLedger,
  type ExistingUsage,
  type ReservationResult,
  type UsageCompletion,
  type UsageLedger,
} from "./usage-ledger";
import {
  createSupabaseProjectSpendStore,
  type ProjectSpendStore,
} from "./spend";
import {
  createSupabaseProjectCreditStore,
  type ProjectCreditStore,
} from "./credits";
import type { ProjectCreditResponse } from "../shared/credit-contract";
import {
  createBillingService,
  createSupabaseBillingStore,
  parseBillingCheckoutRequest,
  type BillingService,
} from "./billing";
import { loadBillingPlans } from "./billing-plans";
import { resolveBillingProvider } from "./billing-selection";
import type { BillingStateResponse } from "../shared/billing-contract";
import { BACKUP_BUNDLE_MAX_BYTES } from "../shared/studio-contract";
import {
  createStudioService,
  isDiscoveryRefreshAction,
  type BackupMediaAdapter,
  type StudioPublicationDeps,
  type StudioService,
} from "./studio";
import {
  assertLongFormMinimumDuration,
  assertLongFormReady,
  assertLongFormRenderable,
  createFakeLongFormProduction,
  type LongFormProduction,
} from "./longform";
import {
  createRealLongFormProduction,
  type LongFormNarrationRequest,
  type LongFormRenderRequest,
} from "./longform-real";
import type {
  LongFormNarration,
  LongFormRender,
  LongFormSceneDraft,
} from "../shared/longform-contract";
import {
  createProjectAccessStore,
  ownerProjectAccess,
  projectAccessContext,
  type ProjectAccess,
  type ProjectAccessContext,
  type ProjectAccessResolver,
} from "./project-access";
import { createSupabaseStudioStore } from "./studio-store";
import {
  YOUTUBE_OAUTH_COOKIE,
  createStudioYouTubeTokenStore,
  createYouTubeOAuthService,
  loadYouTubeOAuthSettings,
  type YouTubeOAuthService,
  type YouTubeOAuthSettings,
} from "./youtube-oauth";
import {
  discoveryStartupWarning,
  ideaStartupWarning,
  publishStartupWarning,
  selectStudioProviders,
  type StudioProvidersSelection,
} from "./studio-providers";
import type { StudioProviders } from "./fake-studio";
import {
  sendInvitationEmail,
  sendPaymentFailedEmail,
  sendPublicationUnresolvedEmail,
} from "./resend";
import { readVersion } from "./version";
import { buildSecurityHeaders } from "./security-headers";
import {
  createHttpWebhookTransport,
  createWebhookDispatcher,
  type WebhookHttpsRequest,
} from "./webhook-delivery";
import {
  PROJECT_LIMITS,
  PROJECT_LIST_LIMIT,
  PROJECT_NOT_FOUND_MESSAGE,
  createSupabaseProjectStore,
  assertSceneLocks,
  carrySceneLocks,
  isProjectId,
  migrateDocument,
  parseDocument,
  parseProjectExportInput,
  parseProjectRestore,
  parseProjectUpdate,
  parseProjectWrite,
  type ProjectStore,
} from "./projects";
import {
  CAMPAIGN_NOT_FOUND_MESSAGE,
  PRODUCT_LIMITS,
  PRODUCT_NOT_FOUND_MESSAGE,
  createSupabaseProductStore,
  isProductId,
  parseCampaignUpdate,
  parseCampaignWrite,
  parseProductUpdate,
  parseProductWrite,
  type ProductStore,
  type ProductWriteWithClaims,
} from "./products";
import {
  AD_CONCEPT_NOT_FOUND_MESSAGE,
  AdConceptInvalidError,
  buildAdConceptPrompt,
  buildAdManifest,
  buildAdSnapshot,
  createSupabaseAdConceptStore,
  generateAdConceptPayload,
  hashAdSnapshot,
  parseAdConceptGenerateRequest,
  parseAdConceptSelectRequest,
  snapshotMediaIds,
  type AdConceptStore,
} from "./ad-concepts";
import { manifestMediaIds, mergeAdConceptScenes } from "./ad-concept-project";
import { AD_CONCEPT_LIMITS, type ProductAdVariantExport } from "../shared/ad-concept-contract";
import { VIDEO_CREDITS_PER_SECOND, type VideoUsageSummary } from "../shared/video-contract";
import { ApiError } from "./api-error";
import { DiscoveryQuotaError } from "./discovery-quota";
import type { MediaKind, MediaRecord } from "../shared/media-contract";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import type { ProductRecord } from "../shared/product-contract";
import { buildProjectExport } from "../shared/project-export";
import type {
  ImageBillingView,
  ImageEstimate,
  ImageGenerationRecord,
  ImagePendingJob,
} from "../shared/image-generation-contract";
import {
  IMAGE_MODELS,
  fetchLeonardoGeneration,
  generateWithCloudflare,
  isImageProviderConfigured,
  loadImageProviderSettings,
  startLeonardoGeneration,
  type LeonardoGenerationStatus,
} from "./image-providers";
import {
  createSupabaseImageGenerationStore,
  estimateImageGeneration,
  parseImageGenerationInput,
  resolveImageRequest,
  type ImageGenerationStore,
  type ResolvedImageRequest,
} from "./image-generations";
import {
  MEDIA_NOT_FOUND_MESSAGE,
  createSupabaseMediaStore,
  detectMediaType,
  isMediaId,
  limitForKind,
  mediaObjectKey,
  mediaTypeMatches,
  newMediaId,
  parseMediaInitiate,
  parseMediaReferenceWrite,
  sweepMedia,
  type MediaStore,
} from "./media";
import { R2Error, createR2Client, type R2Client } from "./r2";
import {
  createSupabaseFootageStore,
  footageLimitsView,
  footageObjectKey,
  footageReferenceId,
  isFootageContentType,
  measureFootage,
  parseFootageComplete,
  parseFootageInitiate,
  type FootageMeasurement,
  type FootageStore,
} from "./footage";
import type { FootageContentType, FootageSource } from "../shared/footage-contract";
import {
  createSupabaseR2UsageStore,
  recordR2UsageBestEffort,
  type R2UsageStore,
} from "./r2-usage";
import { DEEPGRAM_PREVIEW_TEXT, loadDeepgramSettings, synthesizeSpeech } from "./deepgram";
import {
  applyTranscriptCorrection,
  correctionRequestSha256,
  createSupabaseFootageTranscriptStore,
  transcriptionRequestSha256,
  transcriptContentSha256,
  type FootageTranscriptStore,
} from "./footage-transcript";
import {
  DEEPGRAM_STT_OPTION_FINGERPRINT,
  transcribeDeepgram,
  transcriptCostUsd,
} from "./deepgram-stt";
import {
  DEEPGRAM_STT_RATE_VERSION,
  type TranscriptCorrectionInput,
} from "../shared/transcript-contract";
import {
  buildClipProposalPrompt,
  ClipProposalInvalidError,
  generateClipProposals,
  withRevisionWarning,
} from "./clip-proposals";
import {
  createSupabaseClipProposalStore,
  type ClipProposalStore,
} from "./footage-clip-proposals";
import {
  CLIP_PROPOSAL_MAX_INSTRUCTION_CHARS,
  type ClipProposalGenerationRequest,
  type ClipProposalResponse,
  type ClipProposalListResponse,
} from "../shared/clip-proposal-contract";
import {
  parseClipExportBatchInput,
  parseClipExportInput,
  planClipExport,
} from "./clip-export";
import {
  createClipExportService,
  createSupabaseClipExportStore,
  type ClipExportService,
} from "./clip-exports";
import {
  buildEditPlan,
  createSupabaseEditPlanStore,
  parseEditPlanApplyRequest,
  parseEditPlanInput,
  projectFingerprint,
  type EditPlanStore,
} from "./edit-plans";
import type {
  EditPlanApplyResponse,
  EditPlanResponse,
} from "../shared/edit-plan-contract";
import type {
  ClipExportBatchResponse,
  ClipExportBatchResult,
  ClipExportDetailResponse,
  ClipExportFraming,
  ClipExportListResponse,
  ClipExportPlaybackResponse,
  ClipExportResponse,
} from "../shared/clip-export-contract";
import {
  createSupabaseNarrationUsageStore,
  type NarrationUsageStore,
  type NarrationUsageTotals,
} from "./narration-usage";
import {
  NARRATION_VOICES,
  buildNarrationScript,
  createSupabaseNarrationStore,
  narrationFingerprint,
  findNarrationVoice,
  measureAudioDuration,
  parseAudioAttachInput,
  parseAudioSettings,
  parseNarrationGenerateInput,
  readNarrationScript,
  type NarrationStore,
} from "./narration";
import { loadJson2VideoSettings, parseVideoExportInput } from "./json2video";
import {
  createSupabaseVideoExportStore,
  createVideoExportService,
  type VideoExportService,
  type VideoExportStore,
} from "./video-exports";
import { createLipsyncService, createSupabaseLipsyncStore, type LipsyncService } from "./lipsync";
import { loadEverypixelSettings } from "./everypixel";
import { parseLipsyncExportInput } from "../shared/lipsync-contract";
import {
  DEEPGRAM_AURA2_USD_PER_1K_CHARS,
  DEEPGRAM_RATE_VERSION,
  NARRATION_MAX_CHARS,
  type NarrationKind,
  type NarrationStateResponse,
  type NarrationUsageSummary,
  type NarrationTiming,
  type NarrationTrack,
} from "../shared/narration-contract";
import { startJobScheduler } from "./job-scheduler";
import { createSupabaseJobLease, withLeaseRenewal, type JobLease, type RowClaim } from "./job-lease";
import { serveStatic } from "./static";
import { createSupabaseModelHealthStore, type ModelHealthStore } from "./model-health";
import {
  PLANNING_LIMITS,
  PLANNING_MODELS,
  applyPlanningProposal,
  buildPlanningPrompt,
  findPlanningRoute,
  generatePlanningPayload,
  insufficientEvidencePayload,
  PlanningInvalidError,
  planningRegistryWithModels,
  type ResolvedPlanningRoute,
} from "./planning";
import {
  PLANNING_ROUTES,
  type PlanningAttemptStatusResponse,
  type PlanningPayload,
  type PlanningRoute,
  type PlanningStartRequest,
  type PlanningStatus,
} from "../shared/planning-contract";
import {
  PROFILE_LIMITS,
  createSupabaseProfileStore,
  parseProfileUpdate,
  type ProfileStore,
} from "./profiles";
import {
  buildStockProvenance,
  createStockSearch,
  createSupabaseStockCache,
  downloadStockAsset,
  parseStockImport,
  parseStockSearchInput,
  type HostLookup,
  type StockCacheStore,
} from "./stock";
import {
  CHILD_LIMITS,
  createSupabaseChildStore,
  isChildId,
  parseClaimUpdate,
  parseClaimWrite,
  parseJobUpdate,
  parseJobWrite,
  parseProposalUpdate,
  parseProposalWrite,
  parseRenderWrite,
  parseSceneList,
  parseSourceWrite,
  type ChildStore,
} from "./project-children";

const MAX_CONCURRENT_PER_USER = 1;
const RATE_LIMIT_WINDOW_MS = 60_000;
/** Pending images one sweep pass resumes, so a backlog cannot run forever. */
const IMAGE_RESUME_PASS_LIMIT = 25;
const LEDGER_READY_TTL_MS = 30_000;
const CHILD_RESOURCES = new Set(["scenes", "sources", "claims", "proposals", "jobs", "renders"]);
const PROJECT_REVISIONS_LIMIT = 20;
const USAGE_PAGE_SIZE = 20;
const PLANNING_BODY_BYTES = 8 * 1024;
// Backups carry base64 media bytes in the JSON bundle. The per-media and
// per-object limits still apply on restore; this only bounds the envelope.
// Export uses the same bound and excludes media that would exceed it.
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
/** Passed to an advance that holds no stored claim, so it has no deadline to hit. */
const NO_ROW_DEADLINE = new AbortController().signal;

/** A pending generation settled by the poll its request started, or by a sweep. */
interface ImageSettlement {
  generation: ImageGenerationRecord;
  media: MediaRecord | null;
}

const ABANDONED_MESSAGE =
  "This attempt did not finish, so its outcome is unknown and it was not retried. Ollama may have charged for it. Use a new Idempotency-Key only if you accept a possible duplicate charge.";

export interface ServerOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Test seam for provider readiness; production performs the bounded live check. */
  providerReadiness?: (env: NodeJS.ProcessEnv) => Promise<ProviderReadiness>;
  /** Keep the fake provider out of R2's fetch path in route tests. */
  sttFetchImpl?: typeof fetch;
  now?: () => number;
  logger?: { error(message: string): void; warn?(message: string): void };
  /** Test seam for the backup envelope; defaults to the shared limit. */
  backupBundleMaxBytes?: number;
  /** DNS resolver for stock import checks; tests inject a deterministic one. */
  hostLookup?: HostLookup;
  /** Pinned HTTPS POST for webhook delivery; tests inject a local double. */
  webhookRequest?: WebhookHttpsRequest;
  /** Test seam for a fake-backed Studio provider bundle. */
  studioProviders?: StudioProviders;
  /** Test seam for the live publication path's render and token lookups. */
  publicationDeps?: StudioPublicationDeps;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Structured recovery data carried to the client, when a code has one. */
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function readBearer(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function readIdempotencyKey(request: IncomingMessage): string {
  const header = request.headers["idempotency-key"];
  if (typeof header !== "string" || header.trim().length === 0) {
    throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "An Idempotency-Key header is required.");
  }
  const key = header.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      "INVALID_IDEMPOTENCY_KEY",
      "Idempotency-Key must be 8-128 characters from A-Z, a-z, 0-9, dot, underscore, colon, or hyphen.",
    );
  }
  return key;
}

function hashRequest(modelId: string, prompt: string): string {
  return createHash("sha256").update(modelId).update("\n").update(prompt).digest("hex");
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

function buildStatus(config: AppConfig, ledgerReady: boolean, planning: PlanningStatus): AiStatusResponse {
  const authConfigured = config.supabaseUrl !== null && config.supabasePublishableKey !== null;
  const ledgerConfigured = config.supabaseUrl !== null && config.supabaseServiceRoleKey !== null;

  return {
    service: "storyframe-ai",
    mode: "development",
    keyConfigured: config.apiKey !== null,
    configured: config.apiKey !== null && authConfigured && ledgerConfigured && ledgerReady,
    auth: {
      mode: "supabase",
      configured: authConfigured,
      publishableKeyConfigured: config.supabasePublishableKey !== null,
    },
    ledger: {
      configured: ledgerConfigured,
      ready: ledgerReady,
      serviceRoleConfigured: config.supabaseServiceRoleKey !== null,
      table: "ai_usage",
    },
    provider: { name: "ollama-cloud", baseUrl: OLLAMA_BASE_URL },
    catalog: { source: "ollama.com/api/tags", checkedOn: CATALOG_CHECKED_ON },
    limits: {
      promptMaxChars: config.promptMaxChars,
      bodyMaxBytes: config.bodyMaxBytes,
      providerTimeoutMs: config.providerTimeoutMs,
      maxOutputTokens: config.maxOutputTokens,
      maxConcurrentRequests: MAX_CONCURRENT_PER_USER,
      requestsPerMinute: config.requestsPerMinute,
      abandonAfterMs: config.abandonAfterMs,
    },
    models: config.models,
    planning,
  };
}

function failure(
  code: string,
  message: string,
  upstreamStatus?: number,
  details?: unknown,
): AiErrorResponse {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
      ...(details !== undefined ? { details } : {}),
    },
  };
}

function requireMediaBucket<T>(action: () => Promise<T>): Promise<T> {
  return action().catch((error: unknown) => {
    if (error instanceof R2Error) {
      throw new HttpError(503, "MEDIA_STORAGE_UNAVAILABLE", "The private media bucket is temporarily unavailable.");
    }
    throw error;
  });
}

function toErrorResponse(error: unknown): { status: number; body: AiErrorResponse } {
  if (error instanceof HttpError) {
    return {
      status: error.status,
      body: failure(error.code, error.message, undefined, error.details),
    };
  }
  // Provider errors are already sanitized; route them through the same path.
  if (error instanceof ProviderError) {
    return { status: error.status, body: failure(error.code, error.message, error.upstreamStatus) };
  }
  if (error instanceof ApiError) {
    return { status: error.status, body: failure(error.code, error.message) };
  }
  if (error instanceof DiscoveryQuotaError) {
    return {
      status:
        error.code === "DISCOVERY_QUOTA_EXCEEDED" || error.code === "DISCOVERY_ACCOUNT_LIMIT"
          ? 429
          : 503,
      body: failure(error.code, error.message),
    };
  }
  return { status: 500, body: failure("INTERNAL_ERROR", "Unexpected server error.") };
}

function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.");
  }

  const declaredLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HttpError(413, "BODY_TOO_LARGE", `Request body must be at most ${maxBytes} bytes.`);
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        settled = true;
        reject(new HttpError(413, "BODY_TOO_LARGE", `Request body must be at most ${maxBytes} bytes.`));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });

    // A client can disappear after sending headers and part of a body. Without
    // settling here, the body promise never resolves and the per-user in-flight
    // slot is held until the process exits.
    request.on("aborted", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "The request body was interrupted."));
    });

    request.on("close", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "The request body was interrupted."));
    });

    request.on("end", () => {
      if (settled) return;
      settled = true;
      if (total === 0) {
        reject(new HttpError(400, "INVALID_BODY", "A JSON request body is required."));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "INVALID_JSON", "Request body must be valid JSON."));
      }
    });

    request.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "Could not read the request body."));
    });
  });
}

function readRawBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.");
  }
  const declaredLength = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HttpError(413, "BODY_TOO_LARGE", `Request body must be at most ${maxBytes} bytes.`);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        settled = true;
        reject(new HttpError(413, "BODY_TOO_LARGE", `Request body must be at most ${maxBytes} bytes.`));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.on("aborted", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "The request body was interrupted."));
    });
    request.on("close", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "The request body was interrupted."));
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      if (total === 0) {
        reject(new HttpError(400, "INVALID_BODY", "A JSON request body is required."));
        return;
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "INVALID_BODY", "Could not read the request body."));
    });
  });
}

function parsePlanningStart(body: unknown, currentVersion: number): PlanningStartRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "INVALID_PLANNING_REQUEST", "Request body must be a JSON object.");
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "route" && key !== "instruction" && key !== "baseVersion") {
      throw new HttpError(400, "UNEXPECTED_FIELD", "Request body may only contain route, instruction, and baseVersion.");
    }
  }
  if (typeof record.route !== "string" || !PLANNING_ROUTES.includes(record.route as PlanningRoute)) {
    throw new HttpError(400, "INVALID_PLANNING_ROUTE", `route must be one of ${PLANNING_ROUTES.join(", ")}.`);
  }
  let instruction = "";
  if (record.instruction !== undefined && record.instruction !== null) {
    if (typeof record.instruction !== "string") {
      throw new HttpError(400, "INVALID_PLANNING_REQUEST", "instruction must be a string.");
    }
    instruction = record.instruction.trim();
    if (instruction.length > PLANNING_LIMITS.instructionChars) {
      throw new HttpError(
        400,
        "INVALID_PLANNING_REQUEST",
        `instruction must be at most ${PLANNING_LIMITS.instructionChars} characters.`,
      );
    }
  }
  const baseVersion = record.baseVersion;
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 1) {
    throw new HttpError(400, "INVALID_PLANNING_REQUEST", "baseVersion must be a positive integer.");
  }
  if (baseVersion !== currentVersion) {
    // The caller reviewed a different document; refusing here keeps a stale
    // plan from being generated against wording the user can no longer see.
    throw new HttpError(
      409,
      "STALE_PLANNING_REQUEST",
      `This project is at version ${currentVersion}, not ${baseVersion}. Reload it before planning.`,
    );
  }
  return { route: record.route as PlanningRoute, instruction, baseVersion };
}

function parseClipProposalStart(body: unknown): ClipProposalGenerationRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "INVALID_CLIP_PROPOSAL_REQUEST", "Request body must be a JSON object.");
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "baseRevision" && key !== "instruction") {
      throw new HttpError(
        400,
        "UNEXPECTED_FIELD",
        "Request body may only contain baseRevision and instruction.",
      );
    }
  }
  if (
    typeof record.baseRevision !== "number" ||
    !Number.isInteger(record.baseRevision) ||
    record.baseRevision < 1
  ) {
    throw new HttpError(400, "INVALID_CLIP_PROPOSAL_REQUEST", "baseRevision must be a positive integer.");
  }
  let instruction = "";
  if (record.instruction !== undefined && record.instruction !== null) {
    if (typeof record.instruction !== "string") {
      throw new HttpError(400, "INVALID_CLIP_PROPOSAL_REQUEST", "instruction must be a string.");
    }
    instruction = record.instruction.trim();
    if (instruction.length > CLIP_PROPOSAL_MAX_INSTRUCTION_CHARS) {
      throw new HttpError(
        400,
        "INVALID_CLIP_PROPOSAL_REQUEST",
        `instruction must be at most ${CLIP_PROPOSAL_MAX_INSTRUCTION_CHARS} characters.`,
      );
    }
  }
  return { baseRevision: record.baseRevision, instruction };
}

function validateTestBody(body: unknown, config: AppConfig): { modelId: string; prompt: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object.");
  }

  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "model" && key !== "prompt") {
      throw new HttpError(400, "UNEXPECTED_FIELD", "Request body may only contain 'model' and 'prompt'.");
    }
  }

  const model = record.model;
  if (typeof model !== "string" || model.trim().length === 0) {
    throw new HttpError(400, "INVALID_MODEL", "A model selection is required.");
  }

  const promptValue = record.prompt;
  if (typeof promptValue !== "string") {
    throw new HttpError(400, "INVALID_PROMPT", "A prompt string is required.");
  }

  const prompt = promptValue.trim();
  if (prompt.length === 0) {
    throw new HttpError(400, "INVALID_PROMPT", "Prompt must not be empty.");
  }
  if (prompt.length > config.promptMaxChars) {
    throw new HttpError(400, "PROMPT_TOO_LONG", `Prompt must be at most ${config.promptMaxChars} characters.`);
  }

  return { modelId: model.trim(), prompt };
}

export function createStoryframeServer(options: ServerOptions = {}): Server {
  const env = options.env ?? process.env;
  const providerCheck = options.providerReadiness ?? checkProviderReadiness;
  const config = loadConfig(env);
  const responseSecurityHeaders = buildSecurityHeaders({
    supabaseUrl: config.supabaseUrl,
    r2Endpoint: config.r2?.endpoint ?? null,
  });
  const log = options.logger ?? console;
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl;
  const sttFetchImpl = options.sttFetchImpl ?? fetchImpl;
  const recentRequestsByUser = new Map<string, number[]>();
  const inFlightByUser = new Map<string, number>();
  // One image generation per account at a time, so a double submit cannot
  // spend provider credit twice before the usage check sees the first row.
  const imageInFlight = new Set<string>();
  // One settlement per generation inside this process; the stored row claim
  // taken by advancePendingImage covers a second instance.
  const imageAdvancing = new Map<string, Promise<ImageSettlement | null>>();
  let lastRateLimitSweep = 0;
  let ledgerReadiness: { value: boolean; checkedAt: number } | null = null;

  const auth: SupabaseAuth | null =
    config.supabaseUrl && config.supabasePublishableKey
      ? createSupabaseAuth({
          url: config.supabaseUrl,
          publishableKey: config.supabasePublishableKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  // Account export and auth-user deletion use the service role. The user id is
  // always the verified session id, never a body value.
  const accountService: AccountService | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseAccountService({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const ledger: UsageLedger | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseUsageLedger({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const projectStore: ProjectStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseProjectStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const spendStore: ProjectSpendStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseProjectSpendStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const creditStore: ProjectCreditStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseProjectCreditStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const studioStore =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseStudioStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const webhookDispatcher = studioStore
    ? createWebhookDispatcher({
        store: studioStore,
        transport: createHttpWebhookTransport({
          request: options.webhookRequest,
          timeoutMs: config.webhook.timeoutMs,
          hostLookup: options.hostLookup,
        }),
        now,
        maxAttempts: config.webhook.maxAttempts,
        baseDelayMs: config.webhook.baseDelayMs,
        maxDelayMs: config.webhook.maxDelayMs,
        logger: log,
      })
    : null;
  // Project rows stay owner-scoped. Accepted workspace members get an
  // effective-owner lookup, so every existing project route keeps its owner
  // check while a member can read/update the shared project.
  const projectAccess = projectStore && studioStore ? createProjectAccessStore(projectStore, studioStore) : projectStore;

  // OAuth is off unless every input is present. A partial configuration must
  // fail closed at the route, not prevent the rest of the app from starting.
  const youtubeOAuthConfig = loadYouTubeOAuthSettings(options.env ?? process.env);
  const youtubeOAuth: YouTubeOAuthService | null =
    youtubeOAuthConfig.settings && studioStore
      ? createYouTubeOAuthService({
          settings: youtubeOAuthConfig.settings,
          store: createStudioYouTubeTokenStore(studioStore),
          fetchImpl,
          now,
        })
      : null;

  const billingPlans = loadBillingPlans(options.env ?? process.env);
  const billingEnv = options.env ?? process.env;
  // The dunning notice and the portal return use the public app origin. Both
  // stay optional: without them the webhook still records the past-due state.
  const resendSettings = config.resend;
  const portalReturnUrl = config.allowedOrigin
    ? new URL("/app?billing=past_due", config.allowedOrigin).toString()
    : undefined;
  const publicationNoticeUrl = config.allowedOrigin
    ? new URL("/studio", config.allowedOrigin).toString()
    : undefined;
  // Explicit selection fails closed: unset disables billing, and an unknown
  // value or a selected provider missing its credentials fails startup.
  const billingProvider = resolveBillingProvider(billingEnv, {
    timeoutMs: config.providerTimeoutMs,
    fetchImpl,
    now,
  });
  const billingStore =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseBillingStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const billing: BillingService | null =
    billingStore && billingProvider
      ? createBillingService({
          store: billingStore,
          plans: billingPlans,
          provider: billingProvider.provider,
          webhookSecret: billingProvider.webhookSecret,
          // A provider event whose local row is gone is only a no-op when the
          // account itself is gone; otherwise it may be an out-of-order event
          // that must keep retrying until its row exists.
          accountExists: async (ownerId) => (accountService ? accountService.userExists(ownerId) : true),
          notifyPaymentFailed: async ({ ownerId, planName }) => {
            if (!resendSettings || !portalReturnUrl) return;
            const to = accountService ? await accountService.ownerEmail(ownerId) : null;
            if (!to) return;
            await sendPaymentFailedEmail({
              settings: resendSettings,
              to,
              planName,
              updateUrl: portalReturnUrl,
              fetchImpl,
            });
          },
          portalReturnUrl,
          now,
          logger: log,
        })
      : null;

  const catalogStore: ProductStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseProductStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const adConceptStore: AdConceptStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseAdConceptStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const profileStore: ProfileStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseProfileStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const childStore: ChildStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseChildStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  // Accounting is optional: media uploads must keep working while migration 28
  // is unapplied, and the ledger holds only project-attributable operations.
  const r2UsageStore: R2UsageStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseR2UsageStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const mediaStore: MediaStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseMediaStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
          r2Usage: r2UsageStore ?? undefined,
          logger: log,
        })
      : null;

  // Footage rows live in migration 29. The store is created independently of
  // media so a deployment without that migration still serves media normally.
  const footageStore: FootageStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseFootageStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const footageTranscriptStore: FootageTranscriptStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseFootageTranscriptStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const clipProposalStore: ClipProposalStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseClipProposalStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const clipExportStore: ReturnType<typeof createSupabaseClipExportStore> | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseClipExportStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const editPlanStore: EditPlanStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseEditPlanStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const modelHealth: ModelHealthStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseModelHealthStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;

  const mediaObjects: R2Client | null = config.r2 ? createR2Client(config.r2, { fetchImpl, now }) : null;

  const studioBackupMedia: BackupMediaAdapter | undefined = mediaStore && mediaObjects
    ? {
        read: async (ownerId, projectId, mediaId, maxBytes) => {
          const stored = await mediaStore.get(ownerId, projectId, mediaId);
          if (!stored || stored.media.status !== "ready") return null;
          const bytes = await mediaObjects.get(stored.objectKey);
          if (!bytes) return null;
          return {
            kind: stored.media.kind,
            contentType: stored.media.contentType,
            byteSize: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            // Never base64-encode an object the envelope cannot carry.
            dataBase64: maxBytes !== undefined && bytes.length > maxBytes ? null : bytes.toString("base64"),
          };
        },
        write: async (ownerId, projectId, media) => {
          const mediaId = newMediaId();
          const objectKey = mediaObjectKey(ownerId, mediaId);
          const upload = mediaObjects.presignPut(objectKey, config.media.uploadUrlSeconds);
          const uploadExpiresAt = new Date(
            now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
          ).toISOString();
          await mediaStore.createPending(ownerId, projectId, {
            id: mediaId,
            kind: media.kind,
            contentType: media.contentType,
            byteSize: media.byteSize,
            sceneKey: null,
            objectKey,
            uploadExpiresAt,
            provenance: null,
          });
          try {
            const bytes = Buffer.from(media.dataBase64, "base64");
            const put = await (fetchImpl ?? fetch)(upload.url, {
              method: "PUT",
              headers: { "Content-Type": media.contentType },
              body: new Uint8Array(bytes),
              signal: AbortSignal.timeout(config.image.downloadTimeoutMs),
            });
            if (!put.ok) throw new Error("Backup media upload was rejected.");
            const head = await mediaObjects.head(objectKey);
            if (!head) throw new Error("Backup media was not stored.");
            const ready = await mediaStore.markReady(ownerId, projectId, mediaId, {
              contentType: media.contentType,
              byteSize: head.byteSize,
            });
            if (!ready) throw new Error("Backup media row changed during restore.");
            return mediaId;
          } catch (error) {
            await mediaStore.markDeleted(ownerId, projectId, mediaId).catch(() => undefined);
            await mediaObjects.delete(objectKey).catch(() => undefined);
            throw error;
          }
        },
      }
    : undefined;
  const clipExports: ClipExportService | null =
    clipExportStore && mediaStore && projectAccess && mediaObjects
      ? createClipExportService({
          store: clipExportStore,
          media: mediaStore,
          projects: projectAccess,
          objects: mediaObjects,
          settings: loadJson2VideoSettings(options.env ?? process.env),
          limits: config.video,
          mediaLimits: config.media,
          claimRow: rowClaimer("clip-row", "CLIP_ROW"),
          fetchImpl,
          now,
          logger: log,
        })
      : null;

  const imageStore: ImageGenerationStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseImageGenerationStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  // Credentials stay in this process; the store records only the model and job.
  const imageSettings = loadImageProviderSettings(options.env ?? process.env);

  const narrationStore: NarrationStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseNarrationStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const narrationUsageStore: NarrationUsageStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseNarrationUsageStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const narrationSettings = loadDeepgramSettings(options.env ?? process.env);
  // One billable narration/preview at a time per account, so two tabs and two
  // projects cannot race the usage read and spend twice.
  const narrationInFlight = new Set<string>();

  const videoExportStore: ReturnType<typeof createSupabaseVideoExportStore> | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseVideoExportStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  // The service exists without a provider key so listing, reading, playback and
  // deletion keep working; only submission refuses when the key is absent.
  const videoExports: VideoExportService | null =
    videoExportStore && mediaStore && narrationStore && projectAccess && mediaObjects
      ? createVideoExportService({
          store: videoExportStore,
          media: mediaStore,
          narration: narrationStore,
          projects: projectAccess,
          formatPlans: studioStore ?? undefined,
          objects: mediaObjects,
          settings: loadJson2VideoSettings(options.env ?? process.env),
          limits: config.video,
          mediaLimits: config.media,
          fetchImpl,
          now,
          logger: log,
          r2Usage: r2UsageStore ?? undefined,
          claimRow: rowClaimer("video-row", "VIDEO_ROW"),
        })
      : null;

  // Phase 18 long-form production. Narration is metered by the same
  // narration_usage ledger as short-form; the render is submitted through a
  // second VideoExportService bound to the real export store so the existing
  // sweep settles it and charges video_usage exactly once.
  function longFormNarrationChunks(text: string): string[] {
    const max = 1900;
    const normalized = text.trim();
    if (normalized.length <= max) return normalized ? [normalized] : [];
    const chunks: string[] = [];
    let current = "";
    const flush = () => {
      if (current.trim()) chunks.push(current.trim());
      current = "";
    };
    for (const raw of normalized.split(/(?<=[.!?])\s+|\n{2,}/)) {
      let part = raw;
      while (part.length > max) {
        if (current) flush();
        chunks.push(part.slice(0, max));
        part = part.slice(max);
      }
      if (!part) continue;
      const next = current ? `${current} ${part}` : part;
      if (next.length > max) {
        flush();
        current = part;
      } else {
        current = next;
      }
    }
    flush();
    return chunks;
  }

  async function produceLongFormNarration(
    request: LongFormNarrationRequest,
  ): Promise<LongFormNarration> {
    if (!narrationSettings.apiKey) {
      throw new HttpError(
        503,
        "LONG_FORM_NARRATION_UNAVAILABLE",
        "DEEPGRAM_API_KEY is not configured on the server, so long-form narration was not synthesized.",
      );
    }
    const voice = findNarrationVoice(request.voiceModel);
    if (!voice) {
      throw new HttpError(400, "INVALID_VOICE", "voiceModel must be one of the listed Deepgram Aura-2 voices.");
    }
    const chunks = longFormNarrationChunks(request.text);
    if (chunks.length === 0) {
      throw new HttpError(422, "LONG_FORM_EMPTY_SCRIPT", "The reviewed chapters have no narration to synthesize.");
    }
    // Reserve the whole piece before the first provider call. Reserving per
    // chunk can spend most of the budget and then refuse the tail, discarding
    // audio the account has already paid for.
    const characters = chunks.reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
    const release = acquireNarrationSlot(request.ownerId);
    let usageId: string | null = null;
    let settled = false;
    const buffers: Buffer[] = [];
    let contentType = "audio/mpeg";
    let costUsd = 0;
    let rateVersion = DEEPGRAM_RATE_VERSION;
    try {
      usageId = await beginNarrationUsage(
        request.ownerId,
        request.projectId,
        "generation",
        characters,
      );
      for (const chunk of chunks) {
        const speech = await synthesizeSpeech({
          settings: narrationSettings,
          voiceModel: voice.model,
          text: chunk,
          // Narration has its own (longer) timeout; the AI planning timeout is
          // too short for a near-limit TTS chunk and aborted valid audio.
          timeoutMs: config.narration.timeoutMs,
          maxBytes: 16 * 1024 * 1024,
          fetchImpl,
        });
        buffers.push(speech.bytes);
        contentType = speech.contentType;
        costUsd += speech.costUsd;
        rateVersion = speech.rateVersion;
      }
      await settleNarrationUsage(request.ownerId, usageId, "succeeded");
      settled = true;

      const bytes = Buffer.concat(buffers);
      const durationSeconds = await measureAudioDuration(bytes, contentType);
      if (durationSeconds === null) {
        throw new HttpError(
          422,
          "LONG_FORM_NARRATION_UNMEASURABLE",
          "The narration audio could not be measured, so it was not saved.",
        );
      }
      const media = await persistGeneratedAudio(request.ownerId, request.projectId, bytes, contentType);
      await requireMediaStore().addReference(request.ownerId, request.projectId, media.id, {
        refKind: "other",
        // Prefixed so project deletion can tell this plan reference from a
        // catalog product UUID; both use the polymorphic `other` kind.
        refId: `longform:${request.planId}`,
      });
      return {
        mediaId: media.id,
        contentType,
        durationSeconds,
        characters,
        costUsd: Number(costUsd.toFixed(6)),
        voiceModel: voice.model,
        rateVersion,
      };
    } catch (error) {
      // The provider may already have billed some chunks; a failed attempt
      // still counts against the rolling narration budget.
      if (usageId && !settled) await settleNarrationUsage(request.ownerId, usageId, "failed");
      throw error;
    } finally {
      release();
    }
  }

  function longFormRenderDocument(
    project: ProjectRecord,
    chapters: LongFormRenderRequest["chapters"],
    totalDurationSeconds: number,
  ): ProjectDocumentV2 {
    const scenes = chapters.flatMap((chapter) =>
      chapter.scenes.map((scene, index) => {
        const id = `${chapter.id}-scene-${index + 1}`;
        return {
          id,
          heading: `${chapter.title}: ${scene.heading}`.slice(0, 200),
          body: scene.narration,
          visualDirection: scene.visualDirection,
          assetIds: [],
          onScreenText: scene.onScreenText,
          durationSeconds: scene.durationSeconds,
          approved: true,
          approvedFingerprint: createHash("sha256").update(`${id}\n${scene.narration}`).digest("hex"),
          locks: {
            narration: false,
            visualDirection: false,
            onScreenText: false,
            duration: false,
          },
        };
      }),
    );
    return {
      ...project.document,
      summary: "",
      scenes,
      brief: { ...project.document.brief, targetDurationSeconds: totalDurationSeconds },
    };
  }

  /**
   * The render service reads one project and one narration track through the
   * normal export path, without writing either. Both are bound to the request
   * so concurrent long-form jobs cannot see each other's document or audio.
   */
  function longFormRenderService(
    store: VideoExportStore,
    project: ProjectRecord,
    track: NarrationTrack,
  ): VideoExportService {
    if (!mediaStore || !mediaObjects) {
      throw new HttpError(
        503,
        "LONG_FORM_RENDER_UNAVAILABLE",
        "The media store is not configured, so the long-form render was not submitted.",
      );
    }

    const unavailable = async (): Promise<never> => {
      throw new HttpError(
        503,
        "LONG_FORM_RENDER_UNAVAILABLE",
        "This long-form render adapter only reads the synthetic project it is given.",
      );
    };
    const projects: ProjectStore = {
      list: unavailable,
      get: async (_ownerId, projectId) => {
        if (projectId !== project.id) {
          throw new HttpError(404, "PROJECT_NOT_FOUND", PROJECT_NOT_FOUND_MESSAGE);
        }
        return project;
      },
      create: unavailable,
      update: unavailable,
      listRevisions: unavailable,
      getRevision: unavailable,
      remove: unavailable,
    };
    const narration: NarrationStore = {
      active: async () => ({ narration: track, music: null }),
      create: unavailable,
      updateActive: async () => null,
      removeActive: async () => null,
    };

    return createVideoExportService({
      store,
      media: mediaStore,
      narration,
      projects,
      formatPlans: studioStore ?? undefined,
      objects: mediaObjects,
      settings: loadJson2VideoSettings(options.env ?? process.env),
      limits: config.video,
      mediaLimits: config.media,
      fetchImpl,
      now,
      logger: log,
      r2Usage: r2UsageStore ?? undefined,
      claimRow: rowClaimer("long-form-video-row", "LONG_FORM_VIDEO_ROW"),
    });
  }

  async function submitLongFormRender(request: LongFormRenderRequest): Promise<{ exportId: string }> {
    const project = await requireProjects().get(request.ownerId, request.projectId);
    if (project.version !== request.projectVersion) {
      throw new HttpError(
        409,
        "PROJECT_VERSION_CONFLICT",
        "The project changed while the long-form plan was being assembled. Refresh and retry.",
      );
    }
    const document = longFormRenderDocument(
      project,
      request.chapters,
      request.totalDurationSeconds,
    );
    const stamp = new Date(now()).toISOString();
    const voice = findNarrationVoice(request.narration.voiceModel);
    const syntheticProject: ProjectRecord = {
      id: project.id,
      projectType: project.projectType,
      title: `${project.title} (long-form)`,
      schemaVersion: 2,
      version: project.version,
      createdAt: project.createdAt,
      updatedAt: stamp,
      document,
    };
    const track: NarrationTrack = {
      id: `long-form-${request.planId}`,
      kind: "narration",
      source: "deepgram",
      status: "active",
      mediaId: request.narration.mediaId,
      voiceModel: request.narration.voiceModel,
      voiceName: voice?.name ?? null,
      scriptFingerprint: narrationFingerprint(document),
      scriptCharacters: Array.from(
        request.chapters.flatMap((chapter) => chapter.scenes.map((scene) => scene.narration.trim())).join("\n\n"),
      ).length,
      durationSeconds: request.narration.durationSeconds,
      volume: 1,
      muted: false,
      costUsd: request.narration.costUsd,
      costRateVersion: request.narration.rateVersion,
      createdAt: stamp,
    };
    const store = videoExportStore;
    if (!store) {
      throw new HttpError(
        503,
        "LONG_FORM_RENDER_UNAVAILABLE",
        "The video export store is not configured, so the long-form render was not submitted.",
      );
    }
    // One paid render per plan content. The key changes when a plan is rebuilt
    // with different chapters or narration, but stays stable when the submit
    // succeeded and only the checkpoint did not, so a retry replays instead of
    // paying for a second render. A failed export stays retryable under a
    // fresh key.
    const planKey = `long-form-${request.planId}-${createHash("sha256")
      .update(
        JSON.stringify({
          projectVersion: request.projectVersion,
          chapters: request.chapters,
          narrationMediaId: request.narration.mediaId,
        }),
      )
      .digest("hex")
      .slice(0, 40)}`;
    const previous = await store.findByIdempotencyKey(request.ownerId, planKey);
    const idempotencyKey = previous?.status === "failed" ? `${planKey}-${randomUUID()}` : planKey;
    const result = await longFormRenderService(store, syntheticProject, track).submit(
      request.ownerId,
      request.projectId,
      { projectRevision: request.projectVersion },
      idempotencyKey,
      { allowLive: true },
    );
    return { exportId: result.record.id };
  }

  async function longFormRenderStatus(
    ownerId: string,
    projectId: string,
    exportId: string,
  ): Promise<LongFormRender | null> {
    if (!videoExportStore) {
      throw new HttpError(503, "LONG_FORM_RENDER_UNAVAILABLE", "The video export store is not configured.");
    }
    let record;
    try {
      record = await videoExportStore.get(ownerId, projectId, exportId);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
    const status: LongFormRender["status"] =
      record.status === "ready"
        ? "ready"
        : record.status === "failed"
          ? "failed"
          : record.providerStatus === "running"
            ? "running"
            : "pending";
    return {
      exportId,
      status,
      mediaId: record.mediaId,
      failureCode: record.failureCode,
      failureMessage: record.failureMessage,
    };
  }

  const unavailableLongForm: LongFormProduction = {
    async plan() {
      throw new HttpError(
        503,
        "LONG_FORM_USAGE_UNAVAILABLE",
        "The usage ledger is not configured, so the long-form provider was not called.",
      );
    },
    async chapter() {
      throw new HttpError(
        503,
        "LONG_FORM_USAGE_UNAVAILABLE",
        "The usage ledger is not configured, so the long-form provider was not called.",
      );
    },
    async assemble() {
      throw new HttpError(
        503,
        "LONG_FORM_USAGE_UNAVAILABLE",
        "The usage ledger is not configured, so long-form assembly was not started.",
      );
    },
    async renderStatus() {
      return null;
    },
  };

  const longFormProduction: LongFormProduction =
    config.longForm.provider === "fake"
      ? createFakeLongFormProduction(now)
      : ledger
        ? createRealLongFormProduction({
            planning: {
              routes: config.planning.routes,
              apiKey: config.apiKey,
              timeoutMs: config.providerTimeoutMs,
              fetchImpl,
              ledger,
              recordModelOutcome,
            },
            narrate: produceLongFormNarration,
            submitRender: submitLongFormRender,
            renderStatus: longFormRenderStatus,
            now,
            logger: log,
          })
        : unavailableLongForm;

  // The whole assembly is owner-exclusive: narration and the render submit
  // both spend, and two concurrent assemblies could each pass the allowance
  // check before either render is recorded. The claim lives in `job_leases`
  // (see jobLeaseFor) so a second server instance is refused too.

  // A long-form assembly is a render. Check readiness first, then the owner's
  // allowance before the first paid narration call rather than after the work
  // is already produced.
  const longFormProductionWithAllowance: LongFormProduction = {
    ...longFormProduction,
    assemble: async (ownerId, project, data, planId, voiceModel, checkpoint) => {
      // Readiness is a pure check: an unready plan must report that error even
      // when the owner is busy or out of credits.
      assertLongFormReady(data);
      // A retry that already checkpointed its render has nothing new to
      // spend; re-checking would block completion of work already paid for.
      if (!data.renderExportId) {
        // Validate the exact scene document before the first paid narration
        // call. A restored plan can be ready and long enough yet still carry an
        // empty chapter, a zero-duration scene, or too many scenes to render.
        assertLongFormRenderable(data);
        // The renderer builds the movie from scene durations, so the declared
        // total alone cannot prove the floor is met. Refuse a short plan before
        // narration or render spend.
        assertLongFormMinimumDuration(data, config.longForm.limits.targetDurationMin);
        // Long-form production is a Pro/Studio entitlement. Check it before
        // the credit allowance so a Creator with annual credits is refused
        // by plan, not by quota.
        await billing?.assertLongFormAllowed(ownerId);
        await billing?.assertRenderAllowance(
          ownerId,
          Math.ceil(data.totalDurationSeconds * VIDEO_CREDITS_PER_SECOND),
        );
      }
      // Claim only after readiness and the billing checks: a refused request
      // must not briefly hold the owner's lock or turn its entitlement/quota
      // error into LONG_FORM_ASSEMBLY_IN_FLIGHT for a concurrent request.
      const lease = await claimLongFormAssemblyLease(ownerId);
      // The claim is renewed while the provider works and released when it
      // settles, so a crashed instance's lock expires and a retry can take it.
      return withLeaseRenewal(lease, () =>
        longFormProduction.assemble(ownerId, project, data, planId, voiceModel, checkpoint),
      );
    },
  };

  // Discovery evidence and idea generation are separate opt-ins in this seam:
  // each stays on the fake bundle unless its own mode, credential, and (for
  // evidence) ledger prerequisites are present. Translation keeps its demo
  // adapter; publishing and analytics follow the one live YouTube selection.
  const studioEnv = options.env ?? process.env;
  const studioProviders: StudioProvidersSelection = options.studioProviders
    ? {
        providers: options.studioProviders,
        discovery: { mode: "demo", reason: "disabled" },
        ideas: { mode: "demo", reason: "disabled" },
        publish:
          options.studioProviders.publishMode === "youtube"
            ? { mode: "youtube" }
            : { mode: "demo", reason: "disabled" },
      }
    : selectStudioProviders({
        env: studioEnv,
        supabaseUrl: config.supabaseUrl,
        supabaseServiceRoleKey: config.supabaseServiceRoleKey,
        timeoutMs: config.authTimeoutMs,
        fetchImpl,
        apiKey: config.apiKey,
        ideaTimeoutMs: config.providerTimeoutMs,
        publishReady: Boolean(youtubeOAuth && videoExports),
      });
  const discoveryWarning = discoveryStartupWarning(studioEnv, studioProviders.discovery);
  if (discoveryWarning) log.warn?.(discoveryWarning);
  const ideaWarning = ideaStartupWarning(studioEnv, studioProviders.ideas);
  if (ideaWarning) log.warn?.(ideaWarning);
  const publishWarning = publishStartupWarning(studioEnv, studioProviders.publish);
  if (publishWarning) log.warn?.(publishWarning);

  const studio: StudioService | null =
    studioStore && projectStore && projectAccess
      ? createStudioService({
          store: studioStore,
          projects: projectAccess,
          ownerProjects: projectStore,
          providers: studioProviders.providers,
          longFormProduction: longFormProductionWithAllowance,
          longFormLimits: config.longForm.limits,
          assertLongFormAllowed: async (ownerId) => {
            await billing?.assertLongFormAllowed(ownerId);
          },
          longFormEntitlement: async (ownerId) =>
            billing
              ? billing.longFormEntitlement(ownerId)
              : { allowed: true, planId: null, planName: null, status: null, reason: null },
          backupMedia: studioBackupMedia,
          backupMaxBytes: options.backupBundleMaxBytes,
          publication:
            options.publicationDeps ??
            (youtubeOAuth && videoExports
              ? {
                  videoExports,
                  accessToken: (ownerId) => youtubeOAuth.accessToken(ownerId),
                  channel: async (ownerId) => {
                    const status = await youtubeOAuth.status(ownerId);
                    if (!status.channel) {
                      throw new ApiError(
                        409,
                        "YOUTUBE_NOT_CONNECTED",
                        "Connect a YouTube channel before publishing.",
                      );
                    }
                    return status.channel;
                  },
                }
              : undefined),
          notifyPublicationUnresolved:
            resendSettings && publicationNoticeUrl && accountService
              ? async ({ ownerId, publication, reason }) => {
                  const to = await accountService.ownerEmail(ownerId);
                  if (!to) throw new Error("The publication owner has no email address.");
                  await sendPublicationUnresolvedEmail({
                    settings: resendSettings,
                    to,
                    title: publication.title,
                    studioUrl: publicationNoticeUrl,
                    reason,
                    fetchImpl,
                  });
                }
              : undefined,
          now,
        })
      : null;

  // Same shape as the video export: the service exists without provider
  // credentials so listing, playback and deletion keep working.
  const lipsyncStore =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseLipsyncStore({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const lipsync: LipsyncService | null =
    lipsyncStore && mediaStore && mediaObjects
      ? createLipsyncService({
          store: lipsyncStore,
          media: mediaStore,
          objects: mediaObjects,
          settings: loadEverypixelSettings(options.env ?? process.env),
          limits: config.lipsync,
          mediaLimits: config.media,
          fetchImpl,
          now,
          logger: log,
          r2Usage: r2UsageStore ?? undefined,
          claimRow: rowClaimer("lipsync-row", "LIPSYNC_ROW"),
        })
      : null;

  const stockCache: StockCacheStore | null =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseStockCache({
          url: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          timeoutMs: config.authTimeoutMs,
        })
      : null;
  const searchStock = createStockSearch({
    limits: config.stock,
    cache: stockCache,
    fetchImpl,
    now,
    logger: log,
  });

  let lastMediaSweep = 0;
  let mediaSweep: Promise<void> | null = null;

  /**
   * One bounded sweep pass, shared by the timer and opportunistic media
   * requests so two passes never run over the same rows at once. Cleanup never
   * fails the request that triggered it.
   */
  function runMediaSweep(): Promise<void> {
    const store = mediaStore;
    const objects = mediaObjects;
    if (!store || !objects) return Promise.resolve();
    if (mediaSweep) return mediaSweep;
    lastMediaSweep = now();
    mediaSweep = (async () => {
      try {
        await sweepMedia({
          store,
          objects,
          projects: requireProjects(),
          limits: config.media,
          now,
          logger: log,
          claimRow: rowClaimer("media-row", "MEDIA_ROW"),
        });
      } catch {
        log.error("[media] MEDIA_SWEEP_FAILED");
      } finally {
        mediaSweep = null;
      }
    })();
    return mediaSweep;
  }

  let imageSweep: Promise<void> | null = null;

  /**
   * Resumes pending jobs no request is waiting on, then settles rows whose
   * provider can no longer be waited on. A request polls its job for at most
   * `pollTimeoutMs`, so a pending row older than that was left behind by a
   * restart or a closed tab; polling it here is what keeps a paid image from
   * being stranded, and the abandon cutoff still bounds the whole wait.
   */
  function runImageSweep(): Promise<void> {
    const store = imageStore;
    if (!store) return Promise.resolve();
    if (imageSweep) return imageSweep;
    imageSweep = (async () => {
      try {
        const resumeBefore = new Date(now() - config.image.pollTimeoutMs).toISOString();
        const pending = await store.listPending(resumeBefore, IMAGE_RESUME_PASS_LIMIT);
        for (const { ownerId, generation } of pending) {
          // The project is gone, so there is nowhere to store a result. Settle
          // by owner and row id without spending a provider poll.
          if (generation.projectId === null) {
            await store
              .settlePending(ownerId, null, generation.id, "IMAGE_PROJECT_DELETED")
              .catch(() => undefined);
            continue;
          }
          // A row without a job id cannot be polled, and one past the abandon
          // window is settled below; neither is worth a provider call.
          if (!generation.jobId) continue;
          if (now() - Date.parse(generation.createdAt) > config.image.pendingAbandonAfterMs) continue;
          try {
            const polled = await fetchLeonardoGeneration(imageSettings, generation.jobId, {
              fetchImpl,
              timeoutMs: Math.min(30_000, config.image.pollTimeoutMs),
            });
            if (polled.status === "pending") continue;
            await advancePendingImage(generation, generation.projectId, ownerId, polled);
          } catch {
            // Transient: the job id stays on the row and the next pass retries.
            log.error("[image] IMAGE_RESUME_FAILED");
          }
        }
        await store.abandonStale(new Date(now() - config.image.pendingAbandonAfterMs).toISOString());
      } catch {
        log.error("[image] IMAGE_SWEEP_FAILED");
      } finally {
        imageSweep = null;
      }
    })();
    return imageSweep;
  }

  const server = createHttpServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      const { status, body } = toErrorResponse(error);
      if (status >= 500) {
        log.error(`[ai] ${body.error.code} status=${status}`);
        // The client gets a sanitized error; the server log keeps the cause so a
        // generic INTERNAL_ERROR can be diagnosed without reproducing it blind.
        if (error instanceof Error) log.error(`[ai] ${error.name}: ${error.message}`);
      }
      if (!response.headersSent) sendJson(response, status, body);
      else response.end();
    });
  });

  /**
   * One stored lease per unit of work, so a second instance cannot advance the
   * same work while the first is running it. A sweep renews its lease every
   * pass, so a restarted instance takes over as soon as a dead holder's expires.
   */
  function jobLeaseFor(name: string): JobLease | null {
    if (!config.supabaseUrl || !config.supabaseServiceRoleKey) return null;
    return createSupabaseJobLease({
      url: config.supabaseUrl,
      serviceRoleKey: config.supabaseServiceRoleKey,
      timeoutMs: config.authTimeoutMs,
      name,
      ttlMs: config.jobs.leaseTtlMs,
    });
  }

  /**
   * Claims the owner-exclusive assembly slot. The caller runs readiness and
   * billing checks first, so a refused request never holds the slot; a live
   * claim means another request or instance is already assembling for this
   * account. An unreachable store fails closed before any paid narration.
   */
  async function claimLongFormAssemblyLease(ownerId: string): Promise<JobLease> {
    const lease = jobLeaseFor(`long-form-assembly:${ownerId}`);
    if (!lease) {
      throw new HttpError(
        503,
        "LONG_FORM_ASSEMBLY_UNAVAILABLE",
        "The durable assembly lock is not configured, so long-form assembly was not started.",
      );
    }
    try {
      if (!(await lease.claim())) {
        throw new HttpError(
          409,
          "LONG_FORM_ASSEMBLY_IN_FLIGHT",
          "Another long-form assembly is already running for this account. Wait for it to finish and retry.",
        );
      }
    } catch (cause) {
      if (cause instanceof HttpError) throw cause;
      log.error("[long-form] ASSEMBLY_LEASE_UNAVAILABLE");
      throw new HttpError(
        503,
        "LONG_FORM_ASSEMBLY_UNAVAILABLE",
        "The durable assembly lock could not be reached, so long-form assembly was not started.",
      );
    }
    return lease;
  }

  /**
   * A claim on one row of a sweep family, e.g. `media-row:<id>`: the pass holding
   * it is the only one that may advance or remove that row. A refused or
   * unreachable claim skips the row for this pass, so the next one retries it.
   * The claim is renewed for as long as the advance runs, so a provider poll or
   * a copy that outlives the TTL does not hand the row to the next pass. Past
   * the row deadline the advance is aborted and the claim released, so a wedged
   * row is retried by the next pass instead of being held until the process dies.
   */
  function rowClaimer(prefix: string, code: string): RowClaim {
    return async (rowId, work) => {
      const lease = jobLeaseFor(`${prefix}:${rowId}`);
      // Without a lease store this process is the only one sweeping, so the
      // advance still needs a signal: one that never aborts.
      if (!lease) return work(NO_ROW_DEADLINE);
      try {
        if (!(await lease.claim())) return null;
      } catch {
        log.error(`[${prefix.split("-")[0]}] ${code}_LEASE_UNAVAILABLE`);
        return null;
      }
      return withLeaseRenewal(lease, work, config.jobs.rowAdvanceDeadlineMs);
    };
  }

  // An idle server still expires interrupted uploads and retention rows. With a
  // zero interval the timer is off and media requests keep triggering a pass.
  const mediaJobs = startJobScheduler({
    label: "media",
    code: "MEDIA_SWEEP",
    intervalMs: config.media.sweepIntervalMs,
    run: runMediaSweep,
    lease: mediaStore && mediaObjects ? jobLeaseFor("media-sweep") : null,
    logger: log,
  });
  server.on("close", () => mediaJobs.stop());

  // A live video export is advanced by the sweep alone, so a restart resumes a
  // paid render and GET never triggers a provider call.
  const videoJobs = videoExports
    ? startJobScheduler({
        label: "video",
        code: "VIDEO_SWEEP",
        intervalMs: config.video.sweepIntervalMs,
        run: () => videoExports.sweep(),
        lease: jobLeaseFor("video-sweep"),
        logger: log,
      })
    : null;
  if (videoJobs) server.on("close", () => videoJobs.stop());

  // Clip exports use the same durable render/job shape and credit window.
  const clipJobs = clipExports
    ? startJobScheduler({
        label: "clip",
        code: "CLIP_SWEEP",
        intervalMs: config.video.sweepIntervalMs,
        run: () => clipExports.sweep(),
        lease: jobLeaseFor("clip-sweep"),
        logger: log,
      })
    : null;
  if (clipJobs) server.on("close", () => clipJobs.stop());

  // A lip sync is advanced by its sweep too, so a restart resumes a paid task
  // and a GET never triggers a provider call.
  const lipsyncJobs = lipsync
    ? startJobScheduler({
        label: "lipsync",
        code: "LIPSYNC_SWEEP",
        intervalMs: config.lipsync.sweepIntervalMs,
        run: () => lipsync.sweep(),
        lease: jobLeaseFor("lipsync-sweep"),
        logger: log,
      })
    : null;
  if (lipsyncJobs) server.on("close", () => lipsyncJobs.stop());

  // Webhook delivery is durable in the public_job row and retried under the
  // same lease pattern as the other sweeps.
  const webhookJobs = webhookDispatcher
    ? startJobScheduler({
        label: "webhook",
        code: "WEBHOOK_SWEEP",
        intervalMs: config.webhook.sweepIntervalMs,
        run: async () => {
          await webhookDispatcher.sweep();
        },
        lease: jobLeaseFor("webhook-sweep"),
        logger: log,
      })
    : null;
  if (webhookJobs) server.on("close", () => webhookJobs.stop());

  // Pending image jobs expire even if no request ever asks about them again.
  const imageJobs = imageStore
    ? startJobScheduler({
        label: "image",
        code: "IMAGE_SWEEP",
        intervalMs: config.image.pendingSweepIntervalMs,
        run: runImageSweep,
        lease: jobLeaseFor("image-sweep"),
        logger: log,
      })
    : null;
  if (imageJobs) server.on("close", () => imageJobs.stop());

  // An ambiguous upload is retried with backoff even when nobody opens the
  // publication again; the owner is notified once the attempts run out.
  const publicationJobs = studio
    ? startJobScheduler({
        label: "publication",
        code: "PUBLICATION_SWEEP",
        intervalMs: config.publication.sweepIntervalMs,
        run: async () => {
          await studio.sweepPublications();
        },
        lease: jobLeaseFor("publication-sweep"),
        logger: log,
      })
    : null;
  if (publicationJobs) server.on("close", () => publicationJobs.stop());

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? "GET";
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    const path = requestUrl.pathname;

    // Set before any route writes, so JSON, HTML, static files, and errors all
    // carry the same policy. A route-specific writeHead keeps these values.
    for (const [name, value] of Object.entries(responseSecurityHeaders)) {
      response.setHeader(name, value);
    }

    // Read-only build identity for deploy verification. It reports the build,
    // not the request, so nothing here changes between deploys.
    if (path === "/api/version") {
      if (method !== "GET" && method !== "HEAD") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or HEAD for the version endpoint.");
      }
      sendJson(response, 200, readVersion(env));
      return;
    }

    // The platform health check polls this. Auth, ledger, and storage are local
    // configuration flags; provider readiness runs bounded, cached account checks
    // for the providers that have one, so a revoked key is visible as such.
    // No secret is ever returned. A missing core piece answers 503, so a
    // misconfigured instance is taken out of rotation instead of serving
    // requests it cannot complete.
    if (path === "/api/health") {
      if (method !== "GET" && method !== "HEAD") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or HEAD for the health check.");
      }
      const ready = {
        auth: Boolean(config.supabaseUrl && config.supabasePublishableKey),
        ledger: Boolean(config.supabaseUrl && config.supabaseServiceRoleKey),
        storage: Boolean(config.r2),
      };
      const healthy = ready.auth && ready.ledger && ready.storage;
      const providers = await providerCheck(env);
      sendJson(response, healthy ? 200 : 503, { ok: healthy, ready, providers });
      return;
    }

    if (path === "/api/ai/status") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      const ledgerReady = await readLedgerReadiness();
      sendJson(response, 200, buildStatus(config, ledgerReady, await readPlanningStatus()));
      return;
    }

    if (path === "/api/ai/usage") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      await handleUsage(request, response);
      return;
    }

    if (path === "/api/ai/test") {
      if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST for this endpoint.");
      await handleTest(request, response);
      return;
    }

    if (path === "/api/profile") {
      await handleProfile(request, response);
      return;
    }

    if (path === "/api/account/export") {
      await handleAccountExport(request, response);
      return;
    }

    if (path === "/api/account/delete") {
      await handleAccountDelete(request, response);
      return;
    }

    if (path === "/api/billing/webhook" || path.startsWith("/api/billing/")) {
      await handleBilling(request, response, path);
      return;
    }

    if (path.startsWith("/api/public/")) {
      await handlePublicApi(request, response, path);
      return;
    }

    if (path === "/api/oauth/google/callback") {
      await handleYouTubeOAuthCallback(request, response);
      return;
    }

    if (
      path === "/api/youtube/oauth/start" ||
      path === "/api/youtube/oauth/status" ||
      path === "/api/youtube/oauth/disconnect"
    ) {
      await handleYouTubeOAuth(request, response, path);
      return;
    }

    if (path === "/api/studio" || path.startsWith("/api/studio/")) {
      await handleStudio(request, response, path);
      return;
    }

    // Phase 6 canonical route; the contract's unprefixed path is accepted too.
    if (path === "/api/stock/search" || path === "/stock/search") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for stock search.");
      await handleStockSearch(request, response, requestUrl);
      return;
    }

    const ownedImageSettle = /^\/api\/image-generations\/([^/]+)\/settle$/.exec(path);
    if (ownedImageSettle) {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to settle a pending generation.");
      }
      checkOrigin(request);
      await handleImageSettle(response, await authenticate(request), null, ownedImageSettle[1]);
      return;
    }

    if (path === "/api/image-usage") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for image usage.");
      await handleImageUsage(request, response);
      return;
    }

    if (path === "/api/image-models") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the image models.");
      await handleImageModels(request, response);
      return;
    }

    if (path === "/api/narration/voices") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the narration voices.");
      await handleNarrationVoices(request, response);
      return;
    }

    if (path === "/api/ad-concepts" || path.startsWith("/api/ad-concepts/")) {
      await handleAdConcepts(request, response, path, requestUrl);
      return;
    }

    if (path === "/api/media/images") {
      await handleMediaLibrary(request, response);
      return;
    }

    if (path === "/api/products" || path.startsWith("/api/products/")) {
      await handleProducts(request, response, path);
      return;
    }

    if (path === "/api/campaigns" || path.startsWith("/api/campaigns/")) {
      await handleCampaigns(request, response, path);
      return;
    }

    if (path === "/api/projects" || path.startsWith("/api/projects/")) {
      await handleProjects(request, response, path);
      return;
    }

    // Public legal pages are server-rendered from the same reviewed Markdown as
    // the OAuth packet. They never require a session and are linked from the
    // public landing page. Accept a trailing slash instead of falling through
    // to the SPA shell at `/privacy/`.
    const legalPath = path.replace(/\/+$/, "") || "/";
    if (legalPath === "/privacy" || legalPath === "/terms") {
      if (method !== "GET" && method !== "HEAD") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or HEAD for a legal page.");
      }
      const html = renderLegalPage(legalPath.slice(1) as LegalPage);
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(html)),
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    // Everything that is not an API route is the built client, served from the
    // same origin so the browser's relative /api calls have no CORS to cross.
    if (path !== "/api" && !path.startsWith("/api/")) {
      serveStatic(request, response, path);
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
  }

  function checkOrigin(request: IncomingMessage): void {
    const origin = request.headers.origin;
    if (config.allowedOrigin && origin && origin !== config.allowedOrigin) {
      throw new HttpError(403, "ORIGIN_NOT_ALLOWED", "This origin may not call this endpoint.");
    }
  }

  async function authenticate(request: IncomingMessage): Promise<AuthenticatedUser> {
    if (!auth) {
      throw new HttpError(
        503,
        "AUTH_NOT_CONFIGURED",
        "Supabase authentication is not configured on the server. Set SUPABASE_URL and a publishable key.",
      );
    }

    const token = readBearer(request);
    if (!token) throw new HttpError(401, "UNAUTHORIZED", "A valid Supabase access token is required.");

    try {
      return await auth.verify(token);
    } catch (error) {
      if (error instanceof SupabaseAuthError) {
        throw new HttpError(error.status, error.code, error.message);
      }
      throw error;
    }
  }

  async function readPlanningStatus(): Promise<PlanningStatus> {
    const lastSuccessByModel = new Map<string, string | null>();
    if (modelHealth) {
      try {
        for (const row of await modelHealth.list()) lastSuccessByModel.set(row.modelId, row.lastSuccessAt);
      } catch {
        // The registry itself is still reportable; only health is unknown.
        log.error("[planning] MODEL_HEALTH_READ_FAILED");
      }
    }
    return {
      routes: config.planning.routes.map((route) => ({
        route: route.route,
        modelId: route.modelId,
        requestId: route.requestId,
        available: route.available,
        reason: route.reason,
        capabilities: route.capabilities,
      })),
      registry: planningRegistryWithModels(config.planning.routes, PLANNING_MODELS, lastSuccessByModel),
    };
  }

  /** Records a planning outcome for the registry; health is not worth failing a request over. */
  async function recordModelOutcome(modelId: string, outcome: "success" | "failure", code?: string): Promise<void> {
    if (!modelHealth) return;
    const at = new Date(now()).toISOString();
    try {
      if (outcome === "success") await modelHealth.recordSuccess(modelId, at);
      else await modelHealth.recordFailure(modelId, at, code ?? "UNKNOWN");
    } catch {
      log.error("[planning] MODEL_HEALTH_WRITE_FAILED");
    }
  }

  async function readLedgerReadiness(): Promise<boolean> {
    if (!ledger) return false;
    if (ledgerReadiness && now() - ledgerReadiness.checkedAt < LEDGER_READY_TTL_MS) {
      return ledgerReadiness.value;
    }
    const value = await ledger.check().then(() => true).catch(() => false);
    ledgerReadiness = { value, checkedAt: now() };
    return value;
  }

  function requireLedger(): UsageLedger {
    if (!ledger) {
      throw new HttpError(
        503,
        "LEDGER_NOT_CONFIGURED",
        "The usage ledger is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return ledger;
  }

  function requireProjects(): ProjectStore {
    if (!projectAccess) {
      throw new HttpError(
        503,
        "PROJECTS_NOT_CONFIGURED",
        "The project store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return projectAccess;
  }

  /** Public API keys are owner-scoped by definition; they never use workspace membership. */
  function requireOwnedProjects(): ProjectStore {
    if (!projectStore) {
      throw new HttpError(
        503,
        "PROJECTS_NOT_CONFIGURED",
        "The project store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return projectStore;
  }

  function requireSpend(): ProjectSpendStore {
    if (!spendStore) {
      throw new HttpError(
        503,
        "SPEND_UNAVAILABLE",
        "The project spend store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return spendStore;
  }

  function requireCredits(): ProjectCreditStore {
    if (!creditStore) {
      throw new HttpError(
        503,
        "CREDITS_UNAVAILABLE",
        "The project credit store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return creditStore;
  }

  function requireStudio(): StudioService {
    if (!studio) {
      throw new HttpError(
        503,
        "STUDIO_UNAVAILABLE",
        "The studio store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return studio;
  }

  function requireBilling(): BillingService {
    if (!billing) {
      throw new HttpError(
        503,
        "BILLING_DISABLED",
        "Billing is not configured. Set BILLING_PROVIDER=stripe (with STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET) or BILLING_PROVIDER=fake (with BILLING_WEBHOOK_SECRET).",
      );
    }
    return billing;
  }

  function requireCatalog(): ProductStore {
    if (!catalogStore) {
      throw new HttpError(
        503,
        "PROJECTS_NOT_CONFIGURED",
        "The product catalog is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return catalogStore;
  }

  function requireAdConcepts(): AdConceptStore {
    if (!adConceptStore) {
      throw new HttpError(
        503,
        "PROJECTS_NOT_CONFIGURED",
        "The ad-concept store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return adConceptStore;
  }

  function requireChildren(): ChildStore {
    if (!childStore) {
      throw new HttpError(
        503,
        "PROJECTS_NOT_CONFIGURED",
        "The project store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return childStore;
  }

  function requireMediaStore(): MediaStore {
    if (!mediaStore) {
      throw new HttpError(
        503,
        "MEDIA_NOT_CONFIGURED",
        "Media storage is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return mediaStore;
  }

  function requireFootage(): FootageStore {
    if (!footageStore) {
      throw new HttpError(
        503,
        "FOOTAGE_NOT_CONFIGURED",
        "Footage ingest is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return footageStore;
  }

  function requireFootageTranscripts(): FootageTranscriptStore {
    if (!footageTranscriptStore) {
      throw new HttpError(
        503,
        "TRANSCRIPT_NOT_CONFIGURED",
        "Footage transcription is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return footageTranscriptStore;
  }

  function requireClipProposals(): ClipProposalStore {
    if (!clipProposalStore) {
      throw new HttpError(
        503,
        "CLIP_PROPOSAL_NOT_CONFIGURED",
        "Clip proposals are not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return clipProposalStore;
  }

  function requireEditPlans(): EditPlanStore {
    if (!editPlanStore) {
      throw new HttpError(
        503,
        "EDIT_PLAN_STORE_UNAVAILABLE",
        "Edit plans are not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return editPlanStore;
  }

  function requireClipExports(): ClipExportService {
    if (!clipExports) {
      throw new HttpError(
        503,
        "CLIP_EXPORT_UNAVAILABLE",
        "Clip export is not configured on the server. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JSON2VIDEO_API_KEY, and the R2 keys.",
      );
    }
    return clipExports;
  }

  function requireVideoExports(): VideoExportService {
    if (!videoExports) {
      throw new HttpError(
        503,
        "VIDEO_EXPORT_UNAVAILABLE",
        "Video export is not configured on the server. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the R2 keys.",
      );
    }
    return videoExports;
  }

  function requireLipsync(): LipsyncService {
    if (!lipsync) {
      throw new HttpError(
        503,
        "LIPSYNC_UNAVAILABLE",
        "Lip sync is not configured on the server. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the R2 keys.",
      );
    }
    return lipsync;
  }

  function requireNarrationUsageStore(): NarrationUsageStore {
    if (!narrationUsageStore) {
      throw new HttpError(
        503,
        "NARRATION_USAGE_UNAVAILABLE",
        "The narration usage ledger is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return narrationUsageStore;
  }

  function requireNarrationStore(): NarrationStore {
    if (!narrationStore) {
      throw new HttpError(
        503,
        "NARRATION_STORE_UNAVAILABLE",
        "The narration store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return narrationStore;
  }

  function requireImageStore(): ImageGenerationStore {
    if (!imageStore) {
      throw new HttpError(
        503,
        "IMAGE_STORE_UNAVAILABLE",
        "The image generation store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return imageStore;
  }

  function requireMediaObjects(): R2Client {
    if (!mediaObjects) {
      throw new HttpError(
        503,
        "MEDIA_NOT_CONFIGURED",
        "Private media storage is not configured on the server. Set the R2 endpoint, bucket, access key, and secret.",
      );
    }
    return mediaObjects;
  }

  async function maybeSweepMedia(): Promise<void> {
    if (!mediaStore || !mediaObjects) return;
    if (now() - lastMediaSweep < config.media.sweepIntervalMs) return;
    // Stamped before the lease is claimed, so a pass another instance is
    // running does not make every request try again.
    lastMediaSweep = now();
    await mediaJobs.runNow();
  }

  function requireProfile(): ProfileStore {
    if (!profileStore) {
      throw new HttpError(
        503,
        "PROFILE_NOT_CONFIGURED",
        "The profile store is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return profileStore;
  }

  async function handleUsage(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const usageLedger = requireLedger();

    let usage: AiUsageRecord[];
    try {
      usage = await usageLedger.listForUser(user.id, USAGE_PAGE_SIZE);
    } catch (error) {
      if (error instanceof UsageLedgerError) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      throw error;
    }

    const body: AiUsageListResponse = { ok: true, usage };
    sendJson(response, 200, body);
  }

  async function handleStockSearch(
    request: IncomingMessage,
    response: ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    checkOrigin(request);
    await authenticate(request);
    const input = parseStockSearchInput(requestUrl.searchParams, config.stock);
    if (!stockCache) log.error("[stock] STOCK_CACHE_NOT_CONFIGURED");
    sendJson(response, 200, await searchStock(input));
  }

  function imageBillingView(model: (typeof IMAGE_MODELS)[number]): ImageBillingView {
    const billing = model.billing;
    if (billing.kind === "neurons") {
      return {
        kind: "neurons",
        usdPerThousandNeurons: billing.usdPerThousandNeurons,
        neuralRates: { perTile: billing.neuronsPerTile, perStep: billing.neuronsPerStep },
        note: `${billing.freeDailyNeurons.toLocaleString("en-US")} free neurons per day at the account level.`,
        sourceUrl: billing.sourceUrl,
        verifiedOn: billing.verifiedOn,
      };
    }
    return {
      kind: "api-credit",
      note: billing.note,
      sourceUrl: billing.sourceUrl,
      verifiedOn: billing.verifiedOn,
    };
  }

  async function handleImageModels(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    await authenticate(request);
    sendJson(response, 200, {
      ok: true,
      models: IMAGE_MODELS.map((model) => ({
        key: model.key,
        provider: model.provider,
        label: model.label,
        width: model.width,
        height: model.height,
        steps: model.steps,
        maxPromptChars: model.maxPromptChars,
        // Always listed; a missing credential disables generation, not discovery.
        configured: isImageProviderConfigured(imageSettings, model.provider),
        billing: imageBillingView(model),
      })),
    });
  }

  async function handleImageUsage(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const store = requireImageStore();
    const pending = await currentPending(store, user.id);
    const spend = await store.usageSince(
      user.id,
      new Date(now() - config.image.spendWindowMs).toISOString(),
    );
    const oldest = spend.oldestAt === null ? null : Date.parse(spend.oldestAt);
    sendJson(response, 200, {
      ok: true,
      usage: {
        windowHours: config.image.spendWindowMs / (60 * 60 * 1000),
        attempts: spend.attempts,
        // The ledger charges actual cost when the provider settled it.
        spentUsd: spend.spentUsd,
        actualUsd: spend.actualUsd,
        estimatedUsd: spend.estimatedUsd,
        limits: {
          images: config.image.dailyImageLimit > 0 ? config.image.dailyImageLimit : null,
          usd: config.image.dailyUsdLimit > 0 ? config.image.dailyUsdLimit : null,
        },
        resetAt:
          oldest !== null && Number.isFinite(oldest)
            ? new Date(oldest + config.image.spendWindowMs).toISOString()
            : null,
      },
      pending: pending ? pendingJobView(pending) : null,
    });
  }

  async function handleImageEstimate(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    const input = parseImageGenerationInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const estimate = estimateImageGeneration(resolveImageRequest(input));
    sendJson(response, 200, { ok: true, estimate });
  }

  /**
   * Polls Leonardo until its job leaves PENDING or the configured deadline
   * passes. A still-pending job is returned so the caller can refresh later;
   * no provider call is retried and the record keeps its job id.
   */
  async function waitForLeonardo(jobId: string): Promise<LeonardoGenerationStatus> {
    const deadline = now() + config.image.pollTimeoutMs;
    for (;;) {
      const status = await fetchLeonardoGeneration(imageSettings, jobId, {
        fetchImpl,
        timeoutMs: Math.min(30_000, config.image.pollTimeoutMs),
      });
      if (status.status !== "pending" || now() >= deadline) return status;
      await new Promise((resolve) => setTimeout(resolve, config.image.pollIntervalMs));
    }
  }

  /** Only the documented Leonardo asset host; redirects are not followed. */
  async function downloadGeneratedImage(target: string): Promise<{ bytes: Buffer; contentType: string }> {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new HttpError(502, "IMAGE_ASSET_INVALID", "The provider returned an unreadable image URL.");
    }
    if (url.protocol !== "https:" || url.hostname !== "cdn.leonardo.ai") {
      throw new HttpError(502, "IMAGE_ASSET_HOST_REFUSED", "The generated image is not on the allowed asset host.");
    }
    let downloaded: Response;
    try {
      downloaded = await (fetchImpl ?? fetch)(url, {
        redirect: "error",
        signal: AbortSignal.timeout(config.image.downloadTimeoutMs),
      });
    } catch {
      throw new HttpError(502, "IMAGE_ASSET_UNAVAILABLE", "The generated image could not be downloaded.");
    }
    if (!downloaded.ok) {
      throw new HttpError(502, "IMAGE_ASSET_UNAVAILABLE", `The generated image returned HTTP ${downloaded.status}.`);
    }
    const declared = Number(downloaded.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > config.media.imageBytes) {
      throw new HttpError(413, "MEDIA_TOO_LARGE", "The generated image exceeds the image size limit.");
    }
    const bytes = Buffer.from(await downloaded.arrayBuffer());
    if (bytes.length > config.media.imageBytes) {
      throw new HttpError(413, "MEDIA_TOO_LARGE", "The generated image exceeds the image size limit.");
    }
    const detected = detectMediaType(bytes);
    if (!detected || detected.kind !== "image") {
      throw new HttpError(502, "IMAGE_ASSET_INVALID", "The generated file is not an image.");
    }
    return { bytes, contentType: detected.contentType };
  }

  /**
   * Writes generated bytes through the same private-media path as an upload:
   * pending row, presigned PUT, HEAD check, then markReady. A failure discards
   * both the object and the row.
   */
  /** Credits and provider cost objects are stored raw; only a dollar amount is spendable. */
  function leonardoCost(
    startCredits: number | null,
    pollCredits: number | null,
    rawCost: Record<string, unknown> | null,
    existing: Record<string, unknown> | null,
  ): {
    providerCost: Record<string, unknown> | null;
    actualUsd: number | null;
    actualNeurons: number | null;
    costSource: "provider" | "rate" | "credits" | null;
  } {
    const existingCost =
      existing?.cost && typeof existing.cost === "object" && !Array.isArray(existing.cost)
        ? (existing.cost as Record<string, unknown>)
        : null;
    const costObject = rawCost ?? existingCost;
    const existingCredits = existing?.apiCreditCost;
    const credits =
      pollCredits ??
      startCredits ??
      (typeof existingCredits === "number" && Number.isInteger(existingCredits) ? existingCredits : null);
    const merged = {
      ...(existing ?? {}),
      ...(credits === null ? {} : { apiCreditCost: credits }),
      ...(costObject === null ? {} : { cost: costObject }),
    };
    const amount = costObject?.amount;
    const unit = typeof costObject?.unit === "string" ? costObject.unit.toLowerCase() : "";
    const actualUsd =
      typeof amount === "number" && Number.isFinite(amount) && ["usd", "dollar", "dollars"].includes(unit)
        ? Number(amount.toFixed(6))
        : null;
    return {
      providerCost: Object.keys(merged).length === 0 ? null : { provider: "leonardo", ...merged },
      actualUsd,
      actualNeurons: null,
      costSource: actualUsd !== null ? "provider" : credits !== null || costObject !== null ? "credits" : null,
    };
  }

  async function persistGeneratedImage(
    ownerId: string,
    projectId: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<MediaRecord> {
    const store = requireMediaStore();
    const objects = requireMediaObjects();
    if (bytes.length > config.media.imageBytes) {
      throw new HttpError(413, "MEDIA_TOO_LARGE", "The generated image exceeds the image size limit.");
    }
    const mediaId = newMediaId();
    const objectKey = mediaObjectKey(ownerId, mediaId);
    const upload = objects.presignPut(objectKey, config.media.uploadUrlSeconds);
    const uploadExpiresAt = new Date(
      now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
    ).toISOString();
    await store.createPending(ownerId, projectId, {
      id: mediaId,
      kind: "image",
      contentType,
      byteSize: bytes.length,
      sceneKey: null,
      objectKey,
      uploadExpiresAt,
      provenance: null,
    });
    try {
      const put = await (fetchImpl ?? fetch)(upload.url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(config.image.downloadTimeoutMs),
      });
      if (!put.ok) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "Private storage rejected the generated image.");
      }
      const head = await requireMediaBucket(() => objects.head(objectKey));
      if (head === null) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "The generated image was not stored.");
      }
      const media = await store.markReady(ownerId, projectId, mediaId, { contentType, byteSize: head.byteSize });
      if (!media) {
        throw new HttpError(409, "IMAGE_MEDIA_STATE_CHANGED", "The generated asset changed while it was stored.");
      }
      return media;
    } catch (error) {
      await discardMedia(store, objects, ownerId, projectId, mediaId, objectKey);
      throw error;
    }
  }

  async function handleImageGenerationList(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    const generations = await requireImageStore().list(user.id, projectId, 50);
    sendJson(response, 200, { ok: true, generations });
  }

  async function handleImageGenerate(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    request: IncomingMessage,
  ): Promise<void> {
    const store = requireImageStore();
    await requireProjects().get(user.id, projectId);
    const input = parseImageGenerationInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const resolved = resolveImageRequest(input);
    if (!isImageProviderConfigured(imageSettings, resolved.model.provider)) {
      throw new HttpError(
        503,
        "IMAGE_PROVIDER_DISABLED",
        `${resolved.model.label} is disabled because its provider credentials are not configured.`,
      );
    }
    const estimate = estimateImageGeneration(resolved);
    const release = acquireImageSlot(user.id);
    try {
      await enforceImageSpend(store, user.id, estimate);
      await runImageGeneration(response, user, projectId, resolved, estimate);
    } finally {
      release();
    }
  }

  /** The in-process slot closes the race between the usage read and the new row. */
  function acquireImageSlot(ownerId: string): () => void {
    if (imageInFlight.has(ownerId)) {
      throw new HttpError(
        429,
        "IMAGE_GENERATION_IN_FLIGHT",
        "An image generation is already running for this account. Wait for it to finish before starting another.",
      );
    }
    imageInFlight.add(ownerId);
    return () => {
      imageInFlight.delete(ownerId);
    };
  }

  /** Rolling 24-hour cap per account; either dimension can be disabled with 0. */
  async function enforceImageSpend(
    store: ImageGenerationStore,
    ownerId: string,
    estimate: ImageEstimate,
  ): Promise<void> {
    const pending = await currentPending(store, ownerId);
    if (pending) {
      const where =
        pending.projectId === null
          ? "for a project that was deleted"
          : `in project ${pending.projectId}`;
      const recovery = pending.projectId === null ? "Settle it" : "Refresh or settle it";
      throw new HttpError(
        429,
        "IMAGE_GENERATION_IN_FLIGHT",
        `A generation is still pending ${where}${pending.jobId ? ` (job ${pending.jobId})` : ""}. ${recovery}, or wait for it to expire.`,
        { pending: pendingJobView(pending) },
      );
    }

    const since = new Date(now() - config.image.spendWindowMs).toISOString();
    const spend = await store.usageSince(ownerId, since);

    const imageLimit = config.image.dailyImageLimit;
    if (imageLimit > 0 && spend.attempts >= imageLimit) {
      throw new HttpError(
        429,
        "IMAGE_SPEND_LIMIT",
        `This account has ${spend.attempts} image generation${spend.attempts === 1 ? "" : "s"} recorded in the last 24 hours; the limit is ${imageLimit}. Wait for the window to pass or raise the limit.`,
      );
    }

    const usdLimit = config.image.dailyUsdLimit;
    if (
      usdLimit > 0 &&
      estimate.estimatedUsd !== null &&
      spend.spentUsd + estimate.estimatedUsd > usdLimit + 1e-9
    ) {
      throw new HttpError(
        429,
        "IMAGE_SPEND_LIMIT",
        `Image spend for the last 24 hours is $${spend.spentUsd.toFixed(4)} of $${usdLimit.toFixed(2)}; this image would exceed the limit.`,
      );
    }
  }

  function pendingJobView(pending: ImageGenerationRecord): ImagePendingJob {
    return {
      generationId: pending.id,
      projectId: pending.projectId,
      jobId: pending.jobId,
      provider: pending.provider,
      modelKey: pending.modelKey,
      createdAt: pending.createdAt,
    };
  }

  /**
   * A pending job blocks the account only until its deadline. An expired job is
   * settled here so a crashed provider poll cannot lock image generation.
   */
  async function currentPending(
    store: ImageGenerationStore,
    ownerId: string,
  ): Promise<ImageGenerationRecord | null> {
    const pending = await store.findPending(ownerId);
    if (!pending) return null;
    const age = now() - Date.parse(pending.createdAt);
    if (!Number.isFinite(age) || age < config.image.pendingAbandonAfterMs) return pending;
    const settled = await store.settlePending(
      ownerId,
      pending.projectId,
      pending.id,
      "IMAGE_GENERATION_ABANDONED",
    );
    // The stale row is released; a second legacy pending row still blocks.
    if (settled) return store.findPending(ownerId);
    // Another request settled it first; only refuse if a newer pending row exists.
    return store.findPending(ownerId);
  }

  async function runImageGeneration(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    resolved: ResolvedImageRequest,
    estimate: ImageEstimate,
  ): Promise<void> {
    const store = requireImageStore();
    const generation = await store.create(user.id, {
      id: randomUUID(),
      projectId,
      provider: resolved.model.provider,
      modelKey: resolved.model.key,
      prompt: resolved.prompt,
      settings: { width: resolved.width, height: resolved.height, steps: resolved.steps },
      estimatedUsd: estimate.estimatedUsd,
      estimatedNeurons: estimate.estimatedNeurons,
      rateVersion: estimate.rateVersion,
    });

    const fail = async (error: unknown): Promise<never> => {
      const code =
        error instanceof HttpError || error instanceof ApiError ? error.code : "IMAGE_GENERATION_FAILED";
      await store
        .update(user.id, projectId, generation.id, { status: "failed", errorCode: code })
        .catch(() => undefined);
      throw error;
    };

    try {
      let bytes: Buffer;
      let contentType: string;
      let cost: {
        providerCost: Record<string, unknown> | null;
        actualUsd: number | null;
        actualNeurons: number | null;
        costSource: "provider" | "rate" | "credits" | null;
      } = { providerCost: null, actualUsd: null, actualNeurons: null, costSource: null };

      if (resolved.model.provider === "cloudflare") {
        const result = await generateWithCloudflare(
          imageSettings,
          {
            modelKey: resolved.model.key,
            prompt: resolved.prompt,
            ...(resolved.steps === null ? {} : { steps: resolved.steps }),
          },
          { fetchImpl, timeoutMs: config.image.pollTimeoutMs },
        );
        bytes = result.bytes;
        contentType = result.contentType;
        const usdPerThousand =
          estimate.billing.kind === "neurons" ? estimate.billing.usdPerThousandNeurons ?? null : null;
        cost = {
          providerCost: result.usage ? { provider: "cloudflare", usage: result.usage } : null,
          actualNeurons: result.neurons,
          actualUsd:
            result.neurons !== null && usdPerThousand !== null
              ? Number((((result.neurons / 1000) * usdPerThousand)).toFixed(6))
              : null,
          costSource: result.neurons !== null && usdPerThousand !== null ? "rate" : null,
        };
      } else {
        const started = await startLeonardoGeneration(
          imageSettings,
          {
            modelKey: resolved.model.key,
            prompt: resolved.prompt,
            width: resolved.width,
            height: resolved.height,
          },
          { fetchImpl, timeoutMs: Math.min(30_000, config.image.pollTimeoutMs) },
        );
        const jobId = started.jobId;
        const providerCost =
          started.apiCreditCost === null
            ? null
            : { provider: "leonardo", apiCreditCost: started.apiCreditCost };
        await store.update(user.id, projectId, generation.id, {
          jobId,
          ...(providerCost === null ? {} : { providerCost }),
        });
        const polled = await waitForLeonardo(jobId);
        if (polled.status === "pending") {
          const pending = await store.get(user.id, projectId, generation.id);
          sendJson(response, 202, { ok: true, generation: pending ?? generation, media: null });
          return;
        }
        if (polled.status !== "succeeded" || polled.imageUrls.length === 0) {
          throw new HttpError(502, "IMAGE_PROVIDER_FAILED", "The provider reported no completed image.");
        }
        // This row is refreshable from any instance until the request returns, so
        // its own settle takes the same row claim and reports a result another
        // instance already stored rather than storing a second copy.
        const settled = await advancePendingImage({ ...generation, providerCost }, projectId, user.id, polled);
        if (!settled) {
          const pending = await store.get(user.id, projectId, generation.id);
          sendJson(response, 202, { ok: true, generation: pending ?? generation, media: null });
          return;
        }
        sendJson(response, 201, { ok: true, generation: settled.generation, media: settled.media });
        return;
      }

      const media = await persistGeneratedImage(user.id, projectId, bytes, contentType);
      const updated = await store.update(user.id, projectId, generation.id, {
        status: "succeeded",
        mediaId: media.id,
        ...cost,
      });
      if (!updated) {
        throw new HttpError(503, "IMAGE_STORE_UNAVAILABLE", "The image store did not confirm the generation.");
      }
      sendJson(response, 201, { ok: true, generation: updated, media });
    } catch (error) {
      return fail(error);
    }
  }

  /**
   * Explicitly releases a pending job the caller no longer wants to wait for.
   * A null project means its row outlived a deleted project, so the owner and
   * generation id are the complete scope and no project read is needed.
   */
  async function handleImageSettle(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string | null,
    generationId: string,
  ): Promise<void> {
    const store = requireImageStore();
    if (projectId !== null) await requireProjects().get(user.id, projectId);
    const generation = await store.get(user.id, projectId, generationId);
    if (!generation) {
      throw new HttpError(
        404,
        "IMAGE_GENERATION_NOT_FOUND",
        projectId === null
          ? "No generation with that id belongs to this account."
          : "No generation with that id is in this project.",
      );
    }
    if (generation.status !== "pending") {
      // Already settled: settling again is harmless and reports the real state.
      sendJson(response, 200, { ok: true, generation, media: null });
      return;
    }
    const settled = await store.settlePending(
      user.id,
      projectId,
      generationId,
      projectId === null ? "IMAGE_PROJECT_DELETED" : "IMAGE_GENERATION_ABANDONED",
    );
    const final = settled ?? (await store.get(user.id, projectId, generationId)) ?? generation;
    sendJson(response, 200, { ok: true, generation: final, media: null });
  }

  /**
   * Settles a pending generation whose provider job left PENDING. The request
   * that started the job, `…/refresh`, and the resuming sweep all settle through
   * it, and the row claim plus the row's own status keep one paid result stored
   * once. Null means another caller is settling it.
   */
  function advancePendingImage(
    generation: ImageGenerationRecord,
    projectId: string,
    ownerId: string,
    polled: LeonardoGenerationStatus,
  ): Promise<ImageSettlement | null> {
    const inFlight = imageAdvancing.get(generation.id);
    if (inFlight) return inFlight;
    const settlement = (async (): Promise<ImageSettlement | null> => {
      const store = requireImageStore();
      // One claim per generation, so the starting request, a refresh, and a
      // sweep on different instances cannot store the same paid result twice.
      const lease = jobLeaseFor(`image-settle:${generation.id}`);
      if (lease) {
        try {
          if (!(await lease.claim())) return null;
        } catch {
          // A lease store that is briefly down must not fail a paid generation:
          // the row stays pending and the next pass or refresh tries again.
          log.error("[image] IMAGE_SETTLE_LEASE_UNAVAILABLE");
          return null;
        }
      }
      try {
        // The claim serializes settlements and the row says whether one is still
        // needed, so a result settled while this poll ran is reported instead of
        // being stored again. A failed media read only costs the preview.
        const current = await store.get(ownerId, projectId, generation.id);
        if (current && current.status !== "pending") {
          const stored = current.mediaId
            ? await requireMediaStore()
                .get(ownerId, projectId, current.mediaId)
                .catch(() => null)
            : null;
          return { generation: current, media: stored?.media ?? null };
        }
        if (polled.status !== "succeeded" || polled.imageUrls.length === 0) {
          const failed = await store.update(ownerId, projectId, generation.id, {
            status: "failed",
            errorCode: "IMAGE_PROVIDER_FAILED",
          });
          return { generation: failed ?? generation, media: null };
        }
        const download = await downloadGeneratedImage(polled.imageUrls[0]);
        const media = await persistGeneratedImage(ownerId, projectId, download.bytes, download.contentType);
        const updated = await store.update(ownerId, projectId, generation.id, {
          status: "succeeded",
          mediaId: media.id,
          ...leonardoCost(null, polled.apiCreditCost, polled.cost, generation.providerCost),
        });
        return { generation: updated ?? generation, media };
      } finally {
        await lease?.release().catch(() => undefined);
      }
    })().finally(() => imageAdvancing.delete(generation.id));
    imageAdvancing.set(generation.id, settlement);
    return settlement;
  }

  async function handleImageRefresh(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    generationId: string,
  ): Promise<void> {
    const store = requireImageStore();
    await requireProjects().get(user.id, projectId);
    const generation = await store.get(user.id, projectId, generationId);
    if (!generation) {
      throw new HttpError(404, "IMAGE_GENERATION_NOT_FOUND", "No generation with that id is in this project.");
    }
    if (generation.status !== "pending" || !generation.jobId) {
      throw new HttpError(409, "IMAGE_GENERATION_NOT_PENDING", "Only a pending generation can be refreshed.");
    }
    const polled = await waitForLeonardo(generation.jobId);
    if (polled.status === "pending") {
      sendJson(response, 202, { ok: true, generation, media: null });
      return;
    }
    try {
      const settled = await advancePendingImage(generation, projectId, user.id, polled);
      if (!settled) {
        // Another instance holds the row claim and is settling it, so the row is
        // still pending for the next poll rather than stored twice.
        sendJson(response, 202, { ok: true, generation, media: null });
        return;
      }
      sendJson(response, 200, { ok: true, generation: settled.generation, media: settled.media });
    } catch (error) {
      const code =
        error instanceof HttpError || error instanceof ApiError ? error.code : "IMAGE_GENERATION_FAILED";
      await store
        .update(user.id, projectId, generation.id, { status: "failed", errorCode: code })
        .catch(() => undefined);
      throw error;
    }
  }

  async function handleStockImport(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    const store = requireMediaStore();
    const objects = requireMediaObjects();
    // Ownership is proven before a byte is downloaded for this project.
    await requireProjects().get(user.id, projectId);

    const write = parseStockImport(await readJsonBody(request, config.media.bodyBytes));

    // One provider asset and rendition is one media row per project: a repeat
    // import returns the stored asset instead of downloading and storing it again.
    const existing = await store.findImported(user.id, projectId, {
      provider: write.provider,
      providerId: write.providerId,
      rendition: write.rendition,
    });
    if (existing?.media.provenance) {
      sendJson(response, 200, {
        ok: true,
        media: existing.media,
        provenance: existing.media.provenance,
        reused: true,
      });
      return;
    }

    const bytes = await downloadStockAsset(
      { provider: write.provider, type: write.type, url: write.url },
      { limits: config.stock, fetchImpl, hostLookup: options.hostLookup },
    );
    if (bytes.length === 0) {
      throw new HttpError(422, "STOCK_IMPORT_EMPTY", "The downloaded asset was empty.");
    }
    const detected = detectMediaType(bytes);
    if (!detected || !mediaTypeMatches(write.type, detected)) {
      throw new HttpError(
        422,
        "STOCK_IMPORT_TYPE_MISMATCH",
        "The downloaded file is not a supported image or video of the selected type.",
      );
    }

    const used = await store.usedBytes(user.id);
    if (used + bytes.length > config.media.ownerStorageBytes) {
      throw new HttpError(
        413,
        "MEDIA_STORAGE_LIMIT",
        `This account's media storage limit is ${config.media.ownerStorageBytes} bytes.`,
      );
    }

    const provenance = buildStockProvenance(write, bytes.length, new Date(now()).toISOString());
    const mediaId = newMediaId();
    const objectKey = mediaObjectKey(user.id, mediaId);
    const upload = objects.presignPut(objectKey, config.media.uploadUrlSeconds);
    const uploadExpiresAt = new Date(
      now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
    ).toISOString();

    await store.createPending(user.id, projectId, {
      id: mediaId,
      kind: write.type,
      contentType: detected.contentType,
      byteSize: bytes.length,
      sceneKey: null,
      objectKey,
      uploadExpiresAt,
      provenance,
    });

    try {
      // The server, not the browser, moves the validated bytes into private
      // storage through a presigned URL it just created itself.
      const put = await (fetchImpl ?? fetch)(upload.url, {
        method: "PUT",
        headers: { "Content-Type": detected.contentType },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(config.stock.importTimeoutMs),
      });
      if (!put.ok) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "The private media bucket rejected the imported asset.");
      }
      const head = await requireMediaBucket(() => objects.head(objectKey));
      if (head === null) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "The imported asset was not found in the bucket.");
      }
      let media: MediaRecord;
      try {
        const marked = await store.markReady(user.id, projectId, mediaId, {
          contentType: detected.contentType,
          byteSize: head.byteSize,
        });
        if (!marked) {
          throw new HttpError(409, "MEDIA_STATE_CHANGED", "The imported asset changed while it was being stored.");
        }
        media = marked;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "MEDIA_STORE_CONFLICT") throw error;
        // A parallel import completed first; its ready row is the canonical
        // asset. Drop this request's reservation and object, then reuse it.
        const winner = await store.findImported(user.id, projectId, {
          provider: write.provider,
          providerId: write.providerId,
          rendition: write.rendition,
        });
        if (!winner?.media.provenance) throw error;
        await discardMedia(store, objects, user.id, projectId, mediaId, objectKey);
        sendJson(response, 200, {
          ok: true,
          media: winner.media,
          provenance: winner.media.provenance,
          reused: true,
        });
        return;
      }
      sendJson(response, 201, { ok: true, media, provenance, reused: false });
    } catch (error) {
      await discardMedia(store, objects, user.id, projectId, mediaId, objectKey);
      throw error;
    }
  }

  function youTubeOAuthCookie(value: string, maxAgeSeconds: number): string {
    const secure = youtubeOAuthConfig.settings?.appOrigin.startsWith("https://") ? "; Secure" : "";
    return `${YOUTUBE_OAUTH_COOKIE}=${value}; Path=/api/oauth/google; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
  }

  function requestCookie(request: IncomingMessage, name: string): string | null {
    const header = request.headers.cookie;
    if (!header) return null;
    for (const part of header.split(";")) {
      const separator = part.indexOf("=");
      if (separator === -1) continue;
      if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
    }
    return null;
  }

  function sendRedirect(
    response: ServerResponse,
    location: string,
    headers: Record<string, string> = {},
  ): void {
    response.writeHead(302, {
      Location: location,
      "Cache-Control": "no-store",
      ...headers,
    });
    response.end();
  }

  function requireYouTubeOAuth(): { service: YouTubeOAuthService; settings: YouTubeOAuthSettings } {
    if (youtubeOAuth && youtubeOAuthConfig.settings) {
      return { service: youtubeOAuth, settings: youtubeOAuthConfig.settings };
    }
    const detail = youtubeOAuthConfig.missing.length > 0 ? ` ${youtubeOAuthConfig.missing.join(" ")}` : "";
    throw new HttpError(503, "YOUTUBE_OAUTH_DISABLED", `YouTube OAuth is not configured.${detail}`);
  }

  async function handleYouTubeOAuth(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    const method = request.method ?? "GET";
    if (path === "/api/youtube/oauth/start") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to start the YouTube connection.");
      }
      checkOrigin(request);
      const user = await authenticate(request);
      const started = requireYouTubeOAuth().service.start(user.id);
      sendJson(
        response,
        200,
        { ok: true, authorizationUrl: started.authorizationUrl, expiresAt: started.expiresAt },
        { "Set-Cookie": youTubeOAuthCookie(started.cookieValue, 600) },
      );
      return;
    }

    if (path === "/api/youtube/oauth/status") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the YouTube connection status.");
      }
      const user = await authenticate(request);
      sendJson(response, 200, { ok: true, ...(await requireYouTubeOAuth().service.status(user.id)) });
      return;
    }

    if (path === "/api/youtube/oauth/disconnect") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to disconnect the YouTube channel.");
      }
      checkOrigin(request);
      const user = await authenticate(request);
      sendJson(response, 200, { ok: true, ...(await requireYouTubeOAuth().service.disconnect(user.id)) });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown YouTube OAuth endpoint.");
  }

  async function handleYouTubeOAuthCallback(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if ((request.method ?? "GET") !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the OAuth callback.");
    }
    const { service, settings } = requireYouTubeOAuth();
    const url = new URL(request.url ?? "/api/oauth/google/callback", "http://localhost");
    const target = (status: "connected" | "error", reason?: string): string => {
      const destination = new URL("/studio", settings.appOrigin);
      destination.searchParams.set("youtube", status);
      if (reason) destination.searchParams.set("reason", reason);
      return destination.href;
    };
    const clearCookie = youTubeOAuthCookie("", 0);

    if (url.searchParams.get("error")) {
      sendRedirect(response, target("error", "access_denied"), { "Set-Cookie": clearCookie });
      return;
    }

    try {
      await service.finish({
        state: url.searchParams.get("state") ?? "",
        cookieValue: requestCookie(request, YOUTUBE_OAUTH_COOKIE),
        code: url.searchParams.get("code") ?? "",
      });
      sendRedirect(response, target("connected"), { "Set-Cookie": clearCookie });
    } catch (error) {
      if (error instanceof HttpError || error instanceof ApiError) {
        sendRedirect(response, target("error", error.code), { "Set-Cookie": clearCookie });
        return;
      }
      throw error;
    }
  }

  async function handleStudio(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    const service = requireStudio();
    checkOrigin(request);
    const user = await authenticate(request);
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? path, "http://localhost");
    const segments = path.replace(/^\/api\/studio\/?/, "").split("/").filter(Boolean);
    let cachedBody: Promise<unknown> | null = null;
    const json = (): Promise<unknown> => {
      cachedBody ??= readJsonBody(request, PROJECT_LIMITS.bodyBytes);
      return cachedBody;
    };
    const format = (): "short" | "long" => {
      const value = url.searchParams.get("format") ?? "short";
      if (value !== "short" && value !== "long") {
        throw new HttpError(400, "INVALID_DISCOVERY_FORMAT", "format must be short or long.");
      }
      return value;
    };
    // Every Studio operation that names a project receives this resolver, so
    // the service checks the same workspace role and effective owner as the
    // project routes instead of trusting a raw actor id.
    const accessForProject: ProjectAccessResolver = (projectId) =>
      resolveProjectAccessContext(requireProjects(), user.id, projectId);

    if (segments[0] === "preferences") {
      if (method === "GET") {
        sendJson(response, 200, { ok: true, demo: true, preferences: await service.preferences(user.id) });
        return;
      }
      if (method === "PUT") {
        sendJson(response, 200, {
          ok: true,
          demo: true,
          preferences: await service.putPreferences(user.id, await json()),
        });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or PUT for discovery preferences.");
    }

    if (segments[0] === "discover" && segments.length === 1) {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for discovery.");
      sendJson(response, 200, await service.discover(user.id, format()));
      return;
    }

    if (segments[0] === "discover" && segments[1] === "refresh" && method === "POST") {
      // `ideas` reuses stored evidence, `evidence` re-reads the saved sources
      // and keeps the cards, and `all` is the pre-split combination. An
      // unknown action is refused instead of silently spending quota.
      const action = url.searchParams.get("action") ?? "all";
      if (!isDiscoveryRefreshAction(action)) {
        throw new HttpError(400, "INVALID_DISCOVERY_ACTION", "action must be ideas, evidence, or all.");
      }
      sendJson(response, 200, await service.refresh(user.id, format(), action));
      return;
    }

    if (segments[0] === "ideas" && segments.length === 1 && method === "GET") {
      sendJson(response, 200, { ok: true, demo: true, ideas: await service.savedIdeas(user.id) });
      return;
    }

    if (segments[0] === "ideas" && segments[1]) {
      const ideaId = segments[1];
      if (segments[2] === "feedback" && method === "POST") {
        sendJson(response, 200, { ok: true, idea: await service.feedback(user.id, ideaId, await json()) });
        return;
      }
      if (segments[2] === "replace" && method === "POST") {
        sendJson(response, 200, { ok: true, idea: await service.replaceIdea(user.id, ideaId) });
        return;
      }
      if (segments[2] === "project" && method === "POST") {
        // The body is the reviewed project summary. A body-less request keeps
        // the legacy behavior, so only read one when it was actually sent.
        const hasBody =
          Number(request.headers["content-length"] ?? "0") > 0 ||
          Boolean(request.headers["transfer-encoding"]);
        const draft = hasBody ? await json() : undefined;
        sendJson(response, 201, {
          ok: true,
          ...(await service.createProjectFromIdea(user.id, ideaId, draft)),
        });
        return;
      }
      throw new HttpError(404, "NOT_FOUND", "Unknown discovery idea endpoint.");
    }

    if (segments[0] === "brands") {
      if (segments.length === 1) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, brands: await service.brands(user.id) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, { ok: true, brand: await service.createBrand(user.id, await json()) });
          return;
        }
      }
      if (segments.length === 2 && method === "DELETE") {
        await service.deleteBrand(user.id, segments[1]);
        sendJson(response, 200, { ok: true, deletedId: segments[1] });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, POST, or DELETE for brand recipes.");
    }

    if (segments[0] === "backups" && segments[1] === "import" && method === "POST") {
      const result = await service.importBackup(
        user.id,
        await readJsonBody(request, BACKUP_BUNDLE_MAX_BYTES),
      );
      sendJson(response, 201, { ok: true, project: result.project, warnings: result.warnings });
      return;
    }

    if (segments[0] === "projects" && segments[1]) {
      const projectId = segments[1];
      // Shared project endpoints use the same effective owner as /api/projects,
      // so a member's backup reads the owner's media rows and bytes, and the
      // service checks the role before doing any work.
      const access = await accessForProject(projectId);
      if (segments[2] === "backup" && method === "GET") {
        sendJson(response, 200, { ok: true, bundle: await service.exportBackup(access, projectId) });
        return;
      }
      if (segments[2] === "comments") {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, comments: await service.comments(access, projectId) });
          return;
        }
        if (method === "POST") {
          // Reviewers exist to leave review notes, so every member role may comment.
          sendJson(response, 201, {
            ok: true,
            comment: await service.addComment(access, projectId, await json()),
          });
          return;
        }
      }
      if (segments[2] === "approval") {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, ...(await service.approvalState(access, projectId)) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, { ok: true, approval: await service.approve(access, projectId, await json()) });
          return;
        }
      }
      if (segments[2] === "formats") {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, formats: await service.formats(access, projectId) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, { ok: true, format: await service.planFormat(access, projectId, await json()) });
          return;
        }
      }
      if (segments[2] === "languages") {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, languages: await service.languages(access, projectId) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, { ok: true, variant: await service.createLanguage(access, projectId, await json()) });
          return;
        }
      }
      if (segments[2] === "long-form") {
        if (segments.length === 3 && method === "GET") {
          sendJson(response, 200, { ok: true, plan: await service.longForm(access, projectId) });
          return;
        }
        if (segments.length === 4 && segments[3] === "entitlement" && method === "GET") {
          sendJson(response, 200, {
            ok: true,
            ...(await service.longFormEntitlement(access, projectId)),
          });
          return;
        }
        if (segments.length === 4 && segments[3] === "plan" && method === "POST") {
          sendJson(response, 201, { ok: true, plan: await service.planLongForm(access, projectId, await json()) });
          return;
        }
        if (segments.length === 4 && segments[3] === "approve" && method === "POST") {
          sendJson(response, 200, { ok: true, plan: await service.approveLongForm(access, projectId, await json()) });
          return;
        }
        if (segments.length === 4 && segments[3] === "assemble" && method === "POST") {
          sendJson(response, 200, { ok: true, plan: await service.assembleLongForm(access, projectId, await json()) });
          return;
        }
        if (
          segments.length === 6 &&
          segments[3] === "chapters" &&
          segments[5] === "generate" &&
          method === "POST"
        ) {
          sendJson(response, 200, {
            ok: true,
            plan: await service.generateLongFormChapter(access, projectId, segments[4]!, await json()),
          });
          return;
        }
        if (
          segments.length === 6 &&
          segments[3] === "chapters" &&
          segments[5] === "review" &&
          method === "POST"
        ) {
          sendJson(response, 200, {
            ok: true,
            plan: await service.reviewLongFormChapter(access, projectId, segments[4]!, await json()),
          });
          return;
        }
        throw new HttpError(404, "NOT_FOUND", "Unknown long-form endpoint.");
      }
      throw new HttpError(404, "NOT_FOUND", "Unknown studio project endpoint.");
    }

    if (segments[0] === "team") {
      if (segments.length === 1 && method === "GET") {
        sendJson(response, 200, { ok: true, members: await service.team(user.id) });
        return;
      }
      if (segments[1] === "invitations" && segments[2] === "accept" && method === "POST") {
        sendJson(response, 200, { ok: true, ...(await service.acceptInvitation(user, await json())) });
        return;
      }
      if (segments[1] === "invitations" && method === "POST") {
        const invited = await service.invite(user.id, await json());
        let emailDelivery: "sent" | "not_configured" | "failed" = "not_configured";
        if (config.resend && config.allowedOrigin) {
          const inviteUrl = new URL("/studio", config.allowedOrigin);
          inviteUrl.searchParams.set("invite", invited.inviteToken);
          try {
            await sendInvitationEmail({
              settings: config.resend,
              to: invited.email,
              inviteUrl: inviteUrl.toString(),
              expiresAt: invited.expiresAt ?? "",
              inviterEmail: user.email,
              fetchImpl,
            });
            emailDelivery = "sent";
          } catch {
            // The invitation remains valid and its one-time token is returned;
            // the operator can retry delivery from the Team tab.
            emailDelivery = "failed";
            log.error("[email] INVITATION_EMAIL_FAILED");
          }
        }
        sendJson(response, 201, { ok: true, member: invited, emailDelivery });
        return;
      }
      if (segments[1] === "accept" && method === "POST") {
        sendJson(response, 200, { ok: true, ...(await service.acceptInvitation(user, await json())) });
        return;
      }
      if (segments[1] === "members" && segments[2] && method === "DELETE") {
        await service.revokeMember(user.id, segments[2]);
        sendJson(response, 200, { ok: true, revokedId: segments[2] });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, POST, or DELETE for team access.");
    }

    if (segments[0] === "publishing" && segments[1] === "accounts") {
      if (method === "GET") {
        sendJson(response, 200, { ok: true, accounts: await service.publishingAccounts(user.id) });
        return;
      }
      if (method === "POST") {
        sendJson(response, 201, { ok: true, account: await service.connectAccount(user.id, await json()) });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for publishing accounts.");
    }

    if (segments[0] === "publications") {
      if (segments.length === 1) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, publications: await service.publications(user.id) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, {
            ok: true,
            publication: await service.draftPublication(accessForProject, await json()),
          });
          return;
        }
      }
      if (segments.length === 2 && method === "PUT") {
        sendJson(response, 200, {
          ok: true,
          publication: await service.updatePublicationDraft(
            accessForProject,
            user.id,
            segments[1],
            await json(),
          ),
        });
        return;
      }
      if (segments.length === 2 && method === "DELETE") {
        sendJson(response, 200, {
          ok: true,
          publication: await service.cancelPublicationDraft(
            accessForProject,
            user.id,
            segments[1],
          ),
        });
        return;
      }
      if (segments[2] === "confirm" && method === "POST") {
        sendJson(response, 200, {
          ok: true,
          publication: await service.confirmPublication(accessForProject, user.id, segments[1], await json()),
        });
        return;
      }
      if (segments[2] === "candidates" && method === "GET") {
        sendJson(response, 200, {
          ok: true,
          candidates: await service.publicationCandidates(accessForProject, user.id, segments[1]),
        });
        return;
      }
      if (segments[2] === "reconcile" && method === "POST") {
        const hasBody = Number(request.headers["content-length"] ?? "0") > 0;
        sendJson(response, 200, {
          ok: true,
          ...(await service.reconcilePublication(
            accessForProject,
            user.id,
            segments[1],
            hasBody ? await json() : {},
          )),
        });
        return;
      }
      if (segments[2] === "release-video" && method === "POST") {
        sendJson(response, 200, {
          ok: true,
          publication: await service.releasePublicationVideo(accessForProject, user.id, segments[1]),
        });
        return;
      }
      if (segments[2] === "analytics" && method === "GET") {
        sendJson(response, 200, { ok: true, analytics: await service.analytics(user.id, segments[1]) });
        return;
      }
      throw new HttpError(404, "NOT_FOUND", "Unknown publication endpoint.");
    }

    if (segments[0] === "api-keys") {
      if (segments.length === 1) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, keys: await service.apiKeys(user.id) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, { ok: true, key: await service.createApiKey(user.id, await json()) });
          return;
        }
      }
      if (segments.length === 2 && method === "DELETE") {
        await service.revokeApiKey(user.id, segments[1]);
        sendJson(response, 200, { ok: true, revokedId: segments[1] });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, POST, or DELETE for API keys.");
    }

    if (segments[0] === "templates") {
      if (segments.length === 1) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, templates: await service.templates(user.id) });
          return;
        }
        if (method === "POST") {
          sendJson(response, 201, {
            ok: true,
            template: await service.createTemplate(accessForProject, await json()),
          });
          return;
        }
      }
      if (segments.length === 2 && method === "PUT") {
        sendJson(response, 200, {
          ok: true,
          template: await service.refreshTemplate(accessForProject, segments[1], await json()),
        });
        return;
      }
      if (segments[2] === "apply" && method === "POST") {
        sendJson(response, 201, { ok: true, project: await service.applyTemplate(user.id, segments[1]) });
        return;
      }
      throw new HttpError(404, "NOT_FOUND", "Unknown template endpoint.");
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown studio endpoint.");
  }

  async function handlePublicApi(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    const service = requireStudio();
    const projects = requireOwnedProjects();
    const token = readBearer(request);
    if (!token) throw new HttpError(401, "UNAUTHORIZED", "A StoryFrame API key is required.");
    const key = await service.verifyApiToken(token);
    const method = request.method ?? "GET";

    if (path === "/api/public/jobs") {
      if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to create a job.");
      if (!key.scopes.includes("jobs:write")) {
        throw new HttpError(403, "API_SCOPE_REQUIRED", "The API key needs the jobs:write scope.");
      }
      const job = await service.createPublicJob(
        ownerProjectAccess(key.ownerId),
        key.apiKeyId,
        await readJsonBody(request, PROJECT_LIMITS.bodyBytes),
        key.dailyQuota,
      );
      sendJson(response, 201, { ok: true, job });
      return;
    }

    const jobMatch = /^\/api\/public\/jobs\/([0-9a-f-]{36})$/i.exec(path);
    if (jobMatch) {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET to read a job.");
      if (!key.scopes.includes("jobs:read")) {
        throw new HttpError(403, "API_SCOPE_REQUIRED", "The API key needs the jobs:read scope.");
      }
      sendJson(response, 200, { ok: true, job: await service.getPublicJob(key.ownerId, jobMatch[1]) });
      return;
    }

    if (path === "/api/public/projects") {
      if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to create a project.");
      if (!key.scopes.includes("projects:write")) {
        throw new HttpError(403, "API_SCOPE_REQUIRED", "The API key needs the projects:write scope.");
      }
      const write = parseProjectWrite(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
      const project = await projects.create(key.ownerId, write);
      sendJson(response, 201, { ok: true, project });
      return;
    }

    const match = /^\/api\/public\/projects\/([0-9a-f-]{36})$/i.exec(path);
    if (match) {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET to read a project.");
      if (!key.scopes.includes("projects:read")) {
        throw new HttpError(403, "API_SCOPE_REQUIRED", "The API key needs the projects:read scope.");
      }
      sendJson(response, 200, { ok: true, project: await projects.get(key.ownerId, match[1]) });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown public API endpoint.");
  }

  async function handleBilling(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    const service = requireBilling();
    const method = request.method ?? "GET";

    if (path.startsWith("/api/billing/fake-checkout/")) {
      if (service.providerName !== "fake") {
        throw new HttpError(404, "NOT_FOUND", "Unknown billing endpoint.");
      }
      const suffix = path.slice("/api/billing/fake-checkout/".length);
      const checkoutId = suffix.replace(/\/complete$/, "");
      if (!/^[0-9a-f-]{36}$/i.test(checkoutId)) {
        throw new HttpError(404, "NOT_FOUND", "Unknown fake checkout session.");
      }
      if (suffix !== checkoutId && suffix !== `${checkoutId}/complete`) {
        throw new HttpError(404, "NOT_FOUND", "Unknown fake checkout endpoint.");
      }
      if (suffix === checkoutId) {
        if (method !== "GET") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the fake checkout page.");
        }
        sendJson(response, 200, {
          ok: true,
          provider: "fake",
          checkoutId,
          charged: false,
          message:
            "This is the local fake checkout. It never charges a card. Confirm the test purchase from the billing panel or with a signed checkout.session.completed webhook.",
        });
        return;
      }
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to complete the fake checkout.");
      }
      checkOrigin(request);
      const user = await authenticate(request);
      sendJson(response, 200, await service.completeFakeCheckout(user.id, checkoutId));
      return;
    }

    if (path === "/api/billing/webhook") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST for billing webhooks.");
      }
      const rawBody = await readRawBody(request, PROJECT_LIMITS.bodyBytes);
      const signature = request.headers[service.webhookSignatureHeader];
      const result = await service.handleWebhook(
        rawBody,
        typeof signature === "string" ? signature : null,
      );
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    checkOrigin(request);
    const user = await authenticate(request);

    if (path === "/api/billing/plans") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for plans.");
      const state = await service.state(user.id);
      sendJson(response, 200, { ok: true, plans: state.plans, fakeProvider: state.fakeProvider });
      return;
    }

    if (path === "/api/billing/subscription") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the subscription.");
      }
      const body: BillingStateResponse = await service.state(user.id);
      sendJson(response, 200, body);
      return;
    }

    if (path === "/api/billing/checkout") {
      if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST for checkout.");
      const input = parseBillingCheckoutRequest(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
      const idempotencyKey = readIdempotencyKey(request);
      const checkout = await service.createCheckout(user.id, input, idempotencyKey);
      sendJson(response, checkout.replayed ? 200 : 201, checkout);
      return;
    }

    if (path === "/api/billing/subscription/cancel") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to cancel the subscription.");
      }
      sendJson(response, 200, { ok: true, subscription: await service.cancel(user.id) });
      return;
    }

    if (path === "/api/billing/portal") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to open the customer portal.");
      }
      sendJson(response, 200, { ok: true, ...(await service.portal(user.id)) });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown billing endpoint.");
  }

  function requireAccount(): AccountService {
    if (!accountService) {
      throw new HttpError(
        503,
        "ACCOUNT_NOT_CONFIGURED",
        "The account service is not configured on the server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    return accountService;
  }

  async function handleAccountExport(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if ((request.method ?? "GET") !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the account export.");
    }
    const user = await authenticate(request);
    const body = JSON.stringify(await requireAccount().exportData(user), null, 2);
    if (Buffer.byteLength(body) > ACCOUNT_EXPORT_MAX_BYTES) {
      throw new HttpError(
        413,
        "ACCOUNT_EXPORT_TOO_LARGE",
        "This account export exceeds the download size limit. Export individual projects instead.",
      );
    }
    const stamp = new Date(now()).toISOString().slice(0, 10);
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Content-Disposition": `attachment; filename="storyframe-account-${stamp}.json"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(body);
  }

  async function handleAccountDelete(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if ((request.method ?? "GET") !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST for account deletion.");
    }
    checkOrigin(request);
    const user = await authenticate(request);
    parseAccountDeleteRequest(await readJsonBody(request, 1024));
    const service = requireAccount();

    // Stop Google access before the encrypted token is deleted. A failed
    // revocation keeps the account intact so the user can retry.
    if (youtubeOAuth) {
      try {
        await youtubeOAuth.disconnect(user.id);
      } catch (error) {
        if (error instanceof ApiError) {
          throw new HttpError(error.status, error.code, error.message);
        }
        throw error;
      }
    }

    // Membership rows are owned by the member or the workspace owner, so a
    // one-sided cascade can leave a stale link in another account. Remove both
    // sides before the auth user disappears.
    await service.cleanupWorkspaceLinks(user.id);

    // Close hosted checkouts before they can charge a deleted account, then
    // stop any renewal. A checkout that completed during the close reports its
    // subscription so this step cancels that too.
    if (billing) {
      await billing.prepareAccountDeletion(user.id);
    }

    // Read every private object before the auth-user delete cascades its rows.
    // Without the bucket client the bytes cannot be enumerated or removed, so
    // deleting the auth user would orphan them beyond any user's reach.
    if (!mediaObjects) {
      log.error("[account] MEDIA_OBJECTS_NOT_CONFIGURED");
      throw new HttpError(
        503,
        "ACCOUNT_MEDIA_UNAVAILABLE",
        "Private media storage is not configured, so the account cannot be deleted safely.",
      );
    }
    const objectKeys = await listAccountObjectKeys(mediaObjects, user.id);

    // Delete the private bytes before the account row disappears. A failure here
    // leaves the account retryable instead of permanently orphaning objects that
    // no signed-in user can reach. Deletes are idempotent, so a retry finishes
    // whatever succeeded before the failure.
    for (const key of objectKeys) {
      try {
        await mediaObjects.delete(key);
      } catch {
        throw new HttpError(
          503,
          "ACCOUNT_MEDIA_UNAVAILABLE",
          "Private media could not be deleted. Retry after storage is reachable.",
        );
      }
    }

    await service.deleteAuthUser(user.id);

    sendJson(response, 200, { ok: true, deleted: true });
  }

  async function handleProfile(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const store = requireProfile();
    const method = request.method ?? "GET";

    if (method === "GET") {
      sendJson(response, 200, { ok: true, profile: await store.get(user.id) });
      return;
    }
    if (method === "PUT") {
      const body = await readJsonBody(request, PROFILE_LIMITS.bodyBytes);
      sendJson(response, 200, { ok: true, profile: await store.save(user.id, parseProfileUpdate(body)) });
      return;
    }
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or PUT for this endpoint.");
  }

  /** A saved document may only reference ready media owned by this project. */
  async function assertReadySceneAssets(
    ownerId: string,
    projectId: string,
    document: {
      scenes: { assetIds: string[] }[];
      productAd?: { logoMediaId: string | null };
    },
  ): Promise<void> {
    const assetIds = [...new Set(document.scenes.flatMap((scene) => scene.assetIds))];
    const logoId = document.productAd?.logoMediaId ?? null;
    if (logoId && !assetIds.includes(logoId)) assetIds.push(logoId);
    const malformed = assetIds.find((assetId) => !isMediaId(assetId));
    if (malformed) {
      throw new HttpError(422, "MEDIA_ASSET_INVALID", `Scene asset id ${malformed} is not a valid media id.`);
    }
    if (assetIds.length > 0) {
      const ready = await requireMediaStore().readyAssetIds(ownerId, projectId, assetIds);
      const unknown = assetIds.find((assetId) => !ready.has(assetId));
      if (unknown) {
        throw new HttpError(
          422,
          "MEDIA_ASSET_INVALID",
          `Scene asset id ${unknown} is not ready media in this project.`,
        );
      }
    }
  }

  /**
   * The catalog is account-wide while media rows belong to a project, so the
   * picker needs one list that names the project behind each ready image.
   * Only ready images are listed: pending, deleted, audio, and video rows can
   * never ground a product ad.
   */
  async function handleMediaLibrary(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    if ((request.method ?? "GET") !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the ready image library.");
    }
    const images = await requireMediaStore().listReadyImages(user.id, config.media.listLimit);
    const projects = await requireProjects().list(user.id, config.media.listLimit);
    const titles = new Map(projects.map((project) => [project.id, project.title]));
    sendJson(response, 200, {
      ok: true,
      images: images.map((image) => ({ ...image, projectTitle: titles.get(image.projectId) ?? "" })),
    });
  }

  async function handleProducts(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const store = requireCatalog();
    const method = request.method ?? "GET";

    if (path === "/api/products") {
      if (method === "GET") {
        sendJson(response, 200, { ok: true, products: await store.listProducts(user.id) });
        return;
      }
      if (method === "POST") {
        const write = parseProductWrite(await readJsonBody(request, PRODUCT_LIMITS.bodyBytes));
        const product = await createProductWithReferences(user.id, write);
        sendJson(response, 201, { ok: true, product });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for this endpoint.");
    }

    const rest = path.slice("/api/products/".length);
    const separator = rest.indexOf("/");
    const productId = separator === -1 ? rest : rest.slice(0, separator);
    if (!isProductId(productId)) {
      throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
    }

    if (separator !== -1) {
      const subpath = rest.slice(separator + 1);
      if (subpath !== "ad-concepts") {
        throw new HttpError(404, "NOT_FOUND", "Unknown product endpoint.");
      }
      if (method === "POST") {
        await handleAdConceptGenerate(request, response, user, productId);
        return;
      }
      if (method === "GET") {
        if (!(await store.getProduct(user.id, productId))) {
          throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
        }
        const conceptSets = await requireAdConcepts().listAdConceptSets(user.id, productId);
        sendJson(response, 200, { ok: true, conceptSets });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for this endpoint.");
    }

    if (method === "PATCH") {
      const existing = await store.getProduct(user.id, productId);
      if (!existing) throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
      const write = parseProductUpdate(await readJsonBody(request, PRODUCT_LIMITS.bodyBytes), existing);
      const product = await updateProductWithReferences(user.id, existing, write);
      sendJson(response, 200, { ok: true, product });
      return;
    }

    if (method === "DELETE") {
      const product = await store.getProduct(user.id, productId);
      if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
      const references = mediaStore
        ? await mediaStore.listTargetReferences(user.id, "other", productId)
        : [];
      async function restoreReferences(): Promise<void> {
        if (!mediaStore) return;
        for (const reference of references) {
          await mediaStore
            .addReference(user.id, reference.projectId, reference.mediaId, {
              refKind: "other",
              refId: productId,
            })
            .catch(() => undefined);
        }
      }
      // Release the images first; a failed delete re-adds the references so the
      // product keeps protecting them from the retention sweep.
      if (mediaStore) {
        for (const reference of references) {
          await mediaStore.removeReference(user.id, reference.projectId, reference.mediaId, reference.id);
        }
      }
      let deleted = false;
      try {
        deleted = await store.deleteProduct(user.id, productId);
      } catch (error) {
        await restoreReferences();
        throw error;
      }
      if (!deleted) {
        await restoreReferences();
        throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
      }
      sendJson(response, 200, { ok: true, deletedId: productId });
      return;
    }

    if (method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, PATCH, or DELETE for this endpoint.");
    }
    const product = await store.getProduct(user.id, productId);
    if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
    sendJson(response, 200, { ok: true, product });
  }

  async function handleCampaigns(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const store = requireCatalog();
    const method = request.method ?? "GET";
    const requestUrl = new URL(request.url ?? "/", "http://localhost");

    if (path === "/api/campaigns") {
      if (method === "GET") {
        const productId = requestUrl.searchParams.get("productId");
        if (productId !== null && (!isProductId(productId) || !(await store.getProduct(user.id, productId)))) {
          throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
        }
        const campaigns = await store.listCampaigns(user.id, productId ?? undefined);
        sendJson(response, 200, { ok: true, campaigns });
        return;
      }
      if (method === "POST") {
        const write = parseCampaignWrite(await readJsonBody(request, PRODUCT_LIMITS.bodyBytes));
        if (!(await store.getProduct(user.id, write.productId))) {
          throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
        }
        if (write.projectId) await requireProjects().get(user.id, write.projectId);
        sendJson(response, 201, { ok: true, campaign: await store.createCampaign(user.id, write) });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for this endpoint.");
    }

    const campaignId = path.slice("/api/campaigns/".length);
    if (!isProductId(campaignId)) {
      throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
    }

    if (method === "PATCH") {
      const existing = await store.getCampaign(user.id, campaignId);
      if (!existing) throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
      const write = parseCampaignUpdate(await readJsonBody(request, PRODUCT_LIMITS.bodyBytes), existing);
      if (write.projectId) await requireProjects().get(user.id, write.projectId);
      const campaign = await store.updateCampaign(user.id, campaignId, write);
      if (!campaign) throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
      sendJson(response, 200, { ok: true, campaign });
      return;
    }

    if (method === "DELETE") {
      if (!(await store.deleteCampaign(user.id, campaignId))) {
        throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
      }
      sendJson(response, 200, { ok: true, deletedId: campaignId });
      return;
    }

    if (method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, PATCH, or DELETE for this endpoint.");
    }
    const campaign = await store.getCampaign(user.id, campaignId);
    if (!campaign) throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
    sendJson(response, 200, { ok: true, campaign });
  }

  /**
   * A catalog entry may reuse only this account's ready images. Without this a
   * product could name another account's media id and an ad would later render
   * it, so ownership is checked before the row is written.
   */
  async function assertProductMediaOwned(
    ownerId: string,
    assetMediaIds: string[],
    logoMediaId: string | null,
  ): Promise<Map<string, { kind: MediaKind; projectId: string }>> {
    const wanted = [...new Set([...assetMediaIds, ...(logoMediaId ? [logoMediaId] : [])])];
    if (wanted.length === 0) return new Map();
    const ready = await requireMediaStore().readyOwnedMedia(ownerId, wanted);
    const missing = wanted.find((id) => !ready.has(id));
    if (missing) {
      throw new HttpError(
        422,
        "PRODUCT_ASSET_INVALID",
        `Media ${missing} is not ready media owned by this account.`,
      );
    }
    const nonImage = wanted.find((id) => ready.get(id)?.kind !== "image");
    if (nonImage) {
      throw new HttpError(
        422,
        "PRODUCT_ASSET_INVALID",
        `Media ${nonImage} must be an image; product assets and the logo are packaging or product photography.`,
      );
    }
    return ready;
  }

  /**
   * A snapshot is only as trustworthy as the media behind it. A project delete
   * can cascade media rows away while a catalog entry still lists their ids, so
   * readiness is rechecked before a paid generation and again before a manifest
   * is frozen; otherwise an approved ad could name an image that no longer exists.
   */
  async function assertSnapshotMediaReady(
    ownerId: string,
    mediaIds: string[],
    message: string,
  ): Promise<void> {
    if (mediaIds.length === 0) return;
    const ready = await requireMediaStore().readyOwnedMedia(ownerId, mediaIds);
    const missing = mediaIds.find((id) => ready.get(id)?.kind !== "image");
    if (missing) throw new HttpError(409, "AD_CONCEPT_MEDIA_INVALID", message);
  }

  /** Scenes may only reference ready media that lives in the project they render from. */
  async function assertManifestMediaInProject(
    ownerId: string,
    projectId: string,
    mediaIds: string[],
  ): Promise<void> {
    if (mediaIds.length === 0) return;
    const ready = await requireMediaStore().readyAssetIds(ownerId, projectId, mediaIds);
    if (mediaIds.some((id) => !ready.has(id))) {
      throw new HttpError(
        409,
        "AD_CONCEPT_MEDIA_INVALID",
        "A beat or logo image is no longer ready media in the campaign's project. Keep the product's ready images in that project before applying the manifest.",
      );
    }
  }

  /**
   * A reference keeps the media sweep from retiring a product image as
   * unreferenced. The product id is generated here so the references can
   * exist before the product row does; a failed write removes them again.
   */
  async function createProductWithReferences(
    ownerId: string,
    write: Parameters<ProductStore["createProduct"]>[1],
  ) {
    const store = requireCatalog();
    const owned = await assertProductMediaOwned(ownerId, write.assetMediaIds ?? [], write.logoMediaId ?? null);
    const productId = randomUUID();
    const mediaStore = owned.size > 0 ? requireMediaStore() : null;
    const references: { mediaId: string; projectId: string; referenceId: string }[] = [];
    try {
      if (mediaStore) {
        for (const [mediaId, asset] of owned) {
          const reference = await mediaStore.addReference(ownerId, asset.projectId, mediaId, {
            refKind: "other",
            refId: productId,
          });
          references.push({ mediaId, projectId: asset.projectId, referenceId: reference.id });
        }
      }
      return await store.createProduct(ownerId, write, productId);
    } catch (error) {
      if (mediaStore) {
        for (const reference of references) {
          await mediaStore
            .removeReference(ownerId, reference.projectId, reference.mediaId, reference.referenceId)
            .catch(() => undefined);
        }
      }
      throw error;
    }
  }

  /**
   * A product correction must not orphan a removed image or strand a new one.
   * New references are written before the row so the product never names an
   * unprotected image; references for removed images are released afterwards,
   * because a stale reference only delays retention while a missing one is
   * unsafe. Claim ids are preserved by `parseProductUpdate` for unchanged text.
   */
  async function updateProductWithReferences(
    ownerId: string,
    existing: ProductRecord,
    write: ProductWriteWithClaims,
  ): Promise<ProductRecord> {
    const store = requireCatalog();
    const oldMediaIds = new Set([
      ...existing.assetMediaIds,
      ...(existing.logoMediaId ? [existing.logoMediaId] : []),
    ]);
    const newMediaIds = new Set([
      ...write.assetMediaIds,
      ...(write.logoMediaId ? [write.logoMediaId] : []),
    ]);
    const added = [...newMediaIds].filter((mediaId) => !oldMediaIds.has(mediaId));
    const removed = [...oldMediaIds].filter((mediaId) => !newMediaIds.has(mediaId));
    const owned = added.length > 0 ? await assertProductMediaOwned(ownerId, added, null) : new Map();
    const referenceStore = added.length > 0 || removed.length > 0 ? requireMediaStore() : null;
    const oldReferences = referenceStore
      ? await referenceStore.listTargetReferences(ownerId, "other", existing.id)
      : [];
    const oldReferencesByMedia = new Map(oldReferences.map((reference) => [reference.mediaId, reference]));
    const addedReferences: { mediaId: string; projectId: string; referenceId: string }[] = [];

    try {
      if (referenceStore) {
        for (const mediaId of added) {
          const asset = owned.get(mediaId);
          if (!asset) {
            throw new HttpError(
              422,
              "PRODUCT_ASSET_INVALID",
              `Media ${mediaId} is not ready media owned by this account.`,
            );
          }
          const reference = await referenceStore.addReference(ownerId, asset.projectId, mediaId, {
            refKind: "other",
            refId: existing.id,
          });
          // A stale reference may already name this image even though the row
          // did not; keep it on rollback because it was not added here.
          if (!oldReferencesByMedia.has(mediaId)) {
            addedReferences.push({ mediaId, projectId: asset.projectId, referenceId: reference.id });
          }
        }
      }

      const updated = await store.updateProduct(ownerId, existing.id, write);
      if (!updated) throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);

      if (referenceStore) {
        for (const mediaId of removed) {
          const reference = oldReferencesByMedia.get(mediaId);
          if (!reference) continue;
          await referenceStore
            .removeReference(ownerId, reference.projectId, mediaId, reference.id)
            .catch(() => log.error("[catalog] PRODUCT_MEDIA_REFERENCE_RELEASE_FAILED"));
        }
      }
      return updated;
    } catch (error) {
      if (referenceStore) {
        for (const reference of addedReferences) {
          await referenceStore
            .removeReference(ownerId, reference.projectId, reference.mediaId, reference.referenceId)
            .catch(() => undefined);
        }
      }
      throw error;
    }
  }

  async function handleAdConceptGenerate(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    productId: string,
  ): Promise<void> {
    const catalog = requireCatalog();
    const store = requireAdConcepts();
    const usageLedger = requireLedger();
    const product = await catalog.getProduct(user.id, productId);
    if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);

    const body = parseAdConceptGenerateRequest(await readJsonBody(request, AD_CONCEPT_LIMITS.bodyBytes));
    const campaign = await catalog.getCampaign(user.id, body.campaignId);
    if (!campaign) throw new HttpError(404, "CAMPAIGN_NOT_FOUND", CAMPAIGN_NOT_FOUND_MESSAGE);
    if (campaign.productId !== product.id) {
      throw new HttpError(
        400,
        "CAMPAIGN_PRODUCT_MISMATCH",
        "campaignId must name a campaign for this product.",
      );
    }

    const route = findPlanningRoute(config.planning.routes, "ad-concept");
    if (!route || !route.available || !route.requestId) {
      throw new HttpError(
        503,
        "PLANNING_ROUTE_UNAVAILABLE",
        route?.reason ?? "No model is configured for the ad-concept route.",
      );
    }
    if (!config.apiKey) {
      throw new HttpError(
        503,
        "PROVIDER_NOT_CONFIGURED",
        "OLLAMA_API_KEY is not configured on the server. Add it to the server environment and restart.",
      );
    }

    // The snapshot is what the model and the later manifest both read. Editing
    // the catalog after this point cannot change what was generated or chosen.
    const modelId = route.modelId ?? "unknown";
    const snapshot = buildAdSnapshot(product, campaign, new Date(now()).toISOString());
    const snapshotHash = hashAdSnapshot(snapshot);
    // A stale catalog entry must not cost a provider call or store a snapshot
    // that no manifest could legally be built from.
    await assertSnapshotMediaReady(
      user.id,
      snapshotMediaIds(snapshot),
      "The product lists an image that is no longer ready media owned by this account. Upload it again or remove the id before generating concepts.",
    );
    const prompt = buildAdConceptPrompt(snapshot, body.instruction, route.inputLimitChars);
    const requestHash = hashRequest(
      `ad-concept:${route.requestId}:${product.id}:${campaign.id}`,
      prompt,
    );
    const idempotencyKey = readIdempotencyKey(request);

    beginProviderRequest(user.id);
    try {
      let reservation: ReservationResult;
      try {
        reservation = await usageLedger.reserve({
          userId: user.id,
          idempotencyKey,
          requestHash,
          modelId,
          configuredModel: route.requestId,
        });
      } catch (error) {
        if (error instanceof UsageLedgerError) {
          throw new HttpError(
            503,
            "LEDGER_UNAVAILABLE",
            "The usage ledger is not ready. Apply the ai_usage migrations and check SUPABASE_SERVICE_ROLE_KEY.",
          );
        }
        throw error;
      }

      if (reservation.state === "existing") {
        try {
          await replayReservation(usageLedger, user, idempotencyKey, requestHash, response, reservation.usage);
        } catch (error) {
          if (error instanceof UsageLedgerError) {
            throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
          }
          throw error;
        }
        return;
      }
      if (reservation.state === "project_busy") {
        throw new HttpError(
          409,
          "AD_CONCEPT_ATTEMPT_IN_FLIGHT",
          "Another ad-concept attempt for this product is already in progress.",
        );
      }

      const startedAt = now();
      let generation;
      try {
        generation = await generateAdConceptPayload({
          requestId: route.requestId,
          apiKey: config.apiKey,
          prompt,
          timeoutMs: config.providerTimeoutMs,
          maxOutputTokens: route.outputTokenLimit,
          fetchImpl,
          snapshot,
        });
        await recordModelOutcome(modelId, "success");
      } catch (error) {
        const providerError = error instanceof ProviderError ? error : null;
        const invalidError = error instanceof AdConceptInvalidError ? error : null;
        const code = providerError?.code ?? (error instanceof ApiError ? error.code : "INTERNAL_ERROR");
        const message = error instanceof Error ? error.message : "Unexpected server error.";
        const status = providerError?.status ?? (error instanceof ApiError ? error.status : 500);
        await recordModelOutcome(modelId, "failure", code);
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: invalidError?.returnedModel ?? null,
          promptEvalCount: invalidError?.usage?.promptEvalCount ?? null,
          evalCount: invalidError?.usage?.evalCount ?? null,
          latencyMs: invalidError?.latencyMs ?? Math.max(0, now() - startedAt),
          errorCode: code,
          upstreamStatus: providerError?.upstreamStatus ?? null,
          responseStatus: status,
          responseBody: failure(code, message, providerError?.upstreamStatus),
        });
        throw error;
      }

      let conceptSet;
      try {
        conceptSet = await store.createAdConceptSet(user.id, {
          productId: product.id,
          campaignId: campaign.id,
          snapshot,
          snapshotHash,
          modelId,
          repairAttempted: generation.repairAttempted,
          summary: generation.summary,
          notes: generation.notes,
          concepts: generation.concepts,
        });
      } catch (error) {
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: generation.returnedModel,
          promptEvalCount: generation.usage.promptEvalCount,
          evalCount: generation.usage.evalCount,
          latencyMs: generation.latencyMs,
          errorCode: "AD_CONCEPT_WRITE_FAILED",
          responseStatus: 500,
          responseBody: failure(
            "AD_CONCEPT_WRITE_FAILED",
            error instanceof Error ? error.message : "The ad concepts could not be stored.",
          ),
        });
        throw error;
      }

      const successBody = { ok: true as const, conceptSet };
      const recorded = await recordOutcome(usageLedger, user.id, reservation.id, {
        status: "success",
        returnedModel: generation.returnedModel,
        promptEvalCount: generation.usage.promptEvalCount,
        evalCount: generation.usage.evalCount,
        latencyMs: generation.latencyMs,
        responseStatus: 201,
        responseBody: successBody,
      });
      sendJson(response, 201, successBody, recorded ? undefined : { "X-Storyframe-Usage": "unrecorded" });
    } finally {
      endProviderRequest(user.id);
    }
  }

  /**
   * Turns the frozen manifest into the project it belongs to. The campaign's
   * project is the render destination and the only project whose media can be
   * used, so a product image that was deleted or lives elsewhere is refused
   * before any scene is written. Each beat becomes an approved scene, which is
   * what the existing video export reads, and applying the same manifest again
   * replaces only its own scenes.
   */
  async function handleAdConceptProject(
    response: ServerResponse,
    user: AuthenticatedUser,
    conceptSetId: string,
  ): Promise<void> {
    const conceptSet = await requireAdConcepts().getAdConceptSet(user.id, conceptSetId);
    if (!conceptSet) {
      throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
    }
    if (conceptSet.status !== "selected" || !conceptSet.manifest) {
      throw new HttpError(
        409,
        "AD_CONCEPT_NOT_SELECTED",
        "Select a concept before applying its manifest to a project.",
      );
    }
    if (hashAdSnapshot(conceptSet.snapshot) !== conceptSet.snapshotHash) {
      throw new HttpError(
        503,
        "AD_CONCEPT_SNAPSHOT_INVALID",
        "The frozen product snapshot does not match its recorded hash.",
      );
    }
    const manifest = conceptSet.manifest;
    if (!manifest.projectId) {
      throw new HttpError(
        409,
        "AD_CONCEPT_PROJECT_REQUIRED",
        "This campaign does not name a project. Set the campaign's projectId so the ad renders into the project that holds its product images.",
      );
    }

    const store = requireProjects();
    const project = await store.get(user.id, manifest.projectId);
    await assertManifestMediaInProject(user.id, project.id, manifestMediaIds(manifest));

    const document = mergeAdConceptScenes(project.document, manifest);
    assertSceneLocks(project.document, document);
    await assertReadySceneAssets(user.id, project.id, document);
    const updated = await store.update(user.id, project.id, {
      title: project.title,
      document: parseDocument(document),
      version: project.version,
    });
    sendJson(response, 200, { ok: true, project: updated, projectRevision: updated.version });
  }

  /**
   * Renders the selected concept's three hooks from the same applied document.
   * The scenes, narration, logo, ratio, and price are identical across the
   * three movies; only the movie-level hook overlay changes, so a variant can
   * never silently rewrite approved copy.
   */
  async function handleAdConceptVariants(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    conceptSetId: string,
  ): Promise<void> {
    const conceptSet = await requireAdConcepts().getAdConceptSet(user.id, conceptSetId);
    if (!conceptSet) {
      throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
    }
    if (conceptSet.status !== "selected" || !conceptSet.manifest) {
      throw new HttpError(
        409,
        "AD_CONCEPT_NOT_SELECTED",
        "Select a concept before exporting its variants.",
      );
    }
    if (hashAdSnapshot(conceptSet.snapshot) !== conceptSet.snapshotHash) {
      throw new HttpError(
        503,
        "AD_CONCEPT_SNAPSHOT_INVALID",
        "The frozen product snapshot does not match its recorded hash.",
      );
    }
    const manifest = conceptSet.manifest;
    if (!manifest.projectId) {
      throw new HttpError(
        409,
        "AD_CONCEPT_PROJECT_REQUIRED",
        "This campaign does not name a project. Set the campaign's projectId so the ad renders into the project that holds its product images.",
      );
    }

    const input = parseVideoExportInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const project = await requireProjects().get(user.id, manifest.projectId);
    if (project.version !== input.projectRevision) {
      throw new HttpError(
        409,
        "PROJECT_REVISION_NOT_FOUND",
        "projectRevision must be the project's saved revision. Apply the manifest, then export its variants.",
      );
    }
    const applied = project.document.productAd;
    if (
      !applied ||
      applied.conceptId !== manifest.conceptId ||
      applied.snapshotHash !== manifest.snapshotHash ||
      applied.productId !== manifest.productId ||
      applied.campaignId !== manifest.campaignId ||
      applied.logoMediaId !== manifest.logoMediaId ||
      applied.price !== manifest.price ||
      applied.currency !== manifest.currency ||
      applied.aspectRatio !== manifest.aspectRatio ||
      applied.cta !== manifest.callToAction
    ) {
      throw new HttpError(
        409,
        "AD_CONCEPT_NOT_APPLIED",
        "Apply this manifest to its project before exporting variants, so every video uses the approved scenes, logo, and price.",
      );
    }
    if (manifest.hooks.length !== 3) {
      throw new HttpError(422, "AD_CONCEPT_VARIANTS_INVALID", "A selected manifest must carry three hooks.");
    }

    const idempotencyKey = readIdempotencyKey(request);
    const service = requireVideoExports();
    const variantKeys = manifest.hooks.map(
      (_, index) => `${idempotencyKey.slice(0, 120)}:v${index}`,
    );
    // A short budget must fail before the first variant queues, not after two
    // paid renders and a third reservation refusal.
    await service.assertBatchBudget(user.id, project.id, project.document, variantKeys);
    const variants: ProductAdVariantExport[] = [];
    let usage: VideoUsageSummary | null = null;
    for (const [index, hook] of manifest.hooks.entries()) {
      const result = await service.submit(
        user.id,
        project.id,
        { projectRevision: project.version },
        variantKeys[index],
        { allowLive: true, variant: { index, hook, conceptId: manifest.conceptId } },
      );
      usage = result.usage;
      variants.push({ index, hook, conceptId: manifest.conceptId, export: result.record });
    }

    sendJson(response, 202, { ok: true, variants, usage });
  }

  async function handleAdConcepts(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestUrl: URL,
  ): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const store = requireAdConcepts();
    const method = request.method ?? "GET";

    if (path === "/api/ad-concepts") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      }
      const productId = requestUrl.searchParams.get("productId");
      if (productId !== null) {
        if (!isProductId(productId) || !(await requireCatalog().getProduct(user.id, productId))) {
          throw new HttpError(404, "PRODUCT_NOT_FOUND", PRODUCT_NOT_FOUND_MESSAGE);
        }
      }
      const conceptSets = await store.listAdConceptSets(user.id, productId ?? undefined);
      sendJson(response, 200, { ok: true, conceptSets });
      return;
    }

    const rest = path.slice("/api/ad-concepts/".length);
    if (rest.endsWith("/select")) {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to select a concept.");
      }
      const conceptSetId = rest.slice(0, -"select".length - 1);
      if (!isProductId(conceptSetId)) {
        throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
      }
      const conceptSet = await store.getAdConceptSet(user.id, conceptSetId);
      if (!conceptSet) {
        throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
      }
      const selection = parseAdConceptSelectRequest(await readJsonBody(request, AD_CONCEPT_LIMITS.bodyBytes));
      if (selection.index < 0 || selection.index >= conceptSet.concepts.length) {
        throw new HttpError(
          400,
          "INVALID_AD_CONCEPT_SELECTION",
          `index must be from 0 to ${conceptSet.concepts.length - 1}.`,
        );
      }
      if (conceptSet.status === "selected") {
        if (conceptSet.selectedIndex === selection.index) {
          sendJson(response, 200, { ok: true, conceptSet });
          return;
        }
        throw new HttpError(
          409,
          "AD_CONCEPT_ALREADY_SELECTED",
          "This set already has a selected concept. Generate a new set to choose a different one.",
        );
      }
      if (hashAdSnapshot(conceptSet.snapshot) !== conceptSet.snapshotHash) {
        throw new HttpError(
          503,
          "AD_CONCEPT_SNAPSHOT_INVALID",
          "The frozen product snapshot does not match its recorded hash.",
        );
      }
      // Freezing a manifest freezes its media ids too, so every one of them
      // must still be this account's ready image at this moment.
      await assertSnapshotMediaReady(
        user.id,
        snapshotMediaIds(conceptSet.snapshot),
        "An image in this frozen snapshot is no longer ready media owned by this account, so no manifest can be built from it. Upload the image again to generate a new set.",
      );

      const chosen = conceptSet.concepts[selection.index];
      if (!chosen) {
        throw new HttpError(400, "INVALID_AD_CONCEPT_SELECTION", "That concept index is not in this set.");
      }
      const selectedAt = new Date(now()).toISOString();
      const manifest = buildAdManifest(
        conceptSet.snapshot,
        conceptSet.snapshotHash,
        chosen,
        selectedAt,
      );
      const selected = await store.selectAdConcept(
        user.id,
        conceptSet.id,
        selection.index,
        manifest,
        selectedAt,
      );
      if (!selected) {
        const current = await store.getAdConceptSet(user.id, conceptSet.id);
        if (current?.status === "selected" && current.selectedIndex === selection.index) {
          sendJson(response, 200, { ok: true, conceptSet: current });
          return;
        }
        throw new HttpError(
          409,
          "AD_CONCEPT_ALREADY_SELECTED",
          "This set already has a selected concept. Generate a new set to choose a different one.",
        );
      }
      sendJson(response, 200, { ok: true, conceptSet: selected });
      return;
    }

    if (rest.endsWith("/variants")) {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to export the selected concept's variants.");
      }
      const conceptSetId = rest.slice(0, -"variants".length - 1);
      if (!isProductId(conceptSetId)) {
        throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
      }
      await handleAdConceptVariants(request, response, user, conceptSetId);
      return;
    }

    if (rest.endsWith("/project")) {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to apply a manifest to its project.");
      }
      const conceptSetId = rest.slice(0, -"project".length - 1);
      if (!isProductId(conceptSetId)) {
        throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
      }
      await handleAdConceptProject(response, user, conceptSetId);
      return;
    }

    if (method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
    }
    if (!isProductId(rest)) {
      throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
    }
    const conceptSet = await store.getAdConceptSet(user.id, rest);
    if (!conceptSet) {
      throw new HttpError(404, "AD_CONCEPT_NOT_FOUND", AD_CONCEPT_NOT_FOUND_MESSAGE);
    }
    sendJson(response, 200, { ok: true, conceptSet });
  }

  async function resolveProjectAccess(
    store: ProjectStore,
    userId: string,
    projectId: string,
  ): Promise<ProjectAccess> {
    return "accessFor" in store && typeof store.accessFor === "function"
      ? store.accessFor(userId, projectId)
      : { actorId: userId, ownerId: userId, role: "owner" };
  }

  async function resolveProjectAccessContext(
    store: ProjectStore,
    userId: string,
    projectId: string,
  ): Promise<ProjectAccessContext> {
    return projectAccessContext(await resolveProjectAccess(store, userId, projectId));
  }

  /** Routes that can create a provider charge under the project owner's account. */
  function isProjectSpendRoute(segments: string[], method: string): boolean {
    if (method !== "POST") return false;
    const [, resource, action] = segments;
    if (resource === "planning" && segments.length === 2) return true;
    if (resource === "image-generations" && segments.length === 2) return true;
    if (resource === "narration" && (segments.length === 2 || action === "preview")) return true;
    if (resource === "exports" && (action === "video" || action === "lipsync")) return true;
    if (resource === "footage") {
      // Upload reservation, completion, and transcript corrections are content
      // writes. Transcription, proposals, and clip exports call paid providers.
      const footageAction = segments[3];
      return (
        footageAction === "transcribe" ||
        footageAction === "clip-proposals" ||
        footageAction === "clip-exports"
      );
    }
    return false;
  }

  /** POST routes that only read or estimate; they are safe for any member role. */
  function isProjectReadOnlyPost(segments: string[], method: string): boolean {
    if (method !== "POST") return false;
    const [, resource, action] = segments;
    return (
      (resource === "export" && segments.length === 2) ||
      (resource === "image-generations" && action === "estimate")
    );
  }

  async function handleProjects(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    checkOrigin(request);
    const actor = await authenticate(request);
    const store = requireProjects();
    const method = request.method ?? "GET";

    if (path === "/api/projects") {
      if (method === "GET") {
        const projects = await store.list(actor.id, PROJECT_LIST_LIMIT);
        sendJson(response, 200, { ok: true, projects });
        return;
      }
      if (method === "POST") {
        const body = await readJsonBody(request, PROJECT_LIMITS.bodyBytes);
        const write = parseProjectWrite(body);
        // Media is scoped to an existing project, so a new project cannot
        // legitimately list any asset ids yet.
        if (write.document.scenes.some((scene) => scene.assetIds.length > 0)) {
          throw new HttpError(
            422,
            "MEDIA_ASSET_INVALID",
            "A new project cannot list scene asset ids. Create the project, upload the media, then save it.",
          );
        }
        const project = await store.create(actor.id, write);
        sendJson(response, 201, { ok: true, project });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for this endpoint.");
    }

    const segments = path.slice("/api/projects/".length).split("/");
    const projectId = segments[0];
    if (!isProjectId(projectId)) {
      throw new HttpError(404, "PROJECT_NOT_FOUND", PROJECT_NOT_FOUND_MESSAGE);
    }

    // Every project-scoped route runs under the workspace owner's data scope.
    // The session is already authenticated as actor; accessFor either returns
    // actor for their own project or resolves an accepted membership, and
    // throws the same 404 for an unaffiliated account. Passing that owner to
    // every subhandler keeps media, planning, renders, audio, and child rows
    // in the same workspace instead of splitting them across two accounts.
    const access = await resolveProjectAccessContext(store, actor.id, projectId);
    const user: AuthenticatedUser = { id: access.ownerId };

    // Roles are checked before body parsing or any store/provider call. A
    // reviewer can still read (and review through the Studio comment/approval
    // endpoints), an editor can change content, and only the owner can delete
    // the project or spend its provider credits.
    if (method !== "GET" && method !== "HEAD" && !isProjectReadOnlyPost(segments, method)) {
      if (segments.length === 1 && method === "DELETE") {
        access.require("delete");
      } else if (isProjectSpendRoute(segments, method)) {
        access.require("spend");
      } else {
        access.require("edit");
      }
    }

    if (segments.length === 2 && segments[1] === "spend") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      }
      // get() proves ownership before the spend view is queried at all.
      await store.get(user.id, projectId);
      sendJson(response, 200, { ok: true, spend: await requireSpend().get(user.id, projectId) });
      return;
    }

    if (segments.length === 2 && segments[1] === "edit-plans") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to propose an edit plan.");
      }
      const input = parseEditPlanInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
      const current = await store.get(user.id, projectId);
      if (current.version !== input.version) {
        throw new HttpError(
          409,
          "EDIT_PLAN_STALE",
          "The project changed since this edit was prepared. Reload it and propose a new plan.",
        );
      }
      const mediaStore = requireMediaStore();
      const media = await mediaStore.list(user.id, projectId, config.media.listLimit);
      const readyImageIds = new Set(
        media.filter((item) => item.status === "ready" && item.kind === "image").map((item) => item.id),
      );
      for (const command of input.commands) {
        if (command.type !== "replace_scene_image" || readyImageIds.has(command.mediaId)) continue;
        const stored = await mediaStore.get(user.id, projectId, command.mediaId);
        if (stored?.media.status === "ready" && stored.media.kind === "image") readyImageIds.add(command.mediaId);
      }
      const built = buildEditPlan({ projectId, project: current, commands: input.commands, readyImageIds });
      const plan = await requireEditPlans().create(user.id, projectId, built.plan);
      const body: EditPlanResponse = { ok: true, plan };
      sendJson(response, 200, body);
      return;
    }

    if (segments.length >= 3 && segments[1] === "edit-plans") {
      const planId = segments[2];
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(planId)) {
        throw new HttpError(404, "EDIT_PLAN_NOT_FOUND", "No such edit plan exists for this project.");
      }
      const plans = requireEditPlans();

      if (segments.length === 3 && method === "GET") {
        const plan = await plans.get(user.id, projectId, planId);
        sendJson(response, 200, { ok: true, plan });
        return;
      }

      if (segments.length === 3 && method === "DELETE") {
        const discarded = await plans.discard(user.id, planId);
        if (!discarded) {
          throw new HttpError(409, "EDIT_PLAN_ALREADY_USED", "This plan was already applied or discarded.");
        }
        sendJson(response, 200, { ok: true, discarded: planId });
        return;
      }

      if (segments.length === 4 && segments[3] === "apply") {
        if (method !== "POST") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to apply a validated edit plan.");
        }
        const input = parseEditPlanApplyRequest(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
        const plan = await plans.get(user.id, projectId, planId);
        if (plan.status !== "proposed") {
          throw new HttpError(409, "EDIT_PLAN_ALREADY_USED", "This plan was already applied or discarded.");
        }
        if (Date.now() > Date.parse(plan.expiresAt)) {
          throw new HttpError(409, "EDIT_PLAN_EXPIRED", "This edit plan expired. Propose a fresh plan.");
        }
        const current = await store.get(user.id, projectId);
        if (
          current.version !== input.version ||
          current.version !== plan.baseVersion ||
          projectFingerprint(current.document) !== input.fingerprint ||
          projectFingerprint(current.document) !== plan.baseFingerprint
        ) {
          throw new HttpError(
            409,
            "EDIT_PLAN_STALE",
            "The project changed since this plan was proposed. Reload it and generate a fresh plan.",
          );
        }
        const mediaStore = requireMediaStore();
        const media = await mediaStore.list(user.id, projectId, config.media.listLimit);
        const readyImageIds = new Set(
          media.filter((item) => item.status === "ready" && item.kind === "image").map((item) => item.id),
        );
        for (const command of plan.commands) {
          if (command.type !== "replace_scene_image" || readyImageIds.has(command.mediaId)) continue;
          const stored = await mediaStore.get(user.id, projectId, command.mediaId);
          if (stored?.media.status === "ready" && stored.media.kind === "image") readyImageIds.add(command.mediaId);
        }
        const rebuilt = buildEditPlan({ projectId, project: current, commands: plan.commands, readyImageIds });
        if (!rebuilt.plan.canApply) {
          throw new HttpError(409, "EDIT_PLAN_LOCKED", rebuilt.plan.blockedReasons.join(" "), rebuilt.plan);
        }
        // The database function updates the project row directly, bypassing
        // the project store's parser. Apply the same validation here so an
        // edit plan can never persist a sub-floor brief or another document
        // shape the normal write path would reject.
        const document = parseDocument(rebuilt.document);
        // The database function applies the document and marks the plan in one
        // transaction. It also rechecks the plan version, expiry, and base
        // fingerprint, so a concurrent save cannot leave the two out of sync.
        const appliedVersion = await plans.apply(
          user.id,
          projectId,
          planId,
          current.version,
          input.fingerprint,
          document,
        );
        const project = await store.get(user.id, projectId);
        if (project.version !== appliedVersion) {
          throw new HttpError(
            503,
            "EDIT_PLAN_STORE_CORRUPT",
            "The project was applied, but its stored version did not match the edit plan's result.",
          );
        }
        const body: EditPlanApplyResponse = {
          ok: true,
          planId,
          project,
          undoRevision: plan.undoRevision,
        };
        sendJson(response, 200, body);
        return;
      }

      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, DELETE, or POST …/apply for an edit plan.");
    }

    if (segments.length === 2 && segments[1] === "credits") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      }
      await store.get(user.id, projectId);
      const body: ProjectCreditResponse = { ok: true, credits: await requireCredits().get(user.id, projectId) };
      sendJson(response, 200, body);
      return;
    }

    if (segments.length === 2 && segments[1] === "revisions") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint.");
      }
      // get() proves ownership before the revision table is queried at all.
      await store.get(user.id, projectId);
      const revisions = await store.listRevisions(user.id, projectId, PROJECT_REVISIONS_LIMIT);
      sendJson(response, 200, { ok: true, revisions });
      return;
    }

    if (segments.length === 4 && segments[1] === "revisions" && segments[3] === "restore") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to restore a saved revision.");
      }
      const revisionNumber = Number(segments[2]);
      if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
        throw new HttpError(404, "PROJECT_REVISION_NOT_FOUND", "No such saved revision exists for this project.");
      }
      const restore = parseProjectRestore(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
      const current = await store.get(user.id, projectId);
      if (current.version !== restore.version) {
        throw new HttpError(
          409,
          "PROJECT_VERSION_CONFLICT",
          "This project changed since you read it. Reload it before restoring a revision.",
        );
      }
      const revision = await store.getRevision(user.id, projectId, revisionNumber);
      const document = carrySceneLocks(
        current.document,
        migrateDocument(revision.schemaVersion, revision.document, current.projectType),
      );
      // Restoring is a normal write: component locks still win, and an old
      // revision cannot reintroduce an asset that was since deleted.
      assertSceneLocks(current.document, document);
      await assertReadySceneAssets(user.id, projectId, document);
      const project = await store.update(user.id, projectId, {
        title: revision.title,
        document,
        version: current.version,
      });
      sendJson(response, 200, { ok: true, project, restoredFrom: revision.revision });
      return;
    }

    if (segments.length === 2 && segments[1] === "export") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to export the document you are editing.");
      }
      // Ownership first, then the draft the editor holds; attribution comes from
      // the stored media rows, never from the request body.
      await store.get(user.id, projectId);
      const write = parseProjectExportInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
      const media = await requireMediaStore().list(user.id, projectId, config.media.listLimit);
      sendJson(response, 200, {
        ok: true,
        export: buildProjectExport(write.title, write.document, media),
      });
      return;
    }

    if (segments.length === 3 && segments[1] === "planning" && segments[2] === "status") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for the planning attempt status.");
      }
      await handlePlanningStatus(response, user, projectId);
      return;
    }

    if (segments.length === 2 && segments[1] === "planning") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to generate a planning proposal.");
      }
      await handlePlanning(request, response, user, projectId);
      return;
    }

    if (segments.length === 3 && segments[1] === "stock" && segments[2] === "import") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to import a stock asset.");
      }
      await handleStockImport(request, response, user, projectId);
      return;
    }

    if (segments.length === 4 && segments[1] === "proposals" && segments[3] === "accept") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to accept a planning proposal.");
      }
      await handleProposalAccept(response, user, projectId, segments[2]);
      return;
    }

    if (segments.length === 2 && segments[1] === "image-generations") {
      if (method === "GET") {
        await handleImageGenerationList(response, user, projectId);
        return;
      }
      if (method === "POST") {
        await handleImageGenerate(response, user, projectId, request);
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for image generations.");
    }

    if (segments.length === 3 && segments[1] === "image-generations" && segments[2] === "estimate") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to estimate an image generation.");
      }
      await handleImageEstimate(request, response, user, projectId);
      return;
    }

    if (segments.length === 4 && segments[1] === "image-generations" && segments[3] === "refresh") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to refresh a pending generation.");
      }
      await handleImageRefresh(response, user, projectId, segments[2]);
      return;
    }

    if (segments.length === 4 && segments[1] === "image-generations" && segments[3] === "settle") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to settle a pending generation.");
      }
      await handleImageSettle(response, user, projectId, segments[2]);
      return;
    }

    if (segments.length === 3 && segments[1] === "narration" && segments[2] === "preview") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to preview a narration voice.");
      }
      await handleNarrationPreview(request, response, user, projectId);
      return;
    }

    if (segments.length === 3 && (segments[2] === "upload" || segments[2] === "attach")) {
      if (segments[1] !== "narration" && segments[1] !== "music") {
        throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
      }
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to attach an uploaded audio file.");
      }
      await handleAudioAttach(
        request,
        response,
        user,
        projectId,
        segments[1] === "music" ? "music" : "narration",
      );
      return;
    }

    if (segments.length === 2 && segments[1] === "narration") {
      if (method === "GET") {
        await handleNarrationState(response, user, projectId);
        return;
      }
      if (method === "POST") {
        await handleNarrationGenerate(request, response, user, projectId);
        return;
      }
      if (method === "PATCH") {
        await handleAudioSettings(request, response, user, projectId, "narration");
        return;
      }
      if (method === "DELETE") {
        await handleAudioRemove(response, user, projectId, "narration");
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, POST, PATCH, or DELETE for narration.");
    }

    if (segments.length === 2 && segments[1] === "music") {
      if (method === "POST") {
        await handleAudioAttach(request, response, user, projectId, "music");
        return;
      }
      if (method === "PATCH") {
        await handleAudioSettings(request, response, user, projectId, "music");
        return;
      }
      if (method === "DELETE") {
        await handleAudioRemove(response, user, projectId, "music");
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST, PATCH, or DELETE for music.");
    }

    if (segments.length >= 3 && segments[1] === "exports" && segments[2] === "video") {
      await handleVideoExports(request, response, user, projectId, segments.slice(3), method);
      return;
    }

    if (segments.length >= 3 && segments[1] === "exports" && segments[2] === "lipsync") {
      await handleLipsyncExports(request, response, user, projectId, segments.slice(3), method);
      return;
    }

    if (segments.length > 1 && segments[1] === "footage") {
      await handleFootage(request, response, user, projectId, segments.slice(2));
      return;
    }

    if (segments.length > 1 && segments[1] === "media") {
      await handleMedia(request, response, user, projectId, segments.slice(2));
      return;
    }

    if (segments.length > 1) {
      const [, resource, childId, ...rest] = segments;
      if (rest.length > 0 || !CHILD_RESOURCES.has(resource)) {
        throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
      }
      await handleChild(request, response, user, projectId, resource, childId);
      return;
    }

    if (method === "GET") {
      sendJson(response, 200, { ok: true, project: await store.get(user.id, projectId) });
      return;
    }
    if (method === "PUT") {
      const body = await readJsonBody(request, PROJECT_LIMITS.bodyBytes);
      const update = parseProjectUpdate(body);
      // Locked components are compared against the stored document, not the
      // client's version number, so no save path can overwrite them.
      const current = await store.get(user.id, projectId);
      assertSceneLocks(current.document, update.document);
      // The document's scene asset ids are the other half of the media link.
      // Refuse a save that would store an id with no ready media behind it, so
      // an API write cannot create a dangling reference.
      await assertReadySceneAssets(user.id, projectId, update.document);
      const project = await store.update(user.id, projectId, update);
      sendJson(response, 200, { ok: true, project });
      return;
    }
    if (method === "DELETE") {
      // A project delete cascades its media rows and their references, but the
      // catalog product that named those images survives with the ids. Refuse
      // that stranding, just as deleting one referenced image is refused, so a
      // later concept can never be built from a missing product asset.
      const ownerId = user.id;
      if (mediaStore && (await mediaStore.hasProjectTargetReferences(ownerId, projectId))) {
        throw new HttpError(
          409,
          "PROJECT_MEDIA_IN_USE",
          "This project holds images that a catalog product still references. Delete that product to release its images before deleting the project.",
        );
      }
      // The rows cascade with the project, so their object keys are read first.
      // Cleanup is best effort after the delete: the alternative is a project
      // the caller cannot remove because the bucket is briefly unavailable.
      const objectKeys = mediaStore ? await mediaStore.listObjectKeys(ownerId, projectId) : [];
      await store.remove(user.id, projectId);
      // The database trigger covers hosted Postgres atomically. This keeps the
      // fake/in-memory store and a partially migrated deployment from leaving an
      // unreachable owner-scoped plan behind; cleanup is best effort after the
      // project delete the caller requested.
      if (studioStore) {
        try {
          const plan = await studioStore.findByKey(ownerId, "long_form", `project-${projectId}`);
          if (plan) await studioStore.remove(ownerId, "long_form", plan.id);
        } catch {
          log.error("[studio] LONG_FORM_PROJECT_CLEANUP_FAILED");
        }
        try {
          // Exports used to write a full copy of the bundle here. Remove any
          // legacy rows so a deleted project's media does not stay in Studio.
          const backups = await studioStore.list(ownerId, "backup");
          for (const backup of backups) {
            if (backup.recordKey.startsWith(`${projectId}-`) || backup.data.projectId === projectId) {
              await studioStore.remove(ownerId, "backup", backup.id);
            }
          }
        } catch {
          log.error("[studio] LEGACY_BACKUP_PROJECT_CLEANUP_FAILED");
        }
      }
      if (objectKeys.length > 0 && !mediaObjects) {
        log.error("[media] PROJECT_MEDIA_OBJECTS_SKIPPED");
      }
      if (mediaObjects) {
        for (const objectKey of objectKeys) {
          try {
            await mediaObjects.delete(objectKey);
          } catch {
            log.error("[media] R2_DELETE_FAILED");
          }
        }
      }
      sendJson(response, 200, { ok: true, deletedId: projectId });
      return;
    }
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET, PUT, or DELETE for this endpoint.");
  }

  function sendAudio(response: ServerResponse, bytes: Buffer, contentType: string): void {
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(bytes);
  }

  /** Generated audio goes through the same private-media path as an upload. */
  async function persistGeneratedAudio(
    ownerId: string,
    projectId: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<MediaRecord> {
    const store = requireMediaStore();
    const objects = requireMediaObjects();
    if (bytes.length > config.media.audioBytes) {
      throw new HttpError(413, "MEDIA_TOO_LARGE", "The narration audio exceeds the audio size limit.");
    }
    const mediaId = newMediaId();
    const objectKey = mediaObjectKey(ownerId, mediaId);
    const upload = objects.presignPut(objectKey, config.media.uploadUrlSeconds);
    const uploadExpiresAt = new Date(
      now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
    ).toISOString();
    await store.createPending(ownerId, projectId, {
      id: mediaId,
      kind: "audio",
      contentType,
      byteSize: bytes.length,
      sceneKey: null,
      objectKey,
      uploadExpiresAt,
      provenance: null,
    });
    try {
      const put = await (fetchImpl ?? fetch)(upload.url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(config.narration.timeoutMs),
      });
      if (!put.ok) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "Private storage rejected the narration audio.");
      }
      const head = await requireMediaBucket(() => objects.head(objectKey));
      if (head === null) {
        throw new HttpError(502, "MEDIA_STORAGE_UNAVAILABLE", "The narration audio was not stored.");
      }
      const media = await store.markReady(ownerId, projectId, mediaId, { contentType, byteSize: head.byteSize });
      if (!media) {
        throw new HttpError(409, "MEDIA_STATE_CHANGED", "The narration asset changed while it was stored.");
      }
      return media;
    } catch (error) {
      await discardMedia(store, objects, ownerId, projectId, mediaId, objectKey);
      throw error;
    }
  }

  async function protectAudio(ownerId: string, projectId: string, mediaId: string, trackId: string): Promise<void> {
    await requireMediaStore().addReference(ownerId, projectId, mediaId, {
      refKind: "document",
      refId: trackId,
    });
  }

  /** Replaced/removed audio stops protecting its file from retention. */
  async function releaseAudioReference(
    ownerId: string,
    projectId: string,
    track: NarrationTrack,
  ): Promise<void> {
    if (!track.mediaId) return;
    try {
      const references = await requireMediaStore().listReferences(ownerId, projectId, track.mediaId);
      const reference = references.find((item) => item.refKind === "document" && item.refId === track.id);
      if (reference) {
        await requireMediaStore().removeReference(ownerId, projectId, track.mediaId, reference.id);
      }
    } catch {
      log.error("[narration] AUDIO_REFERENCE_RELEASE_FAILED");
    }
  }

  function narrationTiming(track: NarrationTrack | null, targetSeconds: number): NarrationTiming | null {
    if (!track || track.durationSeconds === null || targetSeconds <= 0) return null;
    const differenceSeconds = Number((track.durationSeconds - targetSeconds).toFixed(3));
    return {
      narrationSeconds: track.durationSeconds,
      targetSeconds,
      differenceSeconds,
      mismatch: Math.abs(differenceSeconds) > Math.max(1.5, targetSeconds * 0.1),
    };
  }

  function narrationCost(characters: number): number {
    return Number(((characters / 1000) * DEEPGRAM_AURA2_USD_PER_1K_CHARS).toFixed(6));
  }

  function narrationUsageView(totals: NarrationUsageTotals): NarrationUsageSummary {
    const oldest = totals.oldestAt === null ? null : Date.parse(totals.oldestAt);
    return {
      windowHours: config.narration.usageWindowMs / (60 * 60 * 1000),
      previews: totals.previews,
      generations: totals.generations,
      characters: totals.characters,
      spentUsd: totals.spentUsd,
      limits: {
        characters: config.narration.dailyCharLimit > 0 ? config.narration.dailyCharLimit : null,
        usd: config.narration.dailyUsdLimit > 0 ? config.narration.dailyUsdLimit : null,
      },
      resetAt:
        oldest !== null && Number.isFinite(oldest)
          ? new Date(oldest + config.narration.usageWindowMs).toISOString()
          : null,
    };
  }

  function acquireNarrationSlot(ownerId: string): () => void {
    if (narrationInFlight.has(ownerId)) {
      throw new HttpError(
        429,
        "NARRATION_IN_FLIGHT",
        "A narration request is already running for this account. Wait for it to finish.",
      );
    }
    narrationInFlight.add(ownerId);
    return () => {
      narrationInFlight.delete(ownerId);
    };
  }

  /** Refuses before the provider call, then records the attempt before spending. */
  async function beginNarrationUsage(
    ownerId: string,
    projectId: string,
    kind: "preview" | "generation",
    characters: number,
  ): Promise<string> {
    if (!narrationSettings.apiKey) {
      throw new HttpError(
        503,
        "NARRATION_PROVIDER_DISABLED",
        "Deepgram narration is disabled because DEEPGRAM_API_KEY is not configured.",
      );
    }
    const store = requireNarrationUsageStore();
    const charactersLimit = config.narration.dailyCharLimit;
    const cost = narrationCost(characters);
    const usdLimit = config.narration.dailyUsdLimit;
    const reservation = await store.reserve(
      ownerId,
      projectId,
      {
        kind,
        characters,
        costUsd: cost,
        rateVersion: DEEPGRAM_RATE_VERSION,
      },
      {
        characters: charactersLimit,
        usd: usdLimit,
        windowSeconds: Math.floor(config.narration.usageWindowMs / 1000),
      },
    );
    if (!reservation.allowed) {
      const characterBlocked =
        charactersLimit > 0 && reservation.charactersUsed + characters > charactersLimit;
      throw new HttpError(
        429,
        "NARRATION_SPEND_LIMIT",
        characterBlocked
          ? `This account has ${reservation.charactersUsed} narration characters in the last 24 hours of ${charactersLimit}; this request needs ${characters} more.`
          : `Narration spend for the last 24 hours is $${reservation.spentUsd.toFixed(4)} of $${usdLimit.toFixed(2)}; this request would exceed the limit.`,
      );
    }
    if (!reservation.usageId) {
      throw new HttpError(
        503,
        "NARRATION_USAGE_UNAVAILABLE",
        "The narration usage ledger did not return the reserved row.",
      );
    }
    return reservation.usageId;
  }

  async function settleNarrationUsage(
    ownerId: string,
    usageId: string,
    status: "succeeded" | "failed",
  ): Promise<void> {
    // A ledger write must not throw away audio the provider already produced.
    await requireNarrationUsageStore()
      .settle(ownerId, usageId, status)
      .catch(() => log.error("[narration] NARRATION_USAGE_SETTLE_FAILED"));
  }

  async function handleNarrationVoices(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    await authenticate(request);
    sendJson(response, 200, {
      ok: true,
      configured: narrationSettings.apiKey !== null,
      provider: "deepgram",
      modelFamily: "aura-2",
      maxChars: NARRATION_MAX_CHARS,
      usdPer1kChars: DEEPGRAM_AURA2_USD_PER_1K_CHARS,
      rateVersion: DEEPGRAM_RATE_VERSION,
      wordTimestamps: false,
      voices: NARRATION_VOICES,
    });
  }

  async function handleNarrationState(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    const project = await requireProjects().get(user.id, projectId);
    const active = await requireNarrationStore().active(user.id, projectId);
    const totals = await requireNarrationUsageStore().totalsSince(
      user.id,
      new Date(now() - config.narration.usageWindowMs).toISOString(),
    );
    const { script, blocked } = readNarrationScript(project.document);
    const stale =
      active.narration !== null &&
      script !== null &&
      active.narration.scriptFingerprint !== null &&
      active.narration.scriptFingerprint !== script.fingerprint;
    const body: NarrationStateResponse = {
      ok: true,
      narration: active.narration,
      music: active.music,
      script,
      scriptBlocked: blocked,
      stale,
      timing: script ? narrationTiming(active.narration, script.targetSeconds) : null,
      limits: {
        maxChars: NARRATION_MAX_CHARS,
        usdPer1kChars: DEEPGRAM_AURA2_USD_PER_1K_CHARS,
        rateVersion: DEEPGRAM_RATE_VERSION,
      },
      usage: narrationUsageView(totals),
    };
    sendJson(response, 200, body);
  }

  async function handleNarrationPreview(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    const input = parseNarrationGenerateInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const characters = Array.from(DEEPGRAM_PREVIEW_TEXT).length;
    const release = acquireNarrationSlot(user.id);
    let usageId: string | null = null;
    let providerSucceeded = false;
    try {
      usageId = await beginNarrationUsage(user.id, projectId, "preview", characters);
      const speech = await synthesizeSpeech({
        settings: narrationSettings,
        voiceModel: input.voiceModel,
        text: DEEPGRAM_PREVIEW_TEXT,
        fetchImpl,
        timeoutMs: config.narration.timeoutMs,
        maxBytes: Math.min(config.narration.maxAudioBytes, config.media.audioBytes),
      });
      providerSucceeded = true;
      await settleNarrationUsage(user.id, usageId, "succeeded");
      sendAudio(response, speech.bytes, speech.contentType);
    } catch (error) {
      if (usageId && !providerSucceeded) await settleNarrationUsage(user.id, usageId, "failed");
      throw error;
    } finally {
      release();
    }
  }

  async function handleNarrationGenerate(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    const input = parseNarrationGenerateInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const project = await requireProjects().get(user.id, projectId);
    const script = buildNarrationScript(project.document);
    const voice = findNarrationVoice(input.voiceModel);
    if (!voice) throw new HttpError(400, "INVALID_VOICE", "Choose one of the listed Deepgram Aura-2 voices.");
    const release = acquireNarrationSlot(user.id);
    let usageId: string | null = null;
    let providerSucceeded = false;
    try {
      usageId = await beginNarrationUsage(user.id, projectId, "generation", script.characters);
      const speech = await synthesizeSpeech({
        settings: narrationSettings,
        voiceModel: voice.model,
        text: script.text,
        fetchImpl,
        timeoutMs: config.narration.timeoutMs,
        maxBytes: Math.min(config.narration.maxAudioBytes, config.media.audioBytes),
      });
      providerSucceeded = true;
      await settleNarrationUsage(user.id, usageId, "succeeded");
      const durationSeconds = await measureAudioDuration(speech.bytes, speech.contentType);
      if (durationSeconds === null) {
        throw new HttpError(
          422,
          "NARRATION_AUDIO_UNMEASURABLE",
          "The provider audio duration could not be measured, so this narration was not saved.",
        );
      }
      const media = await persistGeneratedAudio(user.id, projectId, speech.bytes, speech.contentType);
      const trackId = randomUUID();
      try {
        await protectAudio(user.id, projectId, media.id, trackId);
        const created = await requireNarrationStore().create(user.id, projectId, {
          id: trackId,
          kind: "narration",
          source: "deepgram",
          mediaId: media.id,
          voiceModel: voice.model,
          voiceName: voice.name,
          scriptFingerprint: script.fingerprint,
          scriptCharacters: script.characters,
          durationSeconds,
          costUsd: speech.costUsd,
          costRateVersion: speech.rateVersion,
        });
        for (const replaced of created.replaced) {
          await releaseAudioReference(user.id, projectId, replaced);
        }
        sendJson(response, 201, { ok: true, track: created.track, media });
        return;
      } catch (error) {
        await releaseAudioReference(user.id, projectId, {
          id: trackId,
          mediaId: media.id,
        } as NarrationTrack);
        await discardMedia(
          requireMediaStore(),
          requireMediaObjects(),
          user.id,
          projectId,
          media.id,
          mediaObjectKey(user.id, media.id),
        );
        throw error;
      }
    } catch (error) {
      if (usageId && !providerSucceeded) await settleNarrationUsage(user.id, usageId, "failed");
      throw error;
    } finally {
      release();
    }
  }

  async function handleAudioAttach(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    kind: NarrationKind,
  ): Promise<void> {
    const input = parseAudioAttachInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const project = await requireProjects().get(user.id, projectId);
    const script = kind === "narration" ? buildNarrationScript(project.document) : null;
    const store = requireMediaStore();
    const stored = await store.get(user.id, projectId, input.mediaId);
    if (!stored || stored.media.status !== "ready" || stored.media.kind !== "audio") {
      throw new HttpError(
        422,
        "AUDIO_ASSET_INVALID",
        "Choose a ready audio file from this project for narration or music.",
      );
    }
    if (stored.media.byteSize > config.media.audioBytes) {
      throw new HttpError(413, "MEDIA_TOO_LARGE", "The selected audio exceeds the audio size limit.");
    }
    const bytes = await requireMediaBucket(() => requireMediaObjects().get(stored.objectKey));
    if (!bytes) throw new HttpError(503, "MEDIA_STORAGE_UNAVAILABLE", "The selected audio could not be read.");
    const durationSeconds = await measureAudioDuration(bytes, stored.media.contentType);
    if (durationSeconds === null) {
      throw new HttpError(422, "NARRATION_AUDIO_UNMEASURABLE", "The selected audio duration could not be measured.");
    }

    const trackId = randomUUID();
    try {
      await protectAudio(user.id, projectId, input.mediaId, trackId);
      const created = await requireNarrationStore().create(user.id, projectId, {
        id: trackId,
        kind,
        source: "upload",
        mediaId: input.mediaId,
        voiceModel: null,
        voiceName: null,
        scriptFingerprint: script?.fingerprint ?? null,
        scriptCharacters: script?.characters ?? null,
        durationSeconds,
        costUsd: null,
        costRateVersion: null,
      });
      for (const replaced of created.replaced) {
        await releaseAudioReference(user.id, projectId, replaced);
      }
      sendJson(response, 201, { ok: true, track: created.track, media: stored.media });
    } catch (error) {
      await releaseAudioReference(user.id, projectId, { id: trackId, mediaId: input.mediaId } as NarrationTrack);
      throw error;
    }
  }

  async function handleAudioSettings(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    kind: NarrationKind,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    const patch = parseAudioSettings(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
    const track = await requireNarrationStore().updateActive(user.id, projectId, kind, patch);
    if (!track) throw new HttpError(404, "AUDIO_TRACK_NOT_FOUND", `This project has no active ${kind} track.`);
    sendJson(response, 200, { ok: true, track });
  }

  async function handleAudioRemove(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    kind: NarrationKind,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    const track = await requireNarrationStore().removeActive(user.id, projectId, kind);
    if (!track) throw new HttpError(404, "AUDIO_TRACK_NOT_FOUND", `This project has no active ${kind} track.`);
    await releaseAudioReference(user.id, projectId, track);
    sendJson(response, 200, { ok: true, track });
  }

  /**
   * Phase 9 export routes. They are registered before the generic child-table
   * handlers and use their own `exportId` segment, so a malformed id can never
   * fall through to `/renders` or `/jobs`.
   */
  async function handleVideoExports(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    rest: string[],
    method: string,
  ): Promise<void> {
    const service = requireVideoExports();
    // Ownership is proven before any export or spend row is read.
    const project = await requireProjects().get(user.id, projectId);

    if (rest.length === 0) {
      if (method === "GET") {
        const listed = await service.list(user.id, projectId);
        sendJson(response, 200, { ok: true, exports: listed.exports, usage: listed.usage });
        return;
      }
      if (method === "POST") {
        // A replay returns the same export and never submits (or bills) twice.
        const idempotencyKey = readIdempotencyKey(request);
        const input = parseVideoExportInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
        const estimatedCredits = Math.ceil(
          project.document.scenes.reduce((sum, scene) => sum + Math.max(0, scene.durationSeconds), 0) *
            VIDEO_CREDITS_PER_SECOND,
        );
        await billing?.assertRenderAllowance(user.id, estimatedCredits);
        const result = await service.submit(user.id, projectId, input, idempotencyKey);
        sendJson(response, result.replayed ? 200 : 202, {
          ok: true,
          export: result.record,
          media: null,
          usage: result.usage,
        });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for video exports.");
    }

    const [exportId, action, ...extra] = rest;
    if (!isChildId(exportId) || extra.length > 0) {
      throw new HttpError(404, "VIDEO_EXPORT_NOT_FOUND", "No video export with that id belongs to this project.");
    }

    if (action === undefined) {
      if (method === "GET") {
        const detail = await service.get(user.id, projectId, exportId);
        sendJson(response, 200, {
          ok: true,
          export: detail.record,
          media: detail.media,
          usage: detail.usage,
        });
        return;
      }
      if (method === "DELETE") {
        await service.remove(user.id, projectId, exportId);
        sendJson(response, 200, { ok: true, deletedId: exportId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or DELETE for one video export.");
    }

    if (action === "url") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for a playback URL.");
      const playback = await service.playback(user.id, projectId, exportId);
      sendJson(response, 200, { ok: true, ...playback });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
  }

  /** Lip sync exports: seconds-guarded submission, one live task per project. */
  async function handleLipsyncExports(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    rest: string[],
    method: string,
  ): Promise<void> {
    const service = requireLipsync();
    await requireProjects().get(user.id, projectId);

    if (rest.length === 0) {
      if (method === "GET") {
        const listed = await service.list(user.id, projectId);
        sendJson(response, 200, { ok: true, exports: listed.exports, usage: listed.usage });
        return;
      }
      if (method === "POST") {
        let input;
        try {
          input = parseLipsyncExportInput(await readJsonBody(request, PROJECT_LIMITS.bodyBytes));
        } catch (error) {
          throw new HttpError(422, "LIPSYNC_INPUT_INVALID", error instanceof Error ? error.message : "Invalid lip sync input.");
        }
        const idempotencyKey = readIdempotencyKey(request);
        const detail = await service.submit(user.id, projectId, input, idempotencyKey);
        sendJson(response, 202, {
          ok: true,
          export: detail.record,
          media: detail.media,
          usage: detail.usage,
        });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for lip sync exports.");
    }

    const [exportId, action, ...extra] = rest;
    if (!isChildId(exportId) || extra.length > 0) {
      throw new HttpError(404, "LIPSYNC_NOT_FOUND", "No lip sync export with that id belongs to this project.");
    }

    if (action === undefined) {
      if (method === "GET") {
        const detail = await service.get(user.id, projectId, exportId);
        sendJson(response, 200, {
          ok: true,
          export: detail.record,
          media: detail.media,
          usage: detail.usage,
        });
        return;
      }
      if (method === "DELETE") {
        await service.remove(user.id, projectId, exportId);
        sendJson(response, 200, { ok: true, deletedId: exportId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or DELETE for one lip sync export.");
    }

    if (action === "url") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for a playback URL.");
      const playback = await service.playback(user.id, projectId, exportId);
      sendJson(response, 200, { ok: true, ...playback });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
  }

  /** Phase 12B: transcript reads, one paid transcription, and append-only corrections. */
  function parseTranscriptCorrection(input: unknown): TranscriptCorrectionInput {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new HttpError(400, "TRANSCRIPT_INVALID", "Request body must be a JSON object.");
    }
    const record = input as Record<string, unknown>;
    if (
      typeof record.baseRevision !== "number" ||
      !Number.isInteger(record.baseRevision) ||
      record.baseRevision < 1
    ) {
      throw new HttpError(400, "TRANSCRIPT_INVALID", "baseRevision must be a positive integer.");
    }
    if (!Array.isArray(record.cues)) {
      throw new HttpError(400, "TRANSCRIPT_INVALID", "cues must be an array.");
    }
    const cues = record.cues.map((candidate) => {
      if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
        throw new HttpError(400, "TRANSCRIPT_INVALID", "Every cue must be an object.");
      }
      const cue = candidate as Record<string, unknown>;
      if (typeof cue.id !== "string" || typeof cue.text !== "string") {
        throw new HttpError(400, "TRANSCRIPT_INVALID", "Every cue needs an id and text.");
      }
      const speaker = cue.speaker;
      if (speaker !== null && speaker !== undefined && typeof speaker !== "string") {
        throw new HttpError(400, "TRANSCRIPT_INVALID", "A speaker label must be a string or null.");
      }
      return { id: cue.id, text: cue.text, speaker: typeof speaker === "string" ? speaker : null };
    });
    return { baseRevision: record.baseRevision, cues };
  }

  async function handleFootageTranscript(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    footageId: string,
    action: "transcript" | "transcribe" | "corrections",
    extra: string[],
  ): Promise<void> {
    if (extra.length > 0) {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No transcript endpoint with that path belongs to this project.");
    }
    const transcripts = requireFootageTranscripts();
    const footage = requireFootage();
    const mediaStore = requireMediaStore();
    const objects = requireMediaObjects();
    const method = request.method ?? "GET";

    if (action === "transcript") {
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET to read a footage transcript.");
      }
      const transcript = await transcripts.get(user.id, projectId, footageId);
      if (transcript === null) {
        throw new HttpError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this footage source.");
      }
      sendJson(response, 200, { ok: true, transcript });
      return;
    }

    if (action === "corrections") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to save a transcript correction.");
      }
      const idempotencyKey = readIdempotencyKey(request);
      const input = parseTranscriptCorrection(
        await readJsonBody(request, Math.max(config.media.bodyBytes, 4 * 1024 * 1024)),
      );
      const current = await transcripts.get(user.id, projectId, footageId);
      if (current === null) {
        throw new HttpError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this footage source.");
      }
      // A retry can arrive after another correction advanced the head. Build
      // against the requested base, and let the append RPC recognize the same
      // idempotency key before it applies its compare-and-swap.
      const base =
        input.baseRevision === current.currentRevision
          ? current.current
          : await transcripts.getRevision(user.id, current.id, input.baseRevision);
      if (base === null) {
        throw new HttpError(
          409,
          "TRANSCRIPT_REVISION_CONFLICT",
          "This transcript changed since it was loaded. Reload it and try the correction again.",
          { currentRevision: current.currentRevision },
        );
      }
      const body = applyTranscriptCorrection(base.body, input);
      const updated = await transcripts.appendCorrection({
        transcriptId: current.id,
        revisionId: randomUUID(),
        ownerId: user.id,
        baseRevision: input.baseRevision,
        body,
        contentSha256: transcriptContentSha256(body),
        requestSha256: correctionRequestSha256(input),
        idempotencyKey,
      });
      sendJson(response, 200, { ok: true, transcript: updated });
      return;
    }

    if (method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to transcribe a footage source.");
    }
    const idempotencyKey = readIdempotencyKey(request);
    // Consume the JSON body so a client cannot leave a half-read request behind.
    await readJsonBody(request, config.media.bodyBytes);

    const existing = await transcripts.get(user.id, projectId, footageId);
    if (existing !== null) {
      // A previous provider call may have succeeded while its ledger settlement
      // failed. Repair that pending row from the stored transcript before
      // returning, without calling Deepgram again.
      const priorUsage = await transcripts.getUsage(user.id, idempotencyKey);
      if (priorUsage !== null && priorUsage.footageId !== footageId) {
        throw new HttpError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was used for a different footage source.");
      }
      if (priorUsage?.status === "pending") {
        let settled = true;
        try {
          await transcripts.settle(user.id, priorUsage.id, {
            status: "succeeded",
            actualSeconds: existing.current.body.durationSeconds,
            actualChannels: existing.current.body.channels,
            actualCostUsd: transcriptCostUsd(
              existing.current.body.durationSeconds,
              existing.current.body.channels,
            ),
          });
        } catch {
          settled = false;
          log.error("[transcript] USAGE_RECONCILE_FAILED");
        }
        sendJson(response, 200, { ok: true, transcript: existing, reused: true, billingSettled: settled });
        return;
      }
      sendJson(response, 200, {
        ok: true,
        transcript: existing,
        reused: true,
        billingSettled: priorUsage === null || priorUsage.status === "succeeded",
      });
      return;
    }

    const source = await footage.get(user.id, projectId, footageId);
    if (source === null) {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No footage source with that id belongs to this project.");
    }
    if (!Number.isInteger(source.audioChannels) || source.audioChannels < 1) {
      throw new HttpError(422, "FOOTAGE_CHANNELS_UNMEASURED", "This source has no measured audio channel count; re-ingest it before transcribing.");
    }
    if (!narrationSettings.apiKey) {
      throw new HttpError(
        503,
        "TRANSCRIPTION_DISABLED",
        "Footage transcription is disabled because DEEPGRAM_API_KEY is not configured.",
      );
    }

    const stored = await mediaStore.get(user.id, projectId, footageId);
    if (stored === null || stored.media.status !== "ready") {
      throw new HttpError(409, "FOOTAGE_NOT_READY", "This footage source is not ready for transcription.");
    }
    const head = await requireMediaBucket(() => objects.head(stored.objectKey));
    if (head === null || head.byteSize !== source.byteSize) {
      throw new HttpError(409, "FOOTAGE_SOURCE_CHANGED", "The stored source no longer matches its immutable measurement.");
    }

    // The option fingerprint includes mip_opt_out=true. A reservation made
    // before this privacy option therefore has a different hash and cannot be
    // replayed as an opted-out request without a fresh reservation.
    const requestHash = transcriptionRequestSha256([
      footageId,
      DEEPGRAM_STT_RATE_VERSION,
      source.sha256,
      String(source.durationSeconds),
      String(source.audioChannels),
      DEEPGRAM_STT_OPTION_FINGERPRINT,
    ]);
    const reservation = await transcripts.reserve({
      ownerId: user.id,
      projectId,
      footageId,
      idempotencyKey,
      requestSha256: requestHash,
      estimatedSeconds: source.durationSeconds,
      channels: source.audioChannels,
      estimatedCostUsd: transcriptCostUsd(source.durationSeconds, source.audioChannels),
      dailyMinutes: config.footageTranscription.dailyMinutes,
      dailyUsd: config.footageTranscription.dailyUsd,
      windowSeconds: Math.max(1, Math.round(config.footageTranscription.usageWindowMs / 1000)),
    });

    if (reservation.existing) {
      if (reservation.status === "pending") {
        throw new HttpError(
          409,
          "TRANSCRIPTION_ATTEMPT_EXISTS",
          "This footage source already has a transcription attempt in progress; wait for it to finish.",
        );
      }
      if (reservation.requestSha256 !== requestHash) {
        throw new HttpError(
          409,
          "IDEMPOTENCY_KEY_REUSED",
          "This Idempotency-Key was used for a different transcription request.",
        );
      }
      if (reservation.status === "succeeded") {
        const completed = await transcripts.get(user.id, projectId, footageId);
        if (completed !== null) {
          sendJson(response, 200, { ok: true, transcript: completed, reused: true });
          return;
        }
      }
      throw new HttpError(
        409,
        "TRANSCRIPTION_ATTEMPT_EXISTS",
        "This transcription attempt already ended without a stored transcript. Use a new Idempotency-Key only if you accept a possible duplicate charge.",
      );
    }
    if (!reservation.allowed || reservation.usageId === null) {
      throw new HttpError(
        429,
        "TRANSCRIPTION_LIMIT",
        `This account has reached its rolling transcription limit (${config.footageTranscription.dailyMinutes} minutes / $${config.footageTranscription.dailyUsd.toFixed(2)}).`,
        { minutesUsed: reservation.minutesUsed, spentUsd: reservation.spentUsd },
      );
    }

    const usageId = reservation.usageId;
    let playback: { url: string; expiresAt: string };
    try {
      playback = objects.presignGet(stored.objectKey, config.footageTranscription.sourceUrlSeconds);
    } catch {
      await transcripts
        .settle(user.id, usageId, { status: "failed" })
        .catch(() => log.error("[transcript] USAGE_SETTLE_FAILED"));
      throw new HttpError(503, "MEDIA_STORAGE_UNAVAILABLE", "A private source URL could not be issued for transcription.");
    }
    let provider;
    try {
      provider = await transcribeDeepgram({
        apiKey: narrationSettings.apiKey,
        audioUrl: playback.url,
        expectedChannels: source.audioChannels,
        timeoutMs: config.footageTranscription.timeoutMs,
        fetchImpl: sttFetchImpl,
      });
    } catch (error) {
      await transcripts
        .settle(user.id, usageId, { status: "failed" })
        .catch(() => log.error("[transcript] USAGE_SETTLE_FAILED"));
      throw error;
    }

    let transcript;
    try {
      transcript = await transcripts.createOriginal({
        transcriptId: randomUUID(),
        revisionId: randomUUID(),
        ownerId: user.id,
        projectId,
        footageId,
        sourceSha256: source.sha256,
        body: provider.body,
        contentSha256: transcriptContentSha256(provider.body),
      });
    } catch (error) {
      const winner = await transcripts.get(user.id, projectId, footageId).catch(() => null);
      if (winner !== null) {
        transcript = winner;
      } else {
        await transcripts
          .settle(user.id, usageId, { status: "unknown" })
          .catch(() => log.error("[transcript] USAGE_SETTLE_FAILED"));
        throw error;
      }
    }

    let billingSettled = true;
    try {
      await transcripts.settle(user.id, usageId, {
        status: "succeeded",
        actualSeconds: provider.durationSeconds,
        actualChannels: provider.channels,
        actualCostUsd: provider.costUsd,
        providerRequestId: provider.requestId,
      });
    } catch {
      billingSettled = false;
      log.error("[transcript] USAGE_SETTLE_FAILED");
    }

    sendJson(response, 201, { ok: true, transcript, reused: false, billingSettled });
  }

  /**
   * Phase 12C: propose reviewable clips from the current stored transcript
   * revision. The model sees cue ids and text only; the server derives exact
   * source times and copies the quote after validation.
   */
  async function handleClipProposals(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    footageId: string,
    extra: string[],
  ): Promise<void> {
    if (extra.length > 0) {
      throw new HttpError(404, "CLIP_PROPOSAL_NOT_FOUND", "No clip-proposal endpoint with that path belongs to this project.");
    }
    const transcripts = requireFootageTranscripts();
    const proposals = requireClipProposals();
    const current = await transcripts.get(user.id, projectId, footageId);
    if (current === null) {
      throw new HttpError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this footage source.");
    }
    const method = request.method ?? "GET";

    if (method === "GET") {
      const stored = await proposals.list(user.id, projectId, footageId);
      const stale = stored.some((proposal) => proposal.transcriptRevision !== current.currentRevision);
      const body: ClipProposalListResponse = {
        ok: true,
        transcriptId: current.id,
        transcriptRevision: current.currentRevision,
        transcriptSha256: current.currentSha256,
        stale,
        proposals: stored.map((proposal) => ({
          ...proposal,
          warnings: withRevisionWarning(
            proposal.warnings,
            proposal.transcriptRevision !== current.currentRevision,
          ),
        })),
      };
      sendJson(response, 200, body);
      return;
    }

    if (method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for footage clip proposals.");
    }

    const idempotencyKey = readIdempotencyKey(request);
    const input = parseClipProposalStart(await readJsonBody(request, PLANNING_BODY_BYTES));
    if (input.baseRevision !== current.currentRevision) {
      throw new HttpError(
        409,
        "TRANSCRIPT_REVISION_CONFLICT",
        "The transcript changed since it was loaded. Reload it and try the clip proposal again.",
        { currentRevision: current.currentRevision },
      );
    }

    const route = findPlanningRoute(config.planning.routes, "transcript-analysis");
    if (!route || !route.available || !route.requestId) {
      throw new HttpError(
        503,
        "CLIP_PROPOSAL_ROUTE_UNAVAILABLE",
        route?.reason ?? "No model is configured for the transcript-analysis route.",
      );
    }
    if (!config.apiKey) {
      throw new HttpError(
        503,
        "PROVIDER_NOT_CONFIGURED",
        "OLLAMA_API_KEY is not configured on the server. Add it to the server environment and restart.",
      );
    }

    const prompt = buildClipProposalPrompt({
      transcript: current.current.body,
      revision: current.current.revision,
      transcriptSha256: current.current.contentSha256,
      instruction: input.instruction ?? "",
      inputLimitChars: route.inputLimitChars,
    });
    const requestHash = hashRequest(
      `${route.requestId}:clip-proposals:${current.id}:${current.currentRevision}`,
      prompt,
    );
    const usageLedger = requireLedger();
    await assertNoOtherProjectAttempt(usageLedger, user.id, projectId, idempotencyKey);

    beginProviderRequest(user.id);
    try {
      let reservation: ReservationResult;
      try {
        reservation = await usageLedger.reserve({
          userId: user.id,
          idempotencyKey,
          requestHash,
          modelId: route.modelId ?? "unknown",
          configuredModel: route.requestId,
          projectId,
        });
      } catch (error) {
        if (error instanceof UsageLedgerError) {
          throw new HttpError(
            503,
            "LEDGER_UNAVAILABLE",
            "The usage ledger is not ready. Apply the ai_usage migrations and check SUPABASE_SERVICE_ROLE_KEY.",
          );
        }
        throw error;
      }

      if (reservation.state === "existing") {
        try {
          await replayReservation(usageLedger, user, idempotencyKey, requestHash, response, reservation.usage);
        } catch (error) {
          if (error instanceof UsageLedgerError) {
            throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
          }
          throw error;
        }
        return;
      }
      if (reservation.state === "project_busy") {
        throw new HttpError(
          409,
          "CLIP_PROPOSAL_ATTEMPT_IN_FLIGHT",
          "Another AI attempt for this project is already in progress. Wait for it to finish or for its lease to expire.",
        );
      }

      const startedAt = now();
      let generation;
      try {
        generation = await generateClipProposals({
          requestId: route.requestId,
          apiKey: config.apiKey,
          prompt,
          timeoutMs: config.providerTimeoutMs,
          maxOutputTokens: Math.max(1000, route.outputTokenLimit),
          fetchImpl,
          transcript: current.current.body,
        });
        await recordModelOutcome(route.modelId ?? "unknown", "success");
      } catch (error) {
        const providerError = error instanceof ProviderError ? error : null;
        const invalid = error instanceof ClipProposalInvalidError ? error : null;
        const code = providerError?.code ?? (error instanceof ApiError ? error.code : "INTERNAL_ERROR");
        const message = error instanceof Error ? error.message : "Unexpected server error.";
        const status = providerError?.status ?? (error instanceof ApiError ? error.status : 500);
        await recordModelOutcome(route.modelId ?? "unknown", "failure", code);
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: invalid?.returnedModel ?? null,
          promptEvalCount: invalid?.usage.promptEvalCount ?? null,
          evalCount: invalid?.usage.evalCount ?? null,
          latencyMs: invalid?.latencyMs ?? Math.max(0, now() - startedAt),
          errorCode: code,
          upstreamStatus: providerError?.upstreamStatus ?? null,
          responseStatus: status,
          responseBody: failure(code, message, providerError?.upstreamStatus),
        });
        throw error;
      }

      // A correction may have landed while the model was running. The
      // proposal remains valid against the revision it cites; tell the
      // reviewer that the head has moved rather than silently mixing versions.
      let headRevision = current.currentRevision;
      try {
        const after = await transcripts.get(user.id, projectId, footageId);
        if (after !== null) headRevision = after.currentRevision;
      } catch {
        // A failed freshness read must not discard a reply the provider charged for.
      }
      const stale = headRevision !== current.currentRevision;

      let stored;
      try {
        stored = await proposals.createBatch(user.id, {
          projectId,
          footageId,
          transcriptId: current.id,
          transcriptRevision: current.current.revision,
          transcriptSha256: current.current.contentSha256,
          modelId: route.modelId ?? "unknown",
          proposals: generation.proposals,
        });
      } catch (error) {
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: generation.returnedModel,
          promptEvalCount: generation.usage.promptEvalCount,
          evalCount: generation.usage.evalCount,
          latencyMs: generation.latencyMs,
          errorCode: "PROPOSAL_WRITE_FAILED",
          responseStatus: 500,
          responseBody: failure(
            "PROPOSAL_WRITE_FAILED",
            error instanceof Error ? error.message : "The clip proposal could not be stored.",
          ),
        });
        throw error;
      }

      const successBody: ClipProposalResponse = {
        ok: true,
        transcriptId: current.id,
        transcriptRevision: current.currentRevision,
        transcriptSha256: current.currentSha256,
        stale,
        repairAttempted: generation.repairAttempted,
        proposals: stored.map((proposal) => ({
          ...proposal,
          warnings: withRevisionWarning(proposal.warnings, stale),
        })),
      };
      const recorded = await recordOutcome(usageLedger, user.id, reservation.id, {
        status: "success",
        returnedModel: generation.returnedModel,
        promptEvalCount: generation.usage.promptEvalCount,
        evalCount: generation.usage.evalCount,
        latencyMs: generation.latencyMs,
        responseStatus: 201,
        responseBody: successBody,
      });
      sendJson(response, 201, successBody, recorded ? undefined : { "X-Storyframe-Usage": "unrecorded" });
    } finally {
      endProviderRequest(user.id);
    }
  }

  /**
   * Phase 12D/12E: export reviewed cue ranges as real captioned clips.
   *
   * A clip is planned from the stored transcript revision and proposal first;
   * only the resulting plan reaches the durable export service. The batch is
   * bounded to three proposals and submits them sequentially so an account
   * cannot fan out paid renders.
   */
  async function handleClipExports(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    footageId: string,
    extra: string[],
  ): Promise<void> {
    const method = request.method ?? "GET";
    const project = await requireProjects().get(user.id, projectId);
    const source = await requireFootage().get(user.id, projectId, footageId);
    const transcript = await requireFootageTranscripts().get(user.id, projectId, footageId);
    if (source === null) {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No footage source with that id belongs to this project.");
    }
    const confirmedSource = source;
    if (transcript === null) {
      throw new HttpError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this footage source.");
    }
    const confirmedTranscript = transcript;
    const proposals = requireClipProposals();
    const exports = requireClipExports();

    async function planFor(
      proposalId: string,
      input: { baseTranscriptRevision: number; startCueId?: string; endCueId?: string; framing?: string; captions?: boolean },
    ) {
      const proposal = await proposals.get(user.id, projectId, footageId, proposalId);
      if (proposal === null) {
        throw new HttpError(
          404,
          "CLIP_PROPOSAL_NOT_FOUND",
          "No clip proposal with that id belongs to this footage source.",
        );
      }
      return planClipExport({
        projectRevision: project.version,
        source: confirmedSource,
        proposal,
        transcript: confirmedTranscript,
        request: {
          proposalId,
          baseTranscriptRevision: input.baseTranscriptRevision,
          ...(input.startCueId ? { startCueId: input.startCueId } : {}),
          ...(input.endCueId ? { endCueId: input.endCueId } : {}),
          framing: (input.framing ?? "source") as ClipExportFraming,
          captions: input.captions ?? true,
        },
      });
    }

    if (extra.length === 0) {
      if (method === "GET") {
        const body: ClipExportListResponse = {
          ok: true,
          exports: await exports.list(user.id, projectId, footageId),
        };
        sendJson(response, 200, body);
        return;
      }
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for footage clip exports.");
      }
      const key = readIdempotencyKey(request);
      const input = parseClipExportInput(await readJsonBody(request, PLANNING_BODY_BYTES));
      const plan = await planFor(input.proposalId, input);
      await billing?.assertRenderAllowance(user.id, Math.ceil(plan.durationSeconds));
      const result = await exports.submit(user.id, projectId, plan, key);
      const body: ClipExportResponse = {
        ok: true,
        export: result.record,
        replayed: result.replayed,
        usage: result.usage,
      };
      sendJson(response, result.replayed ? 200 : 201, body);
      return;
    }

    if (extra.length === 1 && extra[0] === "batch") {
      if (method !== "POST") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST for a footage clip-export batch.");
      }
      const key = readIdempotencyKey(request);
      const input = parseClipExportBatchInput(await readJsonBody(request, PLANNING_BODY_BYTES));
      await billing?.assertBatchSize(user.id, input.proposalIds.length);
      const plans: Awaited<ReturnType<typeof planFor>>[] = [];
      const failures: ClipExportBatchResult[] = [];
      let firstError: unknown = null;
      for (const proposalId of input.proposalIds) {
        try {
          plans.push(
            await planFor(proposalId, {
              baseTranscriptRevision: input.baseTranscriptRevision,
              framing: input.framing,
              captions: input.captions,
            }),
          );
        } catch (error) {
          firstError ??= error;
          failures.push({
            proposalId,
            error: {
              code: error instanceof ApiError ? error.code : "CLIP_EXPORT_PLAN_FAILED",
              message: error instanceof Error ? error.message : "The clip could not be planned.",
            },
          });
        }
      }
      if (plans.length === 0) throw firstError ?? new HttpError(422, "CLIP_EXPORT_PLAN_FAILED", "No clip could be planned.");
      await billing?.assertRenderAllowance(
        user.id,
        plans.reduce((sum, plan) => sum + Math.ceil(plan.durationSeconds), 0),
      );

      const results: ClipExportBatchResult[] = [...failures];
      for (const [index, plan] of plans.entries()) {
        try {
          const result = await exports.submit(
            user.id,
            projectId,
            plan,
            `${key.slice(0, 150)}:batch:${index}`,
          );
          results.push({ proposalId: plan.proposal.id, export: result.record });
        } catch (error) {
          results.push({
            proposalId: plan.proposal.id,
            error: {
              code: error instanceof ApiError ? error.code : "CLIP_EXPORT_FAILED",
              message: error instanceof Error ? error.message : "The clip export could not be submitted.",
            },
          });
        }
      }
      const body: ClipExportBatchResponse = {
        ok: true,
        results,
        usage: await exports.usage(user.id),
      };
      sendJson(response, 201, body);
      return;
    }

    const exportId = extra[0];
    if (!exportId || !isChildId(exportId)) {
      throw new HttpError(404, "CLIP_EXPORT_NOT_FOUND", "No clip export with that id belongs to this project.");
    }

    if (extra.length === 1) {
      if (method === "DELETE") {
        await exports.remove(user.id, projectId, exportId);
        sendJson(response, 200, { ok: true, deletedId: exportId });
        return;
      }
      if (method !== "GET") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or DELETE for a footage clip export.");
      }
      const detail = await exports.get(user.id, projectId, exportId);
      const body: ClipExportDetailResponse = {
        ok: true,
        export: detail.record,
        media: detail.media,
        manifest: detail.manifest,
        captionsSrt: detail.captionsSrt,
      };
      sendJson(response, 200, body);
      return;
    }

    if (extra.length === 2 && extra[1] === "playback" && method === "GET") {
      const playback = await exports.playback(user.id, projectId, exportId);
      const body: ClipExportPlaybackResponse = { ok: true, ...playback };
      sendJson(response, 200, body);
      return;
    }

    if (extra.length === 2 && extra[1] === "captions.srt" && method === "GET") {
      const detail = await exports.get(user.id, projectId, exportId);
      if (detail.captionsSrt === null) {
        throw new HttpError(404, "CLIP_CAPTIONS_NOT_FOUND", "This clip was exported without captions.");
      }
      response.writeHead(200, {
        "Content-Type": "application/x-subrip; charset=utf-8",
        "Content-Disposition": `attachment; filename="clip-${exportId}.srt"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(detail.captionsSrt);
      return;
    }

    if (extra.length === 2 && extra[1] === "manifest.json" && method === "GET") {
      const detail = await exports.get(user.id, projectId, exportId);
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="clip-${exportId}-manifest.json"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(JSON.stringify(detail.manifest, null, 2));
      return;
    }

    throw new HttpError(404, "CLIP_EXPORT_NOT_FOUND", "No clip-export endpoint with that path belongs to this project.");
  }

  /**
   * Phase 12A: one immutable source per upload.
   *
   * The browser's existing upload capability only addresses the staging key.
   * Completion measures the object, hashes it, proves a byte-range read, copies
   * it to a fixed key, and writes a source row that migration 29 refuses to
   * update. A replayed upload URL can replace staging bytes, never the source.
   */
  async function handleFootage(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    rest: string[],
  ): Promise<void> {
    const method = request.method ?? "GET";

    // Ownership is proven before a footage row or object is touched.
    await requireProjects().get(user.id, projectId);

    if (rest.length === 0) {
      const store = requireFootage();
      const mediaStore = requireMediaStore();
      const objects = requireMediaObjects();
      if (method === "GET") {
        const footage = await store.list(user.id, projectId, config.media.listLimit);
        sendJson(response, 200, { ok: true, footage });
        return;
      }
      if (method === "POST") {
        const write = parseFootageInitiate(
          await readJsonBody(request, config.media.bodyBytes),
          config.footage,
        );
        const used = await mediaStore.usedBytes(user.id);
        if (used + write.byteSize > config.media.ownerStorageBytes) {
          throw new HttpError(
            413,
            "MEDIA_STORAGE_LIMIT",
            `This account's media storage limit is ${config.media.ownerStorageBytes} bytes.`,
          );
        }

        const footageId = newMediaId();
        const objectKey = mediaObjectKey(user.id, footageId);
        const upload = objects.presignPut(objectKey, config.media.uploadUrlSeconds);
        const uploadExpiresAt = new Date(
          now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
        ).toISOString();

        const media = await mediaStore.createPending(user.id, projectId, {
          id: footageId,
          kind: "video",
          contentType: write.contentType,
          byteSize: write.byteSize,
          sceneKey: null,
          objectKey,
          uploadExpiresAt,
        });

        sendJson(response, 201, {
          ok: true,
          footageId,
          media,
          upload: {
            url: upload.url,
            method: "PUT",
            headers: { "Content-Type": write.contentType },
            expiresAt: upload.expiresAt,
          },
          limits: footageLimitsView(config.footage),
        });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for project footage.");
    }

    const [footageId, action, ...extra] = rest;
    if (!isChildId(footageId)) {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No footage source with that id belongs to this project.");
    }
    if (action === "transcript" || action === "transcribe" || action === "corrections") {
      await handleFootageTranscript(request, response, user, projectId, footageId, action, extra);
      return;
    }
    if (action === "clip-proposals") {
      await handleClipProposals(request, response, user, projectId, footageId, extra);
      return;
    }
    if (action === "clip-exports") {
      await handleClipExports(request, response, user, projectId, footageId, extra);
      return;
    }
    if (action !== "complete" || extra.length > 0) {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No footage source with that id belongs to this project.");
    }
    if (method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to complete a footage upload.");
    }

    const store = requireFootage();
    const mediaStore = requireMediaStore();
    const objects = requireMediaObjects();

    // Completion is idempotent: the measured source is returned on a retry.
    const existing = await store.get(user.id, projectId, footageId);
    if (existing) {
      sendJson(response, 200, { ok: true, footage: existing, reused: true });
      return;
    }

    const stored = await mediaStore.get(user.id, projectId, footageId);
    if (!stored || stored.media.kind !== "video") {
      throw new HttpError(404, "FOOTAGE_NOT_FOUND", "No footage source with that id belongs to this project.");
    }
    if (stored.media.status === "deleted") {
      throw new HttpError(409, "MEDIA_DELETED", "This footage upload was deleted; start a new upload.");
    }
    if (stored.media.status === "ready") {
      throw new HttpError(
        409,
        "FOOTAGE_STATE_CHANGED",
        "This media is ready without a footage source; start a new upload.",
      );
    }
    const stagingKey = stored.objectKey;
    const discard = () => discardMedia(mediaStore, objects, user.id, projectId, footageId, stagingKey);
    if (stored.media.uploadExpiresAt !== null && Date.parse(stored.media.uploadExpiresAt) <= now()) {
      await discard();
      throw new HttpError(409, "MEDIA_UPLOAD_EXPIRED", "This upload window has expired; start a new upload.");
    }

    const { filename } = parseFootageComplete(await readJsonBody(request, config.media.bodyBytes));
    const head = await requireMediaBucket(() => objects.head(stagingKey));
    if (head === null) {
      throw new HttpError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
    }
    if (head.byteSize === 0) {
      await discard();
      throw new HttpError(422, "FOOTAGE_EMPTY", "The uploaded object is empty.");
    }
    if (head.byteSize > stored.media.byteSize) {
      await discard();
      throw new HttpError(409, "MEDIA_SIZE_MISMATCH", "The uploaded object is larger than the declared size.");
    }
    if (head.byteSize > config.footage.maxBytes) {
      await discard();
      throw new HttpError(413, "FOOTAGE_TOO_LARGE", `Footage uploads are limited to ${config.footage.maxBytes} bytes.`);
    }

    const leading = await requireMediaBucket(() => objects.readRange(stagingKey, config.media.sniffBytes));
    if (leading === null) {
      throw new HttpError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
    }
    const detected = detectMediaType(leading);
    if (!detected || detected.kind !== "video" || !isFootageContentType(detected.contentType)) {
      await discard();
      throw new HttpError(422, "FOOTAGE_TYPE_MISMATCH", "The uploaded file is not an MP4 or MOV video.");
    }

    let measurement: FootageMeasurement;
    try {
      measurement = await measureFootage(objects, stagingKey, head.byteSize, config.footage);
    } catch (error) {
      // A file that cannot be measured will not become measurable on a retry;
      // transient bucket failures leave the pending row for another attempt.
      if (
        error instanceof ApiError &&
        (error.code === "FOOTAGE_UNREADABLE" ||
          error.code === "FOOTAGE_TOO_LONG" ||
          error.code === "FOOTAGE_INCOMPATIBLE")
      ) {
        await discard();
      }
      throw error;
    }

    const duplicate = await store.findBySha(user.id, projectId, measurement.sha256);
    if (duplicate) {
      await discard();
      sendJson(response, 200, { ok: true, footage: duplicate, reused: true });
      return;
    }

    const finalKey = footageObjectKey(user.id, footageId);
    try {
      await objects.copy(stagingKey, finalKey);
    } catch {
      throw new HttpError(
        502,
        "MEDIA_STORAGE_UNAVAILABLE",
        "Private storage could not preserve the original footage.",
      );
    }
    // Confirm the preserved key holds the same number of bytes the fingerprint
    // covered, rather than trusting the copy silently.
    const copied = await objects.head(finalKey).catch(() => null);
    if (copied === null || copied.byteSize !== head.byteSize) {
      await objects.delete(finalKey).catch(() => log.error("[footage] FINAL_OBJECT_DELETE_FAILED"));
      throw new HttpError(
        502,
        "MEDIA_STORAGE_UNAVAILABLE",
        "Private storage did not preserve the original footage.",
      );
    }

    let source: FootageSource;
    try {
      source = await store.insert({
        id: footageId,
        ownerId: user.id,
        projectId,
        filename,
        contentType: detected.contentType as FootageContentType,
        byteSize: head.byteSize,
        sha256: measurement.sha256,
        durationSeconds: measurement.durationSeconds,
        width: measurement.width,
        height: measurement.height,
        frameRate: measurement.frameRate,
        videoCodec: measurement.videoCodec,
        audioChannels: measurement.audioChannels,
        rangeVerifiedAt: new Date(now()).toISOString(),
        rangeCheckOffset: measurement.rangeCheckOffset,
        rangeCheckBytes: measurement.rangeCheckBytes,
      });
    } catch (error) {
      await objects.delete(finalKey).catch(() => log.error("[footage] FINAL_OBJECT_DELETE_FAILED"));
      if (error instanceof ApiError && error.code === "FOOTAGE_DUPLICATE") {
        // A parallel completion stored the same bytes first; reuse that source.
        const winner = await store.findBySha(user.id, projectId, measurement.sha256);
        if (winner) {
          await discard();
          sendJson(response, 200, { ok: true, footage: winner, reused: true });
          return;
        }
      }
      throw error;
    }

    try {
      const marked = await mediaStore.markReady(user.id, projectId, footageId, {
        contentType: detected.contentType,
        byteSize: head.byteSize,
        objectKey: finalKey,
      });
      if (!marked) {
        throw new HttpError(409, "MEDIA_STATE_CHANGED", "This footage changed while it was being completed.");
      }
      // `other` is the existing polymorphic kind; the prefix keeps footage
      // references distinguishable from catalog references.
      await mediaStore.addReference(user.id, projectId, footageId, {
        refKind: "other",
        refId: footageReferenceId(footageId),
      });
    } catch (error) {
      await store
        .remove(user.id, projectId, footageId)
        .catch(() => log.error("[footage] SOURCE_ROLLBACK_FAILED"));
      await objects.delete(finalKey).catch(() => log.error("[footage] FINAL_OBJECT_DELETE_FAILED"));
      await discard();
      throw error;
    }

    try {
      await objects.delete(stagingKey);
    } catch {
      log.error("[footage] STAGING_DELETE_FAILED");
    }

    sendJson(response, 201, { ok: true, footage: source, reused: false });
  }

  async function handleMedia(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    rest: string[],
  ): Promise<void> {
    const store = requireMediaStore();
    const objects = requireMediaObjects();
    const method = request.method ?? "GET";

    // Same ownership rule as every other project route: a foreign project id is
    // answered exactly like a missing one, before any media row is read.
    const project = await requireProjects().get(user.id, projectId);
    await maybeSweepMedia();

    if (rest.length === 0) {
      if (method === "GET") {
        const media = await store.list(user.id, projectId, config.media.listLimit);
        sendJson(response, 200, { ok: true, media });
        return;
      }
      if (method === "POST") {
        const write = parseMediaInitiate(await readJsonBody(request, config.media.bodyBytes), config.media);

        const used = await store.usedBytes(user.id);
        if (used + write.byteSize > config.media.ownerStorageBytes) {
          throw new HttpError(
            413,
            "MEDIA_STORAGE_LIMIT",
            `This account's media storage limit is ${config.media.ownerStorageBytes} bytes.`,
          );
        }

        const mediaId = newMediaId();
        const objectKey = mediaObjectKey(user.id, mediaId);
        const upload = objects.presignPut(objectKey, config.media.uploadUrlSeconds);
        // The upload window can be shorter than the signed URL's lifetime; both bounds apply.
        const uploadExpiresAt = new Date(
          now() + Math.min(config.media.uploadTtlMs, config.media.uploadUrlSeconds * 1000),
        ).toISOString();

        const media = await store.createPending(user.id, projectId, {
          id: mediaId,
          kind: write.kind,
          contentType: write.contentType,
          byteSize: write.byteSize,
          sceneKey: write.sceneKey,
          objectKey,
          uploadExpiresAt,
        });

        sendJson(response, 201, {
          ok: true,
          media,
          upload: {
            url: upload.url,
            method: "PUT",
            headers: { "Content-Type": write.contentType },
            expiresAt: upload.expiresAt,
          },
        });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the media of a project.");
    }

    const [mediaId, action, referenceId, ...extra] = rest;
    if (!isChildId(mediaId) || extra.length > 0) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", MEDIA_NOT_FOUND_MESSAGE);
    }

    const stored = await store.get(user.id, projectId, mediaId);
    if (!stored) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", MEDIA_NOT_FOUND_MESSAGE);
    }
    const row = stored.media;
    const objectKey = stored.objectKey;

    if (action === undefined) {
      if (method === "GET") {
        sendJson(response, 200, {
          ok: true,
          media: row,
          references: await store.listReferences(user.id, projectId, mediaId),
        });
        return;
      }
      if (method === "DELETE") {
        if (row.status === "deleted") {
          sendJson(response, 200, { ok: true, deletedId: mediaId });
          return;
        }
        // References and document asset ids are separate links. A saved scene
        // can still list the asset after its reference is gone (for example a
        // release followed by a failed project save), so refuse to strand it.
        if (project.document.scenes.some((scene) => scene.assetIds.includes(mediaId))) {
          throw new HttpError(
            409,
            "MEDIA_ASSET_IN_DOCUMENT",
            "This asset is still listed in the saved project document. Detach it and save the project before deleting it.",
          );
        }
        // A shared asset is removed only after its last reference is released.
        const references = row.referenceCount + (row.sceneKey === null ? 0 : 1);
        if (references > 0) {
          throw new HttpError(
            409,
            "MEDIA_IN_USE",
            `This media is still referenced ${references} time(s). Remove those references before deleting it.`,
          );
        }
        if (!(await store.markDeleted(user.id, projectId, mediaId))) {
          throw new HttpError(409, "MEDIA_STATE_CHANGED", "This media changed while it was being deleted.");
        }
        // The row is already deleted, so a bucket failure cannot expose a ready
        // row without its object; retention retries the object removal.
        try {
          await objects.delete(objectKey);
        } catch {
          log.error("[media] R2_DELETE_FAILED");
        }
        sendJson(response, 200, { ok: true, deletedId: mediaId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or DELETE for one media record.");
    }

    if (action === "complete") {
      if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST to complete an upload.");

      if (row.status === "deleted") {
        throw new HttpError(409, "MEDIA_DELETED", "This media was deleted; start a new upload.");
      }
      if (row.status === "ready") {
        sendJson(response, 200, { ok: true, media: row });
        return;
      }
      if (row.uploadExpiresAt !== null && Date.parse(row.uploadExpiresAt) <= now()) {
        await discardMedia(store, objects, user.id, projectId, row.id, objectKey);
        throw new HttpError(409, "MEDIA_UPLOAD_EXPIRED", "This upload window has expired; start a new upload.");
      }

      const head = await requireMediaBucket(() => objects.head(objectKey));
      if (head === null) {
        throw new HttpError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
      }
      if (head.byteSize === 0) {
        await discardMedia(store, objects, user.id, projectId, row.id, objectKey);
        throw new HttpError(422, "MEDIA_EMPTY", "The uploaded object is empty.");
      }
      if (head.byteSize > row.byteSize) {
        await discardMedia(store, objects, user.id, projectId, row.id, objectKey);
        throw new HttpError(409, "MEDIA_SIZE_MISMATCH", "The uploaded object is larger than the declared size.");
      }
      const declaredLimit = limitForKind(config.media, row.kind);
      if (head.byteSize > declaredLimit) {
        await discardMedia(store, objects, user.id, projectId, row.id, objectKey);
        throw new HttpError(413, "MEDIA_TOO_LARGE", `This upload exceeds the ${declaredLimit}-byte limit.`);
      }

      const leading = await requireMediaBucket(() => objects.readRange(objectKey, config.media.sniffBytes));
      if (leading === null) {
        throw new HttpError(409, "MEDIA_OBJECT_MISSING", "The uploaded object was not found in the bucket.");
      }
      const detected = detectMediaType(leading);
      if (!detected || !mediaTypeMatches(row.kind, detected)) {
        await discardMedia(store, objects, user.id, projectId, row.id, objectKey);
        throw new HttpError(
          422,
          "MEDIA_TYPE_MISMATCH",
          "The uploaded file is not a supported image, audio, or video of the declared kind.",
        );
      }

      await recordR2UsageBestEffort(
        r2UsageStore,
        [
          {
            ownerId: user.id,
            projectId,
            mediaId,
            operationClass: "b",
            operation: "head_object",
            quantity: 1,
            source: "server_observed",
            estimated: false,
          },
        ],
        log,
      );
      const media = await store.markReady(user.id, projectId, mediaId, {
        contentType: detected.contentType,
        byteSize: head.byteSize,
      });
      if (!media) {
        throw new HttpError(409, "MEDIA_STATE_CHANGED", "This upload changed while it was being completed.");
      }
      sendJson(response, 200, { ok: true, media });
      return;
    }

    if (action === "url") {
      if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for a playback URL.");
      if (row.status !== "ready") {
        throw new HttpError(409, "MEDIA_NOT_READY", "This media is not ready for playback yet.");
      }
      const head = await requireMediaBucket(() => objects.head(objectKey));
      if (head === null) {
        throw new HttpError(409, "MEDIA_OBJECT_MISSING", "The stored object is missing from the bucket.");
      }
      const playback = objects.presignGet(objectKey, config.media.downloadUrlSeconds);
      await recordR2UsageBestEffort(
        r2UsageStore,
        [
          {
            ownerId: user.id,
            projectId,
            mediaId,
            objectKey,
            operationClass: "b",
            operation: "head_object",
            quantity: 1,
            source: "server_observed",
            estimated: false,
          },
          {
            ownerId: user.id,
            projectId,
            mediaId,
            objectKey,
            operationClass: "b",
            operation: "get_object",
            quantity: 1,
            source: "playback_url",
            estimated: true,
          },
        ],
        log,
      );
      sendJson(response, 200, {
        ok: true,
        url: playback.url,
        expiresAt: playback.expiresAt,
        contentType: row.contentType,
        byteSize: head.byteSize,
      });
      return;
    }

    if (action === "references") {
      if (referenceId === undefined) {
        if (method === "GET") {
          sendJson(response, 200, {
            ok: true,
            references: await store.listReferences(user.id, projectId, mediaId),
          });
          return;
        }
        if (method === "POST") {
          if (row.status !== "ready") {
            throw new HttpError(409, "MEDIA_NOT_READY", "Only ready media can be referenced.");
          }
          const write = parseMediaReferenceWrite(await readJsonBody(request, config.media.bodyBytes));
          const reference = await store.addReference(user.id, projectId, mediaId, write);
          sendJson(response, 201, { ok: true, reference });
          return;
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for media references.");
      }

      if (method !== "DELETE") throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use DELETE for one media reference.");
      if (!isChildId(referenceId)) {
        throw new HttpError(404, "MEDIA_REFERENCE_NOT_FOUND", "No reference with that id belongs to this media.");
      }
      if (!(await store.removeReference(user.id, projectId, mediaId, referenceId))) {
        throw new HttpError(404, "MEDIA_REFERENCE_NOT_FOUND", "No reference with that id belongs to this media.");
      }
      sendJson(response, 200, { ok: true, deletedId: referenceId });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
  }

  function planningAttemptIsStale(createdAt: string): boolean {
    const startedAtMs = Date.parse(createdAt);
    return !Number.isFinite(startedAtMs) || now() - startedAtMs >= config.planningAbandonAfterMs;
  }

  /** Preflight result for this project; the project lookup proves ownership first. */
  async function handlePlanningStatus(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    await requireProjects().get(user.id, projectId);
    let pending;
    try {
      pending = await requireLedger().findPendingProjectAttempt(user.id, projectId);
    } catch (error) {
      if (error instanceof UsageLedgerError) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      throw error;
    }
    const live = pending && !planningAttemptIsStale(pending.createdAt) ? pending : null;
    const body: PlanningAttemptStatusResponse = {
      ok: true,
      inFlight: live !== null,
      idempotencyKey: live?.idempotencyKey ?? null,
      startedAt: live?.createdAt ?? null,
      abandonAfterMs: config.planningAbandonAfterMs,
    };
    sendJson(response, 200, body);
  }

  /**
   * Blocks a different key while this project has a live pending attempt. A
   * stale row is settled first so the partial unique index cannot deadlock a
   * project after a crashed process. The unique index still decides any race.
   */
  async function assertNoOtherProjectAttempt(
    ledger: UsageLedger,
    userId: string,
    projectId: string,
    idempotencyKey: string,
  ): Promise<void> {
    let pending;
    try {
      pending = await ledger.findPendingProjectAttempt(userId, projectId);
    } catch (error) {
      if (error instanceof UsageLedgerError) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      throw error;
    }
    if (!pending || pending.idempotencyKey === idempotencyKey) return;
    if (!planningAttemptIsStale(pending.createdAt)) {
      throw new HttpError(
        409,
        "PLANNING_ATTEMPT_IN_FLIGHT",
        "Another planning attempt for this project is already in progress. Wait for it to finish or for its lease to expire.",
      );
    }

    const body = failure("REQUEST_ABANDONED", ABANDONED_MESSAGE);
    try {
      await ledger.abandon({
        id: pending.id,
        userId,
        startedBefore: new Date(now() - config.planningAbandonAfterMs).toISOString(),
        completion: {
          status: "error",
          returnedModel: null,
          promptEvalCount: null,
          evalCount: null,
          latencyMs: 0,
          errorCode: "REQUEST_ABANDONED",
          upstreamStatus: null,
          responseStatus: 409,
          responseBody: body,
        },
      });
    } catch (error) {
      if (error instanceof UsageLedgerError) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      throw error;
    }

    let reread;
    try {
      reread = await ledger.findPendingProjectAttempt(userId, projectId);
    } catch (error) {
      if (error instanceof UsageLedgerError) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      throw error;
    }
    if (reread && reread.idempotencyKey !== idempotencyKey && !planningAttemptIsStale(reread.createdAt)) {
      throw new HttpError(
        409,
        "PLANNING_ATTEMPT_IN_FLIGHT",
        "Another planning attempt for this project is already in progress. Wait for it to finish or for its lease to expire.",
      );
    }
  }

  async function handlePlanning(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<void> {
    const project = await requireProjects().get(user.id, projectId);
    const usageLedger = requireLedger();
    const idempotencyKey = readIdempotencyKey(request);
    const children = requireChildren();
    const start = parsePlanningStart(await readJsonBody(request, PLANNING_BODY_BYTES), project.version);
    const route = findPlanningRoute(config.planning.routes, start.route);
    if (!route || !route.available || !route.requestId) {
      throw new HttpError(
        503,
        "PLANNING_ROUTE_UNAVAILABLE",
        route?.reason ?? `No model is configured for the ${start.route} route.`,
      );
    }

    const supplied = (await children.listSources(user.id, projectId))
      .filter((source) => source.excerpt !== null && source.excerpt.trim().length > 0)
      .slice(0, PLANNING_LIMITS.sourcesProvided);

    // Factual mode and transcript analysis cannot be honest without evidence:
    // return planning notes instead of asking a model to invent a sourced script.
    const needsEvidence = project.document.brief.mode === "factual" || start.route === "transcript-analysis";
    if (needsEvidence && supplied.length === 0) {
      const payload = insufficientEvidencePayload(start.route);
      const proposal = await children.createProposal(user.id, projectId, {
        modelId: route.modelId ?? "none",
        prompt: "No provider call: no source excerpt was supplied.",
        sceneKey: null,
        route: start.route,
        baseVersion: project.version,
        proposal: payload as unknown as Record<string, unknown>,
      });
      sendJson(response, 201, { ok: true, proposal });
      return;
    }

    if (!config.apiKey) {
      throw new HttpError(
        503,
        "PROVIDER_NOT_CONFIGURED",
        "OLLAMA_API_KEY is not configured on the server. Add it to the server environment and restart.",
      );
    }

    const prompt = buildPlanningPrompt({
      route: start.route,
      instruction: start.instruction,
      projectType: project.projectType,
      document: project.document,
      sources: supplied,
      inputLimitChars: route.inputLimitChars,
    });

    // Planning is billable, so one Idempotency-Key owns one attempt. The key is
    // reserved before the provider is contacted; a retry replays the stored
    // proposal or refusal instead of paying for a second answer.
    // The project is part of the key scope: two projects can hold identical
    // documents, and a replayed proposal must never cross that boundary.
    const requestHash = hashRequest(`${start.route}:${route.requestId}:${projectId}`, prompt);

    await assertNoOtherProjectAttempt(usageLedger, user.id, projectId, idempotencyKey);

    beginProviderRequest(user.id);
    try {
      let reservation: ReservationResult;
      try {
        reservation = await usageLedger.reserve({
          userId: user.id,
          idempotencyKey,
          requestHash,
          modelId: route.modelId ?? "unknown",
          configuredModel: route.requestId,
          projectId,
        });
      } catch (error) {
        if (error instanceof UsageLedgerError) {
          throw new HttpError(
            503,
            "LEDGER_UNAVAILABLE",
            "The usage ledger is not ready. Apply the ai_usage migrations and check SUPABASE_SERVICE_ROLE_KEY.",
          );
        }
        throw error;
      }

      if (reservation.state === "existing") {
        try {
          await replayReservation(usageLedger, user, idempotencyKey, requestHash, response, reservation.usage);
        } catch (error) {
          if (error instanceof UsageLedgerError) {
            throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
          }
          throw error;
        }
        return;
      }
      if (reservation.state === "project_busy") {
        throw new HttpError(
          409,
          "PLANNING_ATTEMPT_IN_FLIGHT",
          "Another planning attempt for this project is already in progress. Wait for it to finish or for its lease to expire.",
        );
      }

      const startedAt = now();
      let generation;
      try {
        generation = await generatePlanningPayload({
          route: start.route,
          requestId: route.requestId,
          apiKey: config.apiKey,
          prompt,
          timeoutMs: config.providerTimeoutMs,
          maxOutputTokens: route.outputTokenLimit,
          fetchImpl,
          context: {
            route: start.route,
            projectType: project.projectType,
            document: project.document,
            sources: supplied,
          },
        });
        await recordModelOutcome(route.modelId ?? "unknown", "success");
      } catch (error) {
        const providerError = error instanceof ProviderError ? error : null;
        const planningError = error instanceof PlanningInvalidError ? error : null;
        const code = providerError?.code ?? (error instanceof ApiError ? error.code : "INTERNAL_ERROR");
        const message = error instanceof Error ? error.message : "Unexpected server error.";
        const status = providerError?.status ?? (error instanceof ApiError ? error.status : 500);
        await recordModelOutcome(route.modelId ?? "unknown", "failure", code);
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: planningError?.returnedModel ?? null,
          promptEvalCount: planningError?.usage?.promptEvalCount ?? null,
          evalCount: planningError?.usage?.evalCount ?? null,
          latencyMs: planningError?.latencyMs ?? Math.max(0, now() - startedAt),
          errorCode: code,
          upstreamStatus: providerError?.upstreamStatus ?? null,
          responseStatus: status,
          responseBody: failure(code, message, providerError?.upstreamStatus),
        });
        throw error;
      }

      let proposal;
      try {
        proposal = await children.createProposal(user.id, projectId, {
          modelId: route.modelId ?? "unknown",
          prompt,
          sceneKey: null,
          route: start.route,
          baseVersion: project.version,
          proposal: generation.payload as unknown as Record<string, unknown>,
        });
      } catch (error) {
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
          returnedModel: generation.returnedModel,
          promptEvalCount: generation.usage.promptEvalCount,
          evalCount: generation.usage.evalCount,
          latencyMs: generation.latencyMs,
          errorCode: "PROPOSAL_WRITE_FAILED",
          responseStatus: 500,
          responseBody: failure(
            "PROPOSAL_WRITE_FAILED",
            error instanceof Error ? error.message : "The proposal could not be stored.",
          ),
        });
        throw error;
      }

      const successBody = { ok: true, proposal };
      const recorded = await recordOutcome(usageLedger, user.id, reservation.id, {
        status: "success",
        returnedModel: generation.returnedModel,
        promptEvalCount: generation.usage.promptEvalCount,
        evalCount: generation.usage.evalCount,
        latencyMs: generation.latencyMs,
        responseStatus: 201,
        responseBody: successBody,
      });
      sendJson(
        response,
        201,
        successBody,
        recorded ? undefined : { "X-Storyframe-Usage": "unrecorded" },
      );
    } finally {
      endProviderRequest(user.id);
    }
  }

  /**
   * Replays a stored planning reservation with the same rules as the connection
   * test: the same request only, a live attempt is not overridden, a stale
   * attempt is settled without calling the provider, and a completed attempt
   * returns its stored body and status.
   */
  async function replayReservation(
    target: UsageLedger,
    user: AuthenticatedUser,
    idempotencyKey: string,
    requestHash: string,
    response: ServerResponse,
    initial: ExistingUsage,
  ): Promise<void> {
    if (initial.requestHash !== requestHash) {
      throw new HttpError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "This idempotency key was already used for a different request.",
      );
    }

    let existing = initial;
    if (existing.status === "pending") {
      if (!planningAttemptIsStale(existing.createdAt)) {
        throw new HttpError(
          409,
          "IDEMPOTENCY_IN_PROGRESS",
          "A request with this idempotency key is still in progress.",
        );
      }

      const body = failure("REQUEST_ABANDONED", ABANDONED_MESSAGE);
      const settled = await target.abandon({
        id: existing.id,
        userId: user.id,
        startedBefore: new Date(now() - config.planningAbandonAfterMs).toISOString(),
        completion: {
          status: "error",
          returnedModel: null,
          promptEvalCount: null,
          evalCount: null,
          latencyMs: 0,
          errorCode: "REQUEST_ABANDONED",
          upstreamStatus: null,
          responseStatus: 409,
          responseBody: body,
        },
      });
      if (settled) {
        sendJson(response, 409, body);
        return;
      }

      const reread = await target.lookup(user.id, idempotencyKey);
      if (!reread) {
        throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
      }
      existing = reread;
      if (existing.status === "pending") {
        throw new HttpError(
          409,
          "IDEMPOTENCY_IN_PROGRESS",
          "A request with this idempotency key is still in progress.",
        );
      }
    }

    if (!existing.responseBody || typeof existing.responseBody !== "object") {
      throw new HttpError(
        503,
        "IDEMPOTENCY_REPLAY_UNAVAILABLE",
        "The original response for this idempotency key is unavailable.",
      );
    }
    sendJson(
      response,
      existing.responseStatus ?? (existing.status === "success" ? 200 : 502),
      existing.responseBody,
    );
  }

  async function handleProposalAccept(
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    proposalId: string,
  ): Promise<void> {
    if (!isChildId(proposalId)) {
      throw new HttpError(404, "CHILD_RECORD_NOT_FOUND", "No generation proposal with that id is owned by this account.");
    }
    const projects = requireProjects();
    const children = requireChildren();
    const project = await projects.get(user.id, projectId);
    const proposal = await children.getProposal(user.id, projectId, proposalId);

    if (proposal.status !== "proposed") {
      throw new HttpError(409, "PROPOSAL_NOT_PENDING", "This proposal was already accepted or rejected.");
    }
    if (proposal.baseVersion !== project.version) {
      throw new HttpError(
        409,
        "PROPOSAL_STALE",
        `This proposal was generated from version ${proposal.baseVersion}; the project is now at version ${project.version}. Generate a new proposal.`,
      );
    }
    const payload = proposal.proposal as unknown as PlanningPayload;
    if (
      proposal.route === "legacy" ||
      payload.route !== proposal.route ||
      !Array.isArray(payload.scenes) ||
      !Array.isArray(payload.angles) ||
      !Array.isArray(payload.clips) ||
      !Array.isArray(payload.claims) ||
      typeof payload.insufficientEvidence !== "boolean"
    ) {
      throw new HttpError(
        409,
        "PROPOSAL_NOT_APPLICABLE",
        "This proposal has no applying planning payload. Mark it accepted or rejected with PATCH instead.",
      );
    }

    const applied = applyPlanningProposal(project.document, payload);
    let updatedProject = project;
    if (applied.document !== project.document) {
      assertSceneLocks(project.document, applied.document);
      updatedProject = await projects.update(user.id, projectId, {
        title: project.title,
        document: applied.document,
        version: project.version,
      });
    }

    const accepted = await children.updateProposal(user.id, projectId, proposalId, { status: "accepted" });

    let claimsRecorded = true;
    for (const claim of payload.claims) {
      try {
        await children.createClaim(
          user.id,
          projectId,
          {
            statement: claim.statement,
            sourceId: claim.sourceId,
            sceneKey: null,
            quote: claim.quote.length > 0 ? claim.quote : null,
          },
          claim.supported ? "supported" : "unverified",
        );
      } catch {
        claimsRecorded = false;
      }
    }
    if (!claimsRecorded) log.error("[planning] CLAIMS_WRITE_FAILED");

    sendJson(response, 200, {
      ok: true,
      proposal: accepted,
      project: updatedProject,
      claimsRecorded,
    });
  }

  /** Removes an object that failed validation, then settles its row as deleted. */
  async function discardMedia(
    store: MediaStore,
    objects: R2Client,
    ownerId: string,
    projectId: string,
    mediaId: string,
    objectKey: string,
  ): Promise<void> {
    try {
      await objects.delete(objectKey);
    } catch {
      log.error("[media] R2_DELETE_FAILED");
    }
    await store.markDeleted(ownerId, projectId, mediaId).catch(() => undefined);
  }

  async function handleChild(
    request: IncomingMessage,
    response: ServerResponse,
    user: AuthenticatedUser,
    projectId: string,
    resource: string,
    childId: string | undefined,
  ): Promise<void> {
    const children = requireChildren();
    const method = request.method ?? "GET";

    // Explicit ownership check before any child query: a foreign project id is
    // answered exactly like a missing one, and no child row is read from it.
    await requireProjects().get(user.id, projectId);

    if (childId !== undefined && !isChildId(childId)) {
      throw new HttpError(404, "CHILD_RECORD_NOT_FOUND", "No record with that id is owned by this account.");
    }

    if (resource === "scenes") {
      if (childId !== undefined) throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
      if (method === "GET") {
        sendJson(response, 200, { ok: true, scenes: await children.listScenes(user.id, projectId) });
        return;
      }
      if (method === "PUT") {
        const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
        const scenes = await children.replaceScenes(user.id, projectId, parseSceneList(body));
        sendJson(response, 200, { ok: true, scenes });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or PUT for the scenes of a project.");
    }

    if (resource === "sources") {
      if (childId === undefined) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, sources: await children.listSources(user.id, projectId) });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
          const source = await children.createSource(user.id, projectId, parseSourceWrite(body));
          sendJson(response, 201, { ok: true, source });
          return;
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the sources of a project.");
      }
      if (method === "DELETE") {
        await children.removeSource(user.id, projectId, childId);
        sendJson(response, 200, { ok: true, deletedId: childId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use DELETE for one source.");
    }

    if (resource === "claims") {
      if (childId === undefined) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, claims: await children.listClaims(user.id, projectId) });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
          const claim = await children.createClaim(user.id, projectId, parseClaimWrite(body));
          sendJson(response, 201, { ok: true, claim });
          return;
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the claims of a project.");
      }
      if (method === "PATCH") {
        const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
        const claim = await children.updateClaim(user.id, projectId, childId, parseClaimUpdate(body));
        sendJson(response, 200, { ok: true, claim });
        return;
      }
      if (method === "DELETE") {
        await children.removeClaim(user.id, projectId, childId);
        sendJson(response, 200, { ok: true, deletedId: childId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use PATCH or DELETE for one claim.");
    }

    if (resource === "proposals") {
      if (childId === undefined) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, proposals: await children.listProposals(user.id, projectId) });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
          const proposal = await children.createProposal(user.id, projectId, parseProposalWrite(body));
          sendJson(response, 201, { ok: true, proposal });
          return;
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the proposals of a project.");
      }
      if (method === "PATCH") {
        const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
        const proposal = await children.updateProposal(user.id, projectId, childId, parseProposalUpdate(body));
        sendJson(response, 200, { ok: true, proposal });
        return;
      }
      if (method === "DELETE") {
        const proposal = await children.getProposal(user.id, projectId, childId);
        // An accepted proposal is the record behind a saved project version;
        // deleting it would remove the provenance of applied content.
        if (proposal.status === "accepted") {
          throw new HttpError(
            409,
            "PROPOSAL_ACCEPTED",
            "An accepted proposal cannot be deleted; reject a pending proposal instead.",
          );
        }
        await children.removeProposal(user.id, projectId, childId);
        sendJson(response, 200, { ok: true, deletedId: childId });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use PATCH or DELETE for one generation proposal.");
    }

    if (resource === "jobs") {
      if (childId === undefined) {
        if (method === "GET") {
          sendJson(response, 200, { ok: true, jobs: await children.listJobs(user.id, projectId) });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
          const job = await children.createJob(user.id, projectId, parseJobWrite(body));
          sendJson(response, 201, { ok: true, job });
          return;
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the provider jobs of a project.");
      }
      if (method === "PATCH") {
        const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
        const job = await children.updateJob(user.id, projectId, childId, parseJobUpdate(body));
        sendJson(response, 200, { ok: true, job });
        return;
      }
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use PATCH for one provider job.");
    }

    // Renders are created, listed, and never rewritten: a snapshot records an output.
    if (childId !== undefined) throw new HttpError(404, "NOT_FOUND", "Unknown endpoint.");
    if (method === "GET") {
      sendJson(response, 200, { ok: true, renders: await children.listRenders(user.id, projectId) });
      return;
    }
    if (method === "POST") {
      const body = await readJsonBody(request, CHILD_LIMITS.bodyBytes);
      const render = await children.createRender(user.id, projectId, parseRenderWrite(body));
      sendJson(response, 201, { ok: true, render });
      return;
    }
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET or POST for the render snapshots of a project.");
  }

  /**
   * One billable call per account at a time, six per minute. Shared by the
   * connection test and planning, so one account cannot consume every slot
   * and deny the other routes.
   */
  function beginProviderRequest(userId: string): void {
    const nowMs = now();
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;

    if (nowMs - lastRateLimitSweep >= RATE_LIMIT_WINDOW_MS) {
      lastRateLimitSweep = nowMs;
      for (const [id, times] of recentRequestsByUser) {
        if (times.every((at) => at <= cutoff)) recentRequestsByUser.delete(id);
      }
    }

    const recent = (recentRequestsByUser.get(userId) ?? []).filter((at) => at > cutoff);
    if (recent.length >= config.requestsPerMinute) {
      recentRequestsByUser.set(userId, recent);
      throw new HttpError(
        429,
        "TOO_MANY_REQUESTS",
        "This account reached its development request limit. Wait a minute before retrying.",
      );
    }
    const active = inFlightByUser.get(userId) ?? 0;
    if (active >= MAX_CONCURRENT_PER_USER) {
      throw new HttpError(
        429,
        "REQUEST_IN_PROGRESS",
        "A request for this account is already running. Wait for it to finish.",
      );
    }

    recent.push(nowMs);
    recentRequestsByUser.set(userId, recent);
    inFlightByUser.set(userId, active + 1);
  }

  function endProviderRequest(userId: string): void {
    const remaining = (inFlightByUser.get(userId) ?? 1) - 1;
    if (remaining > 0) inFlightByUser.set(userId, remaining);
    else inFlightByUser.delete(userId);
  }

  async function handleTest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    checkOrigin(request);
    const user = await authenticate(request);
    const usageLedger = requireLedger();
    const idempotencyKey = readIdempotencyKey(request);

    beginProviderRequest(user.id);

    try {
      const body = await readJsonBody(request, config.bodyMaxBytes);
      const { modelId, prompt } = validateTestBody(body, config);
      const model = findModel(config.models, modelId);
      if (!model) throw new HttpError(400, "UNKNOWN_MODEL", "Unknown model selection.");
      if (!model.available || !model.requestId) {
        throw new HttpError(400, "MODEL_UNAVAILABLE", model.reason ?? "This model is not available.");
      }
      if (!config.apiKey) {
        throw new HttpError(
          503,
          "PROVIDER_NOT_CONFIGURED",
          "OLLAMA_API_KEY is not configured on the server. Add it to the server environment and restart.",
        );
      }

      const requestHash = hashRequest(model.id, prompt);
      let reservation: ReservationResult;
      try {
        reservation = await usageLedger.reserve({
          userId: user.id,
          idempotencyKey,
          requestHash,
          modelId: model.id,
          configuredModel: model.requestId,
        });
      } catch (error) {
        if (error instanceof UsageLedgerError) {
          throw new HttpError(
            503,
            "LEDGER_UNAVAILABLE",
            "The usage ledger is not ready. Apply the ai_usage migrations and check SUPABASE_SERVICE_ROLE_KEY.",
          );
        }
        throw error;
      }

      if (reservation.state === "existing") {
        try {
          await respondForExisting(reservation.usage);
        } catch (error) {
          if (error instanceof UsageLedgerError) {
            throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
          }
          throw error;
        }
        return;
      }
      if (reservation.state === "project_busy") {
        // Connection tests carry no project, so this state is unreachable here.
        throw new HttpError(409, "PLANNING_ATTEMPT_IN_FLIGHT", "A project attempt already holds the ledger.");
      }

      async function respondForExisting(initial: ExistingUsage): Promise<void> {
        if (initial.requestHash !== requestHash) {
          throw new HttpError(
            409,
            "IDEMPOTENCY_KEY_REUSED",
            "This idempotency key was already used for a different request.",
          );
        }

        let existing = initial;
        if (existing.status === "pending") {
          const startedAtMs = Date.parse(existing.createdAt);
          const isStale =
            Number.isFinite(startedAtMs) && now() - startedAtMs >= config.abandonAfterMs;
          if (!isStale) {
            throw new HttpError(
              409,
              "IDEMPOTENCY_IN_PROGRESS",
              "A request with this idempotency key is still in progress.",
            );
          }

          // Older than any request could still be running. Settle the reservation
          // without contacting the provider, so recovery can never bill twice.
          const body = failure("REQUEST_ABANDONED", ABANDONED_MESSAGE);
          const settled = await usageLedger.abandon({
            id: existing.id,
            userId: user.id,
            startedBefore: new Date(now() - config.abandonAfterMs).toISOString(),
            completion: {
              status: "error",
              returnedModel: null,
              promptEvalCount: null,
              evalCount: null,
              latencyMs: 0,
              errorCode: "REQUEST_ABANDONED",
              upstreamStatus: null,
              responseStatus: 409,
              responseBody: body,
            },
          });
          if (settled) {
            sendJson(response, 409, body);
            return;
          }

          // Another request settled it first; its write is committed by now.
          const reread = await usageLedger.lookup(user.id, idempotencyKey);
          if (!reread) {
            throw new HttpError(503, "LEDGER_UNAVAILABLE", "The usage ledger is temporarily unavailable.");
          }
          existing = reread;
          if (existing.status === "pending") {
            throw new HttpError(
              409,
              "IDEMPOTENCY_IN_PROGRESS",
              "A request with this idempotency key is still in progress.",
            );
          }
        }

        if (!existing.responseBody || typeof existing.responseBody !== "object") {
          throw new HttpError(
            503,
            "IDEMPOTENCY_REPLAY_UNAVAILABLE",
            "The original response for this idempotency key is unavailable.",
          );
        }
        sendJson(
          response,
          existing.responseStatus ?? (existing.status === "success" ? 200 : 502),
          existing.responseBody,
        );
      }

      const startedAt = now();
      let output;
      try {
        output = await requestChat({
          requestId: model.requestId,
          prompt,
          apiKey: config.apiKey,
          timeoutMs: config.providerTimeoutMs,
          maxOutputTokens: config.maxOutputTokens,
          fetchImpl,
        });
      } catch (error) {
        const providerError = error instanceof ProviderError ? error : null;
        await recordOutcome(usageLedger, user.id, reservation.id, {
          status: "error",
            returnedModel: null,
            promptEvalCount: null,
            evalCount: null,
            latencyMs: Math.max(0, now() - startedAt),
            errorCode: providerError?.code ?? "INTERNAL_ERROR",
            upstreamStatus: providerError?.upstreamStatus ?? null,
          responseStatus: providerError?.status ?? 500,
          responseBody: failure(
            providerError?.code ?? "INTERNAL_ERROR",
            providerError?.message ?? "Unexpected server error.",
            providerError?.upstreamStatus,
          ),
        });
        throw error;
      }

      const latencyMs = Math.max(0, now() - startedAt);
      const successBody: AiTestSuccess = {
        ok: true,
        modelId: model.id,
        configuredModel: model.requestId,
        returnedModel: output.returnedModel,
        reply: output.reply,
        latencyMs,
        usage: output.usage,
        doneReason: output.doneReason,
      };
      const recorded = await recordOutcome(usageLedger, user.id, reservation.id, {
        status: "success",
        returnedModel: output.returnedModel,
        promptEvalCount: output.usage.promptEvalCount,
        evalCount: output.usage.evalCount,
        latencyMs,
        responseStatus: 200,
        responseBody: successBody,
      });
      // The provider already answered and charged for this call, so the reply is
      // returned even when it could not be recorded.
      sendJson(
        response,
        200,
        successBody,
        recorded ? undefined : { "X-Storyframe-Usage": "unrecorded" },
      );
    } finally {
      endProviderRequest(user.id);
    }
  }

  /**
   * Records a finished attempt. The write is conditional on the reservation still
   * being `pending`, so one immediate retry is safe and absorbs a transient ledger
   * blip, which should not discard an answer the provider has already charged for.
   * A write that matches no pending row lost to a concurrent abandonment; retrying
   * cannot record it, and the caller must be told the reply is unrecorded.
   */
  async function recordOutcome(
    target: UsageLedger,
    userId: string,
    id: string,
    completion: UsageCompletion,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        if (await target.complete(userId, id, completion)) return true;
        break;
      } catch {
        // Retry once; the second failure reports an unrecorded outcome below.
      }
    }
    log.error(`[ai] LEDGER_WRITE_FAILED status=${completion.status}`);
    return false;
  }

  return server;
}
