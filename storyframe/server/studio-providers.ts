/**
 * Studio provider selection seam.
 *
 * Two independent opt-ins, both off by default. Anything else keeps the
 * deterministic fake bundle and makes no network call.
 *
 * Evidence (D2):
 *   1. `YOUTUBE_DISCOVERY_MODE=live`
 *   2. `YOUTUBE_DATA_API_KEY` is a real Data API key (`AIza...`)
 *   3. the Supabase URL and service-role key that hold quota ledger migrations 41–42
 *
 * Enabling `live` is an operator assertion that migrations 41–42 are applied; a
 * missing ledger fails closed at the first reservation instead of silently
 * falling back to demo evidence.
 *
 * Ideas (D3):
 *   1. `DISCOVERY_IDEA_MODE=live`
 *   2. `OLLAMA_API_KEY` is configured
 *   3. `DISCOVERY_IDEA_MODEL` (default `gemma`) names an available model from
 *      the server allowlist
 *
 * The idea adapter asks for one JSON object, validates it, and allows exactly
 * one repair; every citation must be a supplied evidence id. Translation,
 * publishing, and analytics stay fake in every combination.
 */

import {
  createSupabaseDiscoveryAccountLedger,
  createSupabaseDiscoveryQuotaLedger,
} from "./discovery-quota";
import {
  DISCOVERY_IDEA_OUTPUT_TOKENS,
  createOllamaIdeaGenerator,
  type IdeaGenerator,
} from "./discovery-ideas";
import { createYouTubeDiscoveryEvidence } from "./discovery-youtube";
import { ApiError } from "./api-error";
import {
  createFakeStudioProviders,
  type StudioProviders,
  type StudioPublishInput,
} from "./fake-studio";
import { findModel, resolveModels } from "./models";
import { createYouTubeDataClient, isYouTubeDataApiKey } from "./youtube-data";
import { createYouTubePublisher, YouTubePublishError } from "./youtube-publish";
import { createYouTubeReconciler, YouTubeReconcileError } from "./youtube-reconcile";
import { createYouTubeAnalytics, YouTubeAnalyticsError } from "./youtube-analytics";

export type DiscoveryEvidenceDemoReason =
  | "disabled"
  | "invalid-mode"
  | "missing-data-key"
  | "not-a-data-key"
  | "missing-ledger";

export type IdeaDemoReason =
  | "disabled"
  | "invalid-mode"
  | "missing-key"
  | "model-unavailable";

export type StudioIdeasSelection =
  | { mode: "demo"; reason: IdeaDemoReason }
  | { mode: "ollama"; modelId: string };

export type StudioPublishDemoReason = "disabled" | "invalid-mode" | "not-configured";
export type StudioPublishSelection =
  | { mode: "demo"; reason: StudioPublishDemoReason }
  | { mode: "youtube" };

export type StudioProvidersSelection = {
  providers: StudioProviders;
  discovery:
    | { mode: "demo"; reason: DiscoveryEvidenceDemoReason }
    | { mode: "youtube" };
  ideas: StudioIdeasSelection;
  publish: StudioPublishSelection;
};

export interface StudioProvidersSelectionOptions {
  env?: NodeJS.ProcessEnv;
  supabaseUrl?: string | null;
  supabaseServiceRoleKey?: string | null;
  /** Supabase ledger request timeout; 5s matches the auth-store default. */
  timeoutMs?: number;
  /** Ollama bearer key; defaults to `env.OLLAMA_API_KEY`. */
  apiKey?: string | null;
  /** One idea request must finish inside this bound (the repair is a second call). */
  ideaTimeoutMs?: number;
  /** Both OAuth token access and completed-render lookup are wired. */
  publishReady?: boolean;
  fetchImpl?: typeof fetch;
}

const DEFAULT_IDEA_MODEL = "gemma";

function selectEvidence(
  fake: StudioProviders,
  env: NodeJS.ProcessEnv,
  options: StudioProvidersSelectionOptions,
): {
  providers: StudioProviders;
  discovery: StudioProvidersSelection["discovery"];
} {
  const demo = (
    reason: DiscoveryEvidenceDemoReason,
  ): { providers: StudioProviders; discovery: StudioProvidersSelection["discovery"] } => ({
    providers: fake,
    discovery: { mode: "demo", reason },
  });

  const mode = (env.YOUTUBE_DISCOVERY_MODE ?? "").trim().toLowerCase();
  if (mode === "" || mode === "demo") return demo("disabled");
  if (mode !== "live") return demo("invalid-mode");

  const apiKey = (env.YOUTUBE_DATA_API_KEY ?? "").trim();
  if (!apiKey) return demo("missing-data-key");
  if (!isYouTubeDataApiKey(apiKey)) return demo("not-a-data-key");

  const url = options.supabaseUrl?.trim() ?? "";
  const serviceRoleKey = options.supabaseServiceRoleKey?.trim() ?? "";
  if (!url || !serviceRoleKey) return demo("missing-ledger");

  const ledger = createSupabaseDiscoveryQuotaLedger({
    url,
    serviceRoleKey,
    timeoutMs: options.timeoutMs ?? 5_000,
    fetchImpl: options.fetchImpl,
  });
  const client = createYouTubeDataClient({
    apiKey,
    fetchImpl: options.fetchImpl,
  });
  const account = createSupabaseDiscoveryAccountLedger({
    url,
    serviceRoleKey,
    timeoutMs: options.timeoutMs ?? 5_000,
    fetchImpl: options.fetchImpl,
  });
  const evidence = createYouTubeDiscoveryEvidence({ client, ledger, account });

  return {
    providers: {
      ...fake,
      evidenceMode: "youtube",
      evidence: evidence.evidence,
      refreshEvidence: evidence.refreshEvidence,
      discoveryQuota: evidence.quota,
      discoveryAccount: evidence.accountUsage,
    },
    discovery: { mode: "youtube" },
  };
}

function selectIdeas(
  env: NodeJS.ProcessEnv,
  options: StudioProvidersSelectionOptions,
): { selection: StudioIdeasSelection; generator: IdeaGenerator | null } {
  const demo = (reason: IdeaDemoReason): { selection: StudioIdeasSelection; generator: null } => ({
    selection: { mode: "demo", reason },
    generator: null,
  });

  const mode = (env.DISCOVERY_IDEA_MODE ?? "").trim().toLowerCase();
  if (mode === "" || mode === "demo") return demo("disabled");
  if (mode !== "live") return demo("invalid-mode");

  const apiKey = (options.apiKey !== undefined ? (options.apiKey ?? "") : (env.OLLAMA_API_KEY ?? ""))
    .trim();
  if (!apiKey) return demo("missing-key");

  const configured = (env.DISCOVERY_IDEA_MODEL ?? "").trim() || DEFAULT_IDEA_MODEL;
  const model = findModel(resolveModels(env), configured);
  if (!model || !model.available || !model.requestId) return demo("model-unavailable");

  const generator = createOllamaIdeaGenerator({
    model: model.requestId,
    apiKey,
    timeoutMs: options.ideaTimeoutMs ?? 30_000,
    maxOutputTokens: DISCOVERY_IDEA_OUTPUT_TOKENS,
    fetchImpl: options.fetchImpl,
  });
  return {
    selection: { mode: "ollama", modelId: model.id },
    generator,
  };
}

function selectPublish(
  env: NodeJS.ProcessEnv,
  options: StudioProvidersSelectionOptions,
): {
  selection: StudioPublishSelection;
  publisher: StudioProviders["publish"] | null;
  reconciler: StudioProviders["reconcile"] | null;
  recentUploads?: StudioProviders["recentUploads"] | null;
  liveAnalytics?: StudioProviders["liveAnalytics"] | null;
} {
  const demo = (reason: StudioPublishDemoReason) => ({
    selection: { mode: "demo", reason } as const,
    publisher: null,
    reconciler: null,
  });

  const mode = (env.YOUTUBE_PUBLISH_MODE ?? "").trim().toLowerCase();
  if (mode === "" || mode === "demo") return demo("disabled");
  if (mode !== "live") return demo("invalid-mode");
  if (!options.publishReady) return demo("not-configured");

  const uploader = createYouTubePublisher({ fetchImpl: options.fetchImpl });
  const reconciler = createYouTubeReconciler({ fetchImpl: options.fetchImpl });
  const analyticsReport = createYouTubeAnalytics({ fetchImpl: options.fetchImpl });
  const publisher: StudioProviders["publish"] = async (input: StudioPublishInput) => {
    if (!input.videoUrl) {
      throw new ApiError(409, "PUBLICATION_RENDER_REQUIRED", "Render and finish a video before publishing to YouTube.");
    }
    if (!input.accessToken) {
      throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before publishing.");
    }
    try {
      return await uploader.upload({
        accessToken: input.accessToken,
        videoUrl: input.videoUrl,
        title: input.title,
        description: input.description,
        visibility: input.visibility,
        scheduledAt: input.scheduledAt,
      });
    } catch (error) {
      if (!(error instanceof YouTubePublishError)) throw error;
      if (error.code === "ambiguous") {
        throw new ApiError(
          502,
          "PUBLICATION_AMBIGUOUS",
          "YouTube did not confirm the upload; the video may already exist. Reconcile before retrying.",
        );
      }
      if (error.code === "auth") {
        throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "YouTube rejected the channel authorization; connect the channel again.");
      }
      if (error.code === "quota") {
        throw new ApiError(429, "YOUTUBE_QUOTA_EXCEEDED", "The YouTube upload quota is exhausted for today.");
      }
      throw new ApiError(502, "PUBLICATION_FAILED", "YouTube did not accept the upload.");
    }
  };
  const mapReconcileError = (error: unknown): never => {
    if (!(error instanceof YouTubeReconcileError)) throw error;
    if (error.code === "auth") {
      throw new ApiError(409, "YOUTUBE_REAUTH_REQUIRED", "YouTube rejected the channel authorization; connect the channel again.");
    }
    if (error.code === "quota") {
      throw new ApiError(429, "YOUTUBE_QUOTA_EXCEEDED", "The YouTube lookup quota is exhausted for today.");
    }
    throw new ApiError(502, "PUBLICATION_RECONCILIATION_FAILED", "YouTube could not be checked for the upload.");
  };
  const reconcile: NonNullable<StudioProviders["reconcile"]> = async (input) => {
    try {
      return await reconciler.reconcile(input);
    } catch (error) {
      return mapReconcileError(error);
    }
  };
  const recentUploads: NonNullable<StudioProviders["recentUploads"]> = async (input) => {
    try {
      return await reconciler.recentUploads(input);
    } catch (error) {
      return mapReconcileError(error);
    }
  };
  const reportDay = (at: number): string => new Date(at).toISOString().slice(0, 10);
  const liveAnalytics: NonNullable<StudioProviders["liveAnalytics"]> = async (input) => {
    try {
      return await analyticsReport.query({
        accessToken: input.accessToken,
        videoId: input.postId,
        // Seven inclusive reporting days ending on the observation day.
        startDate: reportDay(input.now - 6 * 24 * 60 * 60 * 1000),
        endDate: reportDay(input.now),
      });
    } catch (error) {
      if (!(error instanceof YouTubeAnalyticsError)) throw error;
      if (error.code === "auth") {
        throw new ApiError(
          409,
          "YOUTUBE_REAUTH_REQUIRED",
          "YouTube rejected the channel authorization; connect the channel again.",
        );
      }
      if (error.code === "quota") {
        throw new ApiError(
          429,
          "YOUTUBE_ANALYTICS_REFUSED",
          "YouTube refused analytics; confirm the channel's analytics access or wait for the quota to reset.",
        );
      }
      throw new ApiError(502, "YOUTUBE_ANALYTICS_FAILED", "YouTube Analytics could not be read.");
    }
  };
  return {
    selection: { mode: "youtube" },
    publisher,
    reconciler: reconcile,
    recentUploads,
    liveAnalytics,
  };
}

export function selectStudioProviders(
  options: StudioProvidersSelectionOptions = {},
): StudioProvidersSelection {
  const env = options.env ?? process.env;
  const fake = createFakeStudioProviders();
  const evidence = selectEvidence(fake, env, options);
  const ideas = selectIdeas(env, options);
  const publish = selectPublish(env, options);

  let providers: StudioProviders = ideas.generator
    ? {
        ...evidence.providers,
        ideaMode: "ollama",
        ideas: ideas.generator.ideas,
      }
    : evidence.providers;
  if (publish.publisher && publish.reconciler) {
    providers = {
      ...providers,
      publishMode: "youtube",
      analyticsMode: "youtube",
      publish: publish.publisher,
      reconcile: publish.reconciler,
      ...(publish.recentUploads ? { recentUploads: publish.recentUploads } : {}),
      ...(publish.liveAnalytics ? { liveAnalytics: publish.liveAnalytics } : {}),
    };
  }

  return {
    providers,
    discovery: evidence.discovery,
    ideas: ideas.selection,
    publish: publish.selection,
  };
}

/**
 * The one startup warning for an explicit `live` evidence request that fell
 * back to demo, or null when no warning is warranted. The message names only
 * the reason: it never includes the configured key or any other secret.
 */
export function discoveryStartupWarning(
  env: NodeJS.ProcessEnv,
  discovery: StudioProvidersSelection["discovery"],
): string | null {
  const requested = (env.YOUTUBE_DISCOVERY_MODE ?? "").trim().toLowerCase();
  if (requested !== "live" || discovery.mode !== "demo") return null;
  return `[studio] YouTube discovery requested live but stayed demo (${discovery.reason}); no YouTube request was made.`;
}

/** The same reason-only warning for an explicit `live` publishing request. */
export function publishStartupWarning(
  env: NodeJS.ProcessEnv,
  publish: StudioProvidersSelection["publish"],
): string | null {
  const requested = (env.YOUTUBE_PUBLISH_MODE ?? "").trim().toLowerCase();
  if (requested !== "live" || publish.mode !== "demo") return null;
  return `[studio] YouTube publishing requested live but stayed demo (${publish.reason}); no upload will be attempted.`;
}

/** The same reason-only warning for an explicit `live` idea request. */
export function ideaStartupWarning(
  env: NodeJS.ProcessEnv,
  ideas: StudioIdeasSelection,
): string | null {
  const requested = (env.DISCOVERY_IDEA_MODE ?? "").trim().toLowerCase();
  if (requested !== "live" || ideas.mode !== "demo") return null;
  return `[studio] Live idea generation requested but stayed demo (${ideas.reason}); no Ollama request was made.`;
}
