/**
 * Forward-only migration classification.
 *
 * A migration that exists on the base commit has been merged, and on the hosted
 * project applied, so editing, deleting, or renaming it would make two
 * environments disagree about what that version does. The CLI in
 * `check-migration-immutability.ts` obtains `git diff --name-status -z` output;
 * everything here is pure so the rule can be unit-tested without a repository.
 */

export type MigrationChange = {
  /** Single-letter git status: A, C, D, M, R, or T. */
  status: string;
  /** Path at the head commit; for a rename, the new path. */
  path: string;
  /** Path at the base commit for a rename or copy. */
  previousPath: string | null;
};

export type MigrationViolationReason = "modified" | "deleted" | "renamed" | "type-changed";

export type MigrationViolation = {
  status: string;
  reason: MigrationViolationReason;
  /** The applied path that changed or disappeared. */
  path: string;
  /** Where a rename moved it, for the failure message. */
  newPath: string | null;
};

const REASONS: Record<string, MigrationViolationReason> = {
  M: "modified",
  D: "deleted",
  R: "renamed",
  T: "type-changed",
};

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** Paths from git are repository-relative and use forward slashes. */
export function isMigrationPath(path: string, directory: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const prefix = `${withoutTrailingSlash(directory.replace(/\\/g, "/"))}/`;
  return normalized.startsWith(prefix) && normalized.endsWith(".sql");
}

/**
 * Parse the NUL-delimited `--name-status -z` format. Each record is a status,
 * then one path, or two for a rename or copy. Throwing on an unexpected token
 * fails the check rather than silently passing malformed output.
 */
export function parseNameStatus(output: string): MigrationChange[] {
  const tokens = output.split("\0");
  if (tokens.length > 0 && tokens[tokens.length - 1] === "") tokens.pop();

  const changes: MigrationChange[] = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++];
    if (!/^[ACDMRT]\d*$/.test(status)) {
      throw new Error(`Unexpected git diff status ${JSON.stringify(status)}.`);
    }
    const firstPath = tokens[index++];
    if (firstPath === undefined || firstPath === "") {
      throw new Error(`Git diff record ${JSON.stringify(status)} has no path.`);
    }
    if (status.startsWith("R") || status.startsWith("C")) {
      const secondPath = tokens[index++];
      if (secondPath === undefined || secondPath === "") {
        throw new Error(`Git diff record ${JSON.stringify(status)} has no destination path.`);
      }
      changes.push({ status: status[0], previousPath: firstPath, path: secondPath });
    } else {
      changes.push({ status: status[0], previousPath: null, path: firstPath });
    }
  }
  return changes;
}

/**
 * Added and copied files pass: that is how a forward fix ships. A modification,
 * deletion, rename, or type change of a file that already existed at the base
 * is a violation. For a rename, the applied (base) path is the one reported.
 */
export function appliedMigrationViolations(
  changes: MigrationChange[],
  directory: string,
): MigrationViolation[] {
  const violations: MigrationViolation[] = [];
  for (const change of changes) {
    const appliedPath = change.previousPath ?? change.path;
    const reason = REASONS[change.status];
    if (!reason || !isMigrationPath(appliedPath, directory)) continue;
    violations.push({
      status: change.status,
      reason,
      path: appliedPath,
      newPath: change.status === "R" ? change.path : null,
    });
  }
  return violations.sort((left, right) => left.path.localeCompare(right.path));
}
