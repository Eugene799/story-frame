import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  YOUTUBE_OAUTH_CALLBACK_PATH,
  YOUTUBE_OAUTH_SCOPES,
  createMemoryYouTubeTokenStore,
  createYouTubeOAuthService,
  decryptSecret,
  encryptSecret,
  loadYouTubeOAuthSettings,
  type YouTubeOAuthSettings,
} from "./youtube-oauth";

/**
 * The YouTube submission gate has two deliberately separate layers.
 *
 * Local checks need only the repository and environment: the client flow,
 * callback, state/PKCE, token encryption, scopes, and route/store wiring. They
 * never read the facts manifest, so `--technical` is safe for CI.
 *
 * Human-confirmed submission facts live in
 * `docs/youtube-oauth/gate-facts.json`. The full gate is blocked until each of
 * the five groups is confirmed.
 */

export const YOUTUBE_LOCAL_REDIRECT_URI = "http://localhost:8787/api/oauth/google/callback";
export const DEFAULT_YOUTUBE_GATE_FACTS_PATH = fileURLToPath(
  new URL("../docs/youtube-oauth/gate-facts.json", import.meta.url),
);
const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REQUIRED_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
] as const;

export type YouTubeGateState = "pass" | "fail" | "pending";
export type YouTubeGateSection =
  | "meta"
  | "client"
  | "technical"
  | "project"
  | "channel"
  | "legal"
  | "compliance"
  | "lifecycle";

export interface YouTubeGateCheck {
  id: string;
  section: YouTubeGateSection;
  label: string;
  state: YouTubeGateState;
  detail: string;
  /** True when the check runs without reading the facts manifest. */
  local: boolean;
}

export interface YouTubeGateFacts {
  schemaVersion: 1;
  clientType: "web" | "installed" | "unknown";
  project: {
    id: string | null;
    number: string | null;
    ownsClientId: boolean | null;
    ownsApiKey: boolean | null;
    registeredRedirectUris: string[];
  };
  channel: {
    authorized: boolean | null;
    channelId: string | null;
    testUploadVideoId: string | null;
    demoVideoUrl: string | null;
  };
  legal: {
    privacyPolicyUrl: string | null;
    termsUrl: string | null;
  };
  /** Each group is true only when every prerequisite in its detail is done. */
  confirmed: {
    projectApisAndConsent: boolean | null;
    legalLinksAndReview: boolean | null;
    complianceTermsAndPolicies: boolean | null;
    complianceJustificationQuotaAuditVerification: boolean | null;
    lifecycle: boolean | null;
  };
}

export interface YouTubeGateFactsLoad {
  facts: YouTubeGateFacts;
  error: string | null;
}

export interface YouTubeGateResult {
  ok: boolean;
  technicalOnly: boolean;
  factsPath: string;
  factsError: string | null;
  checks: YouTubeGateCheck[];
  summary: { passed: number; failed: number; pending: number; total: number };
}

export interface YouTubeGateOptions {
  env?: NodeJS.ProcessEnv;
  facts?: YouTubeGateFacts;
  factsPath?: string;
  technicalOnly?: boolean;
  projectRoot?: string;
}

type ConfirmedKey = keyof YouTubeGateFacts["confirmed"];

interface ConfirmedSpec {
  key: ConfirmedKey;
  id: string;
  section: YouTubeGateSection;
  label: string;
  prerequisites: string;
}

const CONFIRMED_FACTS: ConfirmedSpec[] = [
  {
    key: "projectApisAndConsent",
    id: "project-readiness",
    section: "project",
    label: "Project APIs and consent screen ready",
    prerequisites:
      "YouTube Data API v3 and YouTube Analytics API enabled, and the OAuth consent screen configured with the app name, support email, scopes, and authorized domains.",
  },
  {
    key: "legalLinksAndReview",
    id: "legal-review",
    section: "legal",
    label: "Public links and legal review complete",
    prerequisites:
      "Privacy policy and terms linked from the public home page, with the final copy reviewed by counsel.",
  },
  {
    key: "complianceTermsAndPolicies",
    id: "compliance-terms",
    section: "compliance",
    label: "API terms and developer policies accepted",
    prerequisites: "YouTube API Services Terms accepted and the YouTube API Developer Policies reviewed.",
  },
  {
    key: "complianceJustificationQuotaAuditVerification",
    id: "compliance-approval",
    section: "compliance",
    label: "Scope, quota, audit, and OAuth verification ready",
    prerequisites:
      "Scope justification prepared, quota and upload-cost review complete, compliance audit submitted, and OAuth app verification approved.",
  },
  {
    key: "lifecycle",
    id: "lifecycle-readiness",
    section: "lifecycle",
    label: "Account and token lifecycle ready",
    prerequisites:
      "Live disconnect/revoke tested, an account-deletion path available, and the YouTube retention/deletion policy enforced.",
  },
];

const PLACEHOLDER = /^(todo|tbd|n\/?a|unknown|unset|\[.*\]|<.*>)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return !trimmed || PLACEHOLDER.test(trimmed) ? null : trimmed;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function readStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

export function emptyYouTubeGateFacts(): YouTubeGateFacts {
  return {
    schemaVersion: 1,
    clientType: "unknown",
    project: {
      id: null,
      number: null,
      ownsClientId: null,
      ownsApiKey: null,
      registeredRedirectUris: [],
    },
    channel: {
      authorized: null,
      channelId: null,
      testUploadVideoId: null,
      demoVideoUrl: null,
    },
    legal: {
      privacyPolicyUrl: null,
      termsUrl: null,
    },
    confirmed: {
      projectApisAndConsent: null,
      legalLinksAndReview: null,
      complianceTermsAndPolicies: null,
      complianceJustificationQuotaAuditVerification: null,
      lifecycle: null,
    },
  };
}

function normalizeFacts(value: Record<string, unknown>): YouTubeGateFacts {
  const project = isRecord(value.project) ? value.project : {};
  const channel = isRecord(value.channel) ? value.channel : {};
  const legal = isRecord(value.legal) ? value.legal : {};
  const confirmed = isRecord(value.confirmed) ? value.confirmed : {};
  return {
    schemaVersion: 1,
    clientType:
      value.clientType === "web" || value.clientType === "installed" ? value.clientType : "unknown",
    project: {
      id: readText(project.id),
      number: readText(project.number),
      ownsClientId: readBoolean(project.ownsClientId),
      ownsApiKey: readBoolean(project.ownsApiKey),
      registeredRedirectUris: readStringList(project.registeredRedirectUris),
    },
    channel: {
      authorized: readBoolean(channel.authorized),
      channelId: readText(channel.channelId),
      testUploadVideoId: readText(channel.testUploadVideoId),
      demoVideoUrl: readText(channel.demoVideoUrl),
    },
    legal: {
      privacyPolicyUrl: readText(legal.privacyPolicyUrl),
      termsUrl: readText(legal.termsUrl),
    },
    confirmed: {
      projectApisAndConsent: readBoolean(confirmed.projectApisAndConsent),
      legalLinksAndReview: readBoolean(confirmed.legalLinksAndReview),
      complianceTermsAndPolicies: readBoolean(confirmed.complianceTermsAndPolicies),
      complianceJustificationQuotaAuditVerification: readBoolean(
        confirmed.complianceJustificationQuotaAuditVerification,
      ),
      lifecycle: readBoolean(confirmed.lifecycle),
    },
  };
}

export function loadYouTubeGateFacts(path = DEFAULT_YOUTUBE_GATE_FACTS_PATH): YouTubeGateFactsLoad {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(parsed)) {
      return { facts: emptyYouTubeGateFacts(), error: "The gate facts file must contain a JSON object." };
    }
    if (parsed.schemaVersion !== 1) {
      return { facts: emptyYouTubeGateFacts(), error: "The gate facts file must set schemaVersion to 1." };
    }
    return { facts: normalizeFacts(parsed), error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown read error";
    return { facts: emptyYouTubeGateFacts(), error: `Could not read gate facts: ${message}` };
  }
}

function check(
  id: string,
  section: YouTubeGateSection,
  label: string,
  state: YouTubeGateState,
  detail: string,
  local = false,
): YouTubeGateCheck {
  return { id, section, label, state, detail, local };
}

function clientTypeCheck(env: NodeJS.ProcessEnv, facts: YouTubeGateFacts): YouTubeGateCheck {
  const clientId = env.YOUTUBE_DATA_CLIENT_ID?.trim() ?? "";
  if (!clientId) {
    return check("client-type", "client", "Client type", "fail", "YOUTUBE_DATA_CLIENT_ID is not configured.");
  }
  if (!clientId.endsWith(".apps.googleusercontent.com")) {
    return check("client-type", "client", "Client type", "fail", "The configured client ID is not a Google OAuth client ID.");
  }
  if (facts.clientType === "web") {
    return check("client-type", "client", "Client type", "pass", "Web application OAuth client confirmed.");
  }
  if (facts.clientType === "installed") {
    return check("client-type", "client", "Client type", "fail", "The client is recorded as an installed/desktop client.");
  }
  return check(
    "client-type",
    "client",
    "Client type",
    "pending",
    "Record clientType as \"web\" after confirming the Google Cloud client type.",
  );
}

function projectOwnershipCheck(facts: YouTubeGateFacts): YouTubeGateCheck {
  const project = facts.project;
  if (project.ownsClientId === false || project.ownsApiKey === false) {
    return check(
      "project-ownership",
      "client",
      "Project ownership",
      "fail",
      "The manifest reports that the project does not own both credentials.",
    );
  }
  const missing: string[] = [];
  if (!project.id) missing.push("project ID");
  if (!project.number) missing.push("project number");
  if (project.ownsClientId === null) missing.push("client-ID ownership");
  if (project.ownsApiKey === null) missing.push("API-key ownership");
  if (missing.length > 0) {
    return check(
      "project-ownership",
      "client",
      "Project ownership",
      "pending",
      `Supply ${missing.join(", ")} in the gate facts manifest.`,
    );
  }
  return check(
    "project-ownership",
    "client",
    "Project ownership",
    "pass",
    "One project owns the OAuth client ID and the read-only API key.",
  );
}

function projectRedirectsCheck(facts: YouTubeGateFacts, settings: YouTubeOAuthSettings | null): YouTubeGateCheck {
  if (!settings) {
    return check(
      "project-redirects",
      "project",
      "Registered redirect URIs",
      "fail",
      "Configure APP_ORIGIN first so the expected production callback is known.",
    );
  }
  if (facts.project.registeredRedirectUris.length === 0) {
    return check(
      "project-redirects",
      "project",
      "Registered redirect URIs",
      "pending",
      "List the exact production and local callbacks registered in the Google Cloud console.",
    );
  }
  const missing = [...new Set([settings.redirectUri, YOUTUBE_LOCAL_REDIRECT_URI])].filter(
    (uri) => !facts.project.registeredRedirectUris.includes(uri),
  );
  return missing.length > 0
    ? check(
        "project-redirects",
        "project",
        "Registered redirect URIs",
        "fail",
        `Missing registered callback(s): ${missing.join(", ")}`,
      )
    : check(
        "project-redirects",
        "project",
        "Registered redirect URIs",
        "pass",
        "Production and local callbacks are both registered exactly.",
      );
}

function channelCheck(facts: YouTubeGateFacts): YouTubeGateCheck {
  if (facts.channel.authorized === null) {
    return check("channel-authorized", "channel", "Authorized test channel", "pending", "Authorize a test channel and record it.");
  }
  if (!facts.channel.authorized) {
    return check("channel-authorized", "channel", "Authorized test channel", "fail", "The channel is recorded as not authorized.");
  }
  if (!facts.channel.channelId) {
    return check("channel-authorized", "channel", "Authorized test channel", "fail", "A channel is authorized but no channel ID is recorded.");
  }
  return check("channel-authorized", "channel", "Authorized test channel", "pass", "A test channel is authorized.");
}

function testUploadCheck(facts: YouTubeGateFacts): YouTubeGateCheck {
  const id = facts.channel.testUploadVideoId;
  if (!id) {
    return check("channel-test-upload", "channel", "Test upload", "pending", "Record the video ID created by a successful test upload.");
  }
  return id.length < 3
    ? check("channel-test-upload", "channel", "Test upload", "fail", "The recorded video ID is too short to be real.")
    : check("channel-test-upload", "channel", "Test upload", "pass", "A successful upload is recorded.");
}

function demoVideoCheck(facts: YouTubeGateFacts): YouTubeGateCheck {
  const value = facts.channel.demoVideoUrl;
  if (!value) {
    return check("channel-demo-video", "channel", "Demo video", "pending", "Supply the public or unlisted YouTube demo URL.");
  }
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./, "");
    const youtubeHost = host === "youtube.com" || host === "youtu.be" || host === "m.youtube.com";
    return url.protocol === "https:" && youtubeHost
      ? check("channel-demo-video", "channel", "Demo video", "pass", value)
      : check("channel-demo-video", "channel", "Demo video", "fail", "The demo must be an HTTPS youtube.com or youtu.be URL.");
  } catch {
    return check("channel-demo-video", "channel", "Demo video", "fail", "The demo URL is not valid.");
  }
}

function publicPageCheck(
  id: string,
  label: string,
  value: string | null,
  expectedPath: string,
  settings: YouTubeOAuthSettings | null,
): YouTubeGateCheck {
  if (!value) {
    return check(id, "legal", label, "pending", "Supply the published public HTTPS URL.");
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      return check(id, "legal", label, "fail", "The page must be a public HTTPS URL with no embedded credentials.");
    }
    if (url.pathname !== expectedPath || url.search || url.hash) {
      return check(id, "legal", label, "fail", `The URL must end at exactly ${expectedPath}, with no query or fragment.`);
    }
    if (settings && url.host !== new URL(settings.appOrigin).host) {
      return check(id, "legal", label, "fail", "The page must be on the same host as APP_ORIGIN.");
    }
    return check(id, "legal", label, "pass", value);
  } catch {
    return check(id, "legal", label, "fail", "The URL is not valid.");
  }
}

function confirmedCheck(spec: ConfirmedSpec, facts: YouTubeGateFacts): YouTubeGateCheck {
  const value = facts.confirmed[spec.key];
  if (value === true) return check(spec.id, spec.section, spec.label, "pass", "Confirmed.");
  if (value === false) {
    return check(spec.id, spec.section, spec.label, "fail", `Reported incomplete: ${spec.prerequisites}`);
  }
  return check(spec.id, spec.section, spec.label, "pending", spec.prerequisites);
}

function credentialFlowCheck(settingsResult: ReturnType<typeof loadYouTubeOAuthSettings>): YouTubeGateCheck {
  const settings = settingsResult.settings;
  if (!settings) {
    return check(
      "credential-flow",
      "client",
      "Credential flow",
      "fail",
      `OAuth is not configured. ${settingsResult.missing.join(" ")}`,
      true,
    );
  }
  return check(
    "credential-flow",
    "client",
    "Credential flow",
    "pass",
    settings.flow === "secret"
      ? "Confidential Web application client with a client secret."
      : "Public client using PKCE; no client secret is required.",
    true,
  );
}

function redirectUriCheck(settings: YouTubeOAuthSettings | null): YouTubeGateCheck {
  return settings
    ? check("redirect-uri", "client", "Redirect URI", "pass", settings.redirectUri, true)
    : check(
        "redirect-uri",
        "client",
        "Redirect URI",
        "fail",
        "APP_ORIGIN and YOUTUBE_OAUTH_REDIRECT_URI must both be configured.",
        true,
      );
}

function tokenEncryptionCheck(): YouTubeGateCheck {
  try {
    const key = randomBytes(32);
    const encrypted = encryptSecret("youtube-gate-self-check", key);
    if (
      JSON.stringify(encrypted).includes("youtube-gate-self-check") ||
      decryptSecret(encrypted, key) !== "youtube-gate-self-check"
    ) {
      return check("token-encryption", "technical", "Token encryption", "fail", "The encryption self-check did not round-trip ciphertext safely.", true);
    }
    return check(
      "token-encryption",
      "technical",
      "Token encryption",
      "pass",
      "AES-256-GCM encrypt/decrypt round-trip passed and the payload is not plaintext.",
      true,
    );
  } catch {
    return check("token-encryption", "technical", "Token encryption", "fail", "The encryption self-check threw.", true);
  }
}

function oauthStateCheck(settings: YouTubeOAuthSettings | null): YouTubeGateCheck {
  if (!settings) {
    return check("oauth-state", "technical", "Signed state and PKCE", "fail", "OAuth settings are incomplete.", true);
  }
  try {
    const service = createYouTubeOAuthService({
      settings,
      store: createMemoryYouTubeTokenStore(),
      now: () => Date.now(),
    });
    const url = new URL(service.start("00000000-0000-4000-8000-000000000000").authorizationUrl);
    const missing = ["state", "client_id", "redirect_uri", "scope", "access_type", "prompt"].filter(
      (name) => !url.searchParams.get(name),
    );
    if (missing.length > 0) {
      return check("oauth-state", "technical", "Signed state and PKCE", "fail", `The authorization URL is missing: ${missing.join(", ")}.`, true);
    }
    if (url.searchParams.get("redirect_uri") !== settings.redirectUri) {
      return check("oauth-state", "technical", "Signed state and PKCE", "fail", "The authorization URL does not use the configured callback.", true);
    }
    if (
      settings.flow === "pkce" &&
      (url.searchParams.get("code_challenge_method") !== "S256" || !url.searchParams.get("code_challenge"))
    ) {
      return check("oauth-state", "technical", "Signed state and PKCE", "fail", "PKCE is selected but there is no S256 challenge.", true);
    }
    return check(
      "oauth-state",
      "technical",
      "Signed state and PKCE",
      "pass",
      "The authorization URL carries signed state, the exact callback, offline access, and the selected flow's challenge.",
      true,
    );
  } catch {
    return check("oauth-state", "technical", "Signed state and PKCE", "fail", "The state/PKCE self-check threw.", true);
  }
}

function scopesCheck(): YouTubeGateCheck {
  const missing = REQUIRED_SCOPES.filter((scope) => !YOUTUBE_OAUTH_SCOPES.includes(scope));
  return missing.length > 0
    ? check("oauth-scopes", "technical", "OAuth scopes", "fail", `Missing scopes: ${missing.join(", ")}`, true)
    : check("oauth-scopes", "technical", "OAuth scopes", "pass", REQUIRED_SCOPES.join(" "), true);
}

function readSource(projectRoot: string, relativePath: string): string | null {
  try {
    return readFileSync(join(projectRoot, relativePath), "utf8");
  } catch {
    return null;
  }
}

function implementationCheck(projectRoot: string): YouTubeGateCheck {
  const missing: string[] = [];
  const appSource = readSource(projectRoot, "server/app.ts");
  const paths = [
    YOUTUBE_OAUTH_CALLBACK_PATH,
    "/api/youtube/oauth/start",
    "/api/youtube/oauth/status",
    "/api/youtube/oauth/disconnect",
  ];
  if (!appSource || !paths.every((path) => appSource.includes(path))) missing.push("server routes");

  const storeSource = readSource(projectRoot, "server/studio-store.ts");
  if (!storeSource?.includes('"youtube_oauth"')) missing.push("studio-store kind");
  const migration = (() => {
    try {
      return readdirSync(join(projectRoot, "supabase/migrations")).find((name) =>
        name.includes("youtube_oauth"),
      );
    } catch {
      return undefined;
    }
  })();
  if (!migration || !readSource(projectRoot, `supabase/migrations/${migration}`)?.includes("'youtube_oauth'")) {
    missing.push("token-store migration");
  }

  const unit = readSource(projectRoot, "tests/youtube-oauth.test.ts");
  const routes = readSource(projectRoot, "tests/youtube-oauth-routes.test.ts");
  if (!unit?.includes("googleFetch") || !routes?.includes("googleFetch")) missing.push("lifecycle test doubles");

  return missing.length > 0
    ? check(
        "implementation",
        "technical",
        "OAuth implementation wiring",
        "fail",
        `Missing or unverified: ${missing.join(", ")}.`,
        true,
      )
    : check(
        "implementation",
        "technical",
        "OAuth implementation wiring",
        "pass",
        "Routes, token-store kind, migration, and lifecycle test doubles are present.",
        true,
      );
}

export function runYouTubeGate(options: YouTubeGateOptions = {}): YouTubeGateResult {
  const env = options.env ?? process.env;
  const projectRoot = options.projectRoot ?? PROJECT_ROOT;
  const factsPath = options.factsPath ?? DEFAULT_YOUTUBE_GATE_FACTS_PATH;
  const technicalOnly = options.technicalOnly === true;

  let facts = options.facts ?? emptyYouTubeGateFacts();
  let factsError: string | null = null;
  if (!technicalOnly && !options.facts) {
    const loaded = loadYouTubeGateFacts(factsPath);
    facts = loaded.facts;
    factsError = loaded.error;
  }

  const settingsResult = loadYouTubeOAuthSettings(env);
  const settings = settingsResult.settings;
  const checks: YouTubeGateCheck[] = [];

  if (!technicalOnly) {
    checks.push(
      check(
        "facts-manifest",
        "meta",
        "Gate facts manifest",
        factsError ? "fail" : "pass",
        factsError ?? factsPath,
      ),
    );
    checks.push(clientTypeCheck(env, facts), projectOwnershipCheck(facts), projectRedirectsCheck(facts, settings));
  }

  checks.push(
    credentialFlowCheck(settingsResult),
    redirectUriCheck(settings),
    tokenEncryptionCheck(),
    oauthStateCheck(settings),
    scopesCheck(),
    implementationCheck(projectRoot),
  );

  if (!technicalOnly) {
    checks.push(
      channelCheck(facts),
      testUploadCheck(facts),
      demoVideoCheck(facts),
      publicPageCheck("legal-privacy-policy", "Privacy policy published", facts.legal.privacyPolicyUrl, "/privacy", settings),
      publicPageCheck("legal-terms", "Terms published", facts.legal.termsUrl, "/terms", settings),
      ...CONFIRMED_FACTS.map((spec) => confirmedCheck(spec, facts)),
    );
  }

  const failed = checks.filter((item) => item.state === "fail").length;
  const pending = checks.filter((item) => item.state === "pending").length;
  const passed = checks.filter((item) => item.state === "pass").length;
  return {
    ok: failed === 0 && pending === 0,
    technicalOnly,
    factsPath,
    factsError,
    checks,
    summary: { passed, failed, pending, total: checks.length },
  };
}

const SECTION_LABELS: { section: YouTubeGateSection; label: string }[] = [
  { section: "meta", label: "Gate inputs" },
  { section: "client", label: "Client inputs" },
  { section: "technical", label: "Executable OAuth checks" },
  { section: "project", label: "Google project" },
  { section: "channel", label: "Channel and test assets" },
  { section: "legal", label: "Public legal pages" },
  { section: "compliance", label: "Compliance and quota" },
  { section: "lifecycle", label: "Account and token lifecycle" },
];

export function formatYouTubeGateReport(result: YouTubeGateResult): string {
  const lines: string[] = [
    result.technicalOnly
      ? `YouTube OAuth technical preflight: ${result.ok ? "PASS" : "FAIL"}`
      : `YouTube submission gate: ${result.ok ? "PASS" : "BLOCKED"}`,
    `${result.summary.total} checks: ${result.summary.passed} passed, ${result.summary.failed} failed, ${result.summary.pending} pending`,
  ];
  if (!result.technicalOnly) {
    lines.push(`Facts manifest: ${result.factsPath}${result.factsError ? ` (${result.factsError})` : ""}`);
  }
  for (const { section, label } of SECTION_LABELS) {
    const items = result.checks.filter((item) => item.section === section);
    if (items.length === 0) continue;
    lines.push("", label);
    for (const item of items) {
      const state = item.state === "pass" ? "PASS" : item.state === "fail" ? "FAIL" : "PENDING";
      lines.push(`  ${state.padEnd(8)} ${item.label} — ${item.detail}`);
    }
  }
  if (result.technicalOnly) {
    lines.push("", "Manual Google, legal, compliance, and lifecycle facts were skipped; run without --technical for the full gate.");
  }
  return lines.join("\n");
}
