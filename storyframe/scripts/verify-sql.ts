import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

/**
 * Applies every migration to a real PostgreSQL engine (PGlite: PostgreSQL
 * compiled to WebAssembly) and asserts the ownership behaviour the server and
 * its tests rely on: the revision trigger, row-level security, write grants,
 * optimistic-concurrency filters, and the cascades.
 *
 * No Supabase project, network, or credentials are involved. This proves the
 * SQL itself; PostgREST behaviour is covered separately by the test fakes.
 */
const MIGRATIONS = [
  "20261124090000_create_ai_usage.sql",
  "20261124100000_add_ai_usage_idempotency.sql",
  "20261124120000_create_projects.sql",
  "20261124140000_create_project_children.sql",
  "20261124150000_create_profiles.sql",
  "20261124160000_create_media_storage.sql",
  "20261125120000_create_planning.sql",
  "20261125140000_add_planning_attempt_preflight.sql",
  "20261125160000_add_stock_media.sql",
  "20261125180000_enforce_stock_import_uniqueness.sql",
  "20261125200000_create_image_generations.sql",
  "20261125210000_add_image_generation_cost_capture.sql",
  "20261125220000_one_pending_image_generation.sql",
  "20261125230000_create_narration_tracks.sql",
  "20261125240000_create_narration_usage.sql",
  "20261125250000_atomic_narration_usage_reservation.sql",
  "20261125260000_preserve_narration_usage_on_project_delete.sql",
  "20261126090000_add_video_render_jobs.sql",
  "20261126100000_create_video_usage.sql",
  "20261126110000_create_lipsync_exports.sql",
  "20261126120000_create_job_leases.sql",
  "20261127090000_create_products_and_campaigns.sql",
  "20261127120000_create_product_ad_concepts.sql",
  "20261127130000_allow_ad_concept_variants.sql",
  "20261128090000_create_project_spend_views.sql",
  "20261128091000_preserve_image_usage_on_project_delete.sql",
  "20261128100000_add_provider_rate_card_and_spend_provenance.sql",
  "20261128110000_add_project_r2_accounting.sql",
  "20261128120000_add_footage_sources.sql",
  "20261128130000_add_footage_transcripts.sql",
  "20261128140000_add_footage_clip_proposals.sql",
  "20261128150000_add_footage_clip_exports.sql",
  "20261128160000_add_edit_plans.sql",
  "20261128170000_add_account_credits.sql",
  "20261128180000_create_billing.sql",
  "20261128190000_create_studio_records.sql",
  "20261128200000_add_long_form_studio_kind.sql",
];
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "44444444-4444-4444-8444-444444444444";
const PROJECT_B = "55555555-5555-4555-8555-555555555555";
const PROJECT_C = "66666666-6666-4666-8666-666666666666";
const PRODUCT_A = "77777777-7777-4777-8777-777777777777";
const PRODUCT_B = "88888888-8888-4888-8888-888888888888";
const CAMPAIGN_A = "99999999-9999-4999-8999-999999999999";
const CAMPAIGN_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONCEPT_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONCEPT_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROJECT_SPEND = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PROJECT_RATE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const DOCUMENT = {
  schemaVersion: 1,
  summary: "A courier finds a letter that was never meant to arrive.",
  scenes: [{ id: "scene-1", heading: "INT. TRAIN CAR - NIGHT", body: "The letter waits under a seat." }],
};
const REVISED_DOCUMENT = { ...DOCUMENT, summary: "The letter was meant for the courier." };
const APPLIED_DOCUMENT = {
  ...REVISED_DOCUMENT,
  summary: "The edit plan applied this exact document.",
  scenes: [{ ...REVISED_DOCUMENT.scenes[0], body: "The plan changed this line." }],
};

/** One row per child table, keyed to a project. `key` keeps object names unique. */
const CHILD_ROWS = [
  {
    table: "scenes",
    sql: `insert into public.scenes (project_id, owner_id, scene_key, position, heading)
          values ($1, $2, 'scene-1', 0, 'INT. TRAIN CAR - NIGHT')`,
    params: (_key: string) => [],
  },
  {
    table: "media_metadata",
    sql: `insert into public.media_metadata (project_id, owner_id, kind, object_key, content_type, byte_size)
          values ($1, $2, 'image', $3, 'image/png', 1024)`,
    params: (key: string) => [key],
  },
  {
    table: "sources",
    sql: `insert into public.sources (project_id, owner_id, kind, title, url)
          values ($1, $2, 'web', 'A source', 'https://example.com/source')`,
    params: (_key: string) => [],
  },
  {
    table: "claims",
    sql: `insert into public.claims (project_id, owner_id, statement)
          values ($1, $2, 'A claim worth checking')`,
    params: (_key: string) => [],
  },
  {
    table: "generation_proposals",
    sql: `insert into public.generation_proposals (project_id, owner_id, model_id, prompt, proposal)
          values ($1, $2, 'gemma4:31b', 'Write the opening scene', '{"scenes":[]}'::jsonb)`,
    params: (_key: string) => [],
  },
  {
    table: "provider_jobs",
    sql: `insert into public.provider_jobs (project_id, owner_id, provider)
          values ($1, $2, 'json2video')`,
    params: (_key: string) => [],
  },
  {
    table: "render_snapshots",
    sql: `insert into public.render_snapshots (project_id, owner_id, project_revision, output_key)
          values ($1, $2, 1, $3)`,
    params: (key: string) => [key],
  },
];

const results: { name: string; ok: boolean }[] = [];

function check(name: string, condition: unknown, detail = ""): void {
  const ok = Boolean(condition);
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        ${detail}`}`);
}

/** `jsonb` reorders keys, so compare documents by content, not by key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const db = new PGlite();

async function as<T extends Record<string, unknown>>(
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
  table: string,
  where: string,
  params: unknown[],
  role = "service_role",
  sub: string | null = null,
): Promise<number> {
  const rows = await as<{ n: number }>(role, sub, `select count(*)::int as n from public.${table} where ${where}`, params);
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

console.log((await db.query<{ version: string }>("select version()")).rows[0].version);

// A Supabase-shaped environment: roles, auth schema, auth.users, auth.uid().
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

for (const name of MIGRATIONS) {
  await db.exec(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
  console.log(`applied ${name}`);
}

// 1. Inserting a project writes revision 1 through the trigger.
await as("service_role", null,
  `insert into public.projects (id, owner_id, project_type, title, schema_version, document, version)
   values ($1, $2, 'story', 'The Late Letter', 1, $3::jsonb, 1)`,
  [PROJECT_A, USER_A, JSON.stringify(DOCUMENT)]);
let revisions = await as<Record<string, unknown>>("service_role", null,
  `select owner_id, revision, schema_version, title, document
     from public.project_revisions where project_id = $1`,
  [PROJECT_A]);
check("trigger wrote exactly one revision on insert", revisions.length === 1, JSON.stringify(revisions));
check("revision 1 carries the owner, version and document of the row",
  revisions[0]?.revision === 1 &&
    revisions[0]?.owner_id === USER_A &&
    revisions[0]?.schema_version === 1 &&
    revisions[0]?.title === "The Late Letter" &&
    canonical(revisions[0]?.document) === canonical(DOCUMENT),
  JSON.stringify(revisions[0]));

// 2. RLS: each account reads only its own rows.
check("owner reads their own project row",
  (await as("authenticated", USER_A, "select id from public.projects")).length === 1);
check("another account reads no projects",
  (await as("authenticated", USER_B, "select id from public.projects")).length === 0);
check("another account reads no revisions",
  (await as("authenticated", USER_B, "select id from public.project_revisions")).length === 0);

// 3. RLS plus grants: browsers cannot write, even their own rows.
check("authenticated insert is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.projects (owner_id, project_type, title, schema_version, document)
     values ($1, 'story', 'x', 1, '{}'::jsonb)`, [USER_A]))) === "42501");
check("authenticated update is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "update public.projects set title = 'hijacked' where id = $1", [PROJECT_A]))) === "42501");
check("authenticated delete is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "delete from public.projects where id = $1", [PROJECT_A]))) === "42501");
check("anon select is refused (42501)",
  (await errorCode(() => as("anon", "", "select count(*) from public.projects"))) === "42501");

// 4. Conditional update appends revision 2 and leaves revision 1 alone.
const updated = await as<{ version: number }>("service_role", null,
  `update public.projects set title = $2, document = $3::jsonb, schema_version = 1, version = version + 1
   where id = $1 and owner_id = $4 and version = 1 returning version`,
  [PROJECT_A, "The Late Letter (revised)", JSON.stringify(REVISED_DOCUMENT), USER_A]);
check("conditional update matched the row and bumped the version",
  updated.length === 1 && updated[0].version === 2, JSON.stringify(updated));
revisions = await as<Record<string, unknown>>("service_role", null,
  `select revision, title, document from public.project_revisions where project_id = $1 order by revision`,
  [PROJECT_A]);
check("update appended revision 2", revisions.length === 2 && revisions[1]?.revision === 2, JSON.stringify(revisions));
check("revision 1 keeps the original document",
  canonical(revisions[0]?.document) === canonical(DOCUMENT), JSON.stringify(revisions[0]));
check("revision 2 holds the revised document",
  revisions[1]?.title === "The Late Letter (revised)" &&
    canonical(revisions[1]?.document) === canonical(REVISED_DOCUMENT), JSON.stringify(revisions[1]));

// 5. A stale version writes nothing (the store's conflict path).
const stale = await as("service_role", null,
  `update public.projects set title = 'stale', version = version + 1
   where id = $1 and owner_id = $2 and version = 1 returning id`, [PROJECT_A, USER_A]);
check("stale version updates zero rows", stale.length === 0);
check("stale version appended no revision",
  (await count("project_revisions", "project_id = $1", [PROJECT_A])) === 2);

// 6. Owner filters protect rows the caller does not own.
const foreignDelete = await as("service_role", null,
  "delete from public.projects where id = $1 and owner_id = $2 returning id", [PROJECT_A, USER_B]);
check("delete filtered by the wrong owner removes nothing", foreignDelete.length === 0);

// 7. Constraints.
check("unknown project_type is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.projects (owner_id, project_type, title, schema_version, document)
     values ($1, 'novel', 'x', 1, '{}'::jsonb)`, [USER_A]))) === "23514");
check("non-object document is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.projects (owner_id, project_type, title, schema_version, document)
     values ($1, 'story', 'x', 1, '"scalar"'::jsonb)`, [USER_A]))) === "23514");
check("duplicate (project_id, revision) is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.project_revisions (project_id, owner_id, revision, schema_version, title, document)
     values ($1, $2, 1, 1, 'dup', '{}'::jsonb)`, [PROJECT_A, USER_A]))) === "23505");

// 8. Every child table follows the same ownership pattern.
for (const child of CHILD_ROWS) {
  const key = `objects/${PROJECT_A}/${child.table}`;
  const params = [PROJECT_A, USER_A, ...child.params(key)];
  await as("service_role", null, child.sql, params);

  check(`${child.table}: owner reads their row`,
    (await count(child.table, "project_id = $1", [PROJECT_A], "authenticated", USER_A)) === 1);
  check(`${child.table}: another account reads nothing`,
    (await count(child.table, "project_id = $1", [PROJECT_A], "authenticated", USER_B)) === 0);
  check(`${child.table}: authenticated write is refused (42501)`,
    (await errorCode(() => as("authenticated", USER_A, child.sql,
      [PROJECT_A, USER_A, ...child.params(`${key}-denied`)]))) === "42501");
}

// 8b. Phase 3: media references follow the same pattern and cascade.
const mediaRows = await as<{ id: string }>("service_role", null,
  "select id from public.media_metadata where project_id = $1 limit 1", [PROJECT_A]);
await as("service_role", null,
  `insert into public.media_references (media_id, project_id, owner_id, ref_kind, ref_id)
   values ($1, $2, $3, 'scene', 'scene-1')`, [mediaRows[0].id, PROJECT_A, USER_A]);
check("media_references: owner reads their reference",
  (await count("media_references", "project_id = $1", [PROJECT_A], "authenticated", USER_A)) === 1);
check("media_references: another account reads nothing",
  (await count("media_references", "project_id = $1", [PROJECT_A], "authenticated", USER_B)) === 0);
check("media_references: authenticated write is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.media_references (media_id, project_id, owner_id, ref_kind, ref_id)
     values ($1, $2, $3, 'scene', 'scene-2')`, [mediaRows[0].id, PROJECT_A, USER_A]))) === "42501");
check("media_references: duplicate reference is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.media_references (media_id, project_id, owner_id, ref_kind, ref_id)
     values ($1, $2, $3, 'scene', 'scene-1')`, [mediaRows[0].id, PROJECT_A, USER_A]))) === "23505");
check("media_metadata: upload timestamps default to null",
  (await as<{ ok: boolean }>("service_role", null,
    `select (upload_expires_at is null and ready_at is null and deleted_at is null) as ok
       from public.media_metadata where project_id = $1`, [PROJECT_A]))[0].ok === true);

// 8c. Phase 5: planning evidence columns, proposal routing metadata, model health.
check("sources: an excerpt is optional and bounded",
  (await as<{ ok: boolean }>("service_role", null,
    `select (excerpt is null) as ok from public.sources where project_id = $1`, [PROJECT_A]))[0].ok === true);
check("claims: a supporting quote is optional",
  (await as<{ ok: boolean }>("service_role", null,
    `select (supporting_quote is null) as ok from public.claims where project_id = $1`, [PROJECT_A]))[0].ok === true);
check("generation_proposals: existing rows default to the legacy route and version 1",
  (await as<{ route: string; base_version: number }>("service_role", null,
    `select route, base_version from public.generation_proposals where project_id = $1`, [PROJECT_A]))
    .every((row) => row.route === "legacy" && row.base_version === 1));
check("generation_proposals: an unknown route is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.generation_proposals (project_id, owner_id, model_id, prompt, proposal, route)
     values ($1, $2, 'gemma4:31b', 'x', '{}'::jsonb, 'ranking')`, [PROJECT_A, USER_A]))) === "23514");
check("generation_proposals: a base version below 1 is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.generation_proposals (project_id, owner_id, model_id, prompt, proposal, base_version)
     values ($1, $2, 'gemma4:31b', 'x', '{}'::jsonb, 0)`, [PROJECT_A, USER_A]))) === "23514");

// 8d. Phase 5: a project can have at most one pending planning reservation.
await as("service_role", null,
  `insert into public.projects (id, owner_id, project_type, title, schema_version, document)
   values ($1, $2, 'story', 'Second Project', 1, $3::jsonb)`,
  [PROJECT_C, USER_B, JSON.stringify(DOCUMENT)]);
const pendingAttempt = await as<{ id: string }>("service_role", null,
  `insert into public.ai_usage
     (user_id, model_id, configured_model, latency_ms, status, project_id)
   values ($1, 'gemma', 'gemma4:31b', 0, 'pending', $2)
   returning id`, [USER_A, PROJECT_A]);
check("ai_usage: a pending planning attempt records its project",
  (await as<{ project_id: string }>("service_role", null,
    `select project_id from public.ai_usage where id = $1`, [pendingAttempt[0].id]))[0].project_id === PROJECT_A);
check("ai_usage: a second pending attempt for the same project is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.ai_usage
       (user_id, model_id, configured_model, latency_ms, status, project_id)
     values ($1, 'gemma', 'gemma4:31b', 0, 'pending', $2)`, [USER_A, PROJECT_A]))) === "23505");
await as("service_role", null,
  `insert into public.ai_usage
     (user_id, model_id, configured_model, latency_ms, status, project_id)
   values ($1, 'gemma', 'gemma4:31b', 0, 'pending', $2)`, [USER_B, PROJECT_C]);
check("ai_usage: another project may hold its own pending attempt",
  (await count("ai_usage", "project_id = $1 and status = 'pending'", [PROJECT_C])) === 1);
await as("service_role", null,
  `update public.ai_usage set status = 'success' where id = $1`, [pendingAttempt[0].id]);
await as("service_role", null,
  `insert into public.ai_usage
     (user_id, model_id, configured_model, latency_ms, status, project_id)
   values ($1, 'gemma', 'gemma4:31b', 0, 'pending', $2)`, [USER_A, PROJECT_A]);
check("ai_usage: settling the pending attempt frees the project",
  (await count("ai_usage", "project_id = $1 and status = 'pending'", [PROJECT_A])) === 1);

await as("service_role", null,
  `insert into public.model_health (model_id, last_success_at, success_count)
   values ('gemma', now(), 1)`);
check("model_health: the service role reads the registry",
  (await count("model_health", "model_id = 'gemma'", [])) === 1);
check("model_health: an authenticated read is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.model_health"))) === "42501");
check("model_health: a duplicate model id is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.model_health (model_id) values ('gemma')`))) === "23505");

// 8e. Phase 6: imported stock provenance and the durable shared cache.
const PROVENANCE = {
  source: "stock",
  provider: "pexels",
  providerId: "101",
  type: "image",
  rendition: "original",
  renditionUrl: "https://images.pexels.com/photos/101/original.jpg",
  sourcePage: "https://www.pexels.com/photo/101/",
  creator: "Ada",
  attribution: "Photo by Ada on Pexels",
  license: "Pexels License",
  downloadedAt: "2026-11-25T12:00:00.000Z",
  byteSize: 512,
};
const imported = await as<{ id: string; provider: string | null; credit: string | null }>("service_role", null,
  `insert into public.media_metadata
     (project_id, owner_id, kind, object_key, content_type, byte_size, status, provenance)
   values ($1, $2, 'image', $3, 'image/jpeg', 512, 'ready', $4::jsonb)
   returning id, provenance->>'provider' as provider, provenance->>'attribution' as credit`,
  [PROJECT_A, USER_A, `objects/${PROJECT_A}/imported`, JSON.stringify(PROVENANCE)]);
check("media_metadata: imported provenance round-trips as JSONB",
  imported[0]?.provider === "pexels" && imported[0]?.credit === "Photo by Ada on Pexels",
  JSON.stringify(imported));
check("media_metadata: a duplicate ready stock import is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.media_metadata
       (project_id, owner_id, kind, object_key, content_type, byte_size, status, provenance)
     values ($1, $2, 'image', $3, 'image/jpeg', 512, 'ready', $4::jsonb)`,
    [PROJECT_A, USER_A, `objects/${PROJECT_A}/imported-copy`, JSON.stringify(PROVENANCE)]))) === "23505");
check("media_metadata: a deleted duplicate stock import is allowed",
  (await errorCode(() => as("service_role", null,
    `insert into public.media_metadata
       (project_id, owner_id, kind, object_key, content_type, byte_size, status, provenance)
     values ($1, $2, 'image', $3, 'image/jpeg', 512, 'deleted', $4::jsonb)`,
    [PROJECT_A, USER_A, `objects/${PROJECT_A}/imported-deleted`, JSON.stringify(PROVENANCE)]))) === "NO_ERROR");
check("media_metadata: a non-object provenance is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.media_metadata (project_id, owner_id, kind, object_key, content_type, byte_size, provenance)
     values ($1, $2, 'image', $3, 'image/jpeg', 1, '[]'::jsonb)`,
    [PROJECT_A, USER_A, `objects/${PROJECT_A}/bad-provenance`]))) === "23514");

await as("service_role", null,
  `insert into public.stock_search_cache
     (cache_key, provider, query_text, media_type, page, status, payload, payload_bytes, expires_at)
   values ('cache-1', 'pexels', 'rain', 'image', 1, 'ready', '{"results":[]}'::jsonb, 15, now() + interval '1 hour')`);
check("stock_search_cache: the service role reads a cached page",
  (await count("stock_search_cache", "cache_key = 'cache-1'", [])) === 1);
check("stock_search_cache: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.stock_search_cache"))) === "42501");
check("stock_search_cache: a duplicate cache key is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.stock_search_cache
       (cache_key, provider, query_text, media_type, page, expires_at)
     values ('cache-1', 'pexels', 'rain', 'image', 1, now() + interval '1 hour')`))) === "23505");
check("stock_search_cache: an unknown provider is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.stock_search_cache
       (cache_key, provider, query_text, media_type, page, expires_at)
     values ('cache-2', 'getty', 'rain', 'image', 1, now() + interval '1 hour')`))) === "23514");

await as("service_role", null,
  `insert into public.image_generations
     (id, owner_id, project_id, provider, model_key, prompt, settings, status, rate_version)
   values (gen_random_uuid(), $1, $2, 'cloudflare', 'cloudflare:flux-1-schnell', 'rain',
           '{"width":1024,"height":1024,"steps":4}'::jsonb, 'pending', 'rate-v1')`,
  [USER_A, PROJECT_A]);
check("image_generations: the service role stores a generation",
  (await count("image_generations", "model_key = 'cloudflare:flux-1-schnell'", [])) === 1);
check("image_generations: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.image_generations"))) === "42501");
await as("service_role", null,
  `update public.image_generations
      set actual_neurons = 57.6, actual_usd = 0.000634, cost_source = 'rate'
    where model_key = 'cloudflare:flux-1-schnell'`);
check("image_generations: actual cost is stored with its source",
  (await count("image_generations", "actual_usd = 0.000634 and cost_source = 'rate'", [])) === 1);
check("image_generations: an unknown cost source is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `update public.image_generations set cost_source = 'imaginary'
      where model_key = 'cloudflare:flux-1-schnell'`))) === "23514");
check("image_generations: a second pending row for the owner is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.image_generations
       (id, owner_id, project_id, provider, model_key, prompt, settings, status, rate_version)
     values (gen_random_uuid(), $1, $2, 'cloudflare', 'cloudflare:flux-1-schnell', 'second', '{"width":1024,"height":1024,"steps":4}'::jsonb, 'pending', 'rate-v1')`,
    [USER_A, PROJECT_A]))) === "23505");
await as("service_role", null,
  `update public.image_generations set status = 'succeeded'
    where owner_id = $1 and status = 'pending'`,
  [USER_A]);
const pendingFollowup = await errorCode(() => as("service_role", null,
  `insert into public.image_generations
     (id, owner_id, project_id, provider, model_key, prompt, settings, status, rate_version)
   values (gen_random_uuid(), $1, $2, 'cloudflare', 'cloudflare:flux-1-schnell', 'next', '{"width":1024,"height":1024,"steps":4}'::jsonb, 'pending', 'rate-v1')`,
  [USER_A, PROJECT_A]));
check("image_generations: a pending row is allowed after the first settles",
  pendingFollowup === "NO_ERROR", String(pendingFollowup));

check("image_generations: an unknown provider is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.image_generations
       (id, owner_id, project_id, provider, model_key, prompt, settings, rate_version)
     values (gen_random_uuid(), $1, $2, 'getty', 'x', 'rain', '{}'::jsonb, 'rate-v1')`,
    [USER_A, PROJECT_A]))) === "23514");

await as("service_role", null,
  `insert into public.narration_tracks
     (id, owner_id, project_id, kind, source, status, script_fingerprint, script_characters,
      duration_seconds, volume, cost_usd, cost_rate_version)
   values (gen_random_uuid(), $1, $2, 'narration', 'deepgram', 'active', 'fingerprint', 64,
           1.0, 1, 0.00192, 'deepgram-aura-2-2026-11-25')`,
  [USER_A, PROJECT_A]);
check("narration_tracks: the service role stores measured audio",
  (await count("narration_tracks", "script_characters = 64 and duration_seconds = 1.0", [])) === 1);
check("narration_tracks: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.narration_tracks"))) === "42501");
check("narration_tracks: a second active track of the same kind is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_tracks
       (id, owner_id, project_id, kind, source, media_id, duration_seconds)
     values (gen_random_uuid(), $1, $2, 'narration', 'upload', null, 2)`,
    [USER_A, PROJECT_A]))) === "23505");
await as("service_role", null,
  `update public.narration_tracks set status = 'replaced'
    where owner_id = $1 and kind = 'narration'`,
  [USER_A]);
check("narration_tracks: a replacement is allowed after the prior track is retired",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_tracks
       (id, owner_id, project_id, kind, source, duration_seconds)
     values (gen_random_uuid(), $1, $2, 'music', 'upload', 2)`,
    [USER_A, PROJECT_A]))) === "NO_ERROR");
check("narration_tracks: an unknown kind is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_tracks
       (id, owner_id, project_id, kind, source, duration_seconds)
     values (gen_random_uuid(), $1, $2, 'voiceover', 'upload', 2)`,
    [USER_A, PROJECT_A]))) === "23514");
check("narration_tracks: volume outside 0..1 is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_tracks
       (id, owner_id, project_id, kind, source, duration_seconds, volume)
     values (gen_random_uuid(), $1, $2, 'music', 'upload', 2, 1.5)`,
    [USER_A, PROJECT_A]))) === "23514");

await as("service_role", null,
  `insert into public.narration_usage
     (owner_id, project_id, kind, status, characters, cost_usd, rate_version)
   values ($1, $2, 'preview', 'succeeded', 82, 0.00246, 'deepgram-aura-2-2026-11-25')`,
  [USER_A, PROJECT_A]);
check("narration_usage: the service role records a settled preview",
  (await count("narration_usage", "kind = 'preview' and characters = 82 and cost_usd = 0.00246", [])) === 1);
check("narration_usage: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.narration_usage"))) === "42501");
check("narration_usage: an unknown kind is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_usage
       (owner_id, project_id, kind, characters, cost_usd, rate_version)
     values ($1, $2, 'transcription', 10, 0.0003, 'rate-v1')`,
    [USER_A, PROJECT_A]))) === "23514");
check("narration_usage: a negative charge is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.narration_usage
       (owner_id, project_id, kind, characters, cost_usd, rate_version)
     values ($1, $2, 'generation', 10, -0.1, 'rate-v1')`,
    [USER_A, PROJECT_A]))) === "23514");

const deniedReservation = await as<{ allowed: boolean; characters_used: number }>(
  "service_role",
  null,
  `select * from public.reserve_narration_usage($1, $2, 'generation', 64, 0.00192,
     'deepgram-aura-2-2026-11-25', 100, 3, 86400)`,
  [USER_A, PROJECT_A],
);
check("narration_usage: an atomic reservation refuses over-budget characters without inserting",
  deniedReservation[0]?.allowed === false && deniedReservation[0]?.characters_used === 82);
check("narration_usage: a refused reservation did not add a row",
  (await count("narration_usage", "owner_id = $1", [USER_A])) === 1);

const grantedReservation = await as<{ usage_id: string; allowed: boolean }>(
  "service_role",
  null,
  `select * from public.reserve_narration_usage($1, $2, 'generation', 64, 0.00192,
     'deepgram-aura-2-2026-11-25', 1000, 3, 86400)`,
  [USER_A, PROJECT_A],
);
check("narration_usage: an allowed reservation inserts a pending row",
  grantedReservation[0]?.allowed === true &&
    typeof grantedReservation[0]?.usage_id === "string" &&
    (await count("narration_usage", "status = 'pending'", [])) === 1);
check("narration_usage: authenticated execute is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `select * from public.reserve_narration_usage($1, $2, 'preview', 10, 0.0003,
       'rate-v1', 1000, 3, 86400)`, [USER_A, PROJECT_A]))) === "42501");

check("render_snapshots rejects a revision that does not exist (23503)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots (project_id, owner_id, project_revision)
     values ($1, $2, 99)`, [PROJECT_A, USER_A]))) === "23503");

// 8d. Phase 9: exports are marked by kind, so their one-live indexes never
// constrain the generic snapshot/job rows, and the credit guard refuses an
// over-budget render without inserting anything.
const exportRender = `insert into public.render_snapshots
    (project_id, owner_id, project_revision, status, kind, credits_estimate, idempotency_key)
  values ($1, $2, 1, 'pending', 'video-export', 12, $3)`;
await as("service_role", null, exportRender, [PROJECT_A, USER_A, "export-key-1"]);
check("render_snapshots: a second pending video export is rejected (23505)",
  (await errorCode(() => as("service_role", null, exportRender, [PROJECT_A, USER_A, "export-key-2"]))) === "23505");

// A selected concept's three hooks each reserve a distinct live slot; the
// existing export above occupies slot 0, so slots 1 and 2 can coexist.
const exportVariant = `insert into public.render_snapshots
    (project_id, owner_id, project_revision, status, kind, credits_estimate, idempotency_key, variant_index)
  values ($1, $2, 1, 'pending', 'video-export', 12, $3, $4)`;
await as("service_role", null, exportVariant, [PROJECT_A, USER_A, "export-key-v1", 1]);
await as("service_role", null, exportVariant, [PROJECT_A, USER_A, "export-key-v2", 2]);
check("render_snapshots: two other variant slots can be live with slot 0",
  (await count("render_snapshots", "project_id = $1 and kind = 'video-export' and status = 'pending'", [PROJECT_A])) === 3);
check("render_snapshots: a fourth live export in the same slot is rejected (23505)",
  (await errorCode(() => as("service_role", null, exportVariant, [PROJECT_A, USER_A, "export-key-v3", 1]))) === "23505");
check("render_snapshots: a variant slot above 2 is rejected (23514)",
  (await errorCode(() => as("service_role", null, exportVariant, [PROJECT_A, USER_A, "export-key-v4", 3]))) === "23514");
await as("service_role", null,
  `insert into public.render_snapshots (project_id, owner_id, project_revision, status)
   values ($1, $2, 1, 'pending')`, [PROJECT_A, USER_A]);
check("render_snapshots: a second pending generic snapshot still inserts",
  (await count("render_snapshots", "project_id = $1 and kind = 'snapshot' and status = 'pending'", [PROJECT_A])) === 2);

await as("service_role", null,
  "update public.render_snapshots set status = 'ready' where idempotency_key = $1", ["export-key-1"]);
check("render_snapshots: a reused idempotency key is rejected once the first export left pending (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots
       (project_id, owner_id, project_revision, status, kind, credits_estimate, idempotency_key)
     values ($1, $2, 1, 'ready', 'video-export', 12, 'export-key-1')`,
    [PROJECT_A, USER_A]))) === "23505");
check("render_snapshots: rows without an idempotency key are not constrained",
  (await count("render_snapshots", "project_id = $1 and idempotency_key is null", [PROJECT_A])) === 2);
check("render_snapshots: an unknown status is still rejected (23514)",
  (await errorCode(() => as("service_role", null,
    "update public.render_snapshots set status = 'done' where idempotency_key = $1", ["export-key-1"]))) === "23514");
check("render_snapshots: an unknown provider status is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    "update public.render_snapshots set provider_status = 'finished' where idempotency_key = $1", ["export-key-1"]))) === "23514");
check("render_snapshots: a negative credit estimate is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots
       (project_id, owner_id, project_revision, status, kind, credits_estimate)
     values ($1, $2, 1, 'ready', 'video-export', -1)`, [PROJECT_A, USER_A]))) === "23514");

const exportJob = `insert into public.provider_jobs (project_id, owner_id, provider, status, kind)
  values ($1, $2, 'json2video', 'queued', 'video-export')`;
await as("service_role", null, exportJob, [PROJECT_A, USER_A]);
check("provider_jobs: a second live video export job is rejected (23505)",
  (await errorCode(() => as("service_role", null, exportJob, [PROJECT_A, USER_A]))) === "23505");

const exportVariantJob = `insert into public.provider_jobs
    (project_id, owner_id, provider, status, kind, variant_index)
  values ($1, $2, 'json2video', 'queued', 'video-export', $3)`;
await as("service_role", null, exportVariantJob, [PROJECT_A, USER_A, 1]);
await as("service_role", null, exportVariantJob, [PROJECT_A, USER_A, 2]);
check("provider_jobs: two other variant slots can be live with slot 0",
  (await count("provider_jobs", "project_id = $1 and kind = 'video-export' and status = 'queued'", [PROJECT_A])) === 3);
check("provider_jobs: a fourth live job in the same slot is rejected (23505)",
  (await errorCode(() => as("service_role", null, exportVariantJob, [PROJECT_A, USER_A, 1]))) === "23505");
check("provider_jobs: a variant slot above 2 is rejected (23514)",
  (await errorCode(() => as("service_role", null, exportVariantJob, [PROJECT_A, USER_A, 3]))) === "23514");
await as("service_role", null,
  `insert into public.provider_jobs (project_id, owner_id, provider, status)
   values ($1, $2, 'json2video', 'queued')`, [PROJECT_A, USER_A]);
check("provider_jobs: a second queued generic job still inserts",
  (await count("provider_jobs", "project_id = $1 and kind = 'generic' and status = 'queued'", [PROJECT_A])) === 2);

const grantedCredits = await as<{ usage_id: string; allowed: boolean; credits_used: number }>(
  "service_role",
  null,
  `select * from public.reserve_video_usage($1, $2, null, 120, 'json2video-2026-11-25', 200, 86400)`,
  [USER_A, PROJECT_A],
);
check("video_usage: an allowed reservation inserts a pending row and reports the new total",
  grantedCredits[0]?.allowed === true &&
    typeof grantedCredits[0]?.usage_id === "string" &&
    Number(grantedCredits[0]?.credits_used) === 120);
check("video_usage: the pending row counts its estimate in the window",
  (await count("video_usage", "owner_id = $1 and status = 'pending' and credits_counted = 120", [USER_A])) === 1);

const refusedCredits = await as<{ allowed: boolean; credits_used: number }>(
  "service_role",
  null,
  `select * from public.reserve_video_usage($1, $2, null, 100, 'json2video-2026-11-25', 200, 86400)`,
  [USER_A, PROJECT_A],
);
check("video_usage: an over-budget reservation is refused and adds no row",
  refusedCredits[0]?.allowed === false &&
    Number(refusedCredits[0]?.credits_used) === 120 &&
    (await count("video_usage", "owner_id = $1", [USER_A])) === 1);
check("video_usage: the owner reads their own row",
  (await count("video_usage", "owner_id = $1", [USER_A], "authenticated", USER_A)) === 1);
check("video_usage: another account reads nothing",
  (await count("video_usage", "owner_id = $1", [USER_A], "authenticated", USER_B)) === 0);
check("video_usage: authenticated write is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.video_usage
       (owner_id, project_id, status, credits_estimate, credits_counted, rate_version)
     values ($1, $2, 'pending', 1, 1, 'rate-v1')`, [USER_A, PROJECT_A]))) === "42501");
check("video_usage: authenticated execute is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `select * from public.reserve_video_usage($1, $2, null, 1, 'rate-v1', 10, 86400)`,
    [USER_A, PROJECT_A]))) === "42501");
check("video_usage: a negative credit estimate is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.video_usage (owner_id, status, credits_estimate, rate_version)
     values ($1, 'pending', -1, 'rate-v1')`, [USER_A]))) === "23514");
check("video_usage: an unknown status is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.video_usage (owner_id, status, credits_estimate, rate_version)
     values ($1, 'done', 1, 'rate-v1')`, [USER_A]))) === "23514");

// 8f. Phase 9: each sweep has one durable holder, so a second instance cannot
// advance the same paid work and a restart takes over when the lease expires.
const LEASE_HOLDER_A = "77777777-7777-4777-8777-777777777777";
const LEASE_HOLDER_B = "88888888-8888-4888-8888-888888888888";
const claimLease = (holder: string): Promise<{ claim_job_lease: boolean }[]> =>
  as("service_role", null, "select public.claim_job_lease('video-sweep', $1, 90) as claim_job_lease", [holder]);

const freeClaim = await claimLease(LEASE_HOLDER_A);
check("a free sweep name is claimed", freeClaim[0]?.claim_job_lease === true);

const refusedClaim = await claimLease(LEASE_HOLDER_B);
check("a live lease refuses a second instance", refusedClaim[0]?.claim_job_lease === false);
check("the refused claim left the first holder in place",
  (await count("job_leases", "name = $1 and holder = $2", ["video-sweep", LEASE_HOLDER_A])) === 1);

const staleRenew = await as<{ renew_job_lease: boolean }>("service_role", null,
  "select public.renew_job_lease('video-sweep', $1, 90) as renew_job_lease", [LEASE_HOLDER_B]);
check("a stale holder cannot renew a lease another instance owns", staleRenew[0]?.renew_job_lease === false);

const ownRenew = await as<{ renew_job_lease: boolean }>("service_role", null,
  "select public.renew_job_lease('video-sweep', $1, 90) as renew_job_lease", [LEASE_HOLDER_A]);
check("the holder renews its own lease", ownRenew[0]?.renew_job_lease === true);

// A crashed holder never releases, so expiry is what hands the sweep over.
// Moving the clock is owner work, not something the server role can do.
const OWNER_ROLE = (await db.query<{ owner: string }>("select current_user as owner")).rows[0].owner;
await as(OWNER_ROLE, null,
  "update public.job_leases set expires_at = now() - interval '1 second' where name = 'video-sweep'");
const takeover = await claimLease(LEASE_HOLDER_B);
check("an expired lease is taken over after a restart", takeover[0]?.claim_job_lease === true);
const afterTakeover = await as<{ n: number }>("service_role", null,
  "select count(*)::int as n from public.job_leases where name = 'video-sweep'");
check("takeover replaced the row instead of adding a second holder", afterTakeover[0]?.n === 1);
check("the new instance owns the lease",
  (await count("job_leases", "name = $1 and holder = $2", ["video-sweep", LEASE_HOLDER_B])) === 1);

check("browsers cannot read the lease table",
  (await errorCode(() => as("authenticated", USER_A, "select * from public.job_leases"))) === "42501");
check("browsers cannot claim a lease",
  (await errorCode(() => as("authenticated", USER_A,
    "select public.claim_job_lease('video-sweep', $1, 90)", [LEASE_HOLDER_A]))) === "42501");

// 9. Profiles are one workspace per user, with the same owner pattern.
await as("service_role", null,
  `insert into public.profiles (owner_id, display_name, workspace_name)
   values ($1, 'User A', 'A workspace')`, [USER_A]);
check("owner reads their own profile",
  (await count("profiles", "owner_id = $1", [USER_A], "authenticated", USER_A)) === 1);
check("another account reads no profile",
  (await count("profiles", "owner_id = $1", [USER_A], "authenticated", USER_B)) === 0);
check("authenticated write to profiles is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.profiles (owner_id, workspace_name) values ($1, 'hijacked')`, [USER_B]))) === "42501");
check("a second profile for the same user is rejected (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.profiles (owner_id, workspace_name) values ($1, 'second')`, [USER_A]))) === "23505");

// 10. The product catalog and campaigns keep the same owner boundary, and a
// campaign belongs to both a product and (optionally) a project.
await as("service_role", null,
  `insert into public.products
     (id, owner_id, name, variant, brand_settings, approved_claims, prohibited_wording)
   values ($1, $2, 'Harbor Serum', '30 ml', '{"voice":"calm"}'::jsonb,
     '[{"id":"claim-1","text":"Clinically tested","evidence":"LAB-26-04"}]'::jsonb,
     '{cures,miracle}')`,
  [PRODUCT_A, USER_A]);
await as("service_role", null,
  `insert into public.campaigns
     (id, owner_id, product_id, project_id, audience, offer, price, currency,
      promotion_start, promotion_end, timezone, cta, destination, duration_seconds, aspect_ratio)
   values ($1, $2, $3, $4, 'Adults with sensitive skin', '20% off the starter kit', 24.50, 'USD',
     '2026-12-01T00:00:00Z', '2026-12-15T00:00:00Z', 'America/New_York', 'Shop the kit',
     'https://example.com/starter-kit', 15, '9:16')`,
  [CAMPAIGN_A, USER_A, PRODUCT_A, PROJECT_A]);
check("owner reads their own product",
  (await count("products", "owner_id = $1", [USER_A], "authenticated", USER_A)) === 1);
check("another account reads no products",
  (await count("products", "owner_id = $1", [USER_A], "authenticated", USER_B)) === 0);
check("owner reads their own campaign",
  (await count("campaigns", "owner_id = $1", [USER_A], "authenticated", USER_A)) === 1);
check("another account reads no campaigns",
  (await count("campaigns", "owner_id = $1", [USER_A], "authenticated", USER_B)) === 0);
check("authenticated product write is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.products (owner_id, name) values ($1, 'hijacked')`, [USER_B]))) === "42501");
check("authenticated campaign write is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.campaigns
       (owner_id, product_id, audience, offer, price, currency, timezone, cta, destination, duration_seconds, aspect_ratio)
     values ($1, $2, 'a', 'b', 1, 'USD', 'UTC', 'c', 'https://example.com', 10, '1:1')`, [USER_B, PRODUCT_A]))) === "42501");
check("a promotion window that ends before it starts is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.campaigns
       (owner_id, product_id, audience, offer, price, currency, promotion_start, promotion_end,
        timezone, cta, destination, duration_seconds, aspect_ratio)
     values ($1, $2, 'a', 'b', 1, 'USD', '2026-12-15T00:00:00Z', '2026-12-01T00:00:00Z',
       'UTC', 'c', 'https://example.com', 10, '1:1')`, [USER_A, PRODUCT_A]))) === "23514");

// 10b. An ad-concept set freezes one product and campaign, keeps three concepts,
// and is readable only by its owner.
await as("service_role", null,
  `insert into public.product_ad_concepts
     (id, owner_id, product_id, campaign_id, status, snapshot, snapshot_hash, model_id, concepts)
   values ($1, $2, $3, $4, 'proposed', '{"version":1}'::jsonb, $5, 'gemma', '[{},{},{}]'::jsonb)`,
  [CONCEPT_A, USER_A, PRODUCT_A, CAMPAIGN_A, "a".repeat(64)]);
check("owner reads their own ad-concept set",
  (await count("product_ad_concepts", "owner_id = $1", [USER_A], "authenticated", USER_A)) === 1);
check("another account reads no ad-concept sets",
  (await count("product_ad_concepts", "owner_id = $1", [USER_A], "authenticated", USER_B)) === 0);
check("authenticated ad-concept write is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `insert into public.product_ad_concepts
       (owner_id, product_id, campaign_id, snapshot, snapshot_hash, model_id, concepts)
     values ($1, $2, $3, '{}'::jsonb, $4, 'gemma', '[{},{},{}]'::jsonb)`,
    [USER_B, PRODUCT_A, CAMPAIGN_A, "b".repeat(64)]))) === "42501");
check("a set must hold exactly three concepts (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.product_ad_concepts
       (owner_id, product_id, campaign_id, snapshot, snapshot_hash, model_id, concepts)
     values ($1, $2, $3, '{}'::jsonb, $4, 'gemma', '[{}]'::jsonb)`,
    [USER_A, PRODUCT_A, CAMPAIGN_A, "c".repeat(64)]))) === "23514");
check("a selected set must name its concept and manifest (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.product_ad_concepts
       (owner_id, product_id, campaign_id, status, snapshot, snapshot_hash, model_id, concepts)
     values ($1, $2, $3, 'selected', '{}'::jsonb, $4, 'gemma', '[{},{},{}]'::jsonb)`,
    [USER_A, PRODUCT_A, CAMPAIGN_A, "d".repeat(64)]))) === "23514");

// 10c. Phase 14 slice 1: the read-only spend views normalize the existing
// ledgers without adding cost columns or writers.
await as("service_role", null,
  `insert into public.projects (id, owner_id, project_type, title, schema_version, document)
   values ($1, $2, 'story', 'Spend fixture', 1, $3::jsonb)`,
  [PROJECT_SPEND, USER_B, JSON.stringify(DOCUMENT)]);
await as("service_role", null,
  `insert into public.ai_usage
     (user_id, project_id, model_id, configured_model, latency_ms, status, prompt_eval_count, eval_count)
   values ($1, $2, 'gemma', 'gemma4:31b', 0, 'success', 100, 50)`,
  [USER_B, PROJECT_SPEND]);
await as("service_role", null,
  `insert into public.image_generations
     (id, owner_id, project_id, provider, model_key, prompt, settings, status,
      estimated_usd, actual_usd, rate_version)
   values (gen_random_uuid(), $1, $2, 'cloudflare', 'cloudflare:flux-1-schnell', 'x', '{}'::jsonb,
           'succeeded', 0.6, 0.5, 'cloudflare-flux-schnell-2026-11-25')`,
  [USER_B, PROJECT_SPEND]);
await as("service_role", null,
  `insert into public.narration_usage
     (owner_id, project_id, kind, status, characters, cost_usd, rate_version)
   values ($1, $2, 'generation', 'succeeded', 100, 0.2, 'deepgram-aura-2-2026-11-25')`,
  [USER_B, PROJECT_SPEND]);
await as("service_role", null,
  `insert into public.video_usage
     (owner_id, project_id, status, credits_estimate, credits_counted, rate_version)
   values ($1, $2, 'succeeded', 30, 30, 'json2video-2026-11-25')`,
  [USER_B, PROJECT_SPEND]);
await as("service_role", null,
  `insert into public.lipsync_usage
     (owner_id, project_id, status, seconds_estimate, seconds_counted, usd_estimate, rate_version)
   values ($1, $2, 'succeeded', 10, 10, 0.075, 'everypixel-lipsync-2026-11')`,
  [USER_B, PROJECT_SPEND]);
const spendTotals = await as<Record<string, unknown>>("service_role", null,
  `select committed_usd, reserved_usd, actual_usd, unpriced_events
     from public.project_spend_totals where project_id = $1`,
  [PROJECT_SPEND]);
check("project spend totals match the existing ledgers",
  spendTotals.length === 1 &&
    Number(spendTotals[0].committed_usd) === 0.775 &&
    Number(spendTotals[0].reserved_usd) === 0 &&
    Number(spendTotals[0].actual_usd) === 0.7 &&
    Number(spendTotals[0].unpriced_events) === 2,
  JSON.stringify(spendTotals));
const spendUnpriced = await as<Record<string, unknown>>("service_role", null,
  `select unit, unpriced_quantity from public.project_spend_unpriced
    where project_id = $1 order by unit`,
  [PROJECT_SPEND]);
check("project spend unpriced quantities are grouped by unit",
  spendUnpriced.length === 2 &&
    spendUnpriced[0].unit === "credit" &&
    Number(spendUnpriced[0].unpriced_quantity) === 30 &&
    spendUnpriced[1].unit === "token" &&
    Number(spendUnpriced[1].unpriced_quantity) === 150,
  JSON.stringify(spendUnpriced));
check("provider_rate_card: the service role reads the seeded card",
  (await count("provider_rate_card", "provider = 'deepgram' and unit = 'character' and rate_status = 'fixed'", [])) === 1);
check("provider_rate_card: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.provider_rate_card"))) === "42501");
check("provider_rate_card: R2 storage and class rates are seeded",
  (await count("provider_rate_card",
    "provider = 'r2' and unit = 'gb_month' and rate_usd = 0.015", [])) === 1 &&
    (await count("provider_rate_card",
      "provider = 'r2' and unit = 'operation' and model_key = 'class-a' and rate_usd = 0.0000045", [])) === 1 &&
    (await count("provider_rate_card",
      "provider = 'r2' and unit = 'operation' and model_key = 'class-b' and rate_usd = 0.00000036", [])) === 1);

// 10c-bis. R2 accounting is project-attributable, append-only, and gross of the
// account-level free allowance.
const r2MediaId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
await as("service_role", null,
  `insert into public.media_metadata
     (id, project_id, owner_id, kind, object_key, content_type, status, byte_size, ready_at)
   values ($1, $2, $3, 'image', $4, 'image/png', 'ready', 1000000000, now() - interval '15 days')`,
  [r2MediaId, PROJECT_SPEND, USER_B, `media/${USER_B}/${r2MediaId}`]);
await as("service_role", null,
  `insert into public.r2_usage
     (owner_id, project_id, media_id, operation_class, operation, quantity, source,
      is_estimated, rate_version)
   values ($1, $2, $3, 'a', 'put_object', 2, 'media_lifecycle', true,
           'r2-standard-2026-11-28'),
          ($1, $2, $3, 'b', 'get_object', 3, 'playback_url', false,
           'r2-standard-2026-11-28')`,
  [USER_B, PROJECT_SPEND, r2MediaId]);
const r2Storage = await as<Record<string, unknown>>("service_role", null,
  `select storage_bytes, gb_month, rate_version, usd_estimate
     from public.project_r2_storage where project_id = $1`,
  [PROJECT_SPEND]);
check("project R2 storage accrues project-attributable byte-time at the verified rate",
  r2Storage.length === 1 &&
    Number(r2Storage[0].storage_bytes) === 1000000000 &&
    Math.abs(Number(r2Storage[0].gb_month) - 0.5) < 0.01 &&
    r2Storage[0].rate_version === "r2-standard-2026-11-28" &&
    Math.abs(Number(r2Storage[0].usd_estimate) - 0.0075) < 0.0001,
  JSON.stringify(r2Storage));
const r2Operations = await as<Record<string, unknown>>("service_role", null,
  `select operation_class, quantity, usd_estimate, estimated
     from public.project_r2_operations where project_id = $1 order by operation_class`,
  [PROJECT_SPEND]);
check("project R2 operations group class totals and preserve estimate provenance",
  r2Operations.length === 2 &&
    r2Operations[0].operation_class === "a" &&
    Number(r2Operations[0].quantity) === 2 &&
    Number(r2Operations[0].usd_estimate) === 0.000009 &&
    r2Operations[0].estimated === true &&
    r2Operations[1].operation_class === "b" &&
    Number(r2Operations[1].quantity) === 3 &&
    Number(r2Operations[1].usd_estimate) === 0.00000108 &&
    r2Operations[1].estimated === false,
  JSON.stringify(r2Operations));
check("r2_usage: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.r2_usage"))) === "42501");
check("project_r2_storage: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A, "select count(*) from public.project_r2_storage"))) === "42501");
check("an unknown R2 operation class is rejected (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.r2_usage
       (owner_id, project_id, operation_class, operation, quantity, source,
        rate_version)
     values ($1, $2, 'c', 'get_object', 1, 'server_observed', 'r2-standard-2026-11-28')`,
    [USER_B, PROJECT_SPEND]))) === "23514");

// 10c-ter. Phase 12A footage rows describe fixed bytes and refuse mutation.
const footageMediaId = "12121212-1212-4212-8212-121212121212";
const footageMediaId2 = "13131313-1313-4313-8313-131313131313";
const footageMediaId3 = "17171717-1717-4717-8717-171717171717";
const footageMediaId4 = "18181818-1818-4818-8818-181818181818";
const footageSha = "a".repeat(64);
for (const id of [footageMediaId, footageMediaId2, footageMediaId3, footageMediaId4]) {
  await as("service_role", null,
    `insert into public.media_metadata
       (id, project_id, owner_id, kind, object_key, content_type, byte_size, status)
     values ($1, $2, $3, 'video', $4, 'video/mp4', 2048, 'pending')`,
    [id, PROJECT_SPEND, USER_B, `media/${USER_B}/${id}`]);
}
await as("service_role", null,
  `insert into public.footage_sources
     (id, project_id, owner_id, filename, content_type, byte_size, sha256,
      duration_seconds, width, height, frame_rate, video_codec, audio_channels,
      range_verified_at, range_check_offset, range_check_bytes)
   values ($1, $2, $3, 'take-01.mp4', 'video/mp4', 2048, $4,
           12.5, 1280, 720, 25, 'avc1', 2, now(), 1024, 1024)`,
  [footageMediaId, PROJECT_SPEND, USER_B, footageSha]);
check("footage_sources: a measured source row is stored",
  (await count("footage_sources", "id = $1", [footageMediaId])) === 1);
const footageMigrationSource = readFileSync(
  join(MIGRATIONS_DIR, "20261128120000_add_footage_sources.sql"),
  "utf8",
);
const transcriptMigrationSource = readFileSync(
  join(MIGRATIONS_DIR, "20261128130000_add_footage_transcripts.sql"),
  "utf8",
);
check("footage_sources: migration 29 remains the 12A contract without audio_channels",
  !footageMigrationSource.includes("audio_channels"));
check("footage_sources: migration 30 owns the additive audio_channels column",
  transcriptMigrationSource.includes("add column if not exists audio_channels"));
const audioChannelColumn = await as<{ is_nullable: string }>("service_role", null,
  `select is_nullable from information_schema.columns
    where table_schema = 'public' and table_name = 'footage_sources'
      and column_name = 'audio_channels'`);
check("footage_sources: migration 30 adds audio_channels with a nullable legacy state",
  audioChannelColumn.length === 1 && audioChannelColumn[0].is_nullable === "YES",
  JSON.stringify(audioChannelColumn));
await as("service_role", null,
  `insert into public.footage_sources
     (id, project_id, owner_id, filename, content_type, byte_size, sha256,
      duration_seconds, width, height, frame_rate, video_codec, audio_channels,
      range_verified_at, range_check_offset, range_check_bytes)
   values ($1, $2, $3, 'legacy.mp4', 'video/mp4', 2048, $4,
           12.5, 1280, 720, 25, 'avc1', null, now(), 1024, 1024)`,
  [footageMediaId3, PROJECT_SPEND, USER_B, "b".repeat(64)]);
check("footage_sources: a legacy null channel row is accepted but remains unmetered",
  (await count("footage_sources", "id = $1 and audio_channels is null", [footageMediaId3])) === 1);
check("footage_sources: zero audio channels are refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.footage_sources
       (id, project_id, owner_id, filename, content_type, byte_size, sha256,
        duration_seconds, width, height, frame_rate, video_codec, audio_channels,
        range_verified_at, range_check_offset, range_check_bytes)
     values ($1, $2, $3, 'invalid.mp4', 'video/mp4', 2048, $4,
             12.5, 1280, 720, 25, 'avc1', 0, now(), 1024, 1024)`,
    [footageMediaId4, PROJECT_SPEND, USER_B, "c".repeat(64)]))) === "23514");
check("footage_sources: more than 32 audio channels are refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.footage_sources
       (id, project_id, owner_id, filename, content_type, byte_size, sha256,
        duration_seconds, width, height, frame_rate, video_codec, audio_channels,
        range_verified_at, range_check_offset, range_check_bytes)
     values ($1, $2, $3, 'invalid.mp4', 'video/mp4', 2048, $4,
             12.5, 1280, 720, 25, 'avc1', 33, now(), 1024, 1024)`,
    [footageMediaId4, PROJECT_SPEND, USER_B, "c".repeat(64)]))) === "23514");
check("footage_sources: duplicate (project, sha256) is refused (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.footage_sources
       (id, project_id, owner_id, filename, content_type, byte_size, sha256,
        duration_seconds, width, height, frame_rate, video_codec, audio_channels,
        range_verified_at, range_check_offset, range_check_bytes)
     values ($1, $2, $3, 'take-02.mp4', 'video/mp4', 2048, $4,
             12.5, 1280, 720, 25, 'avc1', 2, now(), 1024, 1024)`,
    [footageMediaId2, PROJECT_SPEND, USER_B, footageSha]))) === "23505");
check("footage_sources: service_role has no update grant (42501)",
  (await errorCode(() => as("service_role", null,
    "update public.footage_sources set duration_seconds = 1 where id = $1",
    [footageMediaId]))) === "42501");
// Even if a later grant widens the role, the row itself refuses to change.
await db.exec("grant update on public.footage_sources to service_role");
check("footage_sources: the immutability trigger refuses an update (55000)",
  (await errorCode(() => as("service_role", null,
    "update public.footage_sources set duration_seconds = 1 where id = $1",
    [footageMediaId]))) === "55000");
await db.exec("revoke update on public.footage_sources from service_role");
check("footage_sources: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.footage_sources"))) === "42501");

// 10c-quater. Phase 12B: originals and corrections are full snapshots; the
// head moves only through the append RPC, and the idempotency key is replay-safe.
const transcriptId = "14141414-1414-4414-8414-141414141414";
const transcriptRevision1 = "15151515-1515-4515-8515-151515151515";
const transcriptRevision2 = "16161616-1616-4616-8616-161616161616";
const transcriptBody = {
  schemaVersion: 1,
  language: "en",
  durationSeconds: 12.5,
  channels: 2,
  cues: [{ id: "cue-1", startSeconds: 0, endSeconds: 12.5, text: "A first pass.", speaker: "Speaker 1", confidence: 0.9 }],
  words: [{ id: "word-1", cueId: "cue-1", text: "A", punctuated: "A", startSeconds: 0, endSeconds: 0.2, speaker: "Speaker 1", confidence: 0.9 }],
};
const correctedBody = {
  ...transcriptBody,
  cues: [{ ...transcriptBody.cues[0], text: "A corrected pass." }],
  words: [],
};
await as("service_role", null,
  `select public.create_footage_transcript($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
  [transcriptId, transcriptRevision1, USER_B, PROJECT_SPEND, footageMediaId,
   footageSha, JSON.stringify(transcriptBody), "c".repeat(64)]);
check("footage_transcripts: the original has one immutable revision",
  (await count("footage_transcripts", "id = $1 and current_revision = 1", [transcriptId])) === 1 &&
    (await count("footage_transcript_revisions",
      "transcript_id = $1 and revision = 1 and origin = 'original'", [transcriptId])) === 1);
check("footage_transcripts: service_role has no update grant (42501)",
  (await errorCode(() => as("service_role", null,
    "update public.footage_transcripts set current_revision = 9 where id = $1",
    [transcriptId]))) === "42501");
await as("service_role", null,
  `select public.append_footage_transcript_revision($1, $2, $3, 1, $4, $5::jsonb, $6, $7)`,
  [transcriptId, transcriptRevision2, USER_B, "1".repeat(64), JSON.stringify(correctedBody), "d".repeat(64), "correction-1"]);
check("footage_transcripts: a correction appends revision 2 and moves the head",
  (await count("footage_transcripts",
    "id = $1 and current_revision = 2 and current_sha256 = $2", [transcriptId, "d".repeat(64)])) === 1 &&
    (await count("footage_transcript_revisions",
      "transcript_id = $1 and revision = 2 and origin = 'correction' and parent_revision = 1",
      [transcriptId])) === 1);
await as("service_role", null,
  `select public.append_footage_transcript_revision($1, gen_random_uuid(), $2, 1, $3, $4::jsonb, $5, $6)`,
  [transcriptId, USER_B, "1".repeat(64), JSON.stringify(correctedBody), "e".repeat(64), "correction-1"]);
check("footage_transcripts: a replayed correction key returns the prior revision",
  (await count("footage_transcript_revisions", "transcript_id = $1", [transcriptId])) === 2);
check("footage_transcripts: a reused correction key with a different request is refused (22000)",
  (await errorCode(() => as("service_role", null,
    `select public.append_footage_transcript_revision($1, gen_random_uuid(), $2, 1, $3, $4::jsonb, $5, $6)`,
    [transcriptId, USER_B, "2".repeat(64), JSON.stringify(correctedBody), "f".repeat(64), "correction-1"]))) === "22000");
check("footage_transcripts: a stale base revision is refused (40001)",
  (await errorCode(() => as("service_role", null,
    `select public.append_footage_transcript_revision($1, gen_random_uuid(), $2, 1, $3, $4::jsonb, $5, $6)`,
    [transcriptId, USER_B, "3".repeat(64), JSON.stringify(correctedBody), "f".repeat(64), "correction-2"]))) === "40001");
await db.exec("grant update on public.footage_transcript_revisions to service_role");
check("footage_transcripts: revisions refuse direct mutation (55000)",
  (await errorCode(() => as("service_role", null,
    "update public.footage_transcript_revisions set origin = 'original' where id = $1",
    [transcriptRevision1]))) === "55000");
await db.exec("revoke update on public.footage_transcript_revisions from service_role");
check("footage_transcripts: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.footage_transcripts"))) === "42501");

// 10c-quater. 12C proposals pin the exact revision and derived cue range.
const clipProposalId = "19191919-1919-4919-8919-191919191919";
await as("service_role", null,
  `insert into public.footage_clip_proposals
     (id, owner_id, project_id, footage_id, transcript_id, transcript_revision,
      transcript_sha256, start_cue_id, end_cue_id, start_seconds, end_seconds,
      quote, heading, rationale, warnings, model_id)
   values ($1, $2, $3, $4, $5, 2, $6, 'cue-1', 'cue-1', 0, 1.25,
           'A corrected pass.', 'Corrected pass', 'Review the corrected wording.', '[]'::jsonb, 'gemma')`,
  [clipProposalId, USER_B, PROJECT_SPEND, footageMediaId, transcriptId, "d".repeat(64)]);
check("footage_clip_proposals: a proposal pins the exact transcript revision and range",
  (await count("footage_clip_proposals",
    "id = $1 and transcript_revision = 2 and start_cue_id = 'cue-1' and end_cue_id = 'cue-1'",
    [clipProposalId])) === 1);
check("footage_clip_proposals: a range must end after it starts (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.footage_clip_proposals
       (owner_id, project_id, footage_id, transcript_id, transcript_revision, transcript_sha256,
        start_cue_id, end_cue_id, start_seconds, end_seconds, quote, heading, rationale, warnings, model_id)
     values ($1, $2, $3, $4, 2, $5, 'cue-1', 'cue-1', 4, 4, 'x', 'x', 'x', '[]'::jsonb, 'gemma')`,
    [USER_B, PROJECT_SPEND, footageMediaId, transcriptId, "d".repeat(64)]))) === "23514");
check("footage_clip_proposals: warnings must be an array (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.footage_clip_proposals
       (owner_id, project_id, footage_id, transcript_id, transcript_revision, transcript_sha256,
        start_cue_id, end_cue_id, start_seconds, end_seconds, quote, heading, rationale, warnings, model_id)
     values ($1, $2, $3, $4, 2, $5, 'cue-1', 'cue-1', 0, 1, 'x', 'x', 'x', '{}'::jsonb, 'gemma')`,
    [USER_B, PROJECT_SPEND, footageMediaId, transcriptId, "d".repeat(64)]))) === "23514");
check("footage_clip_proposals: authenticated reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_B,
    "select count(*) from public.footage_clip_proposals"))) === "42501");
check("footage_clip_proposals: service_role has no update grant (42501)",
  (await errorCode(() => as("service_role", null,
    "update public.footage_clip_proposals set heading = 'changed' where id = $1",
    [clipProposalId]))) === "42501");

// 10c-quinquies. 12D/12E clip exports reuse the durable render and usage rows.
const clipExportId = "20202020-2020-4020-8020-202020202020";
const clipProposalId2 = "21212121-2121-4121-8121-212121212121";
await as("service_role", null,
  `insert into public.footage_clip_proposals
     (id, owner_id, project_id, footage_id, transcript_id, transcript_revision,
      transcript_sha256, start_cue_id, end_cue_id, start_seconds, end_seconds,
      quote, heading, rationale, warnings, model_id)
   values ($1, $2, $3, $4, $5, 2, $6, 'cue-1', 'cue-1', 0, 1.25,
           'A corrected pass.', 'Second review', 'A second retry target.', '[]'::jsonb, 'gemma')`,
  [clipProposalId2, USER_B, PROJECT_SPEND, footageMediaId, transcriptId, "d".repeat(64)]);
await as("service_role", null,
  `insert into public.render_snapshots
     (id, owner_id, project_id, project_revision, status, kind, footage_id, proposal_id,
      transcript_revision, transcript_sha256, start_seconds, end_seconds, framing,
      captions_enabled, captions_srt, manifest, credits_estimate, idempotency_key)
   values ($1, $2, $3, 1, 'pending', 'footage-clip', $4, $5, 2, $6, 0, 1.25, 'source',
           true, '1\n00:00:00,000 --> 00:00:01,250\nA corrected pass.',
           '{"schemaVersion":1}'::jsonb, 2, 'clip-check-1')`,
  [clipExportId, USER_B, PROJECT_SPEND, footageMediaId, clipProposalId, "d".repeat(64)]);
check("render_snapshots: a reviewed clip rows pins its source, revision and manifest",
  (await count("render_snapshots",
    "id = $1 and kind = 'footage-clip' and proposal_id = $2 and captions_enabled and manifest is not null",
    [clipExportId, clipProposalId])) === 1);
check("render_snapshots: a second pending clip for the same proposal is refused (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots
       (owner_id, project_id, project_revision, kind, footage_id, proposal_id,
        transcript_revision, transcript_sha256, start_seconds, end_seconds, framing,
        manifest, idempotency_key)
     values ($1, $2, 1, 'footage-clip', $3, $4, 2, $5, 0, 1.25, 'source',
             '{}'::jsonb, 'clip-check-2')`,
    [USER_B, PROJECT_SPEND, footageMediaId, clipProposalId, "d".repeat(64)]))) === "23505");
check("render_snapshots: a clip range longer than the 90 second cap is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots
       (owner_id, project_id, project_revision, kind, footage_id, proposal_id,
        transcript_revision, transcript_sha256, start_seconds, end_seconds, framing,
        manifest, idempotency_key)
     values ($1, $2, 1, 'footage-clip', $3, $4, 2, $5, 0, 90.001, 'source',
             '{}'::jsonb, 'clip-check-3')`,
    [USER_B, PROJECT_SPEND, footageMediaId, clipProposalId2, "d".repeat(64)]))) === "23514");
check("render_snapshots: a clip row without a manifest is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.render_snapshots
       (owner_id, project_id, project_revision, kind, footage_id, proposal_id,
        transcript_revision, transcript_sha256, start_seconds, end_seconds, framing,
        idempotency_key)
     values ($1, $2, 1, 'footage-clip', $3, $4, 2, $5, 0, 1.25, 'source',
             'clip-check-4')`,
    [USER_B, PROJECT_SPEND, footageMediaId, clipProposalId2, "d".repeat(64)]))) === "23514");
check("render_snapshots: another account cannot read a reviewed clip row",
  (await as<{ count: number }>("authenticated", USER_A,
    "select count(*)::int as count from public.render_snapshots where kind = 'footage-clip'"))[0]?.count === 0);
// 10c-sexies. Phase 13 plans are server-owned rows with no browser access.
const editPlanId = "23232323-2323-4323-8323-232323232323";
await as("service_role", null,
  `insert into public.edit_plans
     (id, owner_id, project_id, base_version, base_fingerprint, plan, expires_at)
   values ($1, $2, $3, 1, repeat('a', 64), $4::jsonb, now() + interval '15 minutes')`,
  [editPlanId, USER_A, PROJECT_A, JSON.stringify({ schemaVersion: 1, id: editPlanId })]);
check("edit_plans: a proposed plan pins its base version and fingerprint",
  (await count("edit_plans",
    "id = $1 and status = 'proposed' and base_version = 1 and base_fingerprint = repeat('a', 64)",
    [editPlanId])) === 1);
check("edit_plans: an empty fingerprint is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.edit_plans
       (owner_id, project_id, base_version, base_fingerprint, plan, expires_at)
     values ($1, $2, 1, 'short', '{}'::jsonb, now() + interval '15 minutes')`,
    [USER_B, PROJECT_SPEND]))) === "23514");
check("edit_plans: an unknown status is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `update public.edit_plans set status = 'silent' where id = $1`,
    [editPlanId]))) === "23514");
check("edit_plans: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.edit_plans"))) === "42501");

// The plan application must be one transaction: the project revision and the
// applied status cannot diverge if the second write fails. This calls the same
// function the route uses against the project row left at version 2 above.
const applyPlanId = "24242424-2424-4424-8424-242424242424";
await as("service_role", null,
  `insert into public.edit_plans
     (id, owner_id, project_id, base_version, base_fingerprint, plan, expires_at)
   values ($1, $2, $3, 2, repeat('b', 64), $4::jsonb, now() + interval '15 minutes')`,
  [applyPlanId, USER_A, PROJECT_A, JSON.stringify({ schemaVersion: 2, id: applyPlanId })]);
const appliedVersion = await as<Record<string, unknown>>("service_role", null,
  `select public.apply_edit_plan($1, $2, $3, 2, repeat('b', 64), $4::jsonb) as version`,
  [USER_A, PROJECT_A, applyPlanId, JSON.stringify(APPLIED_DOCUMENT)]);
check("apply_edit_plan: returns the new project version",
  Number(appliedVersion[0]?.version) === 3, JSON.stringify(appliedVersion));
check("apply_edit_plan: marks the same plan applied at that version",
  (await count("edit_plans",
    "id = $1 and status = 'applied' and applied_version = 3",
    [applyPlanId])) === 1);
check("apply_edit_plan: saves the planned document exactly",
  canonical((await as<Record<string, unknown>>("service_role", null,
    "select document from public.projects where id = $1", [PROJECT_A]))[0]?.document) ===
    canonical(APPLIED_DOCUMENT));
check("apply_edit_plan: appends exactly one normal project revision",
  (await count("project_revisions", "project_id = $1", [PROJECT_A])) === 3);
check("apply_edit_plan: a second apply is refused (55000)",
  (await errorCode(() => as("service_role", null,
    `select public.apply_edit_plan($1, $2, $3, 3, repeat('b', 64), $4::jsonb)`,
    [USER_A, PROJECT_A, applyPlanId, JSON.stringify(APPLIED_DOCUMENT)]))) === "55000");

const stalePlanId = "25252525-2525-4525-8525-252525252525";
await as("service_role", null,
  `insert into public.edit_plans
     (id, owner_id, project_id, base_version, base_fingerprint, plan, expires_at)
   values ($1, $2, $3, 2, repeat('c', 64), '{}'::jsonb, now() + interval '15 minutes')`,
  [stalePlanId, USER_A, PROJECT_A]);
// The plan row still matches its own base, but the project has moved to 3.
// This exercises the conditional project update after the plan lock, and proves
// the failed update leaves the plan proposed rather than half-applied.
check("apply_edit_plan: a stale project update is refused (40001)",
  (await errorCode(() => as("service_role", null,
    `select public.apply_edit_plan($1, $2, $3, 2, repeat('c', 64), $4::jsonb)`,
    [USER_A, PROJECT_A, stalePlanId, JSON.stringify(APPLIED_DOCUMENT)]))) === "40001");
check("apply_edit_plan: a stale apply saves nothing and leaves the plan proposed",
  (await count("project_revisions", "project_id = $1", [PROJECT_A])) === 3 &&
    (await count("edit_plans", "id = $1 and status = 'proposed'", [stalePlanId])) === 1);

const expiredPlanId = "26262626-2626-4626-8626-262626262626";
await as("service_role", null,
  `insert into public.edit_plans
     (id, owner_id, project_id, base_version, base_fingerprint, plan, expires_at)
   values ($1, $2, $3, 3, repeat('d', 64), '{}'::jsonb, now() - interval '1 minute')`,
  [expiredPlanId, USER_A, PROJECT_A]);
check("apply_edit_plan: an expired plan is refused (55000)",
  (await errorCode(() => as("service_role", null,
    `select public.apply_edit_plan($1, $2, $3, 3, repeat('d', 64), $4::jsonb)`,
    [USER_A, PROJECT_A, expiredPlanId, JSON.stringify(APPLIED_DOCUMENT)]))) === "55000");
check("apply_edit_plan: a missing plan is refused (P0002)",
  (await errorCode(() => as("service_role", null,
    `select public.apply_edit_plan($1, $2, '27272727-2727-4727-8727-272727272727', 3, repeat('d', 64), $3::jsonb)`,
    [USER_A, PROJECT_A, JSON.stringify(APPLIED_DOCUMENT)]))) === "P0002");
check("apply_edit_plan: browser execution is refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    `select public.apply_edit_plan($1, $2, $3, 3, repeat('d', 64), $4::jsonb)`,
    [USER_A, PROJECT_A, expiredPlanId, JSON.stringify(APPLIED_DOCUMENT)]))) === "42501");

// 10c-septies. Phase 14 remainder: credits are separate from provider spend.
await as("service_role", null,
  `insert into public.account_credit_ledger
     (owner_id, project_id, kind, status, unit, amount, provider, reference, idempotency_key)
   values
     ($1, $2, 'customer', 'settled', 'usd', 10, null, 'grant-1', 'credit-1'),
     ($1, $2, 'customer', 'reserved', 'usd', 2, null, 'grant-2', 'credit-2'),
     ($1, $2, 'customer', 'reconciled', 'usd', 3, null, 'grant-3', 'credit-3'),
     ($1, $2, 'promotional', 'settled', 'usd', 5, 'cloudflare', 'promo-1', 'credit-4'),
     ($1, $2, 'promotional', 'settled', 'provider_credit', 100, 'leonardo', 'promo-2', 'credit-5'),
     ($1, $2, 'adjustment', 'settled', 'usd', -1, null, 'correction', 'credit-6')`,
  [USER_A, PROJECT_A]);
const creditSummary = await as<Record<string, unknown>>("service_role", null,
  `select customer_credit_usd, customer_pending_usd, promotional_credit_usd,
          provider_credit_units, adjustment_usd, unreconciled_events, reconciled_events
     from public.project_credit_summary
    where owner_id = $1 and project_id = $2`,
  [USER_A, PROJECT_A]);
check("project_credit_summary: customer and promotional credits stay separate",
  creditSummary.length === 1 &&
    Number(creditSummary[0].customer_credit_usd) === 13 &&
    Number(creditSummary[0].customer_pending_usd) === 2 &&
    Number(creditSummary[0].promotional_credit_usd) === 5 &&
    Number(creditSummary[0].provider_credit_units) === 100 &&
    Number(creditSummary[0].adjustment_usd) === -1 &&
    Number(creditSummary[0].unreconciled_events) === 5 &&
    Number(creditSummary[0].reconciled_events) === 1,
  JSON.stringify(creditSummary));
check("account_credit_ledger: duplicate owner idempotency key is refused (23505)",
  (await errorCode(() => as("service_role", null,
    `insert into public.account_credit_ledger
       (owner_id, project_id, kind, status, unit, amount, idempotency_key)
     values ($1, $2, 'customer', 'settled', 'usd', 1, 'credit-1')`,
    [USER_A, PROJECT_A]))) === "23505");
check("account_credit_ledger: a zero credit is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.account_credit_ledger
       (owner_id, project_id, kind, status, unit, amount)
     values ($1, $2, 'adjustment', 'settled', 'usd', 0)`,
    [USER_A, PROJECT_A]))) === "23514");
check("account_credit_ledger: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.account_credit_ledger"))) === "42501");
check("provider_rate_card: the Nova-3 minute rate is seeded",
  (await count("provider_rate_card",
    "provider = 'deepgram' and model_key = 'nova-3' and unit = 'minute' and rate_usd = 0.0043", [])) === 1);

const spendBreakdown = await as<Record<string, unknown>>("service_role", null,
  `select provider, model_key, unit, rate_version, rate_card_version, rate_status,
          committed_usd, actual_usd, unpriced_quantity, events
     from public.project_spend_breakdown
    where project_id = $1
    order by provider`,
  [PROJECT_SPEND]);
check("project spend breakdown keeps provider and model provenance",
  spendBreakdown.length === 5 &&
    spendBreakdown[0].provider === "cloudflare" &&
    spendBreakdown[0].model_key === "cloudflare:flux-1-schnell" &&
    spendBreakdown[0].rate_card_version === "cloudflare-flux-schnell-2026-11-25" &&
    spendBreakdown[0].rate_status === "variable" &&
    spendBreakdown[1].provider === "deepgram" &&
    spendBreakdown[1].model_key === "aura-2" &&
    spendBreakdown[1].rate_status === "fixed" &&
    Number(spendBreakdown[1].committed_usd) === 0.2 &&
    spendBreakdown[2].provider === "everypixel" &&
    spendBreakdown[2].rate_status === "estimated" &&
    Number(spendBreakdown[2].committed_usd) === 0.075 &&
    spendBreakdown[3].provider === "json2video" &&
    spendBreakdown[3].rate_status === "provider_unit" &&
    Number(spendBreakdown[3].unpriced_quantity) === 30 &&
    spendBreakdown[4].provider === "ollama" &&
    spendBreakdown[4].rate_status === "unpriced" &&
    Number(spendBreakdown[4].unpriced_quantity) === 150,
  JSON.stringify(spendBreakdown));
check("another account reads no project spend totals",
  (await count("project_spend_totals", "project_id = $1 and owner_id = $2", [PROJECT_SPEND, USER_A])) === 0);

// 10c-quinquies. The reservation is idempotent and the minute rate is picked up
// by the existing spend view rather than living in a parallel cost table.
const transcriptionRequestHash = "9".repeat(64);
const firstReservation = await as<Record<string, unknown>>("service_role", null,
  `select * from public.reserve_footage_transcription(
     $1, $2, $3, $4, $5, 12.5, 2, 0.00179167, 60, 1, 86400)`,
  [USER_B, PROJECT_SPEND, footageMediaId, "transcribe-key-1", transcriptionRequestHash]);
const replayReservation = await as<Record<string, unknown>>("service_role", null,
  `select * from public.reserve_footage_transcription(
     $1, $2, $3, $4, $5, 12.5, 2, 0.00179167, 60, 1, 86400)`,
  [USER_B, PROJECT_SPEND, footageMediaId, "transcribe-key-1", transcriptionRequestHash]);
const otherPendingReservation = await as<Record<string, unknown>>("service_role", null,
  `select * from public.reserve_footage_transcription(
     $1, $2, $3, $4, $5, 12.5, 2, 0.00179167, 60, 1, 86400)`,
  [USER_B, PROJECT_SPEND, footageMediaId, "transcribe-key-2", "8".repeat(64)]);
check("footage_transcription_usage: the first reservation is allowed and the replay is existing",
  firstReservation[0]?.allowed === true &&
    firstReservation[0]?.existing === false &&
    replayReservation[0]?.allowed === true &&
    replayReservation[0]?.existing === true &&
    (await count("footage_transcription_usage", "owner_id = $1 and idempotency_key = $2",
      [USER_B, "transcribe-key-1"])) === 1);
check("footage_transcription_usage: a different key cannot start a second pending attempt for the same source",
  otherPendingReservation[0]?.allowed === true &&
    otherPendingReservation[0]?.existing === true &&
    otherPendingReservation[0]?.status === "pending" &&
    (await count("footage_transcription_usage", "owner_id = $1 and idempotency_key = $2",
      [USER_B, "transcribe-key-2"])) === 0);
const transcriptionSpend = await as<Record<string, unknown>>("service_role", null,
  `select provider, model_key, unit, rate_card_version, rate_status, rate_usd, committed_usd
     from public.project_spend_breakdown
    where project_id = $1 and provider = 'deepgram' and unit = 'minute'`,
  [PROJECT_SPEND]);
check("project spend includes a reserved Nova-3 minute at the seeded rate",
  transcriptionSpend.length === 1 &&
    transcriptionSpend[0].model_key === "nova-3" &&
    transcriptionSpend[0].rate_card_version === "deepgram-nova-3-prerecorded-2026-11-28" &&
    transcriptionSpend[0].rate_status === "fixed" &&
    Number(transcriptionSpend[0].rate_usd) === 0.0043 &&
    Number(transcriptionSpend[0].committed_usd) === 0.00179167,
  JSON.stringify(transcriptionSpend));

// 10d. A rate card row becomes effective only from its effective_from date.
await as("service_role", null,
  `insert into public.provider_rate_card
     (provider, model_key, unit, rate_usd, rate_status, rate_version, effective_from)
   values ('cloudflare', 'cloudflare:flux-1-schnell', 'image', null, 'variable',
           'cloudflare-flux-schnell-future', now() + interval '1 day')`);
await as("service_role", null,
  `insert into public.projects (id, owner_id, project_type, title, schema_version, document)
   values ($1, $2, 'story', 'Rate fixture', 1, $3::jsonb)`,
  [PROJECT_RATE, USER_B, JSON.stringify(DOCUMENT)]);
await as("service_role", null,
  `insert into public.image_generations
     (id, owner_id, project_id, provider, model_key, prompt, settings, status,
      estimated_usd, actual_usd, rate_version, created_at)
   values (gen_random_uuid(), $1, $2, 'cloudflare', 'cloudflare:flux-1-schnell', 'x', '{}'::jsonb,
           'succeeded', 0.8, 0.7, 'cloudflare-flux-schnell-2026-11-25', now() + interval '2 days')`,
  [USER_B, PROJECT_RATE]);
const currentRate = await as<Record<string, unknown>>("service_role", null,
  `select rate_card_version from public.project_spend
    where project_id = $1 and provider = 'cloudflare'`,
  [PROJECT_SPEND]);
const futureRate = await as<Record<string, unknown>>("service_role", null,
  `select rate_card_version from public.project_spend
    where project_id = $1 and provider = 'cloudflare'`,
  [PROJECT_RATE]);
check("the effective rate card changes at its effective date",
  currentRate.length === 1 &&
    currentRate[0].rate_card_version === "cloudflare-flux-schnell-2026-11-25" &&
    futureRate.length === 1 &&
    futureRate[0].rate_card_version === "cloudflare-flux-schnell-future",
  JSON.stringify({ currentRate, futureRate }));

// 10c-octies. Phase 15: subscription/checkout/event uniqueness is server-only.
await as("service_role", null,
  `insert into public.billing_subscriptions
     (owner_id, plan_id, term, status, seats, current_period_start, current_period_end,
      cancel_at_period_end, provider, provider_subscription_id)
   values ($1, 'creator', 'month', 'active', 1, now(), now() + interval '1 month', false, 'fake', 'fake_sub_sql_1')`,
  [USER_A]);
check("billing_subscriptions: one row per owner and provider id is unique",
  (await count("billing_subscriptions", "owner_id = $1", [USER_A])) === 1 &&
    (await errorCode(() => as("service_role", null,
      `insert into public.billing_subscriptions
         (owner_id, plan_id, term, status, seats, current_period_start, current_period_end, provider, provider_subscription_id)
       values ($1, 'pro', 'year', 'active', 1, now(), now() + interval '1 year', 'fake', 'fake_sub_sql_1')`,
      [USER_A]))) === "23505");
check("billing_subscriptions: an unknown plan is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `update public.billing_subscriptions set plan_id = 'enterprise' where owner_id = $1`,
    [USER_A]))) === "23514");
check("billing_subscriptions: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.billing_subscriptions"))) === "42501");
await as("service_role", null,
  `insert into public.billing_checkout_sessions
     (owner_id, plan_id, term, seats, amount_usd, provider, provider_session_id, idempotency_key, expires_at)
   values ($1, 'creator', 'month', 1, 29, 'fake', 'fake_cs_sql_1', 'checkout-sql-1', now() + interval '30 minutes')`,
  [USER_A]);
check("billing_checkout_sessions: owner idempotency keys are unique",
  (await errorCode(() => as("service_role", null,
    `insert into public.billing_checkout_sessions
       (owner_id, plan_id, term, seats, amount_usd, provider, provider_session_id, idempotency_key, expires_at)
     values ($1, 'creator', 'month', 1, 29, 'fake', 'fake_cs_sql_2', 'checkout-sql-1', now() + interval '30 minutes')`,
    [USER_A]))) === "23505");
check("billing_checkout_sessions: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.billing_checkout_sessions"))) === "42501");
await as("service_role", null,
  `insert into public.billing_events (provider_event_id, event_type, payload)
   values ('evt_sql_1', 'checkout.session.completed', '{}'::jsonb)`);
check("billing_events: a provider retry cannot create a second row",
  (await errorCode(() => as("service_role", null,
    `insert into public.billing_events (provider_event_id, event_type, payload)
     values ('evt_sql_1', 'checkout.session.completed', '{}'::jsonb)`))) === "23505");
check("billing_events: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.billing_events"))) === "42501");

// 10c-nonies. Phases 16–D1: one server-owned record table with scoped kinds.
await as("service_role", null,
  `insert into public.studio_records (owner_id, kind, record_key, data)
   values ($1, 'preference', 'default', '{"preferences":{"niche":"coffee"}}'::jsonb),
          ($1, 'brand', 'brand-1', '{"name":"House"}'::jsonb),
          ($1, 'api_key', repeat('a', 64), '{"label":"external"}'::jsonb)`,
  [USER_A]);
await as("service_role", null,
  `insert into public.studio_records (owner_id, kind, record_key, data)
   values ($1, 'long_form', $2, '{"chapters":[]}'::jsonb)`,
  [USER_A, `project-${PROJECT_A}`]);
check("studio_records: long-form plans are accepted",
  (await count("studio_records", "kind = 'long_form'", [])) === 1);
check("studio_records: an owner cannot reuse a kind/key pair",
  (await errorCode(() => as("service_role", null,
    `insert into public.studio_records (owner_id, kind, record_key, data)
     values ($1, 'preference', 'default', '{}'::jsonb)`,
    [USER_A]))) === "23505");
check("studio_records: an unknown kind is refused (23514)",
  (await errorCode(() => as("service_role", null,
    `insert into public.studio_records (owner_id, kind, record_key, data)
     values ($1, 'public_marketplace', 'x', '{}'::jsonb)`,
    [USER_A]))) === "23514");
check("studio_records: API key digests are globally unique",
  (await errorCode(() => as("service_role", null,
    `insert into public.studio_records (owner_id, kind, record_key, data)
     values ($1, 'api_key', repeat('a', 64), '{}'::jsonb)`,
    [USER_B]))) === "23505");
await as("service_role", null,
  `insert into public.studio_records (owner_id, kind, record_key, data)
   values ($1, 'invitation', repeat('c', 64), '{}'::jsonb)`,
  [USER_A]);
check("studio_records: invitation digests are globally unique",
  (await errorCode(() => as("service_role", null,
    `insert into public.studio_records (owner_id, kind, record_key, data)
     values ($1, 'invitation', repeat('c', 64), '{}'::jsonb)`,
    [USER_B]))) === "23505");
check("studio_records: browser reads are refused (42501)",
  (await errorCode(() => as("authenticated", USER_A,
    "select count(*) from public.studio_records"))) === "42501");

// 11. Deleting a project cascades revisions and child rows, but preserves the
// Deepgram ledger so deleting a project cannot reset the spending guard.
await as("service_role", null, "delete from public.projects where id = $1 and owner_id = $2", [PROJECT_A, USER_A]);
check("deleting the project removed its narration tracks",
  (await count("narration_tracks", "project_id = $1", [PROJECT_A])) === 0);
check("deleting the project preserved its narration usage rows and cleared the project reference",
  (await count("narration_usage", "owner_id = $1", [USER_A])) === 2 &&
    (await count("narration_usage", "owner_id = $1 and project_id is null", [USER_A])) === 2);
check("deleting the project preserved its video usage row and cleared the project reference",
  (await count("video_usage", "owner_id = $1", [USER_A])) === 1 &&
    (await count("video_usage", "owner_id = $1 and project_id is null", [USER_A])) === 1);
check("deleting the project preserved its image generations and cleared the project reference",
  (await count("image_generations", "owner_id = $1", [USER_A])) === 2 &&
    (await count("image_generations", "owner_id = $1 and project_id is null", [USER_A])) === 2);
check("deleting the project removed its revisions",
  (await count("project_revisions", "project_id = $1", [PROJECT_A])) === 0);
check("deleting the project removed its edit plans",
  (await count("edit_plans", "project_id = $1", [PROJECT_A])) === 0);
check("deleting the project removed its long-form plan",
  (await count("studio_records", "kind = 'long_form' and record_key = $1", [`project-${PROJECT_A}`])) === 0);
check("deleting the project preserved its credit ledger and cleared the project link",
  (await count("account_credit_ledger", "owner_id = $1 and project_id is null", [USER_A])) === 6);
for (const child of CHILD_ROWS) {
  check(`deleting the project removed its ${child.table} rows`,
    (await count(child.table, "project_id = $1", [PROJECT_A])) === 0);
}
check("deleting the project removed its media references",
  (await count("media_references", "project_id = $1", [PROJECT_A])) === 0);
check("deleting the project kept its campaign and cleared the project link",
  (await count("campaigns", "id = $1 and project_id is null", [CAMPAIGN_A])) === 1);
check("deleting the project kept its ad-concept set",
  (await count("product_ad_concepts", "id = $1", [CONCEPT_A])) === 1);
await as("service_role", null, "delete from public.products where id = $1", [PRODUCT_A]);
check("deleting a product removed its campaigns",
  (await count("campaigns", "owner_id = $1", [USER_A])) === 0);
check("deleting a product removed its ad-concept sets",
  (await count("product_ad_concepts", "owner_id = $1", [USER_A])) === 0);

// 12. Deleting the auth user cascades projects, revisions, child rows, catalog
// rows, and the profile.
await as("service_role", null,
  `insert into public.projects (id, owner_id, project_type, title, schema_version, document)
   values ($1, $2, 'repurpose', 'Owned By B', 1, $3::jsonb)`,
  [PROJECT_B, USER_B, JSON.stringify(DOCUMENT)]);
for (const child of CHILD_ROWS) {
  const key = `objects/${PROJECT_B}/${child.table}`;
  await as("service_role", null, child.sql, [PROJECT_B, USER_B, ...child.params(key)]);
}
await as("service_role", null,
  `insert into public.profiles (owner_id, workspace_name) values ($1, 'B workspace')`, [USER_B]);
await as("service_role", null,
  `insert into public.narration_usage
     (owner_id, project_id, kind, status, characters, cost_usd, rate_version)
   values ($1, $2, 'preview', 'succeeded', 10, 0.0003, 'rate-v1')`,
  [USER_B, PROJECT_B]);
await as("service_role", null,
  `insert into public.video_usage
     (owner_id, project_id, status, credits_estimate, credits_counted, rate_version)
   values ($1, $2, 'succeeded', 6, 6, 'json2video-2026-11-25')`,
  [USER_B, PROJECT_B]);
await as("service_role", null,
  `insert into public.products (id, owner_id, name) values ($1, $2, 'B product')`,
  [PRODUCT_B, USER_B]);
await as("service_role", null,
  `insert into public.campaigns
     (id, owner_id, product_id, audience, offer, price, currency, timezone, cta, destination, duration_seconds, aspect_ratio)
   values ($1, $2, $3, 'B audience', 'B offer', 1, 'USD', 'UTC', 'Buy', 'https://example.com', 10, '1:1')`,
  [CAMPAIGN_B, USER_B, PRODUCT_B]);
await as("service_role", null,
  `insert into public.product_ad_concepts
     (id, owner_id, product_id, campaign_id, snapshot, snapshot_hash, model_id, concepts)
   values ($1, $2, $3, $4, '{}'::jsonb, $5, 'gemma', '[{},{},{}]'::jsonb)`,
  [CONCEPT_B, USER_B, PRODUCT_B, CAMPAIGN_B, "e".repeat(64)]);
await db.exec(`delete from auth.users where id = '${USER_B}'`);
check("deleting the auth user removed their projects",
  (await count("projects", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their revisions",
  (await count("project_revisions", "owner_id = $1", [USER_B])) === 0);
for (const child of CHILD_ROWS) {
  check(`deleting the auth user removed their ${child.table} rows`,
    (await count(child.table, "owner_id = $1", [USER_B])) === 0);
}
check("deleting the auth user removed their narration usage rows",
  (await count("narration_usage", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their video usage rows",
  (await count("video_usage", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their image generations",
  (await count("image_generations", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their products",
  (await count("products", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their campaigns",
  (await count("campaigns", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their ad-concept sets",
  (await count("product_ad_concepts", "owner_id = $1", [USER_B])) === 0);
check("deleting the auth user removed their profile",
  (await count("profiles", "owner_id = $1", [USER_B])) === 0);

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
