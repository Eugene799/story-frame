import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Write the identity of this build next to the client bundle, so
 * `GET /api/version` can name the commit and time that produced `dist/`.
 * Render sets RENDER_GIT_COMMIT; a local or CI build falls back to git.
 * The server also accepts these values from its own environment, but the file
 * survives a restart and covers a host that does not export them.
 */
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");

function readCommit() {
  for (const key of ["RENDER_GIT_COMMIT", "GIT_COMMIT", "COMMIT_SHA"]) {
    const value = process.env[key]?.trim();
    if (value && COMMIT_PATTERN.test(value)) return value.toLowerCase();
  }
  try {
    const value = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (COMMIT_PATTERN.test(value)) return value.toLowerCase();
  } catch {
    // A source archive has no git metadata.
  }
  return "unknown";
}

const version = { commit: readCommit(), builtAt: new Date().toISOString() };

mkdirSync(DIST, { recursive: true });
writeFileSync(join(DIST, "version.json"), `${JSON.stringify(version, null, 2)}\n`);
console.log(`[storyframe] Build metadata: ${version.commit} at ${version.builtAt}`);
