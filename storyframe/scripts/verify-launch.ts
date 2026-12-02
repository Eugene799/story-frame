import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  classifyAuthConfig,
  classifyHostedLegalPage,
  classifyRelationDrift,
  compareMigrations,
  diffEnvKeys,
  scanLegalDocument,
  summarize,
  type CheckStatus,
  type HostedLegalPage,
  type LegalDocumentScan,
  type RelationRow,
} from "./launch-check";
import { listMigrations } from "./migrations";
import { parseDeployEnv } from "./sync-deploy-env";

/**
 * Read-only launch readiness evidence.
 *
 *   npm run verify:launch
 *   npm run verify:launch -- --origin https://<host> --out artifacts/launch.json
 *
 * Five checks, all read-only:
 *   1. migration history on the hosted project matches the local filenames;
 *   2. every public table has RLS, no browser role has a grant, and the service
 *      role can still read each relation;
 *   3. the legal Markdown has no bracketed placeholders or draft banner, and the
 *      published pages are not drafts (the page probe needs --origin);
 *   4. Supabase auth uses an HTTPS site URL, an allowlist without loopback, email
 *      confirmation, and a custom SMTP sender;
 *   5. the host carries exactly the key names render.yaml expects, and no key
 *      other than the two public Supabase values is exposed with a VITE_ prefix.
 *
 * No check writes, deploys, calls a provider, or changes discovery. Environment
 * values are never returned by the APIs or printed here; only key names and
 * booleans are recorded.
 *
 * Prerequisites:
 *   SUPABASE_ACCESS_TOKEN        management API: migration history, catalog, auth
 *   RENDER_API_KEY               Render API: hosted key names
 *   RENDER_SERVICE_ID            optional; otherwise resolved by service name
 *
 * Exit codes: 0 ready, 1 a check failed, 2 incomplete because a prerequisite or
 * --origin was missing, 4 invalid usage.
 */

const SUPABASE_API = "https://api.supabase.com/v1";
const RENDER_API = "https://api.render.com/v1";
const REQUEST_TIMEOUT_MS = 20_000;

interface Check {
  status: CheckStatus;
  detail?: string;
  [key: string]: unknown;
}

interface Report {
  service: "storyframe-launch-check";
  generatedAt: string;
  projectRef: string | null;
  renderServiceId: string | null;
  origin: string | null;
  checks: Record<string, Check>;
  summary: ReturnType<typeof summarize>;
}

function argument(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
}

function failDetail(error: unknown): string {
  return error instanceof Error ? error.message : "request failed";
}

async function fetchJson(url: string, init: RequestInit, what: string): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    // The status is useful; the body may echo a query and is not recorded.
    throw new Error(`${what} returned HTTP ${response.status}`);
  }
  return response.json();
}

function projectRefFromUrl(raw: string): string | null {
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname;
    const match = /^([a-z0-9-]+)\.supabase\.(co|in)$/i.exec(host);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function normalizeOrigin(raw: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function supabaseQuery(
  projectRef: string,
  token: string,
  query: string,
): Promise<Record<string, unknown>[]> {
  const body = await fetchJson(
    `${SUPABASE_API}/projects/${encodeURIComponent(projectRef)}/database/query`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query }),
    },
    "Supabase query",
  );
  if (!Array.isArray(body)) throw new Error("Supabase query returned an unexpected payload");
  return body as Record<string, unknown>[];
}

async function readRenderEnvKeys(
  apiKey: string,
  requestedServiceId: string | null,
): Promise<{ serviceId: string; keys: string[]; truncated: boolean }> {
  const headers = { authorization: `Bearer ${apiKey}` };
  let serviceId = requestedServiceId ?? process.env.RENDER_SERVICE_ID?.trim() ?? "";

  if (!serviceId) {
    const body = await fetchJson(
      `${RENDER_API}/services?name=storyframe&limit=20`,
      { headers },
      "Render service lookup",
    );
    const items = Array.isArray(body) ? (body as { service?: { id?: string; name?: string } }[]) : [];
    const matches = items.filter((item) => item.service?.name === "storyframe");
    if (matches.length !== 1) {
      throw new Error(
        `Render service lookup matched ${matches.length} services named storyframe; pass --service <srv-id>`,
      );
    }
    serviceId = matches[0]?.service?.id ?? "";
    if (!serviceId) throw new Error("Render service lookup returned no service id");
  }

  const body = await fetchJson(
    `${RENDER_API}/services/${encodeURIComponent(serviceId)}/env-vars?limit=100`,
    { headers },
    "Render env-var list",
  );
  const items = Array.isArray(body) ? (body as { envVar?: { key?: unknown } }[]) : [];
  // Copy the key only. The API returns values too; they must not leave this scope.
  const keys = items
    .map((item) => item.envVar?.key)
    .filter((key): key is string => typeof key === "string" && key.length > 0);
  return { serviceId, keys, truncated: items.length >= 100 };
}

const CATALOG_SQL = `
select
  c.relname as name,
  c.relkind as kind,
  c.relrowsecurity as rls,
  (select count(*) from pg_policies p
     where p.schemaname = 'public' and p.tablename = c.relname)::int as policies,
  (select count(*) from information_schema.role_table_grants g
     where g.table_schema = 'public' and g.table_name = c.relname
       and g.grantee in ('anon', 'authenticated'))::int as browser_grants,
  has_table_privilege('service_role', format('public.%I', c.relname), 'SELECT') as service_reads
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
order by c.relname
`;

function truthy(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function relationRows(rows: Record<string, unknown>[]): RelationRow[] {
  return rows.map((row) => ({
    name: String(row.name ?? ""),
    kind: String(row.kind ?? ""),
    rls: truthy(row.rls),
    policies: Number(row.policies ?? 0),
    browserGrants: Number(row.browser_grants ?? 0),
    serviceReads: truthy(row.service_reads),
  }));
}

async function main(): Promise<void> {
  try {
    loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      console.warn(`[launch] Could not load .env (${code ?? "unknown error"}).`);
    }
  }

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(
      [
        "Usage: npm run verify:launch -- [--origin https://<host>] [--service srv-xxxx] [--out <path>]",
        "",
        "Read-only launch evidence. Requires SUPABASE_ACCESS_TOKEN and RENDER_API_KEY;",
        "RENDER_SERVICE_ID or --service is optional when one service is named storyframe.",
        "Environment values are never read into the report; only key names are compared.",
        "",
        "Exit codes: 0 ready, 1 a check failed, 2 incomplete, 4 invalid usage.",
      ].join("\n"),
    );
    return;
  }

  const originArgument = argument("origin");
  const origin = originArgument === null ? normalizeOrigin(process.env.PREFLIGHT_ORIGIN ?? "") : normalizeOrigin(originArgument);
  if (originArgument !== null && origin === null) {
    console.error("FAIL  --origin must be an http(s) origin without a path.");
    process.exitCode = 4;
    return;
  }

  const outPath = argument("out");
  const supabaseUrl = (process.env.SUPABASE_URL ?? "").trim();
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN ?? "").trim();
  const projectRef =
    (process.env.SUPABASE_PROJECT_REF ?? "").trim() ||
    projectRefFromUrl(supabaseUrl) ||
    null;
  const renderApiKey = (process.env.RENDER_API_KEY ?? "").trim();
  const requestedServiceId = argument("service");

  const checks: Record<string, Check> = {};

  // 1. Migration history parity -------------------------------------------------
  const localFiles = listMigrations();
  if (!accessToken || !projectRef) {
    checks.migrations = {
      status: "skip",
      detail: !accessToken
        ? "SUPABASE_ACCESS_TOKEN is not set"
        : "the Supabase project ref could not be read from SUPABASE_URL",
      localCount: localFiles.length,
    };
  } else {
    try {
      const rows = await supabaseQuery(
        projectRef,
        accessToken,
        "select version from supabase_migrations.schema_migrations order by version",
      );
      const remote = rows
        .map((row) => row.version)
        .filter((value): value is string => typeof value === "string");
      checks.migrations = compareMigrations(localFiles, remote);
    } catch (error) {
      checks.migrations = {
        status: "fail",
        detail: failDetail(error),
        localCount: localFiles.length,
      };
    }
  }

  // 2. RLS and grant drift ------------------------------------------------------
  if (!accessToken || !projectRef) {
    checks.rls = {
      status: "skip",
      detail: !accessToken
        ? "SUPABASE_ACCESS_TOKEN is not set"
        : "the Supabase project ref could not be read from SUPABASE_URL",
    };
  } else {
    try {
      const rows = await supabaseQuery(projectRef, accessToken, CATALOG_SQL);
      checks.rls = classifyRelationDrift(relationRows(rows));
    } catch (error) {
      checks.rls = { status: "fail", detail: failDetail(error) };
    }
  }

  // 3. Auth configuration -------------------------------------------------------
  if (!accessToken || !projectRef) {
    checks.auth = {
      status: "skip",
      detail: !accessToken
        ? "SUPABASE_ACCESS_TOKEN is not set"
        : "the Supabase project ref could not be read from SUPABASE_URL",
    };
  } else {
    try {
      const body = await fetchJson(
        `${SUPABASE_API}/projects/${encodeURIComponent(projectRef)}/config/auth`,
        { headers: { authorization: `Bearer ${accessToken}` } },
        "Supabase auth config",
      );
      const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      checks.auth = classifyAuthConfig({
        site_url: record.site_url,
        uri_allow_list: record.uri_allow_list,
        mailer_autoconfirm: record.mailer_autoconfirm,
        smtp_host: record.smtp_host,
        external_email_enabled: record.external_email_enabled,
      });
    } catch (error) {
      checks.auth = { status: "fail", detail: failDetail(error) };
    }
  }

  // 4. Legal placeholders -------------------------------------------------------
  const documents: LegalDocumentScan[] = [];
  try {
    for (const file of ["PRIVACY_POLICY.md", "TERMS_OF_SERVICE.md"]) {
      const markdown = await readFile(
        new URL(`../docs/youtube-oauth/${file}`, import.meta.url),
        "utf8",
      );
      documents.push(scanLegalDocument(file, markdown));
    }
    checks.legal = {
      status: documents.every((document) => document.status === "pass") ? "pass" : "fail",
      documents,
    };
  } catch (error) {
    checks.legal = { status: "fail", detail: failDetail(error) };
  }

  if (origin) {
    const pages: HostedLegalPage[] = [];
    try {
      for (const path of ["/privacy", "/terms"]) {
        const response = await fetch(`${origin}${path}`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        pages.push(
          classifyHostedLegalPage(
            path,
            response.status,
            response.headers.get("content-type") ?? "",
            await response.text(),
          ),
        );
      }
      checks.legalHosted = {
        status: pages.every((page) => page.ok) ? "pass" : "fail",
        pages,
      };
    } catch (error) {
      checks.legalHosted = { status: "fail", detail: failDetail(error), pages };
    }
  } else {
    checks.legalHosted = {
      status: "skip",
      detail: "pass --origin (or PREFLIGHT_ORIGIN) to probe the published pages",
    };
  }

  // 5. Expected hosted key names ------------------------------------------------
  const deploy = parseDeployEnv(
    await readFile(new URL("../render.yaml", import.meta.url), "utf8"),
  );
  const expectedKeys = [...Object.keys(deploy.values), ...deploy.dashboardKeys].sort();
  if (!renderApiKey) {
    checks.envKeys = {
      status: "skip",
      detail: "RENDER_API_KEY is not set",
      expectedCount: expectedKeys.length,
    };
  } else {
    try {
      const hosted = await readRenderEnvKeys(renderApiKey, requestedServiceId);
      checks.envKeys = {
        ...diffEnvKeys(expectedKeys, hosted.keys),
        hostedKeyCount: hosted.keys.length,
        truncated: hosted.truncated || undefined,
        serviceId: hosted.serviceId,
      };
    } catch (error) {
      checks.envKeys = { status: "fail", detail: failDetail(error) };
    }
  }

  const summary = summarize(Object.values(checks).map((check) => check.status));
  const report: Report = {
    service: "storyframe-launch-check",
    generatedAt: new Date().toISOString(),
    projectRef,
    renderServiceId:
      typeof checks.envKeys?.serviceId === "string" ? checks.envKeys.serviceId : null,
    origin,
    checks,
    summary,
  };
  const json = `${JSON.stringify(report, null, 2)}\n`;

  if (outPath) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(outPath, json, "utf8");
  }
  process.stdout.write(json);
  console.error(
    `[launch] ${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail, ${summary.skip} skip; ready=${summary.ready}`,
  );
  process.exitCode = summary.fail > 0 ? 1 : summary.skip > 0 ? 2 : 0;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main().catch((error: unknown) => {
    console.error(`FAIL  ${failDetail(error)}`);
    process.exitCode = 2;
  });
}
