import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The identity of the build this process is running. */
export interface VersionInfo {
  commit: string;
  builtAt: string | null;
}

/** A full or abbreviated Git object id; anything else is not reported. */
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

const BUILD_METADATA_PATH = fileURLToPath(new URL("../dist/version.json", import.meta.url));

/** Render sets the first; a local or CI build may set one of the others. */
const COMMIT_ENV_KEYS = ["RENDER_GIT_COMMIT", "GIT_COMMIT", "COMMIT_SHA"] as const;

function validCommit(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return COMMIT_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

function validTime(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Resolve the identity without echoing arbitrary environment text: only a hex
 * object id and a parseable timestamp are accepted. The deploy environment
 * wins over the metadata written by the build, so a restart can be attributed
 * to the commit that is actually running.
 */
export function resolveVersion(env: NodeJS.ProcessEnv, metadata: unknown): VersionInfo {
  const record =
    typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};

  let commit: string | null = null;
  for (const key of COMMIT_ENV_KEYS) {
    commit = validCommit(env[key]);
    if (commit) break;
  }
  commit ??= validCommit(record.commit);

  return {
    commit: commit ?? "unknown",
    builtAt: validTime(env.BUILD_TIME) ?? validTime(record.builtAt),
  };
}

let metadata: unknown;
let metadataLoaded = false;

/** The build directory is written once at build time, so read it once. */
function buildMetadata(): unknown {
  if (!metadataLoaded) {
    metadataLoaded = true;
    try {
      metadata = JSON.parse(readFileSync(BUILD_METADATA_PATH, "utf8"));
    } catch {
      // A source checkout or a build without metadata has no build identity.
      metadata = null;
    }
  }
  return metadata;
}

/** The identity of the running build, for `GET /api/version`. */
export function readVersion(env: NodeJS.ProcessEnv = process.env): VersionInfo {
  return resolveVersion(env, buildMetadata());
}
