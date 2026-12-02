import { execFileSync } from "node:child_process";
import { relative, sep } from "node:path";
import { appliedMigrationViolations, parseNameStatus } from "./migration-immutability";
import { MIGRATIONS_DIR } from "./migrations";

/**
 * Fail when a migration that already exists on the base commit was modified,
 * deleted, renamed, or retyped. Migrations are forward-only: a fix is a new
 * file with a later timestamp. Added files pass.
 *
 * Base selection is the caller's job: CI passes the pull request's base commit,
 * or the commit before a push, in `MIGRATION_BASE_REF`. The diff runs from the
 * merge base, so a branch that is behind its base is judged only on its own
 * changes.
 */

const USAGE = "Usage: npm run check:migrations -- --base <commit> [--head <commit>]";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("-")) {
    console.error(`${name} needs a commit or ref.\n${USAGE}`);
    process.exit(2);
  }
  return value;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function resolveCommit(cwd: string, ref: string): string {
  if (ref.startsWith("-")) {
    console.error(`Refusing a ref that looks like an option: ${ref}`);
    process.exit(2);
  }
  try {
    return git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    console.error(
      `Cannot resolve ${ref} in this checkout. Fetch the base commit (CI uses fetch-depth: 0).`,
    );
    process.exit(1);
  }
}

const baseRef = option("--base") ?? process.env.MIGRATION_BASE_REF;
if (!baseRef) {
  console.error(USAGE);
  process.exit(2);
}
const headRef = option("--head") ?? process.env.MIGRATION_HEAD_REF ?? "HEAD";

const cwd = process.cwd();
const repoRoot = git(cwd, ["rev-parse", "--show-toplevel"]);
const base = resolveCommit(repoRoot, baseRef);
const head = resolveCommit(repoRoot, headRef);
const migrationsPath = relative(repoRoot, MIGRATIONS_DIR).split(sep).join("/");

let mergeBase: string;
try {
  mergeBase = git(repoRoot, ["merge-base", base, head]);
} catch {
  console.error(
    `Cannot find a merge base between ${base} and ${head}; refusing to skip the forward-only check.`,
  );
  process.exit(1);
}

const output = execFileSync(
  "git",
  [
    "diff",
    "--name-status",
    "--find-renames",
    "-z",
    mergeBase,
    head,
    "--",
    migrationsPath,
  ],
  { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
const violations = appliedMigrationViolations(parseNameStatus(output), migrationsPath);
const baseMigrations = execFileSync(
  "git",
  ["ls-tree", "-r", "--name-only", "-z", mergeBase, "--", migrationsPath],
  { cwd: repoRoot, encoding: "utf8" },
)
  .split("\0")
  .filter((path) => path.endsWith(".sql")).length;

console.log(
  `Migration immutability: ${migrationsPath} at ${mergeBase.slice(0, 12)}..${head.slice(0, 12)} ` +
    `(${baseMigrations} applied migration file(s) in the base).`,
);

if (violations.length === 0) {
  console.log("PASS  no applied migration was modified, deleted, renamed, or retyped.");
  process.exit(0);
}

console.error(`FAIL  ${violations.length} applied migration file(s) changed:`);
for (const violation of violations) {
  const moved = violation.newPath ? ` -> ${violation.newPath}` : "";
  console.error(`  ${violation.reason.padEnd(12)} ${violation.path}${moved}`);
}
console.error(
  "::error::Applied migrations are immutable; restore the file and add a new migration with a later timestamp.",
);
console.error("See supabase/migrations/README.md for the forward-only policy.");
process.exit(1);
