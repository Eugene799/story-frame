import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import {
  applySuggestedRows,
  compareBaseline,
  isDocumentationPath,
  parseRecordedBaseline,
  repoSlugFromUrl,
  sameCommit,
  type DeployRecord,
  type LiveBaseline,
} from "./runbook-state";

/**
 * Compare the release runbook's recorded deploy baseline with the live
 * deployment, and rewrite the record when a release moved it.
 *
 * The hosted-settings table in `docs/runbooks/release.md` names the deploy and
 * commit that were verified, and nothing forced that record to keep matching
 * the service. This check reads the two rows, asks `/api/version` what is
 * actually live, and (when credentials are present) confirms the recorded
 * deploy shipped the recorded commit.
 *
 * A live commit that is ahead of the record by documentation-only commits
 * passes, because editing the runbook deploys a new commit. Proving that needs
 * the compare API, so set `GH_TOKEN` (or `GITHUB_TOKEN`); without a token the
 * gap is unproven and the check fails.
 *
 * Usage: npm run check:runbook -- https://<origin> [--fix]
 *        (or PREFLIGHT_ORIGIN)
 * Env: GH_TOKEN or GITHUB_TOKEN (repository read access) to prove a doc-only
 *      gap, GITHUB_REPOSITORY or a GitHub `origin` remote to pick the repo,
 *      RENDER_API_KEY + RENDER_SERVICE_ID to check and rewrite the deploy row.
 * Exit codes: 0 the record matches the live deployment (or --fix rewrote it),
 * 1 it does not, 2 the check could not run.
 * It prints no secret. Without `--fix` it never mutates the runbook or the
 * deployment.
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

const args = process.argv.slice(2);
const fix = args.includes("--fix");
const positional = args.filter((argument) => !argument.startsWith("--"));
const requested = (positional[0] ?? value("PREFLIGHT_ORIGIN") ?? "").trim();
if (!requested) {
  console.error("SKIP  Pass the deployment origin: npm run check:runbook -- https://<origin> [--fix]");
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

/** `owner/repo`, from the workflow's env or the local `origin` remote. */
function repositorySlug(): string | null {
  const fromEnv = value("GITHUB_REPOSITORY");
  if (fromEnv && /^[^/\s]+\/[^/\s]+$/.test(fromEnv)) return fromEnv;
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return repoSlugFromUrl(remote);
  } catch {
    return null;
  }
}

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

type DocsOnly = { value: boolean | null; detail: string | null };

/**
 * True when every file between the two commits is documentation. A `null`
 * value carries the reason, so the check can say why it could not prove the gap
 * instead of failing with no explanation.
 */
async function docsOnlyBetween(base: string, head: string): Promise<DocsOnly> {
  // `gh` reads GH_TOKEN in the shell; Actions provides GITHUB_TOKEN.
  const token = value("GH_TOKEN") ?? value("GITHUB_TOKEN");
  if (!token) {
    return {
      value: null,
      detail: "set GH_TOKEN (or GITHUB_TOKEN) to a token with repository read access to prove a documentation-only gap",
    };
  }
  const repo = repositorySlug();
  if (!repo) {
    return {
      value: null,
      detail: "could not infer owner/repo here; set GITHUB_REPOSITORY to prove a documentation-only gap",
    };
  }
  if (base === head) return { value: true, detail: null };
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
    if (!response.ok) {
      return {
        value: null,
        detail: `the compare API answered HTTP ${response.status} for ${repo}; the gap is unproven`,
      };
    }
    const body = (await response.json()) as { files?: { filename?: unknown }[] };
    // The compare API truncates at 300 files; a truncated diff proves nothing.
    if (!Array.isArray(body.files) || body.files.length >= 300) {
      return { value: null, detail: `the compare API returned an unusable file list for ${repo}` };
    }
    return {
      value: body.files.every(
        (file) => typeof file.filename === "string" && isDocumentationPath(file.filename),
      ),
      detail: null,
    };
  } catch {
    return { value: null, detail: "the compare API request failed; the gap is unproven" };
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
 * recorded commit, and so `--fix` can name the deploy that shipped the live
 * commit. Without both values the check says the deploy was not checked rather
 * than guessing.
 */
async function readDeploys(recordedId: string | null, liveCommit: string): Promise<{
  checked: boolean;
  latest: DeployRecord | null;
  recorded: DeployRecord | null;
  liveDeploy: DeployRecord | null;
}> {
  const key = value("RENDER_API_KEY");
  const service = value("RENDER_SERVICE_ID");
  if (!key || !service) return { checked: false, latest: null, recorded: null, liveDeploy: null };
  try {
    const response = await fetch(
      `https://api.render.com/v1/services/${service}/deploys?limit=20`,
      {
        headers: { accept: "application/json", authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok) return { checked: false, latest: null, recorded: null, liveDeploy: null };
    const body = (await response.json()) as unknown;
    if (!Array.isArray(body)) return { checked: false, latest: null, recorded: null, liveDeploy: null };
    const deploys = body
      .map((entry) => toDeployRecord(entry as RenderDeploy))
      .filter((deploy): deploy is DeployRecord => deploy !== null);
    return {
      checked: true,
      latest: deploys[0] ?? null,
      recorded: recordedId ? (deploys.find((deploy) => deploy.id === recordedId) ?? null) : null,
      liveDeploy: deploys.find((deploy) => sameCommit(deploy.commit, liveCommit)) ?? null,
    };
  } catch {
    return { checked: false, latest: null, recorded: null, liveDeploy: null };
  }
}

const liveCommit = await readLiveCommit();
if (!liveCommit) {
  console.error(`FAIL  ${origin}/api/version did not return a commit id.`);
  process.exit(1);
}

const commitsDiffer = recorded.commit !== null && recorded.commit !== liveCommit;
const [docsOnly, render] = await Promise.all([
  commitsDiffer ? docsOnlyBetween(recorded.commit!, liveCommit) : Promise.resolve<DocsOnly>({ value: null, detail: null }),
  readDeploys(recorded.deployId, liveCommit),
]);

const live: LiveBaseline = {
  commit: liveCommit,
  docsOnlyAhead: docsOnly.value,
  ...(render.checked
    ? { latestDeploy: render.latest, recordedDeploy: render.recorded, liveDeploy: render.liveDeploy }
    : {}),
};

const comparison = compareBaseline(recorded, live);

console.log(`StoryFrame release runbook vs ${origin}`);
for (const note of comparison.notes) console.log(`NOTE  ${note}`);
if (commitsDiffer && docsOnly.detail) console.log(`NOTE  ${docsOnly.detail}`);
for (const problem of comparison.problems) console.log(`${fix ? "STALE" : "FAIL"}  ${problem}`);

if (fix) {
  const applied = applySuggestedRows(markdown, comparison.suggestedRows);
  if (applied.missing.length > 0) {
    console.error(`SKIP  --fix could not find the ${applied.missing.join(" and ")} row to replace.`);
    process.exit(2);
  }
  if (applied.markdown === markdown) {
    console.log("PASS  the recorded baseline is already current");
    process.exit(0);
  }
  await writeFile(runbookPath, applied.markdown, "utf8");
  console.log(`WROTE ${runbookPath}`);
  for (const name of applied.replaced) console.log(`      updated the ${name} row`);
  if (recorded.deployId && !applied.replaced.includes("Last deploy")) {
    console.log(
      render.checked
        ? "NOTE  the `Last deploy` row was left unchanged; no deploy in the service's recent history shipped the live commit"
        : "NOTE  the `Last deploy` row was left unchanged; set RENDER_API_KEY and RENDER_SERVICE_ID to rewrite it",
    );
  }
  console.log("NEXT  commit the runbook and land it through a pull request");
  process.exit(0);
}

if (comparison.status === "pass") {
  console.log("PASS  the recorded baseline matches the live deployment");
  process.exit(0);
}

console.log("FAIL  the hosted-settings table in docs/runbooks/release.md is stale");
if (comparison.suggestedRows.length > 0) {
  console.log("      Re-run with --fix to rewrite these rows:");
  for (const row of comparison.suggestedRows) console.log(`      ${row}`);
}
process.exit(1);
