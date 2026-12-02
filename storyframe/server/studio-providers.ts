/**
 * Studio provider selection seam.
 *
 * D1-D5 live evidence is opt-in and off by default. The returned bundle always
 * keeps the deterministic fake idea, translation, publishing, and analytics
 * providers, so those paths stay demo-labeled. Only `evidence`, its saved-id
 * refresh, and its quota/account reads are replaced, and only when every
 * prerequisite exists:
 *
 *   1. `YOUTUBE_DISCOVERY_MODE=live`
 *   2. `YOUTUBE_DATA_API_KEY` is a real Data API key (`AIza...`)
 *   3. the Supabase URL and service-role key that hold quota ledger migrations 41–42
 *
 * Anything else returns the fake bundle with a reason, and makes no network
 * call. Enabling `live` is an operator assertion that migrations 41–42 are applied;
 * a missing ledger fails closed at the first reservation instead of silently
 * falling back to demo evidence.
 */

import {
  createSupabaseDiscoveryAccountLedger,
  createSupabaseDiscoveryQuotaLedger,
} from "./discovery-quota";
import { createYouTubeDiscoveryEvidence } from "./discovery-youtube";
import { createFakeStudioProviders, type StudioProviders } from "./fake-studio";
import { createYouTubeDataClient, isYouTubeDataApiKey } from "./youtube-data";

export type DiscoveryEvidenceDemoReason =
  | "disabled"
  | "invalid-mode"
  | "missing-data-key"
  | "not-a-data-key"
  | "missing-ledger";

export type StudioProvidersSelection = {
  providers: StudioProviders;
  discovery:
    | { mode: "demo"; reason: DiscoveryEvidenceDemoReason }
    | { mode: "youtube" };
};

export interface StudioProvidersSelectionOptions {
  env?: NodeJS.ProcessEnv;
  supabaseUrl?: string | null;
  supabaseServiceRoleKey?: string | null;
  /** Supabase ledger request timeout; 5s matches the auth-store default. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function selectStudioProviders(
  options: StudioProvidersSelectionOptions = {},
): StudioProvidersSelection {
  const env = options.env ?? process.env;
  const fake = createFakeStudioProviders();
  const demo = (reason: DiscoveryEvidenceDemoReason): StudioProvidersSelection => ({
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

/**
 * The one startup warning for an explicit `live` request that fell back to
 * demo, or null when no warning is warranted. The message names only the
 * reason: it never includes the configured key or any other secret.
 */
export function discoveryStartupWarning(
  env: NodeJS.ProcessEnv,
  discovery: StudioProvidersSelection["discovery"],
): string | null {
  const requested = (env.YOUTUBE_DISCOVERY_MODE ?? "").trim().toLowerCase();
  if (requested !== "live" || discovery.mode !== "demo") return null;
  return `[studio] YouTube discovery requested live but stayed demo (${discovery.reason}); no YouTube request was made.`;
}
