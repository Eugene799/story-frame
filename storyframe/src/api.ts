import type { AiErrorResponse, AiStatusResponse, AiTestSuccess } from "../shared/ai-contract";
import type { AccountDeleteResponse } from "../shared/account-contract";
import type { FootageSource } from "../shared/footage-contract";
import type {
  FootageTranscript,
  FootageTranscriptResponse,
  TranscriptCorrectionInput,
  TranscribeFootageResponse,
} from "../shared/transcript-contract";
import type {
  ClipProposalGenerationRequest,
  ClipProposalListResponse,
  ClipProposalResponse,
} from "../shared/clip-proposal-contract";
import type {
  ClipExportBatchInput,
  ClipExportBatchResponse,
  ClipExportCreateInput,
  ClipExportDetailResponse,
  ClipExportListResponse,
  ClipExportPlaybackResponse,
  ClipExportResponse,
} from "../shared/clip-export-contract";
import type { ProjectCreditResponse, ProjectCreditSummary } from "../shared/credit-contract";
import type {
  BillingCancelResponse,
  BillingCheckoutRequest,
  BillingCheckoutResponse,
  BillingPortalResponse,
  BillingStateResponse,
} from "../shared/billing-contract";
import type {
  LongFormEntitlementResponse,
  LongFormPlan,
  LongFormPlanInput,
} from "../shared/longform-contract";
import type {
  AnalyticsObservation,
  ApiKeyCreated,
  ApiKeyView,
  BackupBundle,
  BrandRecipe,
  DiscoveryFormat,
  DiscoveryIdea,
  DiscoveryPreferences,
  DiscoveryStateResponse,
  FormatPlan,
  IdeaFeedbackInput,
  IdeaProjectDraft,
  LanguageVariant,
  ProjectApproval,
  ProjectApprovalState,
  ProjectComment,
  Publication,
  PublicationCandidate,
  PublicationDraftUpdate,
  PublishingAccount,
  StudioTemplate,
  YouTubeConnectionStatus,
  InvitationEmailDelivery,
  TeamMember,
  TeamRole,
} from "../shared/studio-contract";
import type {
  EditPlan,
  EditPlanApplyRequest,
  EditPlanApplyResponse,
  EditPlanRequest,
  EditPlanResponse,
} from "../shared/edit-plan-contract";
import type { LipsyncExportInput, LipsyncExportRecord, LipsyncUsageSummary } from "../shared/lipsync-contract";
import type {
  MediaPlayback,
  MediaRecord,
  MediaReferenceRecord,
  MediaUploadTicket,
  ReadyImageOption,
  ReadyImagesResponse,
} from "../shared/media-contract";
import type {
  GenerationProposalRecord,
  SourceKind,
  SourceRecord,
  SourceResponse,
  SourcesResponse,
} from "../shared/child-contract";
import type {
  PlanningAcceptedResponse,
  PlanningAttemptStatusResponse,
  PlanningStartRequest,
} from "../shared/planning-contract";
import type { ProjectExportPayload } from "../shared/project-export";
import type {
  VideoExportResponse,
  VideoExportUrlResponse,
  VideoExportsResponse,
} from "../shared/video-contract";
import type {
  StockImportRequest,
  StockImportResponse,
  StockProvider,
  StockSearchResponse,
  StockType,
} from "../shared/stock-contract";
import type {
  AudioSettingsInput,
  NarrationKind,
  NarrationStateResponse,
  NarrationTrackResponse,
  NarrationVoiceCatalogResponse,
} from "../shared/narration-contract";
import type {
  ImageEstimate,
  ImageEstimateResponse,
  ImageGenerationInput,
  ImageGenerationListResponse,
  ImageGenerationRecord,
  ImageGenerationResponse,
  ImageModelView,
  ImageModelsResponse,
  ImageUsageResponse,
  ImageUsageSummary,
} from "../shared/image-generation-contract";
import type {
  AdConceptListResponse,
  AdConceptProjectResponse,
  AdConceptResponse,
  AdConceptVariantsResponse,
  ProductAdConceptRecord,
} from "../shared/ad-concept-contract";
import type {
  CampaignListResponse,
  CampaignPatch,
  CampaignRecord,
  CampaignResponse,
  CampaignWrite,
  ProductListResponse,
  ProductPatch,
  ProductRecord,
  ProductResponse,
  ProductWrite,
} from "../shared/product-contract";
import type {
  ProjectDeletedResponse,
  ProjectDocumentV2,
  ProjectListResponse,
  ProjectRecord,
  ProjectResponse,
  ProjectRevisionListResponse,
  ProjectRevisionRestoreResponse,
  ProjectRevisionSummary,
  ProjectSummary,
  ProjectType,
} from "../shared/project-contract";

export class AiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly upstreamStatus?: number;
  /** Structured recovery data, such as the job blocking a new generation. */
  readonly details?: unknown;

  constructor(
    code: string,
    message: string,
    status: number,
    upstreamStatus?: number,
    details?: unknown,
  ) {
    super(message);
    this.name = "AiRequestError";
    this.code = code;
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.details = details;
  }
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ body: T; headers: Headers }> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new AiRequestError("NETWORK_ERROR", "The StoryFrame development server could not be reached.", 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const parsed = body as AiErrorResponse | null;
    throw new AiRequestError(
      parsed?.error?.code ?? "HTTP_ERROR",
      parsed?.error?.message ?? `The server returned HTTP ${response.status}.`,
      response.status,
      parsed?.error?.upstreamStatus,
      parsed?.error?.details,
    );
  }

  return { body: body as T, headers: response.headers };
}

export function fetchStatus(): Promise<AiStatusResponse> {
  return requestJson<AiStatusResponse>("/api/ai/status").then(({ body }) => body);
}

async function authorizedJson<T>(
  path: string,
  accessToken: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? "GET",
    headers: { Authorization: `Bearer ${accessToken}`, ...options.headers },
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;
  return (await requestJson<T>(path, init)).body;
}

export async function getDiscovery(
  accessToken: string,
  format: DiscoveryFormat = "short",
): Promise<DiscoveryStateResponse> {
  return authorizedJson<DiscoveryStateResponse>(`/api/studio/discover?format=${format}`, accessToken);
}

export async function putDiscoveryPreferences(
  accessToken: string,
  preferences: DiscoveryPreferences,
): Promise<DiscoveryPreferences> {
  return (
    await authorizedJson<{ ok: true; preferences: DiscoveryPreferences }>("/api/studio/preferences", accessToken, {
      method: "PUT",
      body: preferences,
    })
  ).preferences;
}

export async function getSavedIdeas(accessToken: string): Promise<DiscoveryIdea[]> {
  return (await authorizedJson<{ ok: true; ideas: DiscoveryIdea[] }>("/api/studio/ideas", accessToken)).ideas;
}

export async function refreshDiscovery(
  accessToken: string,
  format: DiscoveryFormat,
  action: "ideas" | "evidence" | "all" = "all",
): Promise<DiscoveryStateResponse> {
  return authorizedJson<DiscoveryStateResponse>(
    `/api/studio/discover/refresh?format=${format}&action=${action}`,
    accessToken,
    { method: "POST" },
  );
}

export async function feedbackDiscoveryIdea(
  accessToken: string,
  ideaId: string,
  input: IdeaFeedbackInput,
): Promise<DiscoveryIdea> {
  return (
    await authorizedJson<{ ok: true; idea: DiscoveryIdea }>(
      `/api/studio/ideas/${ideaId}/feedback`,
      accessToken,
      { method: "POST", body: input },
    )
  ).idea;
}

export async function replaceDiscoveryIdea(accessToken: string, ideaId: string): Promise<DiscoveryIdea> {
  return (
    await authorizedJson<{ ok: true; idea: DiscoveryIdea }>(
      `/api/studio/ideas/${ideaId}/replace`,
      accessToken,
      { method: "POST" },
    )
  ).idea;
}

export async function createProjectFromDiscoveryIdea(
  accessToken: string,
  ideaId: string,
  draft?: IdeaProjectDraft,
): Promise<{ project: ProjectRecord; idea: DiscoveryIdea }> {
  return authorizedJson<{ ok: true; project: ProjectRecord; idea: DiscoveryIdea }>(
    `/api/studio/ideas/${ideaId}/project`,
    accessToken,
    { method: "POST", ...(draft ? { body: draft } : {}) },
  );
}

export async function exportProjectBackup(accessToken: string, projectId: string): Promise<BackupBundle> {
  return (
    await authorizedJson<{ ok: true; bundle: BackupBundle }>(
      `/api/studio/projects/${projectId}/backup`,
      accessToken,
    )
  ).bundle;
}

export interface ImportedProjectBackup {
  project: ProjectRecord;
  warnings: string[];
}

export async function importProjectBackup(
  accessToken: string,
  bundle: BackupBundle,
): Promise<ImportedProjectBackup> {
  const response = await authorizedJson<{ ok: true; project: ProjectRecord; warnings?: string[] }>(
    "/api/studio/backups/import",
    accessToken,
    { method: "POST", body: bundle },
  );
  return { project: response.project, warnings: response.warnings ?? [] };
}

export async function listBrandRecipes(accessToken: string): Promise<BrandRecipe[]> {
  return (await authorizedJson<{ ok: true; brands: BrandRecipe[] }>("/api/studio/brands", accessToken)).brands;
}

export async function createBrandRecipe(
  accessToken: string,
  input: { name: string; colors?: Record<string, string>; fonts?: Record<string, string> },
): Promise<BrandRecipe> {
  return (
    await authorizedJson<{ ok: true; brand: BrandRecipe }>("/api/studio/brands", accessToken, {
      method: "POST",
      body: input,
    })
  ).brand;
}

export async function deleteBrandRecipe(accessToken: string, brandId: string): Promise<void> {
  await authorizedJson<{ ok: true }>(
    `/api/studio/brands/${encodeURIComponent(brandId)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function listProjectFormats(
  accessToken: string,
  projectId: string,
): Promise<FormatPlan[]> {
  return (
    await authorizedJson<{ ok: true; formats: FormatPlan[] }>(
      `/api/studio/projects/${projectId}/formats`,
      accessToken,
    )
  ).formats;
}

export async function listProjectLanguages(
  accessToken: string,
  projectId: string,
): Promise<LanguageVariant[]> {
  return (
    await authorizedJson<{ ok: true; languages: LanguageVariant[] }>(
      `/api/studio/projects/${projectId}/languages`,
      accessToken,
    )
  ).languages;
}

export async function planProjectFormat(
  accessToken: string,
  projectId: string,
  format: "vertical" | "square" | "horizontal",
): Promise<FormatPlan> {
  return (
    await authorizedJson<{ ok: true; format: FormatPlan }>(
      `/api/studio/projects/${projectId}/formats`,
      accessToken,
      { method: "POST", body: { format } },
    )
  ).format;
}

export async function createLanguageVariant(
  accessToken: string,
  projectId: string,
  language: string,
): Promise<LanguageVariant> {
  return (
    await authorizedJson<{ ok: true; variant: LanguageVariant }>(
      `/api/studio/projects/${projectId}/languages`,
      accessToken,
      { method: "POST", body: { language } },
    )
  ).variant;
}

export async function listTeam(accessToken: string): Promise<TeamMember[]> {
  return (await authorizedJson<{ ok: true; members: TeamMember[] }>("/api/studio/team", accessToken)).members;
}

export async function inviteTeamMember(
  accessToken: string,
  input: { email: string; role: TeamRole },
): Promise<TeamMember & { inviteToken: string; emailDelivery: InvitationEmailDelivery }> {
  const response = await authorizedJson<{
    ok: true;
    member: TeamMember & { inviteToken: string };
    emailDelivery: InvitationEmailDelivery;
  }>("/api/studio/team/invitations", accessToken, { method: "POST", body: input });
  return { ...response.member, emailDelivery: response.emailDelivery };
}

export async function acceptTeamInvitation(
  accessToken: string,
  token: string,
): Promise<{ workspaceOwnerId: string; member: TeamMember }> {
  return authorizedJson<{ ok: true; workspaceOwnerId: string; member: TeamMember }>(
    "/api/studio/team/accept",
    accessToken,
    { method: "POST", body: { token } },
  );
}

export async function revokeTeamMember(accessToken: string, memberId: string): Promise<void> {
  await authorizedJson<{ ok: true }>(
    `/api/studio/team/members/${encodeURIComponent(memberId)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function listProjectComments(
  accessToken: string,
  projectId: string,
): Promise<ProjectComment[]> {
  return (
    await authorizedJson<{ ok: true; comments: ProjectComment[] }>(
      `/api/studio/projects/${projectId}/comments`,
      accessToken,
    )
  ).comments;
}

export async function addProjectComment(
  accessToken: string,
  projectId: string,
  body: string,
): Promise<ProjectComment> {
  return (
    await authorizedJson<{ ok: true; comment: ProjectComment }>(
      `/api/studio/projects/${projectId}/comments`,
      accessToken,
      { method: "POST", body: { body } },
    )
  ).comment;
}

export async function getProjectApprovalState(
  accessToken: string,
  projectId: string,
): Promise<ProjectApprovalState> {
  return authorizedJson<ProjectApprovalState & { ok: true }>(
    `/api/studio/projects/${projectId}/approval`,
    accessToken,
  );
}

export async function approveProject(
  accessToken: string,
  projectId: string,
  fingerprint: string,
): Promise<ProjectApproval> {
  return (
    await authorizedJson<{ ok: true; approval: ProjectApproval }>(
      `/api/studio/projects/${projectId}/approval`,
      accessToken,
      { method: "POST", body: { fingerprint } },
    )
  ).approval;
}

export async function listPublications(accessToken: string): Promise<Publication[]> {
  return (
    await authorizedJson<{ ok: true; publications: Publication[] }>(
      "/api/studio/publications",
      accessToken,
    )
  ).publications;
}

export async function getPublicationAnalytics(
  accessToken: string,
  publicationId: string,
): Promise<AnalyticsObservation[]> {
  return (
    await authorizedJson<{ ok: true; analytics: AnalyticsObservation[] }>(
      `/api/studio/publications/${encodeURIComponent(publicationId)}/analytics`,
      accessToken,
    )
  ).analytics;
}

export async function listApiKeys(accessToken: string): Promise<ApiKeyView[]> {
  return (await authorizedJson<{ ok: true; keys: ApiKeyView[] }>("/api/studio/api-keys", accessToken)).keys;
}

export async function createApiKey(
  accessToken: string,
  input: { label: string; webhookUrl?: string },
): Promise<ApiKeyCreated> {
  return (
    await authorizedJson<{ ok: true; key: ApiKeyCreated }>("/api/studio/api-keys", accessToken, {
      method: "POST",
      body: input,
    })
  ).key;
}

export async function revokeApiKey(accessToken: string, keyId: string): Promise<void> {
  await authorizedJson<{ ok: true }>(
    `/api/studio/api-keys/${encodeURIComponent(keyId)}`,
    accessToken,
    { method: "DELETE" },
  );
}

export async function getLongFormEntitlement(
  accessToken: string,
  projectId: string,
): Promise<LongFormEntitlementResponse> {
  return authorizedJson<LongFormEntitlementResponse>(
    `/api/studio/projects/${projectId}/long-form/entitlement`,
    accessToken,
  );
}

export async function getLongFormPlan(
  accessToken: string,
  projectId: string,
): Promise<LongFormPlan | null> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan | null }>(
      `/api/studio/projects/${projectId}/long-form`,
      accessToken,
    )
  ).plan;
}

export async function planLongFormProject(
  accessToken: string,
  projectId: string,
  input: LongFormPlanInput,
): Promise<LongFormPlan> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan }>(
      `/api/studio/projects/${projectId}/long-form/plan`,
      accessToken,
      { method: "POST", body: input },
    )
  ).plan;
}

export async function approveLongFormOutline(
  accessToken: string,
  projectId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan }>(
      `/api/studio/projects/${projectId}/long-form/approve`,
      accessToken,
      { method: "POST", body: { planVersion } },
    )
  ).plan;
}

export async function generateLongFormChapter(
  accessToken: string,
  projectId: string,
  chapterId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan }>(
      `/api/studio/projects/${projectId}/long-form/chapters/${encodeURIComponent(chapterId)}/generate`,
      accessToken,
      { method: "POST", body: { planVersion } },
    )
  ).plan;
}

export async function reviewLongFormChapter(
  accessToken: string,
  projectId: string,
  chapterId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan }>(
      `/api/studio/projects/${projectId}/long-form/chapters/${encodeURIComponent(chapterId)}/review`,
      accessToken,
      { method: "POST", body: { planVersion } },
    )
  ).plan;
}

export async function assembleLongFormPlan(
  accessToken: string,
  projectId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  return (
    await authorizedJson<{ ok: true; plan: LongFormPlan }>(
      `/api/studio/projects/${projectId}/long-form/assemble`,
      accessToken,
      { method: "POST", body: { planVersion } },
    )
  ).plan;
}

export async function listPublishingAccounts(accessToken: string): Promise<PublishingAccount[]> {
  return (
    await authorizedJson<{ ok: true; accounts: PublishingAccount[] }>(
      "/api/studio/publishing/accounts",
      accessToken,
    )
  ).accounts;
}

export async function connectFakePublishingAccount(
  accessToken: string,
  displayName: string,
): Promise<PublishingAccount> {
  return (
    await authorizedJson<{ ok: true; account: PublishingAccount }>(
      "/api/studio/publishing/accounts",
      accessToken,
      { method: "POST", body: { displayName } },
    )
  ).account;
}

export async function getYouTubeConnectionStatus(accessToken: string): Promise<YouTubeConnectionStatus> {
  return authorizedJson<YouTubeConnectionStatus & { ok: true }>("/api/youtube/oauth/status", accessToken);
}

export async function startYouTubeConnection(
  accessToken: string,
): Promise<{ authorizationUrl: string; expiresAt: string }> {
  return authorizedJson<{ ok: true; authorizationUrl: string; expiresAt: string }>(
    "/api/youtube/oauth/start",
    accessToken,
    { method: "POST" },
  );
}

export async function disconnectYouTubeConnection(accessToken: string): Promise<{ revoked: boolean }> {
  return authorizedJson<{ ok: true; revoked: boolean }>("/api/youtube/oauth/disconnect", accessToken, {
    method: "POST",
  });
}

export async function draftPublication(
  accessToken: string,
  input: {
    projectId: string;
    accountId: string;
    title: string;
    description: string;
    visibility: "private" | "unlisted" | "public";
    scheduledAt: string;
    timezone: string;
  },
): Promise<Publication> {
  return (
    await authorizedJson<{ ok: true; publication: Publication }>("/api/studio/publications", accessToken, {
      method: "POST",
      body: input,
    })
  ).publication;
}

export async function updatePublicationDraft(
  accessToken: string,
  publicationId: string,
  input: PublicationDraftUpdate,
): Promise<Publication> {
  return (
    await authorizedJson<{ ok: true; publication: Publication }>(
      `/api/studio/publications/${encodeURIComponent(publicationId)}`,
      accessToken,
      { method: "PUT", body: input },
    )
  ).publication;
}

export async function cancelPublicationDraft(
  accessToken: string,
  publicationId: string,
): Promise<Publication> {
  return (
    await authorizedJson<{ ok: true; publication: Publication }>(
      `/api/studio/publications/${encodeURIComponent(publicationId)}`,
      accessToken,
      { method: "DELETE" },
    )
  ).publication;
}

export async function confirmPublication(
  accessToken: string,
  publicationId: string,
  expectedFingerprint: string,
): Promise<Publication> {
  return (
    await authorizedJson<{ ok: true; publication: Publication }>(
      `/api/studio/publications/${publicationId}/confirm`,
      accessToken,
      { method: "POST", body: { confirmed: true, expectedFingerprint } },
    )
  ).publication;
}

export interface PublicationReconciliationResult {
  publication: Publication;
  reconciled: "published" | "not-uploaded";
}

export async function reconcilePublication(
  accessToken: string,
  publicationId: string,
  confirmedNotUploaded = false,
  videoId?: string,
): Promise<PublicationReconciliationResult> {
  return authorizedJson<{ ok: true; publication: Publication; reconciled: "published" | "not-uploaded" }>(
    `/api/studio/publications/${encodeURIComponent(publicationId)}/reconcile`,
    accessToken,
    {
      method: "POST",
      body: { confirmedNotUploaded, ...(videoId ? { videoId } : {}) },
    },
  );
}

export async function releasePublicationVideo(
  accessToken: string,
  publicationId: string,
): Promise<Publication> {
  return (
    await authorizedJson<{ ok: true; publication: Publication }>(
      `/api/studio/publications/${encodeURIComponent(publicationId)}/release-video`,
      accessToken,
      { method: "POST" },
    )
  ).publication;
}

export async function listPublicationCandidates(
  accessToken: string,
  publicationId: string,
): Promise<PublicationCandidate[]> {
  return (
    await authorizedJson<{ ok: true; candidates: PublicationCandidate[] }>(
      `/api/studio/publications/${encodeURIComponent(publicationId)}/candidates`,
      accessToken,
    )
  ).candidates;
}

export async function listStudioTemplates(accessToken: string): Promise<StudioTemplate[]> {
  return (
    await authorizedJson<{ ok: true; templates: StudioTemplate[] }>("/api/studio/templates", accessToken)
  ).templates;
}

export async function createStudioTemplate(
  accessToken: string,
  projectId: string,
  name: string,
): Promise<StudioTemplate> {
  return (
    await authorizedJson<{ ok: true; template: StudioTemplate }>("/api/studio/templates", accessToken, {
      method: "POST",
      body: { projectId, name },
    })
  ).template;
}

export async function refreshStudioTemplate(
  accessToken: string,
  templateId: string,
  projectId: string,
): Promise<StudioTemplate> {
  return (
    await authorizedJson<{ ok: true; template: StudioTemplate }>(
      `/api/studio/templates/${encodeURIComponent(templateId)}`,
      accessToken,
      { method: "PUT", body: { projectId } },
    )
  ).template;
}

export async function applyStudioTemplate(accessToken: string, templateId: string): Promise<ProjectRecord> {
  return (
    await authorizedJson<{ ok: true; project: ProjectRecord }>(
      `/api/studio/templates/${templateId}/apply`,
      accessToken,
      { method: "POST" },
    )
  ).project;
}

export async function getBillingState(accessToken: string): Promise<BillingStateResponse> {
  return authorizedJson<BillingStateResponse>("/api/billing/subscription", accessToken);
}

export async function createBillingCheckout(
  accessToken: string,
  request: BillingCheckoutRequest,
): Promise<BillingCheckoutResponse> {
  return authorizedJson<BillingCheckoutResponse>("/api/billing/checkout", accessToken, {
    method: "POST",
    headers: { "Idempotency-Key": `checkout-${crypto.randomUUID()}` },
    body: request,
  });
}

export async function completeFakeBillingCheckout(
  accessToken: string,
  checkoutId: string,
): Promise<BillingStateResponse> {
  return authorizedJson<BillingStateResponse>(
    `/api/billing/fake-checkout/${checkoutId}/complete`,
    accessToken,
    { method: "POST" },
  );
}

export async function cancelBillingSubscription(accessToken: string): Promise<BillingCancelResponse> {
  return authorizedJson<BillingCancelResponse>("/api/billing/subscription/cancel", accessToken, {
    method: "POST",
  });
}

export async function getBillingPortalUrl(accessToken: string): Promise<BillingPortalResponse> {
  return authorizedJson<BillingPortalResponse>("/api/billing/portal", accessToken, {
    method: "POST",
  });
}

export async function listProjects(accessToken: string): Promise<ProjectSummary[]> {
  return (await authorizedJson<ProjectListResponse>("/api/projects", accessToken)).projects;
}

export async function createProject(
  accessToken: string,
  projectType: ProjectType,
  title: string,
  document: ProjectDocumentV2,
): Promise<ProjectRecord> {
  const body = await authorizedJson<ProjectResponse>("/api/projects", accessToken, {
    method: "POST",
    body: { projectType, title, document },
  });
  return body.project;
}

export async function getProject(accessToken: string, projectId: string): Promise<ProjectRecord> {
  return (await authorizedJson<ProjectResponse>(`/api/projects/${projectId}`, accessToken)).project;
}

export async function updateProject(
  accessToken: string,
  projectId: string,
  update: { title: string; document: ProjectDocumentV2; version: number },
): Promise<ProjectRecord> {
  const body = await authorizedJson<ProjectResponse>(`/api/projects/${projectId}`, accessToken, {
    method: "PUT",
    body: update,
  });
  return body.project;
}

export async function deleteProject(accessToken: string, projectId: string): Promise<string> {
  const body = await authorizedJson<ProjectDeletedResponse>(`/api/projects/${projectId}`, accessToken, {
    method: "DELETE",
  });
  return body.deletedId;
}

export async function listProjectRevisions(
  accessToken: string,
  projectId: string,
): Promise<ProjectRevisionSummary[]> {
  return (
    await authorizedJson<ProjectRevisionListResponse>(`/api/projects/${projectId}/revisions`, accessToken)
  ).revisions;
}

export async function getProjectCredits(
  accessToken: string,
  projectId: string,
): Promise<ProjectCreditSummary> {
  return (
    await authorizedJson<ProjectCreditResponse>(`/api/projects/${projectId}/credits`, accessToken)
  ).credits;
}

export async function proposeEditPlan(
  accessToken: string,
  projectId: string,
  request: EditPlanRequest,
): Promise<EditPlan> {
  return (
    await authorizedJson<EditPlanResponse>(`/api/projects/${projectId}/edit-plans`, accessToken, {
      method: "POST",
      body: request,
    })
  ).plan;
}

export async function getEditPlan(
  accessToken: string,
  projectId: string,
  planId: string,
): Promise<EditPlan> {
  return (
    await authorizedJson<EditPlanResponse>(`/api/projects/${projectId}/edit-plans/${planId}`, accessToken)
  ).plan;
}

export async function applyEditPlan(
  accessToken: string,
  projectId: string,
  planId: string,
  request: EditPlanApplyRequest,
): Promise<EditPlanApplyResponse> {
  return authorizedJson<EditPlanApplyResponse>(
    `/api/projects/${projectId}/edit-plans/${planId}/apply`,
    accessToken,
    { method: "POST", body: request },
  );
}

export async function discardEditPlan(
  accessToken: string,
  projectId: string,
  planId: string,
): Promise<void> {
  await authorizedJson<{ ok: true }>(`/api/projects/${projectId}/edit-plans/${planId}`, accessToken, {
    method: "DELETE",
  });
}

export async function restoreProjectRevision(
  accessToken: string,
  projectId: string,
  revision: number,
  version: number,
): Promise<ProjectRecord> {
  const body = await authorizedJson<ProjectRevisionRestoreResponse>(
    `/api/projects/${projectId}/revisions/${revision}/restore`,
    accessToken,
    { method: "POST", body: { version } },
  );
  return body.project;
}

export async function listProjectMedia(accessToken: string, projectId: string): Promise<MediaRecord[]> {
  return (await authorizedJson<{ ok: true; media: MediaRecord[] }>(`/api/projects/${projectId}/media`, accessToken))
    .media;
}

/** Measured, immutable footage sources for the project's review player. */
export async function listProjectFootage(
  accessToken: string,
  projectId: string,
): Promise<FootageSource[]> {
  return (
    await authorizedJson<{ ok: true; footage: FootageSource[] }>(
      `/api/projects/${projectId}/footage`,
      accessToken,
    )
  ).footage;
}

/** Null means no transcript has been produced; every other error is surfaced. */
export async function getFootageTranscript(
  accessToken: string,
  projectId: string,
  footageId: string,
): Promise<FootageTranscript | null> {
  try {
    return (
      await authorizedJson<FootageTranscriptResponse>(
        `/api/projects/${projectId}/footage/${footageId}/transcript`,
        accessToken,
      )
    ).transcript;
  } catch (error) {
    if (error instanceof AiRequestError && error.code === "TRANSCRIPT_NOT_FOUND") return null;
    throw error;
  }
}

export async function transcribeFootage(
  accessToken: string,
  projectId: string,
  footageId: string,
  idempotencyKey: string,
): Promise<TranscribeFootageResponse> {
  return authorizedJson<TranscribeFootageResponse>(
    `/api/projects/${projectId}/footage/${footageId}/transcribe`,
    accessToken,
    {
      method: "POST",
      body: {},
      headers: { "Idempotency-Key": idempotencyKey },
    },
  );
}

export async function correctFootageTranscript(
  accessToken: string,
  projectId: string,
  footageId: string,
  correction: TranscriptCorrectionInput,
  idempotencyKey: string,
): Promise<FootageTranscript> {
  return (
    await authorizedJson<FootageTranscriptResponse>(
      `/api/projects/${projectId}/footage/${footageId}/corrections`,
      accessToken,
      {
        method: "POST",
        body: correction,
        headers: { "Idempotency-Key": idempotencyKey },
      },
    )
  ).transcript;
}

export async function listFootageClipProposals(
  accessToken: string,
  projectId: string,
  footageId: string,
): Promise<ClipProposalListResponse> {
  return authorizedJson<ClipProposalListResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-proposals`,
    accessToken,
  );
}

export async function proposeFootageClips(
  accessToken: string,
  projectId: string,
  footageId: string,
  request: ClipProposalGenerationRequest,
  idempotencyKey: string,
): Promise<ClipProposalResponse> {
  return authorizedJson<ClipProposalResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-proposals`,
    accessToken,
    {
      method: "POST",
      body: request,
      headers: { "Idempotency-Key": idempotencyKey },
    },
  );
}

export async function listFootageClipExports(
  accessToken: string,
  projectId: string,
  footageId: string,
): Promise<ClipExportListResponse> {
  return authorizedJson<ClipExportListResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-exports`,
    accessToken,
  );
}

export async function exportFootageClip(
  accessToken: string,
  projectId: string,
  footageId: string,
  input: ClipExportCreateInput,
  idempotencyKey: string,
): Promise<ClipExportResponse> {
  return authorizedJson<ClipExportResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-exports`,
    accessToken,
    {
      method: "POST",
      body: input,
      headers: { "Idempotency-Key": idempotencyKey },
    },
  );
}

export async function exportFootageClipBatch(
  accessToken: string,
  projectId: string,
  footageId: string,
  input: ClipExportBatchInput,
  idempotencyKey: string,
): Promise<ClipExportBatchResponse> {
  return authorizedJson<ClipExportBatchResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-exports/batch`,
    accessToken,
    {
      method: "POST",
      body: input,
      headers: { "Idempotency-Key": idempotencyKey },
    },
  );
}

export async function getFootageClipExport(
  accessToken: string,
  projectId: string,
  footageId: string,
  exportId: string,
): Promise<ClipExportDetailResponse> {
  return authorizedJson<ClipExportDetailResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-exports/${exportId}`,
    accessToken,
  );
}

export async function getFootageClipExportPlayback(
  accessToken: string,
  projectId: string,
  footageId: string,
  exportId: string,
): Promise<ClipExportPlaybackResponse> {
  return authorizedJson<ClipExportPlaybackResponse>(
    `/api/projects/${projectId}/footage/${footageId}/clip-exports/${exportId}/playback`,
    accessToken,
  );
}

/** Every ready image this account owns, across its projects, newest first. */
export async function listReadyImages(accessToken: string): Promise<ReadyImageOption[]> {
  return (await authorizedJson<ReadyImagesResponse>("/api/media/images", accessToken)).images;
}

export interface MediaInitiation {
  media: MediaRecord;
  upload: MediaUploadTicket;
}

export async function listLipsyncExports(
  accessToken: string,
  projectId: string,
): Promise<{ exports: LipsyncExportRecord[]; usage: LipsyncUsageSummary }> {
  const body = await authorizedJson<{ ok: true; exports: LipsyncExportRecord[]; usage: LipsyncUsageSummary }>(
    `/api/projects/${projectId}/exports/lipsync`,
    accessToken,
  );
  return { exports: body.exports, usage: body.usage };
}

export async function submitLipsyncExport(
  accessToken: string,
  projectId: string,
  input: LipsyncExportInput,
): Promise<{ export: LipsyncExportRecord; media: MediaRecord | null; usage: LipsyncUsageSummary }> {
  return authorizedJson<{ ok: true; export: LipsyncExportRecord; media: MediaRecord | null; usage: LipsyncUsageSummary }>(
    `/api/projects/${projectId}/exports/lipsync`,
    accessToken,
    { method: "POST", body: input },
  );
}

export async function getLipsyncPlayback(
  accessToken: string,
  projectId: string,
  exportId: string,
): Promise<{ url: string; expiresAt: string; contentType: string; byteSize: number }> {
  const body = await authorizedJson<{
    ok: true;
    url: string;
    expiresAt: string;
    contentType: string;
    byteSize: number;
  }>(`/api/projects/${projectId}/exports/lipsync/${exportId}/url`, accessToken);
  return { url: body.url, expiresAt: body.expiresAt, contentType: body.contentType, byteSize: body.byteSize };
}

export async function deleteLipsyncExport(
  accessToken: string,
  projectId: string,
  exportId: string,
): Promise<string> {
  const body = await authorizedJson<{ ok: true; deletedId: string }>(
    `/api/projects/${projectId}/exports/lipsync/${exportId}`,
    accessToken,
    { method: "DELETE" },
  );
  return body.deletedId;
}

export async function listNarrationVoices(accessToken: string): Promise<NarrationVoiceCatalogResponse> {
  return authorizedJson<NarrationVoiceCatalogResponse>("/api/narration/voices", accessToken);
}

export async function getNarrationState(
  accessToken: string,
  projectId: string,
): Promise<NarrationStateResponse> {
  return authorizedJson<NarrationStateResponse>(`/api/projects/${projectId}/narration`, accessToken);
}

export async function generateNarration(
  accessToken: string,
  projectId: string,
  voiceModel: string,
): Promise<NarrationTrackResponse> {
  return authorizedJson<NarrationTrackResponse>(`/api/projects/${projectId}/narration`, accessToken, {
    method: "POST",
    body: { voiceModel },
  });
}

export async function attachAudioTrack(
  accessToken: string,
  projectId: string,
  kind: NarrationKind,
  mediaId: string,
): Promise<NarrationTrackResponse> {
  const path =
    kind === "music"
      ? `/api/projects/${projectId}/music`
      : `/api/projects/${projectId}/narration/upload`;
  return authorizedJson<NarrationTrackResponse>(path, accessToken, {
    method: "POST",
    body: { mediaId },
  });
}

export async function updateAudioSettings(
  accessToken: string,
  projectId: string,
  kind: NarrationKind,
  patch: AudioSettingsInput,
): Promise<NarrationTrackResponse> {
  return authorizedJson<NarrationTrackResponse>(`/api/projects/${projectId}/${kind}`, accessToken, {
    method: "PATCH",
    body: patch,
  });
}

export async function removeAudioTrack(
  accessToken: string,
  projectId: string,
  kind: NarrationKind,
): Promise<{ ok: true; track: NarrationTrackResponse["track"] }> {
  return authorizedJson(`/api/projects/${projectId}/${kind}`, accessToken, { method: "DELETE" });
}

/** Fetches preview audio bytes; a provider error is still JSON and becomes AiRequestError. */
export async function previewNarrationVoice(
  accessToken: string,
  projectId: string,
  voiceModel: string,
): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`/api/projects/${projectId}/narration/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ voiceModel }),
    });
  } catch {
    throw new AiRequestError("NETWORK_ERROR", "The StoryFrame development server could not be reached.", 0);
  }
  if (!response.ok) {
    const parsed = (await response.json().catch(() => null)) as AiErrorResponse | null;
    throw new AiRequestError(
      parsed?.error?.code ?? "HTTP_ERROR",
      parsed?.error?.message ?? `The server returned HTTP ${response.status}.`,
      response.status,
    );
  }
  return response.blob();
}

export async function initiateMediaUpload(
  accessToken: string,
  projectId: string,
  write: { kind: MediaRecord["kind"]; contentType: string; byteSize: number; sceneKey?: string },
): Promise<MediaInitiation> {
  const body = await authorizedJson<{ ok: true; media: MediaRecord; upload: MediaUploadTicket }>(
    `/api/projects/${projectId}/media`,
    accessToken,
    { method: "POST", body: write },
  );
  return { media: body.media, upload: body.upload };
}

export async function uploadMediaObject(ticket: MediaUploadTicket, file: File): Promise<void> {
  let response: Response;
  try {
    response = await fetch(ticket.url, {
      method: ticket.method,
      headers: ticket.headers,
      body: file,
    });
  } catch {
    throw new AiRequestError("NETWORK_ERROR", "The private upload endpoint could not be reached.", 0);
  }
  if (!response.ok) {
    throw new AiRequestError(
      "UPLOAD_FAILED",
      `The private upload failed with HTTP ${response.status}.`,
      response.status,
    );
  }
}

export async function completeMediaUpload(
  accessToken: string,
  projectId: string,
  mediaId: string,
): Promise<MediaRecord> {
  return (
    await authorizedJson<{ ok: true; media: MediaRecord }>(
      `/api/projects/${projectId}/media/${mediaId}/complete`,
      accessToken,
      { method: "POST", body: {} },
    )
  ).media;
}

export async function getMediaPlaybackUrl(
  accessToken: string,
  projectId: string,
  mediaId: string,
): Promise<MediaPlayback> {
  return authorizedJson<MediaPlayback & { ok: true }>(
    `/api/projects/${projectId}/media/${mediaId}/url`,
    accessToken,
  );
}

export async function attachMediaReference(
  accessToken: string,
  projectId: string,
  mediaId: string,
  reference: { refKind: "scene"; refId: string },
): Promise<MediaReferenceRecord> {
  return (
    await authorizedJson<{ ok: true; reference: MediaReferenceRecord }>(
      `/api/projects/${projectId}/media/${mediaId}/references`,
      accessToken,
      { method: "POST", body: reference },
    )
  ).reference;
}

export async function listMediaReferences(
  accessToken: string,
  projectId: string,
  mediaId: string,
): Promise<MediaReferenceRecord[]> {
  return (
    await authorizedJson<{ ok: true; references: MediaReferenceRecord[] }>(
      `/api/projects/${projectId}/media/${mediaId}/references`,
      accessToken,
    )
  ).references;
}

export async function deleteMediaReference(
  accessToken: string,
  projectId: string,
  mediaId: string,
  referenceId: string,
): Promise<string> {
  const body = await authorizedJson<{ ok: true; deletedId: string }>(
    `/api/projects/${projectId}/media/${mediaId}/references/${referenceId}`,
    accessToken,
    { method: "DELETE" },
  );
  return body.deletedId;
}

export async function deleteMediaRecord(
  accessToken: string,
  projectId: string,
  mediaId: string,
): Promise<string> {
  const body = await authorizedJson<{ ok: true; deletedId: string }>(
    `/api/projects/${projectId}/media/${mediaId}`,
    accessToken,
    { method: "DELETE" },
  );
  return body.deletedId;
}

export async function listImageModels(accessToken: string): Promise<ImageModelView[]> {
  return (await authorizedJson<ImageModelsResponse>("/api/image-models", accessToken)).models;
}

export async function getImageUsage(accessToken: string): Promise<ImageUsageResponse> {
  return authorizedJson<ImageUsageResponse>("/api/image-usage", accessToken);
}

export async function estimateImageGeneration(
  accessToken: string,
  projectId: string,
  input: ImageGenerationInput,
): Promise<ImageEstimate> {
  return (
    await authorizedJson<ImageEstimateResponse>(
      `/api/projects/${projectId}/image-generations/estimate`,
      accessToken,
      { method: "POST", body: input },
    )
  ).estimate;
}

export async function createImageGeneration(
  accessToken: string,
  projectId: string,
  input: ImageGenerationInput,
): Promise<ImageGenerationResponse> {
  return authorizedJson<ImageGenerationResponse>(`/api/projects/${projectId}/image-generations`, accessToken, {
    method: "POST",
    body: input,
  });
}

export async function settleImageGeneration(
  accessToken: string,
  projectId: string | null,
  generationId: string,
): Promise<ImageGenerationResponse> {
  // A deleted project leaves only the owner-scoped route able to reach the row.
  const path =
    projectId === null
      ? `/api/image-generations/${generationId}/settle`
      : `/api/projects/${projectId}/image-generations/${generationId}/settle`;
  return authorizedJson<ImageGenerationResponse>(path, accessToken, { method: "POST", body: {} });
}

export async function refreshImageGeneration(
  accessToken: string,
  projectId: string,
  generationId: string,
): Promise<ImageGenerationResponse> {
  return authorizedJson<ImageGenerationResponse>(
    `/api/projects/${projectId}/image-generations/${generationId}/refresh`,
    accessToken,
    { method: "POST", body: {} },
  );
}

export async function listImageGenerations(
  accessToken: string,
  projectId: string,
): Promise<ImageGenerationRecord[]> {
  return (
    await authorizedJson<ImageGenerationListResponse>(
      `/api/projects/${projectId}/image-generations`,
      accessToken,
    )
  ).generations;
}

export interface StockSearchQuery {
  query: string;
  type: StockType;
  sources: StockProvider[];
  page?: number;
}

export async function searchStock(
  accessToken: string,
  query: StockSearchQuery,
): Promise<StockSearchResponse> {
  const params = new URLSearchParams({
    q: query.query,
    type: query.type,
    sources: query.sources.join(","),
  });
  if (query.page !== undefined && query.page > 1) params.set("page", String(query.page));
  return authorizedJson<StockSearchResponse>(`/api/stock/search?${params.toString()}`, accessToken);
}

export async function importStockAsset(
  accessToken: string,
  projectId: string,
  request: StockImportRequest,
): Promise<StockImportResponse> {
  return authorizedJson<StockImportResponse>(`/api/projects/${projectId}/stock/import`, accessToken, {
    method: "POST",
    body: request,
  });
}

export async function exportProject(
  accessToken: string,
  projectId: string,
  title: string,
  document: ProjectDocumentV2,
): Promise<ProjectExportPayload> {
  const body = await authorizedJson<{ ok: true; export: ProjectExportPayload }>(
    `/api/projects/${projectId}/export`,
    accessToken,
    { method: "POST", body: { title, document } },
  );
  return body.export;
}

export async function listProjectSources(
  accessToken: string,
  projectId: string,
): Promise<SourceRecord[]> {
  return (
    await authorizedJson<SourcesResponse>(`/api/projects/${projectId}/sources`, accessToken)
  ).sources;
}

export async function createProjectSource(
  accessToken: string,
  projectId: string,
  write: { kind: SourceKind; title: string; url: string | null; excerpt: string | null },
): Promise<SourceRecord> {
  return (
    await authorizedJson<SourceResponse>(`/api/projects/${projectId}/sources`, accessToken, {
      method: "POST",
      body: write,
    })
  ).source;
}

export async function deleteProjectSource(
  accessToken: string,
  projectId: string,
  sourceId: string,
): Promise<string> {
  return (
    await authorizedJson<{ ok: true; deletedId: string }>(
      `/api/projects/${projectId}/sources/${sourceId}`,
      accessToken,
      { method: "DELETE" },
    )
  ).deletedId;
}

export async function listProjectProposals(
  accessToken: string,
  projectId: string,
): Promise<GenerationProposalRecord[]> {
  return (
    await authorizedJson<{ ok: true; proposals: GenerationProposalRecord[] }>(
      `/api/projects/${projectId}/proposals`,
      accessToken,
    )
  ).proposals;
}

export async function getPlanningAttemptStatus(
  accessToken: string,
  projectId: string,
): Promise<PlanningAttemptStatusResponse> {
  return authorizedJson<PlanningAttemptStatusResponse>(
    `/api/projects/${projectId}/planning/status`,
    accessToken,
  );
}

export async function generatePlanningProposal(
  accessToken: string,
  projectId: string,
  request: PlanningStartRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<GenerationProposalRecord> {
  return (
    await authorizedJson<{ ok: true; proposal: GenerationProposalRecord }>(
      `/api/projects/${projectId}/planning`,
      accessToken,
      { method: "POST", body: request, headers: { "Idempotency-Key": idempotencyKey }, signal },
    )
  ).proposal;
}

export async function deletePlanningProposal(
  accessToken: string,
  projectId: string,
  proposalId: string,
): Promise<string> {
  return (
    await authorizedJson<{ ok: true; deletedId: string }>(
      `/api/projects/${projectId}/proposals/${proposalId}`,
      accessToken,
      { method: "DELETE" },
    )
  ).deletedId;
}

export async function acceptPlanningProposal(
  accessToken: string,
  projectId: string,
  proposalId: string,
): Promise<PlanningAcceptedResponse> {
  return authorizedJson<PlanningAcceptedResponse>(
    `/api/projects/${projectId}/proposals/${proposalId}/accept`,
    accessToken,
    { method: "POST", body: {} },
  );
}

export async function rejectPlanningProposal(
  accessToken: string,
  projectId: string,
  proposalId: string,
): Promise<GenerationProposalRecord> {
  return (
    await authorizedJson<{ ok: true; proposal: GenerationProposalRecord }>(
      `/api/projects/${projectId}/proposals/${proposalId}`,
      accessToken,
      { method: "PATCH", body: { status: "rejected" } },
    )
  ).proposal;
}

export async function listVideoExports(
  accessToken: string,
  projectId: string,
): Promise<VideoExportsResponse> {
  return authorizedJson<VideoExportsResponse>(`/api/projects/${projectId}/exports/video`, accessToken);
}

/** The key makes a double click or a retried submit return the same paid export. */
export async function submitVideoExport(
  accessToken: string,
  projectId: string,
  projectRevision: number,
  idempotencyKey: string,
): Promise<VideoExportResponse> {
  return authorizedJson<VideoExportResponse>(`/api/projects/${projectId}/exports/video`, accessToken, {
    method: "POST",
    body: { projectRevision },
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function deleteVideoExport(
  accessToken: string,
  projectId: string,
  exportId: string,
): Promise<string> {
  const body = await authorizedJson<{ ok: true; deletedId: string }>(
    `/api/projects/${projectId}/exports/video/${exportId}`,
    accessToken,
    { method: "DELETE" },
  );
  return body.deletedId;
}

/** A short-lived URL for our own stored MP4, never the provider's copy. */
export async function getVideoExportPlayback(
  accessToken: string,
  projectId: string,
  exportId: string,
): Promise<VideoExportUrlResponse> {
  return authorizedJson<VideoExportUrlResponse>(
    `/api/projects/${projectId}/exports/video/${exportId}/url`,
    accessToken,
  );
}

// ---- Phase 11: product catalog and grounded ad concepts ---------------------

export async function listProducts(accessToken: string): Promise<ProductRecord[]> {
  return (await authorizedJson<ProductListResponse>("/api/products", accessToken)).products;
}

export async function createProduct(accessToken: string, write: ProductWrite): Promise<ProductRecord> {
  return (
    await authorizedJson<ProductResponse>("/api/products", accessToken, {
      method: "POST",
      body: write,
    })
  ).product;
}

export async function updateProduct(
  accessToken: string,
  productId: string,
  patch: ProductPatch,
): Promise<ProductRecord> {
  return (
    await authorizedJson<ProductResponse>(`/api/products/${productId}`, accessToken, {
      method: "PATCH",
      body: patch,
    })
  ).product;
}

export async function deleteProduct(accessToken: string, productId: string): Promise<string> {
  return (
    await authorizedJson<{ ok: true; deletedId: string }>(`/api/products/${productId}`, accessToken, {
      method: "DELETE",
    })
  ).deletedId;
}

export async function listCampaigns(
  accessToken: string,
  productId?: string,
): Promise<CampaignRecord[]> {
  const query = productId ? `?productId=${encodeURIComponent(productId)}` : "";
  return (await authorizedJson<CampaignListResponse>(`/api/campaigns${query}`, accessToken)).campaigns;
}

export async function createCampaign(
  accessToken: string,
  write: CampaignWrite,
): Promise<CampaignRecord> {
  return (
    await authorizedJson<CampaignResponse>("/api/campaigns", accessToken, {
      method: "POST",
      body: write,
    })
  ).campaign;
}

export async function updateCampaign(
  accessToken: string,
  campaignId: string,
  patch: CampaignPatch,
): Promise<CampaignRecord> {
  return (
    await authorizedJson<CampaignResponse>(`/api/campaigns/${campaignId}`, accessToken, {
      method: "PATCH",
      body: patch,
    })
  ).campaign;
}

export async function deleteCampaign(accessToken: string, campaignId: string): Promise<string> {
  return (
    await authorizedJson<{ ok: true; deletedId: string }>(`/api/campaigns/${campaignId}`, accessToken, {
      method: "DELETE",
    })
  ).deletedId;
}

export async function listAdConceptSets(
  accessToken: string,
  productId?: string,
): Promise<ProductAdConceptRecord[]> {
  const query = productId ? `?productId=${encodeURIComponent(productId)}` : "";
  return (await authorizedJson<AdConceptListResponse>(`/api/ad-concepts${query}`, accessToken)).conceptSets;
}

/** The key makes a retried click return the same paid generation. */
export async function generateAdConcepts(
  accessToken: string,
  productId: string,
  campaignId: string,
  idempotencyKey: string,
): Promise<ProductAdConceptRecord> {
  return (
    await authorizedJson<AdConceptResponse>(`/api/products/${productId}/ad-concepts`, accessToken, {
      method: "POST",
      body: { campaignId },
      headers: { "Idempotency-Key": idempotencyKey },
    })
  ).conceptSet;
}

export async function selectAdConcept(
  accessToken: string,
  conceptSetId: string,
  index: number,
): Promise<ProductAdConceptRecord> {
  return (
    await authorizedJson<AdConceptResponse>(`/api/ad-concepts/${conceptSetId}/select`, accessToken, {
      method: "POST",
      body: { index },
    })
  ).conceptSet;
}

/** Saves the selected manifest's scenes into the campaign's project. */
export async function applyAdConceptToProject(
  accessToken: string,
  conceptSetId: string,
): Promise<AdConceptProjectResponse> {
  return authorizedJson<AdConceptProjectResponse>(`/api/ad-concepts/${conceptSetId}/project`, accessToken, {
    method: "POST",
    body: {},
  });
}

/** Queues the selected concept's three hooks against one applied revision. */
export async function exportAdConceptVariants(
  accessToken: string,
  conceptSetId: string,
  projectRevision: number,
  idempotencyKey: string,
): Promise<AdConceptVariantsResponse> {
  return authorizedJson<AdConceptVariantsResponse>(
    `/api/ad-concepts/${conceptSetId}/variants`,
    accessToken,
    {
      method: "POST",
      body: { projectRevision },
      headers: { "Idempotency-Key": idempotencyKey },
    },
  );
}

export async function downloadAccountExport(
  accessToken: string,
): Promise<{ blob: Blob; filename: string }> {
  let response: Response;
  try {
    response = await fetch("/api/account/export", {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
  } catch {
    throw new AiRequestError("NETWORK_ERROR", "The StoryFrame server could not be reached.", 0);
  }

  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const parsed = payload as AiErrorResponse | null;
    throw new AiRequestError(
      parsed?.error?.code ?? "ACCOUNT_EXPORT_FAILED",
      parsed?.error?.message ?? `The account export could not be downloaded (HTTP ${response.status}).`,
      response.status,
    );
  }

  const disposition = response.headers.get("Content-Disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "storyframe-account-export.json";
  return { blob: await response.blob(), filename: name };
}

/** Irreversibly deletes the signed-in account after the server verifies the phrase. */
export async function deleteAccount(
  accessToken: string,
  confirmation: string,
): Promise<AccountDeleteResponse> {
  return authorizedJson<AccountDeleteResponse>("/api/account/delete", accessToken, {
    method: "POST",
    body: { confirmation },
  });
}

export interface AiTestOutcome {
  result: AiTestSuccess;
  /** False when the server returned the reply but could not record its usage. */
  usageRecorded: boolean;
}

export async function runModelTest(
  accessToken: string,
  model: string,
  prompt: string,
  idempotencyKey: string,
): Promise<AiTestOutcome> {
  const { body, headers } = await requestJson<AiTestSuccess>("/api/ai/test", {
    method: "POST",
    headers: {
      ...(accessToken.trim() ? { Authorization: `Bearer ${accessToken.trim()}` } : {}),
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ model, prompt }),
  });

  return { result: body, usageRecorded: headers.get("X-Storyframe-Usage") !== "unrecorded" };
}
