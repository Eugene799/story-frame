import { useEffect, useMemo, useState } from "react";
import type { ProjectRecord, ProjectSummary } from "../../shared/project-contract";
import { SHORT_FORM_MAX_SECONDS, SHORT_FORM_MIN_SECONDS } from "../../shared/studio-contract";
import type {
  AnalyticsObservation,
  ApiKeyCreated,
  ApiKeyView,
  BackupBundle,
  BrandRecipe,
  DiscoveryAccountView,
  DiscoveryEvidence,
  DiscoveryFormat,
  DiscoveryIdea,
  DiscoveryPreferences,
  DiscoveryStateResponse,
  FormatPlan,
  IdeaProjectDraft,
  LanguageVariant,
  Publication,
  PublicationCandidate,
  PublishingAccount,
  StudioTemplate,
  TeamMember,
  TeamRole,
  YouTubeConnectionStatus,
} from "../../shared/studio-contract";
import {
  AiRequestError,
  acceptTeamInvitation,
  applyStudioTemplate,
  cancelPublicationDraft,
  confirmPublication,
  connectFakePublishingAccount,
  createApiKey,
  createBrandRecipe,
  createLanguageVariant,
  createProjectFromDiscoveryIdea,
  createStudioTemplate,
  deleteBrandRecipe,
  disconnectYouTubeConnection,
  draftPublication,
  exportProjectBackup,
  feedbackDiscoveryIdea,
  getDiscovery,
  getPublicationAnalytics,
  getSavedIdeas,
  getYouTubeConnectionStatus,
  importProjectBackup,
  inviteTeamMember,
  listApiKeys,
  listBrandRecipes,
  listProjectFormats,
  listProjectLanguages,
  listProjects,
  listPublicationCandidates,
  listPublications,
  listPublishingAccounts,
  listStudioTemplates,
  listTeam,
  planProjectFormat,
  putDiscoveryPreferences,
  reconcilePublication,
  refreshDiscovery,
  refreshStudioTemplate,
  releasePublicationVideo,
  replaceDiscoveryIdea,
  revokeApiKey,
  revokeTeamMember,
  startYouTubeConnection,
  updatePublicationDraft,
} from "../api";
import type { PublicationReconciliationResult } from "../api";

interface StudioPanelProps {
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
  onProjectCreated?: (project: ProjectRecord) => void;
  /** How often an ambiguous publication re-reads while the server sweeps. */
  publicationPollMs?: number;
}

/** The server sweep is the clock; this only keeps the tab in step with it. */
const DEFAULT_PUBLICATION_POLL_MS = 10_000;

const TERMINAL_RECONCILIATION_ACTIONS: Record<
  NonNullable<Publication["reconcileTerminalReason"]>,
  string
> = {
  reauth: "Reconnect YouTube, then reconcile",
  connect: "Connect a YouTube channel, then reconcile",
  "channel-changed": "Reconnect the YouTube channel that received this upload, then reconcile",
  multiple: "Choose the matching video below, then attach it",
};

function reconciliationStateText(item: Publication): string {
  if (item.reconcilePausedAt) {
    return `Automatic checks are paused because you released the linked video ${new Date(
      item.reconcilePausedAt,
    ).toLocaleString()}. Reconcile with the matching upload or attach a video below when you are ready. It stays ambiguous so a retry cannot duplicate the upload.`;
  }
  const terminalAction = item.reconcileTerminalReason
    ? TERMINAL_RECONCILIATION_ACTIONS[item.reconcileTerminalReason]
    : null;
  if (terminalAction) {
    const attempts =
      item.reconcileAttempts > 0
        ? ` after ${item.reconcileAttempts} check${item.reconcileAttempts === 1 ? "" : "s"}`
        : "";
    const notified = item.reconcileNotifiedAt
      ? ` The owner was also notified by email ${new Date(item.reconcileNotifiedAt).toLocaleString()}.`
      : "";
    return `Automatic reconciliation stopped${attempts}. ${terminalAction}. It stays ambiguous so a retry cannot duplicate the upload.${notified}`;
  }
  if (item.reconcileNotifiedAt) {
    const attempts =
      item.reconcileAttempts > 0
        ? ` after ${item.reconcileAttempts} check${item.reconcileAttempts === 1 ? "" : "s"}`
        : "";
    return `Automatic reconciliation stopped${attempts}; the owner was notified ${new Date(
      item.reconcileNotifiedAt,
    ).toLocaleString()}.`;
  }
  const next = item.reconcileNextAttemptAt
    ? `Next check ${new Date(item.reconcileNextAttemptAt).toLocaleString()}.`
    : "No next check is scheduled.";
  return `Automatic checks: ${item.reconcileAttempts}. ${next}`;
}

type Tab = "discover" | "brands" | "project" | "publishing" | "team" | "developer" | "templates";

type ReconciliationView = {
  publicationId: string;
  kind: "resolved" | "pending" | "retry" | "multiple" | "not-found" | "error";
  message: string;
};

const EMPTY_PREFERENCES: DiscoveryPreferences = {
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

function toError(cause: unknown): AiRequestError {
  if (cause instanceof AiRequestError) return cause;
  return new AiRequestError(
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : "The studio request could not be completed.",
    0,
  );
}

function refreshBlocked(discovery: DiscoveryStateResponse): boolean {
  if (!discovery.quota) return false;
  if (discovery.savedBatch) {
    return (
      !discovery.quota.canRefreshSaved ||
      (discovery.account !== null && discovery.account.refreshesUsed >= discovery.account.refreshesLimit)
    );
  }
  if (!discovery.quota.canRefresh) return true;
  if (discovery.account === null) return false;
  if (
    discovery.account.batchesUsed >= discovery.account.batchesLimit ||
    discovery.account.searchInFlight
  ) {
    return true;
  }
  return discovery.account.nextBatchAt !== null && Date.parse(discovery.account.nextBatchAt) > Date.now();
}

/**
 * A new batch built from stored evidence makes no provider call, so only the
 * fallback search (no saved batch) is gated by the discovery quota.
 */
function ideasBlocked(discovery: DiscoveryStateResponse): boolean {
  return discovery.savedBatch ? false : refreshBlocked(discovery);
}

function accountText(account: DiscoveryAccountView): string {
  const next =
    account.nextBatchAt === null
      ? ""
      : ` Next batch at ${new Date(account.nextBatchAt).toLocaleString()}.`;
  const inFlight = account.searchInFlight ? " A discovery search is in flight." : "";
  return ` Account today: ${account.batchesUsed}/${account.batchesLimit} batches, ${account.refreshesUsed}/${account.refreshesLimit} refreshes.${next}${inFlight}`;
}

function quotaText(discovery: DiscoveryStateResponse): string {
  const quota = discovery.quota;
  if (quota.status === "demo") return "Demo discovery: live YouTube quota is not used.";
  if (quota.status === "unavailable") {
    return "YouTube quota status is unavailable; refresh is disabled until it can be read.";
  }
  const usage = quota.buckets
    .map((bucket) => `${bucket.bucket === "search" ? "searches" : "units"} ${bucket.used}/${bucket.limit}`)
    .join(", ");
  const base = `YouTube quota today (Pacific): ${usage}.`;
  const account = discovery.account === null ? "" : accountText(discovery.account);
  if (!refreshBlocked(discovery)) return `${base}${account}`;
  const cost = discovery.savedBatch ? quota.refreshCost : quota.batchCost;
  const costText = discovery.savedBatch
    ? `A saved-evidence refresh needs ${cost.units} data unit`
    : `The next batch needs ${cost.search} search and ${cost.units} units`;
  return `${base}${account} ${costText}, so refresh will be refused until the limit resets.`;
}

function seconds(idea: DiscoveryIdea): string {
  if (idea.format === "short") return `${idea.durationSeconds}s`;
  return `${Math.round(idea.durationSeconds / 60)} min`;
}

/** Client-side filters over the cards that are already loaded. */
type IdeaFilters = {
  keyword: string;
  duration: "all" | "short" | "long";
  region: string;
  language: string;
  goal: string;
  evidence: "all" | "demo" | "none";
};

const EMPTY_IDEA_FILTERS: IdeaFilters = {
  keyword: "",
  duration: "all",
  region: "all",
  language: "all",
  goal: "all",
  evidence: "all",
};

/** The editable summary shown before a card is allowed to create a project. */
type IdeaProjectForm = {
  idea: DiscoveryIdea;
  title: string;
  topic: string;
  audience: string;
  goal: string;
  tone: string;
  durationSeconds: string;
  summary: string;
  outline: string;
};

/**
 * What the cited sources currently mean for the card: how many are still
 * present and unexpired, so a card cannot imply a current signal from a stale
 * or missing source.
 */
function evidenceStatus(
  idea: DiscoveryIdea,
  byId: Map<string, DiscoveryEvidence>,
  now: number,
): string {
  if (idea.evidenceIds.length === 0) return "No evidence linked";
  const label = idea.evidenceClass === "demo" ? "Demo evidence" : "Evidence";
  const cited = idea.evidenceIds.map((id) => byId.get(id));
  const current = cited.filter(
    (item): item is DiscoveryEvidence => item !== undefined && Date.parse(item.expiresAt) > now,
  ).length;
  const total = idea.evidenceIds.length;
  if (current === total) return `${label} · ${current}/${total} sources current`;
  const missing = cited.filter((item) => !item).length;
  const expired = total - current - missing;
  const reasons = [expired > 0 ? `${expired} expired` : "", missing > 0 ? `${missing} unavailable` : ""]
    .filter(Boolean)
    .join(", ");
  return `${label} · ${current}/${total} sources current (${reasons})`;
}

function youTubeReturnFromLocation(): { result: string; reason: string | null } | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const result = params.get("youtube");
  return result ? { result, reason: params.get("reason") } : null;
}

function invitationFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("invite");
}

export function StudioPanel({
  getAccessToken,
  onBusyChange,
  onProjectCreated,
  publicationPollMs = DEFAULT_PUBLICATION_POLL_MS,
}: StudioPanelProps) {
  const youTubeReturn = useMemo(youTubeReturnFromLocation, []);
  const inviteLinkToken = useMemo(invitationFromLocation, []);
  const [tab, setTab] = useState<Tab>(
    youTubeReturn ? "publishing" : inviteLinkToken ? "team" : "discover",
  );
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [error, setError] = useState<AiRequestError | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [discovery, setDiscovery] = useState<DiscoveryStateResponse | null>(null);
  const [savedIdeas, setSavedIdeas] = useState<DiscoveryIdea[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  const [ideaFilters, setIdeaFilters] = useState<IdeaFilters>(EMPTY_IDEA_FILTERS);
  const [format, setFormat] = useState<DiscoveryFormat>("short");
  const [editingPreferences, setEditingPreferences] = useState(false);
  const [preferences, setPreferences] = useState<DiscoveryPreferences>(EMPTY_PREFERENCES);
  const [projectDraft, setProjectDraft] = useState<IdeaProjectForm | null>(null);

  const [brands, setBrands] = useState<BrandRecipe[]>([]);
  const [brandName, setBrandName] = useState("House style");
  const [brandAccent, setBrandAccent] = useState("#ff9900");

  const [formatPlans, setFormatPlans] = useState<FormatPlan[]>([]);
  const [languageVariant, setLanguageVariant] = useState<LanguageVariant | null>(null);
  const [languageVariants, setLanguageVariants] = useState<LanguageVariant[]>([]);
  const [language, setLanguage] = useState("es");
  const [backup, setBackup] = useState<BackupBundle | null>(null);
  const [backupText, setBackupText] = useState("");

  const [accounts, setAccounts] = useState<PublishingAccount[]>([]);
  const [accountName, setAccountName] = useState("Fake channel");
  const [publication, setPublication] = useState<Publication | null>(null);
  const [publishTitle, setPublishTitle] = useState("New video");
  const [visibility, setVisibility] = useState<"private" | "unlisted" | "public">("private");
  const [scheduledAt, setScheduledAt] = useState("2027-01-01T12:00:00.000Z");

  const [templates, setTemplates] = useState<StudioTemplate[]>([]);
  const [templateName, setTemplateName] = useState("Reusable opening");

  const [members, setMembers] = useState<TeamMember[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<TeamRole>("reviewer");
  const [invitationToken, setInvitationToken] = useState<string | null>(null);
  const [acceptToken, setAcceptToken] = useState(inviteLinkToken ?? "");

  const [apiKeys, setApiKeys] = useState<ApiKeyView[]>([]);
  const [keyLabel, setKeyLabel] = useState("External client");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [createdKey, setCreatedKey] = useState<ApiKeyCreated | null>(null);

  const [publications, setPublications] = useState<Publication[]>([]);
  const [reconciliationBusyId, setReconciliationBusyId] = useState<string | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationView | null>(null);
  const [candidateState, setCandidateState] = useState<{
    publicationId: string;
    items: PublicationCandidate[];
  } | null>(null);
  const [candidateBusyId, setCandidateBusyId] = useState<string | null>(null);
  const [releaseBusyId, setReleaseBusyId] = useState<string | null>(null);
  const [releaseConfirmId, setReleaseConfirmId] = useState<string | null>(null);
  const [editingPublicationId, setEditingPublicationId] = useState<string | null>(null);
  const [editDraftTitle, setEditDraftTitle] = useState("");
  const [editDraftVisibility, setEditDraftVisibility] = useState<Publication["visibility"]>("private");
  const [editDraftScheduledAt, setEditDraftScheduledAt] = useState("");
  const [editDraftTimezone, setEditDraftTimezone] = useState("UTC");
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [videoPick, setVideoPick] = useState("");
  const [analytics, setAnalytics] = useState<{
    publication: Publication;
    observations: AnalyticsObservation[];
  } | null>(null);
  const [youtubeStatus, setYouTubeStatus] = useState<YouTubeConnectionStatus | null>(null);
  const [youtubeError, setYouTubeError] = useState<string | null>(null);
  const [youtubeBusy, setYouTubeBusy] = useState(false);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );
  const activeFormatPlan = formatPlans[0] ?? null;
  const editingDraft =
    publication && publication.id === editingPublicationId && publication.status === "draft"
      ? publication
      : null;

  const evidenceById = useMemo(
    () => new Map((discovery?.evidence ?? []).map((item) => [item.id, item])),
    [discovery],
  );
  const filterOptions = useMemo(() => {
    const regions = new Set<string>();
    const languages = new Set<string>();
    const goals = new Set<string>();
    for (const idea of discovery?.ideas ?? []) {
      if (idea.contentGoal) goals.add(idea.contentGoal);
      for (const id of idea.evidenceIds) {
        const source = evidenceById.get(id);
        if (!source) continue;
        if (source.region) regions.add(source.region);
        if (source.language) languages.add(source.language);
      }
    }
    return {
      regions: [...regions].sort(),
      languages: [...languages].sort(),
      goals: [...goals].sort(),
    };
  }, [discovery, evidenceById]);
  const filteredIdeas = useMemo(() => {
    const keyword = ideaFilters.keyword.trim().toLowerCase();
    return (discovery?.ideas ?? []).filter((idea) => {
      if (keyword) {
        const haystack = `${idea.title} ${idea.hook} ${idea.angle} ${idea.audienceFit ?? ""}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (ideaFilters.duration === "short" && idea.durationSeconds > 60) return false;
      if (ideaFilters.duration === "long" && idea.durationSeconds <= 60) return false;
      if (ideaFilters.goal !== "all" && idea.contentGoal !== ideaFilters.goal) return false;
      if (ideaFilters.evidence !== "all" && idea.evidenceClass !== ideaFilters.evidence) return false;
      if (ideaFilters.region !== "all" || ideaFilters.language !== "all") {
        const matches = idea.evidenceIds.some((id) => {
          const source = evidenceById.get(id);
          if (!source) return false;
          if (ideaFilters.region !== "all" && source.region !== ideaFilters.region) return false;
          if (ideaFilters.language !== "all" && source.language !== ideaFilters.language) return false;
          return true;
        });
        if (!matches) return false;
      }
      return true;
    });
  }, [discovery, ideaFilters, evidenceById]);
  const filtersActive = ideaFilters.keyword.trim() !== "" ||
    ideaFilters.duration !== "all" ||
    ideaFilters.region !== "all" ||
    ideaFilters.language !== "all" ||
    ideaFilters.goal !== "all" ||
    ideaFilters.evidence !== "all";

  async function withBusy(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      await work();
    } catch (cause) {
      setError(toError(cause));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  async function loadDiscovery(nextFormat = format) {
    const token = await getAccessToken();
    const state = await getDiscovery(token, nextFormat);
    setDiscovery(state);
    if (state.preferences) setPreferences(state.preferences);
    if (!state.preferences) setEditingPreferences(true);
  }

  useEffect(() => {
    if (!youTubeReturn && !inviteLinkToken) return;
    if (youTubeReturn) {
      void loadPublishing();
      if (youTubeReturn.result === "connected") {
        setNotice("YouTube authorization returned. Checking the connected channel...");
      } else {
        setNotice(
          `YouTube connection did not complete${youTubeReturn.reason ? ` (${youTubeReturn.reason})` : ""}.`,
        );
      }
      void loadYouTubeStatus();
    }
    if (inviteLinkToken) {
      void loadTeam();
      setNotice("Invitation link loaded. Sign in with the invited email, then accept it below.");
    }
    const params = new URLSearchParams(window.location.search);
    params.delete("youtube");
    params.delete("reason");
    params.delete("invite");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
    // One-time result queries are consumed after the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = await getAccessToken();
        const [list, state] = await Promise.all([listProjects(token), getDiscovery(token, "short")]);
        if (!active) return;
        setProjects(list);
        setSelectedProjectId((current) => current || list[0]?.id || "");
        setDiscovery(state);
        if (state.preferences) setPreferences(state.preferences);
        else setEditingPreferences(true);
      } catch (cause) {
        if (active) setError(toError(cause));
      }
    })();
    return () => {
      active = false;
    };
    // The panel loads once; later refreshes follow explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function switchFormat(next: DiscoveryFormat) {
    setFormat(next);
    await withBusy(async () => loadDiscovery(next));
  }

  async function savePreferences() {
    await withBusy(async () => {
      const token = await getAccessToken();
      await putDiscoveryPreferences(token, preferences);
      // Saving must not spend quota, even when the old batch is invalid. Reload
      // the read-only state and leave generation to the explicit action.
      await loadDiscovery();
      setEditingPreferences(false);
      setNotice("Preferences saved. No batch was generated; use New ideas when ready.");
    });
  }

  async function loadSaved() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setSavedIdeas(await getSavedIdeas(token));
      setShowSaved(true);
    });
  }

  async function refreshCards(action: "ideas" | "evidence") {
    await withBusy(async () => {
      const token = await getAccessToken();
      const state = await refreshDiscovery(token, format, action);
      setDiscovery(state);
      setNotice(
        action === "ideas"
          ? "New ideas generated from the saved trend data. The sources are unchanged; use Update trend data to re-read them."
          : `Trend data updated from ${state.evidence.length} saved source${state.evidence.length === 1 ? "" : "s"}. Your cards are unchanged; use New ideas to build the next batch.`,
      );
    });
  }

  async function handleFeedback(idea: DiscoveryIdea, action: "save" | "not_relevant") {
    await withBusy(async () => {
      const token = await getAccessToken();
      await feedbackDiscoveryIdea(token, idea.id, { action });
      await loadDiscovery();
    });
  }

  async function handleReplace(idea: DiscoveryIdea) {
    await withBusy(async () => {
      const token = await getAccessToken();
      await replaceDiscoveryIdea(token, idea.id);
      await loadDiscovery();
    });
  }

  /** Opening the summary creates nothing; only the accepted form does. */
  function reviewProject(idea: DiscoveryIdea) {
    setProjectDraft({
      idea,
      title: idea.title,
      topic: idea.title,
      audience: preferences.audience,
      goal: idea.contentGoal || preferences.contentGoal,
      tone: preferences.tone,
      durationSeconds: String(idea.durationSeconds),
      summary: idea.angle,
      outline: idea.outline.join("\n"),
    });
    setNotice(null);
  }

  async function confirmProject() {
    if (!projectDraft) return;
    const draft: IdeaProjectDraft = {
      title: projectDraft.title.trim(),
      topic: projectDraft.topic.trim(),
      audience: projectDraft.audience.trim(),
      goal: projectDraft.goal.trim(),
      tone: projectDraft.tone.trim(),
      durationSeconds: Number(projectDraft.durationSeconds),
      summary: projectDraft.summary.trim(),
      outline: projectDraft.outline
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    };
    if (draft.title.length === 0 || draft.topic.length === 0 || draft.outline.length === 0) {
      setError(
        new AiRequestError(
          "INVALID_PROJECT_SUMMARY",
          "A project title, topic, and at least one outline scene are required.",
          400,
        ),
      );
      return;
    }
    if (!Number.isInteger(draft.durationSeconds) || draft.durationSeconds < 15 || draft.durationSeconds > 3600) {
      setError(
        new AiRequestError(
          "INVALID_PROJECT_SUMMARY",
          "Duration must be a whole number from 15 to 3600 seconds.",
          400,
        ),
      );
      return;
    }
    const idea = projectDraft.idea;
    await withBusy(async () => {
      const token = await getAccessToken();
      const created = await createProjectFromDiscoveryIdea(token, idea.id, draft);
      setProjectDraft(null);
      setNotice(`Created "${created.project.title}". No image, narration, or render job was started.`);
      onProjectCreated?.(created.project);
    });
  }

  async function createBrand() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const brand = await createBrandRecipe(token, {
        name: brandName,
        colors: { background: "#111111", foreground: "#ffffff", accent: brandAccent },
        fonts: { heading: "Inter", body: "Inter" },
      });
      setBrands((current) => [brand, ...current]);
      setNotice(`Saved brand recipe "${brand.name}".`);
    });
  }

  async function loadBrands() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setBrands(await listBrandRecipes(token));
    });
  }

  async function removeBrand(brand: BrandRecipe) {
    await withBusy(async () => {
      await deleteBrandRecipe(await getAccessToken(), brand.id);
      setBrands((current) => current.filter((entry) => entry.id !== brand.id));
      setNotice(`Deleted brand recipe "${brand.name}".`);
    });
  }

  async function loadProjectTools(projectId = selectedProjectId) {
    if (!projectId) return;
    await withBusy(async () => {
      setFormatPlans([]);
      const token = await getAccessToken();
      const [nextFormats, nextLanguages] = await Promise.all([
        listProjectFormats(token, projectId),
        listProjectLanguages(token, projectId),
      ]);
      setFormatPlans(nextFormats);
      setLanguageVariants(nextLanguages);
    });
  }

  async function planFormat(next: "vertical" | "square" | "horizontal") {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const created = await planProjectFormat(token, selectedProjectId, next);
      setFormatPlans((current) => [created, ...current.filter((entry) => entry.id !== created.id)]);
    });
  }

  async function createLanguage() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const created = await createLanguageVariant(token, selectedProjectId, language);
      setLanguageVariant(created);
      setLanguageVariants((current) => [created, ...current.filter((entry) => entry.id !== created.id)]);
    });
  }

  async function exportBackup() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const bundle = await exportProjectBackup(token, selectedProjectId);
      setBackup(bundle);
      setBackupText(JSON.stringify(bundle, null, 2));
      setNotice(
        bundle.mediaBytesIncluded
          ? "Backup prepared with every referenced media file's bytes."
          : "Backup prepared, but some referenced media was excluded because it was unavailable or too large.",
      );
    });
  }

  async function importBackup() {
    await withBusy(async () => {
      const parsed = JSON.parse(backupText) as BackupBundle;
      const token = await getAccessToken();
      const result = await importProjectBackup(token, parsed);
      setProjects((current) => [result.project, ...current]);
      setSelectedProjectId(result.project.id);
      setNotice(
        result.warnings.length > 0
          ? `Imported "${result.project.title}" with ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}: ${result.warnings.join(" ")}`
          : `Imported "${result.project.title}" as a new project.`,
      );
    });
  }

  async function loadPublishing() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const [nextAccounts, nextPublications] = await Promise.all([
        listPublishingAccounts(token),
        listPublications(token),
      ]);
      setAccounts(nextAccounts);
      setPublications(nextPublications);
    });
  }

  const hasAmbiguousPublications = publications.some((item) => item.status === "ambiguous");

  // A background sweep can resolve an ambiguous upload while the tab is open.
  // Re-read quietly so the card heals without a page reload, and stop as soon
  // as nothing is ambiguous (or the tab is closed).
  async function refreshPublicationsQuietly() {
    try {
      const next = await listPublications(await getAccessToken());
      setPublications(next);
      setPublication((current) =>
        current ? (next.find((item) => item.id === current.id) ?? current) : current,
      );
    } catch {
      // A transient read failure keeps the last known state; the next tick retries.
    }
  }

  useEffect(() => {
    if (tab !== "publishing" || !hasAmbiguousPublications) return;
    const timer = window.setInterval(() => {
      void refreshPublicationsQuietly();
    }, publicationPollMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, hasAmbiguousPublications, publicationPollMs]);

  async function loadYouTubeStatus() {
    setYouTubeBusy(true);
    setYouTubeError(null);
    try {
      setYouTubeStatus(await getYouTubeConnectionStatus(await getAccessToken()));
    } catch (cause) {
      const requestError = toError(cause);
      setYouTubeStatus(null);
      setYouTubeError(
        requestError.code === "YOUTUBE_OAUTH_DISABLED"
          ? "YouTube OAuth is not configured on this server. Ask the operator to configure the OAuth environment, then restart the server."
          : requestError.message,
      );
    } finally {
      setYouTubeBusy(false);
    }
  }

  async function connectYouTube() {
    setYouTubeBusy(true);
    setYouTubeError(null);
    setNotice(null);
    try {
      const started = await startYouTubeConnection(await getAccessToken());
      window.open(started.authorizationUrl, "_self");
    } catch (cause) {
      setYouTubeError(toError(cause).message);
    } finally {
      setYouTubeBusy(false);
    }
  }

  async function disconnectYouTube() {
    setYouTubeBusy(true);
    setYouTubeError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      await disconnectYouTubeConnection(token);
      setYouTubeStatus({
        connected: false,
        channel: null,
        scopes: [],
        expiresAt: null,
        needsReauth: false,
        revocationPending: false,
      });
      setNotice("YouTube channel disconnected. Google access was revoked.");
    } catch (cause) {
      setYouTubeError(toError(cause).message);
      try {
        setYouTubeStatus(await getYouTubeConnectionStatus(await getAccessToken()));
      } catch {
        // The primary disconnect error is more useful than a follow-up status failure.
      }
    } finally {
      setYouTubeBusy(false);
    }
  }

  async function loadAnalytics(publication: Publication) {
    await withBusy(async () => {
      const token = await getAccessToken();
      setAnalytics({
        publication,
        observations: await getPublicationAnalytics(token, publication.id),
      });
    });
  }

  async function loadTeam() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setMembers(await listTeam(token));
    });
  }

  async function inviteMember() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const member = await inviteTeamMember(token, { email: inviteEmail.trim(), role: inviteRole });
      setInvitationToken(member.inviteToken);
      setMembers((current) => [...current, member]);
      setInviteEmail("");
      setNotice(
        member.emailDelivery === "sent"
          ? `Invitation emailed to ${member.email}. If it does not arrive, share the one-time token below.`
          : member.emailDelivery === "failed"
            ? "Invitation created, but the email could not be sent. Share the one-time token below."
            : "Invitation created. Email delivery is not configured; share the one-time token below.",
      );
    });
  }

  async function acceptInvitation() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const result = await acceptTeamInvitation(token, acceptToken.trim());
      setAcceptToken("");
      setMembers(await listTeam(token));
      setNotice(
        `Joined the workspace owned by ${result.workspaceOwnerId.slice(0, 8)}… as ${result.member.role}.`,
      );
    });
  }

  async function revokeMember(member: TeamMember) {
    await withBusy(async () => {
      await revokeTeamMember(await getAccessToken(), member.id);
      setMembers((current) =>
        current.map((entry) => (entry.id === member.id ? { ...entry, status: "revoked" } : entry)),
      );
      setNotice(`Revoked ${member.email || member.id}. Access is closed immediately.`);
    });
  }

  async function loadApiKeys() {
    await withBusy(async () => {
      setApiKeys(await listApiKeys(await getAccessToken()));
    });
  }

  async function createKey() {
    await withBusy(async () => {
      const trimmedWebhook = webhookUrl.trim();
      const key = await createApiKey(await getAccessToken(), {
        label: keyLabel.trim(),
        ...(trimmedWebhook ? { webhookUrl: trimmedWebhook } : {}),
      });
      setCreatedKey(key);
      setApiKeys((current) => [key, ...current]);
      setNotice("API key created. Copy the token now; the server stores only its digest.");
    });
  }

  async function revokeKey(key: ApiKeyView) {
    await withBusy(async () => {
      await revokeApiKey(await getAccessToken(), key.id);
      setApiKeys((current) =>
        current.map((entry) =>
          entry.id === key.id ? { ...entry, revokedAt: new Date().toISOString() } : entry,
        ),
      );
      setNotice(`Revoked API key "${key.label}". New requests with it are rejected.`);
    });
  }

  async function connectAccount() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const account = await connectFakePublishingAccount(token, accountName);
      setAccounts((current) => [account, ...current]);
      setNotice("Fake publishing account connected. No real OAuth flow or account was contacted.");
    });
  }

  async function createDraft() {
    if (!selectedProjectId || !accounts[0]) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const draft = await draftPublication(token, {
        projectId: selectedProjectId,
        accountId: accounts[0].id,
        title: publishTitle,
        description: "Created in the local fake publishing slice.",
        visibility,
        scheduledAt,
        timezone: "UTC",
      });
      selectPublication(draft);
      setPublications((current) => [draft, ...current.filter((item) => item.id !== draft.id)]);
      setNotice("Draft created. Review the exact account, project version, metadata, visibility, and time before confirming.");
    });
  }

  /** Per-draft forms and confirmations never survive a selection change. */
  function selectPublication(item: Publication | null) {
    if (publication?.id !== item?.id) {
      setEditingPublicationId(null);
      setConfirmingCancel(false);
    }
    setPublication(item);
  }

  function beginDraftEdit(item: Publication) {
    setEditingPublicationId(item.id);
    setEditDraftTitle(item.title);
    setEditDraftVisibility(item.visibility);
    setEditDraftScheduledAt(item.scheduledAt);
    setEditDraftTimezone(item.timezone);
    setConfirmingCancel(false);
    setError(null);
    setNotice(null);
  }

  function discardDraftEdit() {
    setEditingPublicationId(null);
  }

  async function saveDraftEdit() {
    const draft = editingDraft;
    if (!draft) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const updated = await updatePublicationDraft(token, draft.id, {
        title: editDraftTitle,
        visibility: editDraftVisibility,
        scheduledAt: editDraftScheduledAt,
        timezone: editDraftTimezone,
      });
      setPublication((current) => (current?.id === updated.id ? updated : current));
      setPublications((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingPublicationId(null);
      setNotice(`Updated draft "${updated.title}". Review the metadata before confirming.`);
    });
  }

  async function cancelDraft(item: Publication) {
    await withBusy(async () => {
      const token = await getAccessToken();
      const canceled = await cancelPublicationDraft(token, item.id);
      setPublications((current) => current.filter((entry) => entry.id !== canceled.id));
      setPublication((current) => (current?.id === canceled.id ? null : current));
      setEditingPublicationId((current) => (current === canceled.id ? null : current));
      setConfirmingCancel(false);
      setNotice(`Canceled draft "${canceled.title}". It cannot be confirmed.`);
    });
  }

  async function confirmDraft() {
    if (!publication) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      try {
        const confirmed = await confirmPublication(token, publication.id, publication.renderFingerprint);
        setEditingPublicationId(null);
        setConfirmingCancel(false);
        setPublication(confirmed);
        setPublications((current) => current.map((item) => (item.id === confirmed.id ? confirmed : item)));
        setNotice("Fake publication confirmed server-side. No real account was posted to.");
      } catch (cause) {
        if (cause instanceof AiRequestError && cause.code === "PUBLICATION_AMBIGUOUS") {
          const ambiguous: Publication = { ...publication, status: "ambiguous" };
          setEditingPublicationId(null);
          setConfirmingCancel(false);
          setPublication(ambiguous);
          setPublications((current) =>
            current.map((item) => (item.id === ambiguous.id ? ambiguous : item)),
          );
        }
        throw cause;
      }
    });
  }

  async function reconcileAmbiguous(
    item: Publication,
    confirmedNotUploaded = false,
    videoId?: string,
  ) {
    if (reconciliationBusyId) return;
    setReconciliationBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const accessToken = await getAccessToken();
      const result: PublicationReconciliationResult = videoId
        ? await reconcilePublication(accessToken, item.id, confirmedNotUploaded, videoId)
        : await reconcilePublication(accessToken, item.id, confirmedNotUploaded);
      setCandidateState(null);
      setPublication((current) => (current?.id === result.publication.id ? result.publication : current));
      setPublications((current) =>
        current.map((entry) => (entry.id === result.publication.id ? result.publication : entry)),
      );
      setReconciliation({
        publicationId: item.id,
        kind: result.reconciled === "published" ? "resolved" : "retry",
        message:
          result.reconciled === "published"
            ? "Resolved: YouTube confirmed the upload and the publication is published."
            : "Needs a retry: the owner confirmed no upload exists, so the draft is open again.",
      });
    } catch (cause) {
      const requestError = toError(cause);
      if (requestError.code === "PUBLICATION_RECONCILIATION_PENDING") {
        setReconciliation({
          publicationId: item.id,
          kind: "pending",
          message: `Pending: ${requestError.message}`,
        });
      } else if (requestError.code === "PUBLICATION_MULTIPLE_MATCHES") {
        setReconciliation({
          publicationId: item.id,
          kind: "multiple",
          message:
            "Multiple matching uploads: more than one recent upload matches this draft; choose the right video before retrying.",
        });
      } else if (requestError.code === "PUBLICATION_AMBIGUOUS") {
        setReconciliation({
          publicationId: item.id,
          kind: "not-found",
          message:
            "Still ambiguous: no matching upload was found. Do not retry unless the owner confirms the video was not uploaded.",
        });
      } else {
        setReconciliation({
          publicationId: item.id,
          kind: "error",
          message: requestError.message,
        });
      }
    } finally {
      setReconciliationBusyId(null);
    }
  }

  async function releaseLinkedVideo(item: Publication) {
    if (releaseBusyId) return;
    setReleaseBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const released = await releasePublicationVideo(await getAccessToken(), item.id);
      setPublication((current) => (current?.id === released.id ? released : current));
      setPublications((current) =>
        current.map((entry) => (entry.id === released.id ? released : entry)),
      );
      setReleaseConfirmId(null);
      setNotice(
        "Linked video released. The publication is ambiguous again, and the intended publication can now claim that video.",
      );
    } catch (cause) {
      setError(toError(cause));
    } finally {
      setReleaseBusyId(null);
    }
  }

  async function loadCandidates(item: Publication) {
    if (candidateBusyId) return;
    setCandidateBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const items = await listPublicationCandidates(await getAccessToken(), item.id);
      setCandidateState({ publicationId: item.id, items });
      setVideoPick("");
    } catch (cause) {
      setReconciliation({
        publicationId: item.id,
        kind: "error",
        message: toError(cause).message,
      });
    } finally {
      setCandidateBusyId(null);
    }
  }

  function renderReconciliation(item: Publication) {
    const picked = candidateState?.publicationId === item.id ? candidateState.items : null;
    const pickBusy = reconciliationBusyId === item.id || candidateBusyId === item.id;
    const result = reconciliation?.publicationId === item.id ? reconciliation : null;
    if (item.status !== "ambiguous" && !result) return null;
    return (
      <div>
        {item.status === "ambiguous" && (
          <>
            <p className="hint">{reconciliationStateText(item)}</p>
            <button
              type="button"
              className="button-secondary button-small"
              onClick={() => void reconcileAmbiguous(item)}
              disabled={busy || reconciliationBusyId !== null}
            >
              {reconciliationBusyId === item.id ? "Checking YouTube..." : "Reconcile with YouTube"}
            </button>
            <button
              type="button"
              className="button-secondary button-small"
              onClick={() => void loadCandidates(item)}
              disabled={busy || reconciliationBusyId !== null || candidateBusyId !== null}
            >
              {candidateBusyId === item.id ? "Loading videos..." : "Choose the video"}
            </button>
          </>
        )}
        {picked && (
          <div className="studio-notice">
            <p className="hint">
              Pick the upload StoryFrame should attach, or paste its YouTube URL or video ID.
            </p>
            {picked.length === 0 ? (
              <p className="hint">No recent upload matches this draft.</p>
            ) : (
              <ul>
                {picked.slice(0, 5).map((candidate) => (
                  <li key={candidate.videoId}>
                    <span>
                      {candidate.title} · {new Date(candidate.publishedAt).toLocaleString()}
                    </span>{" "}
                    <button
                      type="button"
                      className="button-secondary button-small"
                      onClick={() => void reconcileAmbiguous(item, false, candidate.videoId)}
                      disabled={busy || pickBusy}
                    >
                      Use this video
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <input
              value={videoPick}
              onChange={(event) => setVideoPick(event.target.value)}
              placeholder="YouTube URL or video ID"
              aria-label="YouTube video URL or ID"
            />
            <button
              type="button"
              className="button-secondary button-small"
              onClick={() => void reconcileAmbiguous(item, false, videoPick.trim())}
              disabled={busy || pickBusy || !videoPick.trim()}
            >
              Attach video
            </button>
          </div>
        )}
        {result && (
          <p
            className={result.kind === "resolved" || result.kind === "pending" || result.kind === "retry" ? "hint" : "alert"}
            role="status"
          >
            {result.message}
          </p>
        )}
        {item.status === "ambiguous" && result?.kind === "not-found" && (
          <>
            <button
              type="button"
              className="button-secondary button-small"
              onClick={() => void reconcileAmbiguous(item, true)}
              disabled={busy || reconciliationBusyId !== null}
            >
              Confirm it wasn't uploaded
            </button>
            <p className="hint">Owner only. This checks YouTube again, then reopens the draft.</p>
          </>
        )}
      </div>
    );
  }

  async function loadTemplates() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setTemplates(await listStudioTemplates(token));
    });
  }

  async function createTemplate() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const template = await createStudioTemplate(token, selectedProjectId, templateName);
      setTemplates((current) => [template, ...current]);
      setNotice("Template saved with private asset ids removed.");
    });
  }

  async function refreshTemplate(template: StudioTemplate) {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const updated = await refreshStudioTemplate(token, template.id, selectedProjectId);
      setTemplates((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(`Refreshed "${updated.name}" to version ${updated.version}.`);
    });
  }

  async function applyTemplate(template: StudioTemplate) {
    await withBusy(async () => {
      const token = await getAccessToken();
      const project = await applyStudioTemplate(token, template.id);
      setProjects((current) => [project, ...current]);
      setSelectedProjectId(project.id);
      const slots = template.placeholderAssetSlots.reduce((sum, slot) => sum + slot.count, 0);
      setNotice(
        slots > 0
          ? `Created "${project.title}" from a sanitized template with ${slots} media slot${slots === 1 ? "" : "s"} to fill.`
          : `Created "${project.title}" from a sanitized template.`,
      );
    });
  }

  return (
    <section className="studio-panel" aria-labelledby="studio-heading">
      <div className="panel-heading">
        <h3 id="studio-heading">Studio</h3>
        <span className="status status-warn">Fake integrations · demo content</span>
      </div>
      <p className="muted">
        Discovery, collaboration, backup, format, language, and template tools run against local fake providers.
        The YouTube channel connection uses real Google OAuth when configured; live publishing and analytics are
        selected by YOUTUBE_PUBLISH_MODE=live and stay demo otherwise.
      </p>

      <div className="studio-tabs" role="tablist" aria-label="Studio sections">
        {(
          [
            ["discover", "Discover ideas"],
            ["brands", "Brands"],
            ["project", "Project tools"],
            ["team", "Team & review"],
            ["publishing", "Publishing"],
            ["developer", "Developer"],
            ["templates", "Templates"],
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "button-small" : "button-secondary button-small"}
            onClick={() => {
              setTab(value);
              if (value === "brands" && brands.length === 0) void loadBrands();
              if (value === "publishing") {
                if (accounts.length === 0 || publications.length === 0) void loadPublishing();
                void loadYouTubeStatus();
              }
              if (value === "team" && members.length === 0) void loadTeam();
              if (value === "developer" && apiKeys.length === 0) void loadApiKeys();
              if (value === "project" && selectedProjectId) void loadProjectTools();
              if (value === "templates" && templates.length === 0) void loadTemplates();
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="alert" role="alert">
          <strong>{error.code}</strong>
          <p>{error.message}</p>
        </div>
      )}
      {notice && (
        <div className="studio-notice" role="status">
          {notice}
        </div>
      )}

      {tab === "discover" && (
        <div className="studio-section">
          <div className="button-row">
            <button
              type="button"
              className={format === "short" ? "button-small" : "button-secondary button-small"}
              onClick={() => void switchFormat("short")}
            >
              Short-form
            </button>
            <button
              type="button"
              className={format === "long" ? "button-small" : "button-secondary button-small"}
              onClick={() => void switchFormat("long")}
            >
              Long-form
            </button>
            <button type="button" className="button-secondary button-small" onClick={() => setEditingPreferences((value) => !value)}>
              {editingPreferences ? "Hide preferences" : "Edit preferences"}
            </button>
            {discovery?.preferences && !editingPreferences && (
              <>
                <button
                  type="button"
                  className="button-secondary button-small"
                  onClick={() => void refreshCards("ideas")}
                  disabled={busy || (discovery ? ideasBlocked(discovery) : false)}
                >
                  New ideas
                </button>
                <button
                  type="button"
                  className="button-secondary button-small"
                  onClick={() => void refreshCards("evidence")}
                  disabled={busy || (discovery ? refreshBlocked(discovery) : false)}
                >
                  Update trend data
                </button>
              </>
            )}
            <button type="button" className="button-secondary button-small" onClick={() => void loadSaved()} disabled={busy}>
              Saved ideas
            </button>
          </div>

          {discovery?.quota && (
            <p
              className={
                discovery.quota.status === "unavailable" || refreshBlocked(discovery)
                  ? "status status-warn"
                  : "hint"
              }
            >
              {quotaText(discovery)}
            </p>
          )}

          {editingPreferences && (
            <form
              className="studio-form"
              onSubmit={(event) => {
                event.preventDefault();
                void savePreferences();
              }}
            >
              <label className="field">
                <span className="field-label">Primary niche</span>
                <input
                  value={preferences.niche}
                  onChange={(event) => setPreferences({ ...preferences, niche: event.target.value })}
                  maxLength={80}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Audience</span>
                <input
                  value={preferences.audience}
                  onChange={(event) => setPreferences({ ...preferences, audience: event.target.value })}
                  maxLength={160}
                />
              </label>
              <label className="field">
                <span className="field-label">Region</span>
                <input
                  value={preferences.region}
                  onChange={(event) => setPreferences({ ...preferences, region: event.target.value })}
                  maxLength={32}
                />
              </label>
              <label className="field">
                <span className="field-label">Language</span>
                <input
                  value={preferences.language}
                  onChange={(event) => setPreferences({ ...preferences, language: event.target.value })}
                  maxLength={16}
                />
              </label>
              <label className="field">
                <span className="field-label">Content goal</span>
                <input
                  value={preferences.contentGoal}
                  onChange={(event) => setPreferences({ ...preferences, contentGoal: event.target.value })}
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span className="field-label">Tone</span>
                <input
                  value={preferences.tone}
                  onChange={(event) => setPreferences({ ...preferences, tone: event.target.value })}
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span className="field-label">Short-form seconds</span>
                <input
                  type="number"
                  min={SHORT_FORM_MIN_SECONDS}
                  max={SHORT_FORM_MAX_SECONDS}
                  value={preferences.shortFormDurationSeconds}
                  onChange={(event) =>
                    setPreferences({ ...preferences, shortFormDurationSeconds: Number(event.target.value) })
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">Long-form seconds</span>
                <input
                  type="number"
                  min={120}
                  max={3600}
                  value={preferences.longFormDurationSeconds}
                  onChange={(event) =>
                    setPreferences({ ...preferences, longFormDurationSeconds: Number(event.target.value) })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Subniches (comma separated, up to five)</span>
                <input
                  value={preferences.subniches.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      subniches: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean)
                        .slice(0, 5),
                    })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Preferred platforms (comma separated)</span>
                <input
                  value={preferences.platforms.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      platforms: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean)
                        .slice(0, 5),
                    })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Topics to avoid (comma separated)</span>
                <input
                  value={preferences.avoidTopics.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      avoidTopics: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
              <button type="submit" disabled={busy}>
                {busy ? "Saving..." : "Save preferences"}
              </button>
            </form>
          )}

          {!discovery?.needsPreferences && (discovery?.ideas.length ?? 0) > 0 && (
            <div role="group" aria-label="Idea filters" className="studio-form">
              <label className="field">
                <span className="field-label">Filter by niche or keyword</span>
                <input
                  value={ideaFilters.keyword}
                  onChange={(event) => setIdeaFilters({ ...ideaFilters, keyword: event.target.value })}
                  placeholder="coffee"
                />
              </label>
              <label className="field">
                <span className="field-label">Duration</span>
                <select
                  value={ideaFilters.duration}
                  onChange={(event) =>
                    setIdeaFilters({ ...ideaFilters, duration: event.target.value as IdeaFilters["duration"] })
                  }
                >
                  <option value="all">Any duration</option>
                  <option value="short">Short-form (60s or less)</option>
                  <option value="long">Long-form (over 60s)</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Evidence region</span>
                <select
                  value={ideaFilters.region}
                  onChange={(event) => setIdeaFilters({ ...ideaFilters, region: event.target.value })}
                  disabled={filterOptions.regions.length === 0}
                >
                  <option value="all">Any region</option>
                  {filterOptions.regions.map((region) => (
                    <option key={region} value={region}>
                      {region}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Evidence language</span>
                <select
                  value={ideaFilters.language}
                  onChange={(event) => setIdeaFilters({ ...ideaFilters, language: event.target.value })}
                  disabled={filterOptions.languages.length === 0}
                >
                  <option value="all">Any language</option>
                  {filterOptions.languages.map((language) => (
                    <option key={language} value={language}>
                      {language}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Goal</span>
                <select
                  value={ideaFilters.goal}
                  onChange={(event) => setIdeaFilters({ ...ideaFilters, goal: event.target.value })}
                  disabled={filterOptions.goals.length === 0}
                >
                  <option value="all">Any goal</option>
                  {filterOptions.goals.map((goal) => (
                    <option key={goal} value={goal}>
                      {goal}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Evidence type</span>
                <select
                  value={ideaFilters.evidence}
                  onChange={(event) =>
                    setIdeaFilters({ ...ideaFilters, evidence: event.target.value as IdeaFilters["evidence"] })
                  }
                >
                  <option value="all">Any evidence</option>
                  <option value="demo">Demo evidence</option>
                  <option value="none">No evidence linked</option>
                </select>
              </label>
              {filtersActive && (
                <button
                  type="button"
                  className="button-secondary button-small"
                  onClick={() => setIdeaFilters(EMPTY_IDEA_FILTERS)}
                >
                  Clear filters
                </button>
              )}
            </div>
          )}

          {projectDraft && (
            <form
              className="studio-form"
              aria-label="Project creation summary"
              onSubmit={(event) => {
                event.preventDefault();
                void confirmProject();
              }}
            >
              <div className="studio-form-wide">
                <h4>Review the project from “{projectDraft.idea.title}”</h4>
                <p className="hint">
                  Edit anything that should change. No project, image, narration, or render job is created until you
                  accept this summary.
                </p>
              </div>
              <label className="field">
                <span className="field-label">Project title</span>
                <input
                  value={projectDraft.title}
                  onChange={(event) => setProjectDraft({ ...projectDraft, title: event.target.value })}
                  maxLength={120}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Topic</span>
                <input
                  value={projectDraft.topic}
                  onChange={(event) => setProjectDraft({ ...projectDraft, topic: event.target.value })}
                  maxLength={240}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Audience</span>
                <input
                  value={projectDraft.audience}
                  onChange={(event) => setProjectDraft({ ...projectDraft, audience: event.target.value })}
                  maxLength={500}
                />
              </label>
              <label className="field">
                <span className="field-label">Goal</span>
                <input
                  value={projectDraft.goal}
                  onChange={(event) => setProjectDraft({ ...projectDraft, goal: event.target.value })}
                  maxLength={120}
                />
              </label>
              <label className="field">
                <span className="field-label">Tone</span>
                <input
                  value={projectDraft.tone}
                  onChange={(event) => setProjectDraft({ ...projectDraft, tone: event.target.value })}
                  maxLength={120}
                />
              </label>
              <label className="field">
                <span className="field-label">Duration (seconds)</span>
                <input
                  type="number"
                  min={15}
                  max={3600}
                  value={projectDraft.durationSeconds}
                  onChange={(event) => setProjectDraft({ ...projectDraft, durationSeconds: event.target.value })}
                  required
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Summary</span>
                <textarea
                  value={projectDraft.summary}
                  onChange={(event) => setProjectDraft({ ...projectDraft, summary: event.target.value })}
                  maxLength={1000}
                  rows={3}
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Scene outline (one scene per line)</span>
                <textarea
                  value={projectDraft.outline}
                  onChange={(event) => setProjectDraft({ ...projectDraft, outline: event.target.value })}
                  rows={6}
                  required
                />
              </label>
              <div className="button-row studio-form-wide">
                <button type="submit" disabled={busy}>
                  {busy ? "Creating..." : "Create project"}
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => setProjectDraft(null)}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {discovery?.needsPreferences && (
            <p className="empty-state">Set a niche and audience to see clearly labeled demo idea cards.</p>
          )}

          {!discovery?.needsPreferences && discovery?.ideas.length === 0 && (
            <p className="empty-state">
              {discovery.needsBatch
                ? "No batch is ready. Use New ideas when you are ready to spend quota."
                : "No cards in this batch. Use New ideas or change preferences."}
            </p>
          )}

          {showSaved && (
            <div className="studio-list">
              <h4>Saved ideas</h4>
              {savedIdeas.map((idea) => (
                <article className="source-card" key={idea.id}>
                  <strong>{idea.title}</strong>
                  <p className="hint">{idea.hook}</p>
                  <button type="button" className="button-small" onClick={() => reviewProject(idea)} disabled={busy}>
                    Review project
                  </button>
                </article>
              ))}
              {savedIdeas.length === 0 && <p className="empty-state">No saved ideas yet.</p>}
            </div>
          )}

          {!showSaved && (discovery?.ideas.length ?? 0) > 0 && filteredIdeas.length === 0 && (
            <p className="empty-state">No cards match these filters. Clear the filters to see the whole batch.</p>
          )}
          {!showSaved && (discovery?.ideas.length ?? 0) > 0 && (
            <p className="hint">
              Showing {filteredIdeas.length} of {discovery?.ideas.length ?? 0} cards.
            </p>
          )}

          <div className="studio-idea-grid">
            {!showSaved && filteredIdeas.map((idea) => (
              <article className="studio-idea-card" key={idea.id}>
                <div className="studio-idea-heading">
                  <span className="status">Demo idea</span>
                  <span className="hint">{seconds(idea)}</span>
                </div>
                <h4>{idea.title}</h4>
                <p>{idea.hook}</p>
                <p className="hint">{idea.angle}</p>
                {idea.audienceFit && <p className="hint">Audience fit: {idea.audienceFit}</p>}
                <ul>
                  {idea.outline.slice(0, 3).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <p className="hint">
                  {evidenceStatus(idea, evidenceById, Date.now())} · state: {idea.state}
                </p>
                <details>
                  <summary>Prompt</summary>
                  <p className="hint">{idea.prompt}</p>
                </details>
                <div className="button-row">
                  <button type="button" className="button-small" onClick={() => reviewProject(idea)} disabled={busy}>
                    Review project
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleFeedback(idea, "save")} disabled={busy}>
                    Save
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleReplace(idea)} disabled={busy}>
                    Replace
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleFeedback(idea, "not_relevant")} disabled={busy}>
                    Not relevant
                  </button>
                </div>
              </article>
            ))}
          </div>
          {discovery?.ideas.length ? (
            <p className="hint">
              Evidence is fake demo data. A topic-popularity signal is not proof of script accuracy; use the existing
              source review before factual narration.
            </p>
          ) : null}
        </div>
      )}

      {tab === "brands" && (
        <div className="studio-section">
          <form
            className="studio-form"
            onSubmit={(event) => {
              event.preventDefault();
              void createBrand();
            }}
          >
            <label className="field">
              <span className="field-label">Brand name</span>
              <input value={brandName} onChange={(event) => setBrandName(event.target.value)} maxLength={100} />
            </label>
            <label className="field">
              <span className="field-label">Accent color</span>
              <input value={brandAccent} onChange={(event) => setBrandAccent(event.target.value)} maxLength={40} />
            </label>
            <button type="submit" disabled={busy}>
              Save brand recipe
            </button>
          </form>
          <div className="studio-list">
            {brands.map((brand) => (
              <article key={brand.id} className="source-card">
                <strong>{brand.name}</strong>
                <p className="hint">
                  Accent {brand.colors.accent || "none"} · {brand.pacing} pacing · voice {brand.narrationVoice || "unset"}
                </p>
                <button
                  type="button"
                  className="button-secondary button-small"
                  onClick={() => void removeBrand(brand)}
                  disabled={busy}
                >
                  Delete brand
                </button>
              </article>
            ))}
            {brands.length === 0 && <p className="empty-state">No brand recipes yet.</p>}
          </div>
        </div>
      )}

      {tab === "project" && (
        <div className="studio-section">
          <label className="field">
            <span className="field-label">Project</span>
            <select
              value={selectedProjectId}
              onChange={(event) => {
                const next = event.target.value;
                setSelectedProjectId(next);
                void loadProjectTools(next);
              }}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
          {!selectedProject && <p className="empty-state">Create a project first.</p>}
          {selectedProject && (
            <>
              <div className="button-row">
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("vertical")} disabled={busy}>
                  Plan vertical
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("square")} disabled={busy}>
                  Plan square
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("horizontal")} disabled={busy}>
                  Plan horizontal
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void exportBackup()} disabled={busy}>
                  Back up project
                </button>
              </div>
              {formatPlans.length > 0 && (
                <div className="studio-list">
                  <h4>Saved format plans</h4>
                  {activeFormatPlan && (
                    <p className="hint">
                      Next export canvas:{" "}
                      <strong>
                        {activeFormatPlan.format} · {activeFormatPlan.aspectRatio}
                      </strong>
                      . The newest saved plan drives it; creating a new plan makes it active.
                    </p>
                  )}
                  {formatPlans.map((plan) => (
                    <article className="source-card" key={plan.id}>
                      <div className="source-card-header">
                        <strong>{plan.format}</strong>
                        {plan.id === activeFormatPlan?.id && <span className="badge">Next export</span>}
                      </div>
                      <p className="hint">
                        {plan.aspectRatio} · {plan.width}×{plan.height} · {plan.scenePlans.length} scene
                        {plan.scenePlans.length === 1 ? "" : "s"} · {plan.warnings.length} warning
                        {plan.warnings.length === 1 ? "" : "s"}
                      </p>
                    </article>
                  ))}
                </div>
              )}
              <div className="button-row">
                <label className="field">
                  <span className="field-label">Language</span>
                  <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                    <option value="es">Spanish</option>
                    <option value="fr">French</option>
                    <option value="de">German</option>
                    <option value="ja">Japanese</option>
                  </select>
                </label>
                <button type="button" onClick={() => void createLanguage()} disabled={busy}>
                  Create language variant
                </button>
                <p className="hint">
                  Uses the deterministic fake translator for a demo variant, not production-quality copy.
                </p>
              </div>
              {languageVariant && (
                <p className="hint">
                  {languageVariant.language} · {languageVariant.translator} · {languageVariant.scenes.length} scenes · original preserved
                </p>
              )}
              {languageVariants.length > 0 && (
                <div className="studio-list">
                  <h4>Saved language variants</h4>
                  {languageVariants.map((variant) => (
                    <article className="source-card" key={variant.id}>
                      <strong>{variant.language}</strong> ({variant.translator})
                      <p className="hint">
                        {variant.scenes.length} scene{variant.scenes.length === 1 ? "" : "s"} · {variant.voice} ·{" "}
                        {variant.warnings.length} warning{variant.warnings.length === 1 ? "" : "s"}
                      </p>
                    </article>
                  ))}
                </div>
              )}
              {backupText && (
                <label className="field">
                  <span className="field-label">
                    {backup?.mediaBytesIncluded
                      ? `Backup bundle (${backup.media.length} media file${backup.media.length === 1 ? "" : "s"} with bytes)`
                      : "Backup bundle (some media was excluded)"}
                  </span>
                  <textarea rows={8} value={backupText} onChange={(event) => setBackupText(event.target.value)} />
                </label>
              )}
              {backup && (
                <button type="button" className="button-secondary button-small" onClick={() => void importBackup()} disabled={busy}>
                  Import as a new project
                </button>
              )}
            </>
          )}
        </div>
      )}

      {tab === "team" && (
        <div className="studio-section">
          <p className="hint">
            Invite editors, reviewers, and admins to this workspace. Invitations are one-time, expire after seven
            days, and are accepted only by the signed-in verified email address. Revoking a member closes access
            immediately.
          </p>
          <form
            className="studio-form"
            onSubmit={(event) => {
              event.preventDefault();
              void inviteMember();
            }}
          >
            <label className="field">
              <span className="field-label">Invite email</span>
              <input
                type="email"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                maxLength={254}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Role</span>
              <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as TeamRole)}>
                <option value="reviewer">Reviewer — read and review</option>
                <option value="editor">Editor — change content</option>
                <option value="admin">Admin — manage content and team</option>
              </select>
            </label>
            <button type="submit" disabled={busy || !inviteEmail.trim()}>
              Create invitation
            </button>
          </form>

          {invitationToken && (
            <div className="studio-notice" role="status">
              <strong>One-time invitation token</strong>
              <p className="hint">
                The token is shown once. If the invitation email did not arrive, send this token to the invited
                address; the server stores only a digest after acceptance.
              </p>
              <textarea readOnly rows={2} value={invitationToken} aria-label="Invitation token" />
            </div>
          )}

          <div className="studio-list">
            {members.map((member) => (
              <article className="source-card" key={member.id}>
                <div className="panel-heading">
                  <strong>{member.email || "Pending invitation"}</strong>
                  <span className={member.status === "active" ? "status" : "status status-warn"}>
                    {member.status}
                  </span>
                </div>
                <p className="hint">
                  {member.role} · invited {new Date(member.invitedAt).toLocaleString()}
                  {member.expiresAt ? ` · expires ${new Date(member.expiresAt).toLocaleString()}` : ""}
                </p>
                {member.status !== "revoked" && (
                  <button
                    type="button"
                    className="button-secondary button-small"
                    onClick={() => void revokeMember(member)}
                    disabled={busy}
                  >
                    Revoke access
                  </button>
                )}
              </article>
            ))}
            {members.length === 0 && <p className="empty-state">No team members or pending invitations yet.</p>}
          </div>

          <h4>Accept an invitation</h4>
          <p className="hint">
            Sign in with the invited verified email, then paste the one-time token. Accepting never changes the
            project owner.
          </p>
          <form
            className="studio-form"
            onSubmit={(event) => {
              event.preventDefault();
              void acceptInvitation();
            }}
          >
            <label className="field studio-form-wide">
              <span className="field-label">Invitation token</span>
              <input value={acceptToken} onChange={(event) => setAcceptToken(event.target.value)} maxLength={200} />
            </label>
            <button type="submit" disabled={busy || !acceptToken.trim()}>
              Accept invitation
            </button>
          </form>
        </div>
      )}

      {tab === "publishing" && (
        <div className="studio-section">
          <div className="studio-notice" aria-labelledby="youtube-connection-heading">
            <div className="panel-heading">
              <h4 id="youtube-connection-heading">YouTube channel</h4>
              <span className="status">
                {youtubeBusy
                  ? "Checking"
                  : youtubeStatus?.connected
                    ? "Connected"
                    : youtubeStatus?.revocationPending
                      ? "Disconnect pending"
                      : youtubeStatus
                        ? "Not connected"
                        : "Not checked"}
              </span>
            </div>
            <p className="hint">
              Real Google OAuth; it authorizes upload, read-only, and Analytics scopes. The draft controls below
              still use the fake provider and upload nothing.
            </p>
            {youtubeBusy && !youtubeStatus && <p className="muted">Checking the YouTube connection...</p>}
            {youtubeError && (
              <p className="alert" role="alert">
                {youtubeError}
              </p>
            )}
            {youtubeStatus?.connected && (
              <>
                <p>
                  <strong>{youtubeStatus.channel?.title ?? "YouTube channel"}</strong>{" "}
                  <span className="hint">{youtubeStatus.channel?.id}</span>
                </p>
                <p className="hint">
                  {youtubeStatus.scopes.length} authorized scope(s).{" "}
                  {youtubeStatus.expiresAt
                    ? `Access expires ${new Date(youtubeStatus.expiresAt).toLocaleString()}; refresh is automatic.`
                    : "Access expiry is unavailable."}
                </p>
                {youtubeStatus.needsReauth && (
                  <p className="alert">Google no longer accepts this connection. Reconnect the channel.</p>
                )}
                <div className="button-row">
                  {youtubeStatus.needsReauth && (
                    <button type="button" onClick={() => void connectYouTube()} disabled={youtubeBusy}>
                      Reconnect YouTube
                    </button>
                  )}
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => void disconnectYouTube()}
                    disabled={youtubeBusy}
                  >
                    Disconnect YouTube
                  </button>
                </div>
              </>
            )}
            {youtubeStatus && !youtubeStatus.connected && (
              <>
                {youtubeStatus.revocationPending ? (
                  <p className="alert">Google revocation is still pending. Retry the disconnect before reconnecting.</p>
                ) : (
                  <p className="hint">No YouTube channel is connected.</p>
                )}
                <button
                  type="button"
                  onClick={() => void (youtubeStatus.revocationPending ? disconnectYouTube() : connectYouTube())}
                  disabled={youtubeBusy}
                >
                  {youtubeStatus.revocationPending ? "Retry disconnect" : "Connect YouTube"}
                </button>
              </>
            )}
            {!youtubeStatus && !youtubeBusy && (
              <button type="button" className="button-secondary" onClick={() => void loadYouTubeStatus()}>
                Check YouTube status
              </button>
            )}
          </div>

          <div className="button-row">
            <label className="field">
              <span className="field-label">Fake account name</span>
              <input value={accountName} onChange={(event) => setAccountName(event.target.value)} />
            </label>
            <button type="button" onClick={() => void connectAccount()} disabled={busy}>
              Connect fake account
            </button>
          </div>
          <p className="hint">
            {accounts.length} fake account(s) connected. The fake account connects locally; no provider call is made.
          </p>
          <label className="field">
            <span className="field-label">Project</span>
            <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Title</span>
            <input value={publishTitle} onChange={(event) => setPublishTitle(event.target.value)} />
          </label>
          <div className="button-row">
            <label className="field">
              <span className="field-label">Visibility</span>
              <select value={visibility} onChange={(event) => setVisibility(event.target.value as typeof visibility)}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Scheduled at (ISO)</span>
              <input value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} />
            </label>
            <button type="button" onClick={() => void createDraft()} disabled={busy || !accounts[0]}>
              Create draft
            </button>
          </div>
          {editingDraft && (
            <div className="studio-notice">
              <h4>Edit draft</h4>
              <label className="field">
                <span className="field-label">Draft title</span>
                <input
                  value={editDraftTitle}
                  maxLength={100}
                  onChange={(event) => setEditDraftTitle(event.target.value)}
                />
              </label>
              <div className="button-row">
                <label className="field">
                  <span className="field-label">Draft visibility</span>
                  <select
                    value={editDraftVisibility}
                    onChange={(event) =>
                      setEditDraftVisibility(event.target.value as Publication["visibility"])
                    }
                  >
                    <option value="private">Private</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="public">Public</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Draft scheduled at</span>
                  <input
                    value={editDraftScheduledAt}
                    onChange={(event) => setEditDraftScheduledAt(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Draft timezone</span>
                  <input
                    value={editDraftTimezone}
                    maxLength={80}
                    onChange={(event) => setEditDraftTimezone(event.target.value)}
                  />
                </label>
              </div>
              <div className="button-row">
                <button type="button" onClick={() => void saveDraftEdit()} disabled={busy}>
                  Save draft
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => discardDraftEdit()}
                  disabled={busy}
                >
                  Discard changes
                </button>
              </div>
              <p className="hint">
                Owner only. These fields change the draft metadata; the project version and render
                fingerprint stay the same.
              </p>
            </div>
          )}
          {publication && (
            <div className="studio-notice">
              <p>
                <strong>{publication.title}</strong> · {publication.visibility} · {publication.scheduledAt} ·{" "}
                {publication.timezone}
              </p>
              <p className="hint">Project version {publication.projectVersion} · fingerprint {publication.renderFingerprint.slice(0, 12)}…</p>
              <p className="hint">Status: {publication.status}</p>
              {renderReconciliation(publication)}
              {publication.status === "draft" && (
                <>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => beginDraftEdit(publication)}
                      disabled={busy}
                    >
                      Edit draft
                    </button>
                    {confirmingCancel ? (
                      <>
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => void cancelDraft(publication)}
                          disabled={busy}
                        >
                          Confirm cancel
                        </button>
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => setConfirmingCancel(false)}
                          disabled={busy}
                        >
                          Keep draft
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="button-secondary"
                        onClick={() => setConfirmingCancel(true)}
                        disabled={busy}
                      >
                        Cancel draft
                      </button>
                    )}
                  </div>
                  <p className="hint">
                    Owner only. Cancel retires the draft before confirmation; it cannot be published.
                  </p>
                  <button type="button" onClick={() => void confirmDraft()} disabled={busy}>
                    Confirm exact fake publication
                  </button>
                </>
              )}
              {publication.status === "published" && (
                <p className="hint">
                  {publication.demo
                    ? `Fake post ${publication.providerPostId}. Analytics remain demo-only.`
                    : `YouTube video ${publication.providerPostId}.`}
                </p>
              )}
            </div>
          )}

          {publications.length > 0 && (
            <div className="studio-list">
              <h4>Recent fake publications</h4>
              {publications.map((item) => (
                <article className="source-card" key={item.id}>
                  <div className="panel-heading">
                    <strong>{item.title}</strong>
                    <span className="status">{item.status}</span>
                  </div>
                  <p className="hint">
                    {item.visibility} · {new Date(item.scheduledAt).toLocaleString()} · project version{" "}
                    {item.projectVersion}
                  </p>
                  {renderReconciliation(item)}
                  {item.status === "draft" && (
                    <button
                      type="button"
                      className="button-secondary button-small"
                      onClick={() => selectPublication(item)}
                      disabled={busy}
                    >
                      Review draft
                    </button>
                  )}
                  {item.status === "published" && (
                    <button
                      type="button"
                      className="button-secondary button-small"
                      onClick={() => void loadAnalytics(item)}
                      disabled={busy}
                    >
                      {item.demo ? "Load demo analytics" : "Load analytics"}
                    </button>
                  )}
                  {item.status === "published" && !item.demo && (
                    <>
                      {releaseConfirmId === item.id ? (
                        <>
                          <button
                            type="button"
                            className="button-secondary button-small"
                            onClick={() => void releaseLinkedVideo(item)}
                            disabled={busy || releaseBusyId !== null}
                          >
                            {releaseBusyId === item.id ? "Releasing..." : "Confirm release"}
                          </button>
                          <button
                            type="button"
                            className="button-secondary button-small"
                            onClick={() => setReleaseConfirmId(null)}
                            disabled={releaseBusyId !== null}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="button-secondary button-small"
                          onClick={() => setReleaseConfirmId(item.id)}
                          disabled={busy || releaseBusyId !== null}
                        >
                          Release linked video
                        </button>
                      )}
                      <p className="hint">
                        Owner only. Unlinks the video locally so the intended publication can claim it; the
                        YouTube video itself is unchanged.
                      </p>
                    </>
                  )}
                </article>
              ))}
            </div>
          )}

          {analytics && (
            <div className="studio-notice" role="status">
              <strong>
                {analytics.observations.every((observation) => observation.demo)
                  ? "Demo analytics"
                  : "YouTube Analytics"}{" "}
                · {analytics.publication.title}
              </strong>
              <p className="hint">
                {analytics.observations.every((observation) => observation.demo)
                  ? "Every metric is simulated. Definitions and observation windows are shown so they cannot be mistaken for live platform data."
                  : "Metrics come from YouTube Analytics for the requested window. Definitions and windows are preserved; they describe observations, not a guarantee of future performance."}
              </p>
              <ul>
                {analytics.observations.map((observation) => (
                  <li key={`${observation.metric}-${observation.observedAt}`}>
                    <strong>{observation.metric}</strong>: {observation.value} — {observation.definition} (
                    {new Date(observation.windowStart).toLocaleDateString()}–
                    {new Date(observation.windowEnd).toLocaleDateString()})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {tab === "developer" && (
        <div className="studio-section">
          <p className="hint">
            API keys are owner-scoped and stored only as SHA-256 digests. They can create and read public project
            records and queue clearly labeled fake jobs. A member key never resolves workspace membership.
          </p>
          <form
            className="studio-form"
            onSubmit={(event) => {
              event.preventDefault();
              void createKey();
            }}
          >
            <label className="field">
              <span className="field-label">Key label</span>
              <input value={keyLabel} onChange={(event) => setKeyLabel(event.target.value)} maxLength={100} required />
            </label>
            <label className="field">
              <span className="field-label">Webhook URL (optional)</span>
              <input
                type="url"
                value={webhookUrl}
                onChange={(event) => setWebhookUrl(event.target.value)}
                maxLength={1000}
                placeholder="https://example.com/storyframe-webhook"
              />
            </label>
            <button type="submit" disabled={busy || !keyLabel.trim()}>
              Create API key
            </button>
          </form>

          {createdKey && (
            <div className="studio-notice" role="status">
              <strong>Copy this key now</strong>
              <p className="hint">The token is shown once; only its digest is stored.</p>
              <textarea readOnly rows={2} value={createdKey.token} aria-label="New API token" />
              {createdKey.webhookSecret && (
                <>
                  <p className="hint">Webhook signing secret, also shown once:</p>
                  <textarea readOnly rows={2} value={createdKey.webhookSecret} aria-label="Webhook secret" />
                </>
              )}
            </div>
          )}

          <div className="studio-list">
            {apiKeys.map((key) => (
              <article className="source-card" key={key.id}>
                <div className="panel-heading">
                  <strong>{key.label}</strong>
                  <span className={key.revokedAt ? "status status-warn" : "status"}>
                    {key.revokedAt ? "revoked" : "active"}
                  </span>
                </div>
                <p className="hint">
                  {key.scopes.join(", ") || "no scopes"} · created {new Date(key.createdAt).toLocaleString()}
                  {key.lastUsedAt ? ` · last used ${new Date(key.lastUsedAt).toLocaleString()}` : " · never used"}
                </p>
                {!key.revokedAt && (
                  <button
                    type="button"
                    className="button-secondary button-small"
                    onClick={() => void revokeKey(key)}
                    disabled={busy}
                  >
                    Revoke key
                  </button>
                )}
              </article>
            ))}
            {apiKeys.length === 0 && <p className="empty-state">No API keys yet.</p>}
          </div>

          <h4>Public API surface</h4>
          <pre className="studio-code">{
            "POST /api/public/projects\nGET  /api/public/projects/:id\nPOST /api/public/jobs\nGET  /api/public/jobs/:id\n\nAuthorization: Bearer sf_..."
          }</pre>
          <p className="hint">
            Jobs are fake and return a demo result; no render, clip, or image provider is called. Public keys are
            subject to the key's daily quota and webhook payloads are signed with the one-time secret.
          </p>
        </div>
      )}

      {tab === "templates" && (
        <div className="studio-section">
          <div className="button-row">
            <label className="field">
              <span className="field-label">Project to sanitize</span>
              <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Template name</span>
              <input value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
            </label>
            <button type="button" onClick={() => void createTemplate()} disabled={busy || !selectedProjectId}>
              Save sanitized template
            </button>
          </div>
          <div className="studio-list">
            {templates.map((template) => (
              <article key={template.id} className="source-card">
                <strong>{template.name}</strong>
                <p className="hint">
                  {template.projectType} · {template.sceneCount} scene{template.sceneCount === 1 ? "" : "s"} · v
                  {template.version}
                </p>
                {template.placeholderAssetSlots.length > 0 && (
                  <p className="hint">
                    Placeholder asset slots:{" "}
                    {template.placeholderAssetSlots.reduce((sum, slot) => sum + slot.count, 0)} across{" "}
                    {template.placeholderAssetSlots.length} scene
                    {template.placeholderAssetSlots.length === 1 ? "" : "s"} — fill them after creating the project.
                  </p>
                )}
                <div className="button-row">
                  <button type="button" className="button-secondary button-small" onClick={() => void applyTemplate(template)} disabled={busy}>
                    Create project from template
                  </button>
                  <button
                    type="button"
                    className="button-secondary button-small"
                    onClick={() => void refreshTemplate(template)}
                    disabled={busy || !selectedProjectId}
                  >
                    Refresh from project
                  </button>
                </div>
              </article>
            ))}
            {templates.length === 0 && <p className="empty-state">No templates yet.</p>}
          </div>
        </div>
      )}
    </section>
  );
}
