import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "supabase",
  "migrations",
);

const MIGRATION_NAME = /^(\d{14})_[a-z0-9_]+\.sql$/;

/**
 * Every migration is discovered from the directory, never from a hand-written
 * list: a new file added without touching this script must still run. The
 * filename and timestamp checks keep an unexpected file from sorting into the
 * sequence silently.
 */
export function listMigrations(directory = MIGRATIONS_DIR): string[] {
  const names = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (names.length === 0) {
    throw new Error(`No migrations found in ${directory}.`);
  }

  const timestamps = new Set<string>();
  for (const name of names) {
    const match = MIGRATION_NAME.exec(name);
    if (!match) {
      throw new Error(`Migration filename does not match the timestamp convention: ${name}`);
    }
    if (timestamps.has(match[1])) {
      throw new Error(`Duplicate migration timestamp ${match[1]}: ${name}`);
    }
    timestamps.add(match[1]);
  }
  return names;
}
