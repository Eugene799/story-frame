import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import {
  compareBaseline,
  isDocumentationPath,
  parseRecordedBaseline,
  type DeployRecord,
  type LiveBaseline,
} from "./runbook-state";

/**
 * Compare the release runbook's recorded deploy baseline with the live
 * deployment.
 *
 * The hosted-settings table in `docs/runbooks/release.md` names the deploy and
 * commit that were verified, and nothing forced that record to keep matching
 * the service. This check reads the two rows, asks `/api/version` what is
 * actually live, and (when credentials are present) confirms the recorded
 * deploy shipped the recorded commit. It prints the rows to paste when a code
 * release moved the baseline and exits non-zero until they are updated.
 *
 * A live commit that is ahead of the record by documentation-only commits
 * passes: editing the runbook deploys a new commit, and the table must not be
 * invalidated by the edit that keeps it current.
 *
 * Usage: npm run check:runbook -- https://<origin>
 *        (or PREFLIGHT_ORIGIN)
 * Env: GITHUB_TOKEN + GITHUB_REPOSITORY to prove a doc-only gap,
 *      RENDER_API_KEY + RENDER_SERVICE_ID to check the recorded deploy.
 * Exit codes: 0 the record matches the live deployment, 1 it does not,
 * 2 the check could not run.
 * It prints no secret and never mutates the deployment or the runbook.
 */

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  loadEnvFile(envPath);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT") console.warn(`[runbook] Could not load ${envPath} (${code ?? "unknown error"}).`);
}

function value(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw && raw.length > 0 ? raw : null;
}

const requested = (process.argv[2] ?? value("PREFLIGHT_ORIGIN") ?? "").trim();
if (!requested) {
  console.error("SKIP  Pass the deployment origin: npm run check:runbook -- https://<origin>");
  process.exit(2);
}

let origin: string;
try {
  const url = new URL(requested);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("the origin must start with http:// or https://");
  }
  origin = `${url.protocol}//${url.host}`;
  if (origin !== requested.replace(/\/+$/, "")) {
    throw new Error(`use an origin only, without a path: ${origin}`);
  }
} catch (error) {
  console.error(`SKIP  ${error instanceof Error ? error.message : "The origin is not a URL."}`);
  process.exit(2);
}

const runbookPath = fileURLToPath(new URL("../docs/runbooks/release.md", import.meta.url));
let markdown: string;
try {
  markdown = await readFile(runbookPath, "utf8");
} catch {
  console.error(`SKIP  Could not read ${runbookPath}.`);
  process.exit(2);
}

const recorded = parseRecordedBaseline(markdown);

async function readLiveCommit(): Promise<string | null> {
  try {
    const response = await fetch(`${origin}/api/version`, {
      headers: { accept: "application/json", "cache-control": "no-store" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { commit?: unknown };
    return typeof body.commit === "string" && /^[0-9a-f]{7,40}$/i.test(body.commit)
      ? body.commit.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/**
 * True when every file between the two commits is documentation. `null` means
 * the diff could not be read, which the comparison treats as unproven.
 */
async function docsOnlyBetween(base: string, head: string): Promise<boolean | null> {
  const token = value("GITHUB_TOKEN");
  const repo = value("GITHUB_REPOSITORY");
  if (!token || !repo || base === head) return null;
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/compare/${base}...${head}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "storyframe-runbook-check",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { files?: { filename?: unknown }[] };
    // The compare API truncates at 300 files; a truncated diff proves nothing.
    if (!Array.isArray(body.files) || body.files.length >= 300) return null;
    return body.files.every(
      (file) => typeof file.filename === "string" && isDocumentationPath(file.filename),
    );
  } catch {
    return null;
  }
}

type RenderDeploy = {
  deploy?: {
    id?: unknown;
    status?: unknown;
    commit?: { id?: unknown };
    createdAt?: unknown;
    finishedAt?: unknown;
  };
};

function toDeployRecord(entry: RenderDeploy): DeployRecord | null {
  const deploy = entry.deploy;
  const id = typeof deploy?.id === "string" ? deploy.id : null;
  const commit = typeof deploy?.commit?.id === "string" ? deploy.commit.id.toLowerCase() : null;
  if (!id || !commit) return null;
  return {
    id,
    commit,
    createdAt: typeof deploy?.createdAt === "string" ? deploy.createdAt : null,
    finishedAt: typeof deploy?.finishedAt === "string" ? deploy.finishedAt : null,
  };
}

/**
 * Read the service's recent deploys so the recorded id can be tied to the
 * recorded commit. Without both values the check says the deploy was not
 * checked rather than guessing.
 */
async function readDeploys(recordedId: string | null): Promise<{
  checked: boolean;
  latest: DeployRecord | null;
  recorded: DeployRecord | null;
}> {
  const key = value("RENDER_API_KEY");
  const service = value("RENDER_SERVICE_ID");
  if (!key || !service) return { checked: false, latest: null, recorded: null };
  try {
    const response = await fetch(
      `https://api.render.com/v1/services/${service}/deploys?limit=20`,
      {
        headers: { accept: "application/json", authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok) return { checked: false, latest: null, recorded: null };
    const body = (await response.json()) as unknown;
    if (!Array.isArray(body)) return { checked: false, latest: null, recorded: null };
    const deploys = body
      .map((entry) => toDeployRecord(entry as RenderDeploy))
      .filter((deploy): deploy is DeployRecord => deploy !== null);
    return {
      checked: true,
      latest: deploys[0] ?? null,
      recorded: recordedId ? (deploys.find((deploy) => deploy.id === recordedId) ?? null) : null,
    };
  } catch {
    return { checked: false, latest: null, recorded: null };
  }
}

const liveCommit = await readLiveCommit();
if (!liveCommit) {
  console.error(`FAIL  ${origin}/api/version did not return a commit id.`);
  process.exit(1);
}

const [docsOnly, render] = await Promise.all([
  recorded.commit && recorded.commit !== liveCommit
    ? docsOnlyBetween(recorded.commit, liveCommit)
    : Promise.resolve<boolean | null>(null),
  readDeploys(recorded.deployId),
]);

const live: LiveBaseline = {
  commit: liveCommit,
  docsOnlyAhead: docsOnly,
  ...(render.checked ? { latestDeploy: render.latest, recordedDeploy: render.recorded } : {}),
};

const comparison = compareBaseline(recorded, live);

console.log(`StoryFrame release runbook vs ${origin}`);
for (const note of comparison.notes) console.log(`NOTE  ${note}`);
for (const problem of comparison.problems) console.log(`FAIL  ${problem}`);

if (comparison.status === "pass") {
  console.log("PASS  the recorded baseline matches the live deployment");
  process.exit(0);
}

console.log("FAIL  the hosted-settings table in docs/runbooks/release.md is stale");
if (comparison.suggestedRows.length > 0) {
  console.log("      Replace these rows with:");
  for (const row of comparison.suggestedRows) console.log(`      ${row}`);
}
process.exit(1);
