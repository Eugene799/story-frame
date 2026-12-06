import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { listMigrations, MIGRATIONS_DIR } from "../scripts/migrations";

const STUDIO_MIGRATION = "20261128190000_create_studio_records.sql";
const LONG_FORM_MIGRATION = "20261128200000_add_long_form_studio_kind.sql";
const YOUTUBE_OAUTH_MIGRATION = "20261129210000_add_youtube_oauth_kind.sql";
const BILLING_ORPHANED_MIGRATION =
  "20261130120000_create_billing_orphaned_subscriptions.sql";
const BILLING_LIVEMODE_MIGRATION = "20261130130000_add_billing_livemode.sql";
const YOUTUBE_QUOTA_MIGRATION = "20261201120000_add_youtube_quota_ledger.sql";
const YOUTUBE_ACCOUNT_MIGRATION = "20261201130000_add_youtube_account_ledger.sql";
const WORKSPACE_PUBLICATION_BACKFILL =
  "20261206090000_backfill_workspace_publications.sql";
const PUBLICATION_VIDEO_UNIQUE = "20261206100000_unique_publication_video.sql";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "44444444-4444-4444-8444-444444444444";
const PROJECT_B = "55555555-5555-4555-8555-555555555555";

const DOCUMENT = {
  schemaVersion: 1,
  summary: "A project that predates the studio record table.",
  scenes: [{ id: "scene-1", heading: "INT. ROOM - DAY", body: "An existing scene." }],
};

type Row = Record<string, unknown>;

async function as<T extends Row>(
  db: PGlite,
  role: string,
  sub: string | null,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await db.exec(`set role ${role}`);
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [sub ?? ""]);
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec("reset role");
  }
}

async function count(
  db: PGlite,
  table: string,
  where: string,
  params: unknown[] = [],
): Promise<number> {
  const rows = await as<{ n: number }>(
    db,
    "service_role",
    null,
    `select count(*)::int as n from public.${table} where ${where}`,
    params,
  );
  return rows[0].n;
}

async function errorCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
    return "NO_ERROR";
  } catch (error) {
    return String((error as { code?: string }).code ?? (error as Error).message);
  }
}

async function tableExists(db: PGlite, name: string): Promise<boolean> {
  const rows = await db.query<{ exists: boolean }>(
    "select to_regclass($1::text) is not null as exists",
    [name],
  );
  return rows.rows[0].exists;
}

describe("migration discovery", () => {
  it("finds every SQL file instead of relying on a hand-maintained list", () => {
    const directory = mkdtempSync(join(tmpdir(), "storyframe-migrations-"));
    try {
      writeFileSync(join(directory, "20260101000000_create_first.sql"), "select 1;");
      expect(listMigrations(directory)).toEqual(["20260101000000_create_first.sql"]);

      // A file added after the first scan must be discovered too.
      writeFileSync(join(directory, "20260102000000_add_second.sql"), "select 2;");
      expect(listMigrations(directory)).toEqual([
        "20260101000000_create_first.sql",
        "20260102000000_add_second.sql",
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects an empty directory, malformed names, and duplicate timestamps", () => {
    const directory = mkdtempSync(join(tmpdir(), "storyframe-migrations-"));
    try {
      expect(() => listMigrations(directory)).toThrow(/No migrations found/);

      writeFileSync(join(directory, "20260101000000_first.sql"), "select 1;");
      writeFileSync(join(directory, "20260101000000_second.sql"), "select 2;");
      expect(() => listMigrations(directory)).toThrow(/Duplicate migration timestamp/);

      rmSync(join(directory, "20260101000000_second.sql"));
      writeFileSync(join(directory, "not-a-migration.sql"), "select 3;");
      expect(() => listMigrations(directory)).toThrow(/timestamp convention/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("studio migration upgrade path", () => {
  it(
    "applies migrations 36 through 44 over rows seeded at migration 35",
    async () => {
      const migrations = listMigrations();
      const studioAt = migrations.indexOf(STUDIO_MIGRATION);
      // The boundary is part of the check: a skipped file must fail the test
      // rather than silently moving this upgrade to a different schema.
      expect(studioAt).toBe(35);
      expect(migrations[studioAt + 1]).toBe(LONG_FORM_MIGRATION);
      const upgradeMigrations = migrations.slice(studioAt);

      const db = new PGlite();
      try {
        await db.exec(`
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
          create schema auth;
          create table auth.users (id uuid primary key);
          create function auth.uid() returns uuid language sql stable
            as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
          grant usage on schema auth to anon, authenticated, service_role;
          insert into auth.users (id) values ('${USER_A}'), ('${USER_B}');
        `);

        for (const name of migrations.slice(0, studioAt)) {
          await db.exec(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
        }
        expect(await tableExists(db, "public.studio_records")).toBe(false);

        // Representative rows that exist before the studio tables: a project
        // with its trigger-written revision and scene, a profile, an AI usage
        // row, a credit row, and all three billing tables.
        await as(
          db,
          "service_role",
          null,
          `insert into public.projects (id, owner_id, project_type, title, schema_version, document)
           values ($1, $2, 'story', 'Upgrade fixture', 1, $3::jsonb),
                  ($4, $5, 'story', 'Other fixture', 1, $3::jsonb)`,
          [PROJECT_A, USER_A, JSON.stringify(DOCUMENT), PROJECT_B, USER_B],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.profiles (owner_id, display_name, workspace_name)
           values ($1, 'Upgrade A', 'A workspace')`,
          [USER_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.scenes (project_id, owner_id, scene_key, position, heading)
           values ($1, $2, 'scene-1', 0, 'INT. ROOM - DAY')`,
          [PROJECT_A, USER_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.ai_usage
             (user_id, project_id, model_id, configured_model, latency_ms, status)
           values ($1, $2, 'gemma', 'gemma4:31b', 0, 'success')`,
          [USER_A, PROJECT_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.account_credit_ledger
             (owner_id, project_id, kind, status, unit, amount, reference, idempotency_key)
           values ($1, $2, 'customer', 'settled', 'usd', 12.5, 'upgrade-credit', 'upgrade-credit-1')`,
          [USER_A, PROJECT_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.billing_subscriptions
             (owner_id, plan_id, term, status, seats, current_period_start, current_period_end,
              provider, provider_customer_id, provider_subscription_id)
           values ($1, 'creator', 'month', 'active', 1, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z',
                   'fake', 'cus_upgrade', 'sub_upgrade')`,
          [USER_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.billing_checkout_sessions
             (owner_id, plan_id, term, seats, amount_usd, status, provider,
              provider_session_id, idempotency_key, expires_at)
           values ($1, 'creator', 'month', 1, 12.00, 'pending', 'fake',
                   'cs_upgrade', 'checkout-upgrade', '2026-12-01T00:15:00Z')`,
          [USER_A],
        );
        await as(
          db,
          "service_role",
          null,
          `insert into public.billing_events (provider_event_id, event_type, payload)
           values ('evt_upgrade', 'invoice.paid', '{"amount":12.00}'::jsonb)`,
        );

        // Migration 36: the record table exists, but its original allowlist
        // does not yet include long-form plans.
        const studioMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, studioMigration), "utf8"));
        expect(studioMigration).toBe(STUDIO_MIGRATION);
        expect(await tableExists(db, "public.studio_records")).toBe(true);
        expect(
          await errorCode(() =>
            as(
              db,
              "service_role",
              null,
              `insert into public.studio_records (owner_id, kind, record_key, data)
               values ($1, 'long_form', $2, '{}'::jsonb)`,
              [USER_A, `project-${PROJECT_A}`],
            ),
          ),
        ).toBe("23514");

        // Existing studio rows must survive migration 37's constraint swap.
        await as(
          db,
          "service_role",
          null,
          `insert into public.studio_records (owner_id, kind, record_key, data)
           values ($1, 'backup', $2, $3::jsonb),
                  ($1, 'invitation', 'invite-upgrade', $4::jsonb),
                  ($5, 'workspace_member', 'member-upgrade', $6::jsonb)`,
          [
            USER_A,
            `${PROJECT_A}-backup`,
            JSON.stringify({ projectId: PROJECT_A }),
            JSON.stringify({ status: "invited" }),
            USER_B,
            JSON.stringify({ memberId: "member-upgrade" }),
          ],
        );

        // Migration 37: long-form plans are allowed, seeded rows are intact,
        // and the project-delete trigger cleans up only the matching plan.
        const longFormMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, longFormMigration), "utf8"));
        expect(longFormMigration).toBe(LONG_FORM_MIGRATION);

        // Migration 38 adds the YouTube OAuth record kind without rewriting
        // the rows seeded above.
        const youtubeMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, youtubeMigration), "utf8"));
        expect(youtubeMigration).toBe(YOUTUBE_OAUTH_MIGRATION);

        // Migration 39 adds the deliberately orphaned subscription tombstones.
        const orphanMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, orphanMigration), "utf8"));
        expect(orphanMigration).toBe(BILLING_ORPHANED_MIGRATION);
        expect(await tableExists(db, "public.billing_orphaned_subscriptions")).toBe(true);
        expect(
          await errorCode(() =>
            as(
              db,
              "authenticated",
              USER_A,
              "select count(*) from public.billing_orphaned_subscriptions",
            ),
          ),
        ).toBe("42501");

        // Migration 40 adds the test/live mode tags without rewriting rows
        // created before the columns existed.
        const livemodeMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, livemodeMigration), "utf8"));
        expect(livemodeMigration).toBe(BILLING_LIVEMODE_MIGRATION);
        const livemodeColumns = await db.query<{
          table_name: string;
          is_nullable: string;
        }>(
          `select table_name, is_nullable
           from information_schema.columns
           where table_schema = 'public' and column_name = 'livemode'
           order by table_name`,
        );
        expect(livemodeColumns.rows).toEqual([
          { table_name: "billing_checkout_sessions", is_nullable: "NO" },
          { table_name: "billing_subscriptions", is_nullable: "NO" },
        ]);
        expect(await count(db, "billing_subscriptions", "livemode = false")).toBe(1);
        expect(await count(db, "billing_checkout_sessions", "livemode = false")).toBe(1);

        // Migration 41 adds the service-only Pacific-Time quota ledger. Its
        // function must enforce the daily bucket in one statement so two server
        // instances cannot both take the last unit.
        const quotaMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, quotaMigration), "utf8"));
        expect(quotaMigration).toBe(YOUTUBE_QUOTA_MIGRATION);
        expect(await tableExists(db, "public.youtube_quota_ledger")).toBe(true);

        const reserve = async (
          day: string,
          bucket: string,
          units: number,
          limit: number,
        ): Promise<number | null> =>
          (
            await as<{ reserved: number | null }>(
              db,
              "service_role",
              null,
              "select public.reserve_youtube_quota($1::date, $2, $3, $4) as reserved",
              [day, bucket, units, limit],
            )
          )[0]?.reserved ?? null;

        expect(await reserve("2026-12-01", "search", 1, 2)).toBe(1);
        expect(await reserve("2026-12-01", "search", 1, 2)).toBe(2);
        expect(await reserve("2026-12-01", "search", 1, 2)).toBeNull();
        expect(
          await count(
            db,
            "youtube_quota_ledger",
            "day = '2026-12-01' and bucket = 'search' and used = 2",
          ),
        ).toBe(1);

        // A reservation larger than the whole bucket is refused on a fresh day
        // instead of inserting an over-limit row.
        expect(await reserve("2026-12-01", "units", 20_000, 10_000)).toBeNull();
        expect(await count(db, "youtube_quota_ledger", "bucket = 'units'")).toBe(0);
        // The next Pacific day starts a new bucket.
        expect(await reserve("2026-12-02", "search", 1, 2)).toBe(1);

        expect(
          (
            await as<{ allowed: boolean }>(
              db,
              "service_role",
              null,
              `select has_function_privilege(
                 'authenticated',
                 'public.reserve_youtube_quota(date, text, integer, integer)',
                 'execute'
               ) as allowed`,
            )
          )[0].allowed,
        ).toBe(false);
        expect(
          await errorCode(() =>
            as(db, "authenticated", USER_A, "select count(*) from public.youtube_quota_ledger"),
          ),
        ).toBe("42501");

        // Migration 42 adds the per-account fairness ledger separately, so an
        // environment that already applied the global ledger migration can roll
        // forward without rewriting it. The batch function must atomically
        // enforce the gap, the daily cap, and the one search-in-flight holder;
        // refresh has its own daily counter.
        expect(await tableExists(db, "public.youtube_discovery_account_ledger")).toBe(false);
        const accountMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, accountMigration), "utf8"));
        expect(accountMigration).toBe(YOUTUBE_ACCOUNT_MIGRATION);
        expect(await tableExists(db, "public.youtube_discovery_account_ledger")).toBe(true);
        const HOLDER_1 = "33333333-3333-4333-8333-333333333333";
        const HOLDER_2 = "44444444-4444-4444-8444-444444444444";
        const HOLDER_3 = "55555555-5555-4555-8555-555555555555";
        const HOLDER_4 = "66666666-6666-4666-8666-666666666666";
        const HOLDER_5 = "77777777-7777-4777-8777-777777777777";
        const reserveBatch = async (
          owner: string,
          at: string,
          holder: string,
        ): Promise<boolean> =>
          (
            await as<{ reserved: boolean }>(
              db,
              "service_role",
              null,
              `select public.reserve_youtube_discovery_batch(
                 $1::uuid, '2026-12-03'::date, 4, 600, $2::uuid, 900, $3::timestamptz
               ) as reserved`,
              [owner, holder, at],
            )
          )[0]?.reserved ?? false;
        const releaseSearch = async (owner: string, holder: string): Promise<void> => {
          await as(db, "service_role", null,
            "select public.release_youtube_discovery_search($1::uuid, '2026-12-03'::date, $2::uuid)",
            [owner, holder]);
        };
        const reserveRefresh = async (owner: string): Promise<boolean> =>
          (
            await as<{ reserved: boolean }>(
              db,
              "service_role",
              null,
              `select public.reserve_youtube_discovery_refresh(
                 $1::uuid, '2026-12-03'::date, 1, '2026-12-03T12:00:00Z'::timestamptz
               ) as reserved`,
              [owner],
            )
          )[0]?.reserved ?? false;
        const releaseBatch = async (owner: string, holder: string): Promise<boolean> =>
          (
            await as<{ released: boolean }>(
              db,
              "service_role",
              null,
              `select public.release_youtube_discovery_batch(
                 $1::uuid, '2026-12-03'::date, $2::uuid
               ) as released`,
              [owner, holder],
            )
          )[0]?.released ?? false;
        const releaseRefresh = async (owner: string): Promise<boolean> =>
          (
            await as<{ released: boolean }>(
              db,
              "service_role",
              null,
              `select public.release_youtube_discovery_refresh(
                 $1::uuid, '2026-12-03'::date
               ) as released`,
              [owner],
            )
          )[0]?.released ?? false;

        expect(await reserveBatch(USER_A, "2026-12-03T12:00:00Z", HOLDER_1)).toBe(true);
        // The first search is still in flight, so the next batch is refused.
        expect(await reserveBatch(USER_A, "2026-12-03T12:10:00Z", HOLDER_2)).toBe(false);
        await releaseSearch(USER_A, HOLDER_1);
        // The gap has elapsed, so the next batch succeeds and claims a new holder.
        expect(await reserveBatch(USER_A, "2026-12-03T12:10:00Z", HOLDER_2)).toBe(true);
        await releaseSearch(USER_A, HOLDER_2);
        // Ten minutes is the minimum, not an average.
        expect(await reserveBatch(USER_A, "2026-12-03T12:10:01Z", HOLDER_3)).toBe(false);
        expect(await reserveBatch(USER_A, "2026-12-03T12:20:00Z", HOLDER_3)).toBe(true);
        await releaseSearch(USER_A, HOLDER_3);
        expect(await reserveBatch(USER_A, "2026-12-03T12:30:00Z", HOLDER_4)).toBe(true);
        await releaseSearch(USER_A, HOLDER_4);
        // The fourth batch is the last for the Pacific day.
        expect(await reserveBatch(USER_A, "2026-12-03T12:40:00Z", HOLDER_5)).toBe(false);
        expect(await reserveRefresh(USER_A)).toBe(true);
        expect(await reserveRefresh(USER_A)).toBe(false);
        expect(
          await count(
            db,
            "youtube_discovery_account_ledger",
            "owner_id = $1 and day = '2026-12-03' and batches = 4 and refreshes = 1",
            [USER_A],
          ),
        ).toBe(1);
        expect(
          await errorCode(() =>
            as(db, "authenticated", USER_A, "select count(*) from public.youtube_discovery_account_ledger"),
          ),
        ).toBe("42501");
        expect(
          (
            await as<{ allowed: boolean }>(
              db,
              "service_role",
              null,
              `select has_function_privilege(
                 'authenticated',
                 'public.reserve_youtube_discovery_batch(uuid, date, integer, integer, uuid, integer, timestamptz)',
                 'execute'
               ) as allowed`,
            )
          )[0].allowed,
        ).toBe(false);

        // A failed provider call refunds its slot through the release RPCs.
        // The batch release only works for the holder that still owns the
        // search lease, and it keeps last_batch_at so the gap still applies.
        expect(await releaseBatch(USER_A, HOLDER_5)).toBe(false);
        expect(await releaseRefresh(USER_A)).toBe(true);
        expect(await releaseRefresh(USER_A)).toBe(false);
        expect(
          await count(
            db,
            "youtube_discovery_account_ledger",
            "owner_id = $1 and day = '2026-12-03' and batches = 4 and refreshes = 0",
            [USER_A],
          ),
        ).toBe(1);

        expect(await reserveBatch(USER_B, "2026-12-03T13:00:00Z", HOLDER_1)).toBe(true);
        // A stale holder cannot refund a reservation it no longer owns.
        expect(await releaseBatch(USER_B, HOLDER_2)).toBe(false);
        expect(
          await count(
            db,
            "youtube_discovery_account_ledger",
            "owner_id = $1 and day = '2026-12-03' and batches = 1",
            [USER_B],
          ),
        ).toBe(1);
        expect(await releaseBatch(USER_B, HOLDER_1)).toBe(true);
        expect(
          await count(
            db,
            "youtube_discovery_account_ledger",
            "owner_id = $1 and day = '2026-12-03' and batches = 0",
            [USER_B],
          ),
        ).toBe(1);
        // The refund leaves the lease to releaseSearch; releasing it first
        // would have made the holder-guarded refund a no-op.
        await releaseSearch(USER_B, HOLDER_1);
        // The failed attempt still counts toward the ten-minute gap.
        expect(await reserveBatch(USER_B, "2026-12-03T13:05:00Z", HOLDER_2)).toBe(false);
        expect(await reserveBatch(USER_B, "2026-12-03T13:10:00Z", HOLDER_2)).toBe(true);
        expect(await releaseBatch(USER_B, HOLDER_2)).toBe(true);
        await releaseSearch(USER_B, HOLDER_2);
        // A refunded refresh slot can be reserved again for the same day.
        expect(await reserveRefresh(USER_B)).toBe(true);
        expect(await releaseRefresh(USER_B)).toBe(true);
        expect(await reserveRefresh(USER_B)).toBe(true);

        // Migration 43 backfills legacy member-owned publications. The rows
        // seeded here have no accepted membership, so nothing moves.
        const backfillMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, backfillMigration), "utf8"));
        expect(backfillMigration).toBe(WORKSPACE_PUBLICATION_BACKFILL);

        const videoUniqueMigration = upgradeMigrations.shift()!;
        await db.exec(readFileSync(join(MIGRATIONS_DIR, videoUniqueMigration), "utf8"));
        expect(videoUniqueMigration).toBe(PUBLICATION_VIDEO_UNIQUE);

        expect(upgradeMigrations).toEqual([]);
        expect(await count(db, "studio_records", "true")).toBe(3);

        await as(
          db,
          "service_role",
          null,
          `insert into public.studio_records (owner_id, kind, record_key, data)
           values ($1, 'long_form', $2, $3::jsonb),
                  ($4, 'long_form', $5, $3::jsonb)`,
          [
            USER_A,
            `project-${PROJECT_A}`,
            JSON.stringify({ chapters: [{ title: "Opening" }] }),
            USER_B,
            `project-${PROJECT_B}`,
          ],
        );
        expect(
          await errorCode(() =>
            as(
              db,
              "service_role",
              null,
              `insert into public.studio_records (owner_id, kind, record_key, data)
               values ($1, 'unknown_kind', 'nope', '{}'::jsonb)`,
              [USER_A],
            ),
          ),
        ).toBe("23514");
        expect(
          await count(
            db,
            "studio_records",
            "kind in ('backup', 'invitation', 'workspace_member')",
          ),
        ).toBe(3);
        expect(
          await errorCode(() =>
            as(db, "authenticated", USER_A, "select count(*) from public.studio_records"),
          ),
        ).toBe("42501");
        expect(
          (
            await as<{ allowed: boolean }>(
              db,
              "service_role",
              null,
              `select has_function_privilege(
                 'authenticated', 'public.delete_project_long_form_plan()', 'execute'
               ) as allowed`,
            )
          )[0].allowed,
        ).toBe(false);

        // The pre-existing revision trigger still works after the upgrade.
        const bumped = await as<{ version: number }>(
          db,
          "service_role",
          null,
          `update public.projects set title = $2, version = version + 1
           where id = $1 and owner_id = $3 and version = 1 returning version`,
          [PROJECT_B, "Other fixture revised", USER_B],
        );
        expect(bumped[0]?.version).toBe(2);
        expect(await count(db, "project_revisions", "project_id = $1", [PROJECT_B])).toBe(2);

        const deleted = await as<{ id: string }>(
          db,
          "service_role",
          null,
          "delete from public.projects where id = $1 and owner_id = $2 returning id",
          [PROJECT_A, USER_A],
        );
        expect(deleted).toHaveLength(1);
        expect(
          await count(
            db,
            "studio_records",
            "kind = 'long_form' and record_key = $1",
            [`project-${PROJECT_A}`],
          ),
        ).toBe(0);
        expect(
          await count(
            db,
            "studio_records",
            "kind = 'long_form' and record_key = $1",
            [`project-${PROJECT_B}`],
          ),
        ).toBe(1);
        // The long-form trigger is deliberately narrower than the app-level
        // legacy-backup cleanup, so a pre-existing backup row stays put.
        expect(
          await count(db, "studio_records", "kind = 'backup' and record_key = $1", [
            `${PROJECT_A}-backup`,
          ]),
        ).toBe(1);
        expect(await count(db, "scenes", "project_id = $1", [PROJECT_A])).toBe(0);
        expect(await count(db, "project_revisions", "project_id = $1", [PROJECT_A])).toBe(0);
        expect(
          await as<{ project_id: string | null }>(
            db,
            "service_role",
            null,
            `select project_id from public.account_credit_ledger
             where idempotency_key = 'upgrade-credit-1'`,
          ),
        ).toEqual([{ project_id: null }]);
        expect(await count(db, "billing_subscriptions", "provider_subscription_id = 'sub_upgrade'")).toBe(1);
        expect(await count(db, "profiles", "owner_id = $1", [USER_A])).toBe(1);
      } finally {
        await db.close();
      }
    },
    120_000,
  );
});

describe("workspace publication backfill", () => {
  it(
    "moves member-owned publications to their workspace owner",
    async () => {
      const BACKFILL = "20261206090000_backfill_workspace_publications.sql";
      const migrations = listMigrations();
      expect(migrations.at(-1)).toBe(PUBLICATION_VIDEO_UNIQUE);

      const OWNER = USER_A;
      const MEMBER = USER_B;
      const REVOKED = "88888888-8888-4888-8888-888888888888";
      const MEMBER_ROW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const MEMBERSHIP_ROW = "12121212-1212-4212-8212-121212121212";
      const REVOKED_ROW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const REVOKED_MEMBERSHIP_ROW = "13131313-1313-4313-8313-131313131313";
      const PUB_MEMBER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      const PUB_OWNER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const PUB_REVOKED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

      const db = new PGlite();
      try {
        await db.exec(`
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
          create schema auth;
          create table auth.users (id uuid primary key);
          create function auth.uid() returns uuid language sql stable
            as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
          grant usage on schema auth to anon, authenticated, service_role;
          insert into auth.users (id) values
            ('${OWNER}'), ('${MEMBER}'), ('${REVOKED}');
        `);

        for (const name of migrations.slice(0, migrations.indexOf(BACKFILL))) {
          await db.exec(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
        }

        await db.query(
          `insert into public.studio_records (id, owner_id, kind, record_key, data)
           values
             ($1, $2, 'team_member', 'member-row', $3::jsonb),
             ($4, $5, 'workspace_member', $1, $6::jsonb),
             ($7, $2, 'team_member', 'revoked-row', $8::jsonb),
             ($9, $10, 'workspace_member', $7, $11::jsonb),
             ($12, $5, 'publication', 'pub-member', $13::jsonb),
             ($14, $2, 'publication', 'pub-owner', $15::jsonb),
             ($16, $10, 'publication', 'pub-revoked', $17::jsonb)`,
          [
            MEMBER_ROW,
            OWNER,
            JSON.stringify({ userId: MEMBER, email: "member@example.com", status: "active", role: "editor" }),
            MEMBERSHIP_ROW,
            MEMBER,
            JSON.stringify({ workspaceOwnerId: OWNER, memberId: MEMBER_ROW, role: "editor" }),
            REVOKED_ROW,
            JSON.stringify({ userId: REVOKED, email: "revoked@example.com", status: "revoked", role: "editor" }),
            REVOKED_MEMBERSHIP_ROW,
            REVOKED,
            JSON.stringify({ workspaceOwnerId: OWNER, memberId: REVOKED_ROW, role: "editor" }),
            PUB_MEMBER,
            JSON.stringify({ projectId: PROJECT_A, accountId: "acct-member", status: "ambiguous" }),
            PUB_OWNER,
            JSON.stringify({ projectId: PROJECT_A, accountId: "acct-owner", status: "draft" }),
            PUB_REVOKED,
            JSON.stringify({ projectId: PROJECT_A, accountId: "acct-revoked", status: "ambiguous" }),
          ],
        );

        await db.exec(readFileSync(join(MIGRATIONS_DIR, BACKFILL), "utf8"));

        const moved = await db.query<{ owner_id: string; created_by: string | null }>(
          `select owner_id::text as owner_id, data->>'createdBy' as created_by
             from public.studio_records where id = $1`,
          [PUB_MEMBER],
        );
        expect(moved.rows[0]).toEqual({ owner_id: OWNER, created_by: MEMBER });

        // The owner's own rows and revoked memberships are left alone.
        const own = await db.query<{ owner_id: string; created_by: string | null }>(
          `select owner_id::text as owner_id, data->>'createdBy' as created_by
             from public.studio_records where id = $1`,
          [PUB_OWNER],
        );
        expect(own.rows[0]).toEqual({ owner_id: OWNER, created_by: null });

        const revoked = await db.query<{ owner_id: string; created_by: string | null }>(
          `select owner_id::text as owner_id, data->>'createdBy' as created_by
             from public.studio_records where id = $1`,
          [PUB_REVOKED],
        );
        expect(revoked.rows[0]).toEqual({ owner_id: REVOKED, created_by: null });

        // The move keeps every other publication field intact.
        const data = await db.query<{ data: Record<string, unknown> }>(
          "select data from public.studio_records where id = $1",
          [PUB_MEMBER],
        );
        expect(data.rows[0].data).toMatchObject({ accountId: "acct-member", status: "ambiguous" });
      } finally {
        await db.close();
      }
    },
    120_000,
  );
});

describe("publication video uniqueness", () => {
  it(
    "rejects a second published publication for the same video and owner",
    async () => {
      const db = new PGlite();
      try {
        await db.exec(`
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
          create schema auth;
          create table auth.users (id uuid primary key);
          create function auth.uid() returns uuid language sql stable
            as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
          grant usage on schema auth to anon, authenticated, service_role;
          insert into auth.users (id) values ('${USER_A}'), ('${USER_B}');
        `);

        for (const name of listMigrations()) {
          await db.exec(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
        }

        const published = JSON.stringify({ status: "published", providerPostId: "video-shared" });
        await as(
          db,
          "service_role",
          null,
          `insert into public.studio_records (owner_id, kind, record_key, data)
           values ($1, 'publication', 'first', $3::jsonb),
                  ($1, 'publication', 'draft', $4::jsonb),
                  ($2, 'publication', 'other-owner', $3::jsonb)`,
          [
            USER_A,
            USER_B,
            published,
            JSON.stringify({ status: "draft", providerPostId: "video-shared" }),
          ],
        );

        expect(
          await errorCode(() =>
            as(
              db,
              "service_role",
              null,
              `insert into public.studio_records (owner_id, kind, record_key, data)
               values ($1, 'publication', 'second', $2::jsonb)`,
              [USER_A, published],
            ),
          ),
        ).toBe("23505");

        // A different video, a published row without a video, and the same
        // video under another owner are all outside the partial index.
        await as(
          db,
          "service_role",
          null,
          `insert into public.studio_records (owner_id, kind, record_key, data)
           values ($1, 'publication', 'other-video', $2::jsonb),
                  ($1, 'publication', 'no-video', $3::jsonb)`,
          [
            USER_A,
            JSON.stringify({ status: "published", providerPostId: "video-other" }),
            JSON.stringify({ status: "published" }),
          ],
        );
        expect(await count(db, "studio_records", "kind = 'publication'")).toBe(5);
      } finally {
        await db.close();
      }
    },
    120_000,
  );
});
