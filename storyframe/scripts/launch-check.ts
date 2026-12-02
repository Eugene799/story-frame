/**
 * Pure classification for the read-only launch check.
 *
 * Nothing here performs I/O, reads a credential, or prints a value. The CLI in
 * `verify-launch.ts` fetches the hosted evidence and passes it through these
 * functions, so every judgement can be unit-tested without a network.
 */

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export type MigrationParity = {
  status: CheckStatus;
  localCount: number;
  remoteCount: number;
  missing: string[];
  extra: string[];
  duplicates: string[];
};

/** `20261201120000_add_x.sql` -> `20261201120000`. */
export function migrationVersion(fileName: string): string {
  const separator = fileName.indexOf("_");
  return separator === -1 ? fileName : fileName.slice(0, separator);
}

function duplicatesOf(values: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    else seen.add(value);
  }
  return [...duplicates].sort();
}

/**
 * The hosted history must be exactly the local filename set: no migration that
 * exists only on one side, and no timestamp recorded twice.
 */
export function compareMigrations(
  localFiles: string[],
  remoteVersions: string[],
): MigrationParity {
  const local = localFiles.map(migrationVersion);
  const localSet = new Set(local);
  const remoteSet = new Set(remoteVersions);
  const missing = [...localSet].filter((version) => !remoteSet.has(version)).sort();
  const extra = [...remoteSet].filter((version) => !localSet.has(version)).sort();
  const duplicates = [...new Set([...duplicatesOf(local), ...duplicatesOf(remoteVersions)])].sort();

  return {
    status: missing.length || extra.length || duplicates.length ? "fail" : "pass",
    localCount: local.length,
    remoteCount: remoteVersions.length,
    missing,
    extra,
    duplicates,
  };
}

const PLACEHOLDER = /\[[A-Z][A-Z0-9 /&'.,-]*\]/g;
/** The first blockquote in both legal drafts is an internal publishing notice. */
const DRAFT_BANNER = /^\s*>\s*\*\*Draft status/im;

export interface LegalDocumentScan {
  file: string;
  placeholders: string[];
  draftBanner: boolean;
  status: CheckStatus;
}

/** Bracketed uppercase values are the drafts' deliberate placeholders. */
export function scanLegalDocument(file: string, markdown: string): LegalDocumentScan {
  const placeholders = [...new Set(markdown.match(PLACEHOLDER) ?? [])].sort();
  const draftBanner = DRAFT_BANNER.test(markdown);
  return {
    file,
    placeholders,
    draftBanner,
    status: placeholders.length || draftBanner ? "fail" : "pass",
  };
}

export interface HostedLegalPage {
  path: string;
  status: number;
  contentType: string;
  draftNotice: boolean;
  placeholders: string[];
  heading: boolean;
  ok: boolean;
}

/** The reviewed page carries its own H1; the SPA shell carries none. */
const EXPECTED_LEGAL_HEADINGS: Record<string, string> = {
  "/privacy": "StoryFrame Privacy Policy",
  "/terms": "StoryFrame Terms of Service",
};

/** The served page must be the reviewed copy, not the draft or the SPA shell. */
export function classifyHostedLegalPage(
  path: string,
  status: number,
  contentType: string,
  body: string,
): HostedLegalPage {
  const placeholders = [...new Set(body.match(PLACEHOLDER) ?? [])].sort().slice(0, 10);
  const draftNotice = /Draft for review\./.test(body);
  const expectedHeading = EXPECTED_LEGAL_HEADINGS[path] ?? null;
  const heading =
    expectedHeading !== null &&
    new RegExp(`<h1[^>]*>\\s*${expectedHeading}\\s*</h1>`, "i").test(body);
  return {
    path,
    status,
    contentType,
    draftNotice,
    placeholders,
    heading,
    ok:
      status === 200 &&
      contentType.includes("text/html") &&
      !draftNotice &&
      placeholders.length === 0 &&
      heading,
  };
}

export interface AuthConfigLike {
  site_url?: unknown;
  uri_allow_list?: unknown;
  mailer_autoconfirm?: unknown;
  smtp_host?: unknown;
  external_email_enabled?: unknown;
}

export type AuthConfigCheck = {
  status: CheckStatus;
  siteUrl: string | null;
  siteUrlIsHttps: boolean;
  allowListIncludesSite: boolean;
  allowListHasLoopback: boolean;
  allowListHasWildcard: boolean;
  emailConfirmationsRequired: boolean;
  customSmtpConfigured: boolean;
  findings: string[];
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A launch auth configuration is an HTTPS site URL, an allowlist that names it
 * and no longer allows loopback, confirmation emails on, and a custom SMTP
 * sender. Values are reported only as booleans where they could be personal.
 */
export function classifyAuthConfig(config: AuthConfigLike): AuthConfigCheck {
  const siteUrl = text(config.site_url) || null;
  let siteOrigin: string | null = null;
  if (siteUrl) {
    try {
      siteOrigin = new URL(siteUrl).origin;
    } catch {
      siteOrigin = null;
    }
  }

  const loopback = /localhost|127\.0\.0\.1|\[::1\]/i;
  const siteUrlIsHttps = siteOrigin !== null && siteOrigin.startsWith("https://");
  const allowListEntries = text(config.uri_allow_list)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const allowListIncludesSite =
    siteOrigin !== null &&
    allowListEntries.some(
      (entry) => entry === siteOrigin || entry === `${siteOrigin}/`,
    );
  const allowListHasLoopback = allowListEntries.some((entry) => loopback.test(entry));
  const allowListHasWildcard = allowListEntries.includes("*");
  const emailConfirmationsRequired = config.mailer_autoconfirm === false;
  const customSmtpConfigured = text(config.smtp_host).length > 0;

  const findings: string[] = [];
  if (!siteUrl) findings.push("site_url is missing");
  else if (!siteUrlIsHttps) findings.push("site_url is not https");
  else if (loopback.test(siteUrl)) findings.push("site_url points at loopback");
  if (!allowListIncludesSite) findings.push("uri_allow_list does not include the site origin");
  if (allowListHasLoopback) findings.push("uri_allow_list still allows loopback");
  if (allowListHasWildcard) findings.push("uri_allow_list is a wildcard");
  if (typeof config.mailer_autoconfirm !== "boolean") findings.push("mailer_autoconfirm is missing");
  else if (!emailConfirmationsRequired) findings.push("mailer_autoconfirm is true");
  if (!customSmtpConfigured) findings.push("custom SMTP is not configured");
  if (config.external_email_enabled === false) findings.push("email signups are disabled");

  return {
    status: findings.length ? "fail" : "pass",
    siteUrl,
    siteUrlIsHttps,
    allowListIncludesSite,
    allowListHasLoopback,
    allowListHasWildcard,
    emailConfirmationsRequired,
    customSmtpConfigured,
    findings,
  };
}

/** Browser-visible values. Any other VITE_ key would ship server data to clients. */
export const CLIENT_SAFE_KEYS = new Set([
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
]);

/** Features that stay off without these; launch can hide them instead. */
export const OPTIONAL_HOSTED_KEYS = new Set([
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_AI_API_TOKEN",
  "DEEPGRAM_API_KEY",
  "EVERYPIXEL_CLIENT_ID",
  "EVERYPIXEL_SECRET_ID",
  "JSON2VIDEO_API_KEY",
  "LEONARDO_API_KEY",
  "OLLAMA_API_KEY",
  "PEXELS_API_KEY",
  "PIXABAY_API_KEY",
]);

export type EnvKeyDiff = {
  status: CheckStatus;
  expectedCount: number;
  present: string[];
  missing: string[];
  missingRequired: string[];
  missingOptional: string[];
  unexpected: string[];
  clientExposed: string[];
};

/**
 * Compare the expected key names (from render.yaml) with the keys on the host.
 * Only names are handled: a value must never reach this function.
 */
export function diffEnvKeys(expected: string[], actual: string[]): EnvKeyDiff {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const present = [...actualSet].filter((key) => expectedSet.has(key)).sort();
  const missing = [...expectedSet].filter((key) => !actualSet.has(key)).sort();
  const missingRequired = missing.filter((key) => !OPTIONAL_HOSTED_KEYS.has(key));
  const missingOptional = missing.filter((key) => OPTIONAL_HOSTED_KEYS.has(key));
  const unexpected = [...actualSet].filter((key) => !expectedSet.has(key)).sort();
  const clientExposed = [...actualSet]
    .filter((key) => key.startsWith("VITE_") && !CLIENT_SAFE_KEYS.has(key))
    .sort();

  return {
    status:
      missingRequired.length || clientExposed.length
        ? "fail"
        : missingOptional.length || unexpected.length
          ? "warn"
          : "pass",
    expectedCount: expectedSet.size,
    present,
    missing,
    missingRequired,
    missingOptional,
    unexpected,
    clientExposed,
  };
}

export interface RelationRow {
  name: string;
  kind: string;
  rls: boolean;
  browserGrants: number;
  serviceReads: boolean;
}

export type RelationDrift = {
  status: CheckStatus;
  tables: number;
  views: number;
  rlsDisabled: string[];
  browserGrants: { name: string; grants: number }[];
  serviceReadMissing: string[];
};

/**
 * Every public table must have RLS enabled, no relation may grant a browser
 * role, and the service role the server uses must still be able to read each
 * one. RLS is not required on views; their row access comes from the tables.
 */
export function classifyRelationDrift(rows: RelationRow[]): RelationDrift {
  const tables = rows.filter((row) => row.kind === "r" || row.kind === "p");
  const views = rows.filter((row) => row.kind === "v" || row.kind === "m");
  const rlsDisabled = tables
    .filter((row) => !row.rls)
    .map((row) => row.name)
    .sort();
  const browserGrants = rows
    .filter((row) => row.browserGrants > 0)
    .map((row) => ({ name: row.name, grants: row.browserGrants }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const serviceReadMissing = rows
    .filter((row) => !row.serviceReads)
    .map((row) => row.name)
    .sort();

  return {
    status:
      rows.length === 0 ||
      rlsDisabled.length ||
      browserGrants.length ||
      serviceReadMissing.length
        ? "fail"
        : "pass",
    tables: tables.length,
    views: views.length,
    rlsDisabled,
    browserGrants,
    serviceReadMissing,
  };
}

export interface VersionProbe {
  ok: boolean;
  commit: string | null;
  builtAt: string | null;
  expectedCommit: string | null;
  noStore: boolean;
  findings: string[];
}

const BUILD_COMMIT = /^[0-9a-f]{7,40}$/i;

/**
 * `GET /api/version` is the deploy's identity: a hex commit written by the
 * build, a `no-store` response so no proxy can serve an old one, and, when the
 * caller knows which commit was pushed, an exact match. Without an expected
 * commit the probe still requires a real build id and reports which one is
 * live, so a manual run can compare it.
 */
export function classifyVersionProbe(input: {
  status: number;
  contentType: string;
  cacheControl: string;
  body: unknown;
  expectedCommit?: string | null;
}): VersionProbe {
  const record =
    typeof input.body === "object" && input.body !== null
      ? (input.body as Record<string, unknown>)
      : {};
  const rawCommit = typeof record.commit === "string" ? record.commit.trim().toLowerCase() : "";
  const commit = BUILD_COMMIT.test(rawCommit) ? rawCommit : null;
  const rawBuiltAt = typeof record.builtAt === "string" ? record.builtAt.trim() : "";
  const builtAt =
    rawBuiltAt && Number.isFinite(Date.parse(rawBuiltAt))
      ? new Date(Date.parse(rawBuiltAt)).toISOString()
      : null;
  const expectedCommit =
    typeof input.expectedCommit === "string" && input.expectedCommit.trim().length > 0
      ? input.expectedCommit.trim().toLowerCase()
      : null;
  const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(input.cacheControl);

  const findings: string[] = [];
  if (input.status !== 200) findings.push(`HTTP ${input.status}`);
  if (!input.contentType.includes("application/json")) findings.push("content-type is not JSON");
  if (commit === null) findings.push("body has no build commit");
  if (!noStore) findings.push("Cache-Control is not no-store");
  if (expectedCommit !== null && commit !== null && commit !== expectedCommit) {
    findings.push(`commit ${commit} does not match expected ${expectedCommit}`);
  }

  return {
    ok: findings.length === 0,
    commit,
    builtAt,
    expectedCommit,
    noStore,
    findings,
  };
}

export interface LaunchSummary {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
  ready: boolean;
}

/** `ready` requires every check to have produced evidence and none to fail. */
export function summarize(statuses: CheckStatus[]): LaunchSummary {
  const count = (status: CheckStatus): number =>
    statuses.filter((value) => value === status).length;
  const fail = count("fail");
  const skip = count("skip");
  return {
    pass: count("pass"),
    warn: count("warn"),
    fail,
    skip,
    ready: fail === 0 && skip === 0,
  };
}
