import { describe, expect, it } from "vitest";
import {
  appliedMigrationViolations,
  isMigrationPath,
  parseNameStatus,
} from "../scripts/migration-immutability";

const DIR = "storyframe/supabase/migrations";
const OLD = `${DIR}/20261128100000_add_rate_card.sql`;
const NEXT = `${DIR}/20261201120000_fix_rate_card.sql`;

function record(status: string, path: string, previousPath?: string): string {
  return previousPath ? `${status}\0${previousPath}\0${path}\0` : `${status}\0${path}\0`;
}

describe("migration immutability parser", () => {
  it("parses added, modified, and deleted records", () => {
    expect(
      parseNameStatus(
        record("A", NEXT) +
          record("M", OLD) +
          record("D", `${DIR}/20261128110000_gone.sql`),
      ),
    ).toEqual([
      { status: "A", path: NEXT, previousPath: null },
      { status: "M", path: OLD, previousPath: null },
      { status: "D", path: `${DIR}/20261128110000_gone.sql`, previousPath: null },
    ]);
  });

  it("parses a rename as its old and new paths", () => {
    expect(parseNameStatus(record("R100", NEXT, OLD))).toEqual([
      { status: "R", path: NEXT, previousPath: OLD },
    ]);
  });

  it("fails on malformed output instead of passing it", () => {
    expect(() => parseNameStatus("M\0")).toThrow(/has no path/);
    expect(() => parseNameStatus("A\0ok.sql\0Z\0bad.sql\0")).toThrow(
      /Unexpected git diff status/,
    );
  });
});

describe("forward-only migration policy", () => {
  it("allows a new migration with a later timestamp", () => {
    expect(appliedMigrationViolations(parseNameStatus(record("A", NEXT)), DIR)).toEqual([]);
  });

  it("allows a copy, a non-SQL file, and changes outside the directory", () => {
    const output =
      record("C75", NEXT, OLD) +
      record("A", `${DIR}/README.md`) +
      record("M", "storyframe/scripts/check-migration-immutability.ts");
    expect(appliedMigrationViolations(parseNameStatus(output), DIR)).toEqual([]);
  });

  it("flags a modified applied migration", () => {
    expect(appliedMigrationViolations(parseNameStatus(record("M", OLD)), DIR)).toEqual([
      { status: "M", reason: "modified", path: OLD, newPath: null },
    ]);
  });

  it("flags a deleted applied migration", () => {
    expect(appliedMigrationViolations(parseNameStatus(record("D", OLD)), DIR)).toEqual([
      { status: "D", reason: "deleted", path: OLD, newPath: null },
    ]);
  });

  it("flags a renamed applied migration at its old path", () => {
    expect(appliedMigrationViolations(parseNameStatus(record("R100", NEXT, OLD)), DIR)).toEqual([
      { status: "R", reason: "renamed", path: OLD, newPath: NEXT },
    ]);
  });

  it("flags a type change of an applied migration", () => {
    expect(appliedMigrationViolations(parseNameStatus(record("T", OLD)), DIR)).toEqual([
      { status: "T", reason: "type-changed", path: OLD, newPath: null },
    ]);
  });

  it("reports violations sorted by path", () => {
    const first = `${DIR}/20261128100000_a.sql`;
    const second = `${DIR}/20261128110000_b.sql`;
    const changes = parseNameStatus(record("M", second) + record("D", first));
    expect(appliedMigrationViolations(changes, DIR).map((violation) => violation.path)).toEqual([
      first,
      second,
    ]);
  });

  it("recognizes only .sql files under the migrations directory", () => {
    expect(isMigrationPath(OLD, DIR)).toBe(true);
    expect(isMigrationPath(`${DIR}/README.md`, DIR)).toBe(false);
    expect(isMigrationPath("storyframe/supabase/other/20261128100000_x.sql", DIR)).toBe(false);
  });
});
