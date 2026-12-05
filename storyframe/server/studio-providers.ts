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
import { createFakeStudioProviders, type StudioProviders } from "./fake-studio";
import { findModel, resolveModels } from "./models";
import { createYouTubeDataClient, isYouTubeDataApiKey } from "./youtube-data";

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

export type StudioProvidersSelection = {
  providers: StudioProviders;
  discovery:
    | { mode: "demo"; reason: DiscoveryEvidenceDemoReason }
    | { mode: "youtube" };
  ideas: StudioIdeasSelection;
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

export function selectStudioProviders(
  options: StudioProvidersSelectionOptions = {},
): StudioProvidersSelection {
  const env = options.env ?? process.env;
  const fake = createFakeStudioProviders();
  const evidence = selectEvidence(fake, env, options);
  const ideas = selectIdeas(env, options);

  const providers: StudioProviders = ideas.generator
    ? {
        ...evidence.providers,
        ideaMode: "ollama",
        ideas: ideas.generator.ideas,
      }
    : evidence.providers;

  return { providers, discovery: evidence.discovery, ideas: ideas.selection };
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

/** The same reason-only warning for an explicit `live` idea request. */
export function ideaStartupWarning(
  env: NodeJS.ProcessEnv,
  ideas: StudioIdeasSelection,
): string | null {
  const requested = (env.DISCOVERY_IDEA_MODE ?? "").trim().toLowerCase();
  if (requested !== "live" || ideas.mode !== "demo") return null;
  return `[studio] Live idea generation requested but stayed demo (${ideas.reason}); no Ollama request was made.`;
}
