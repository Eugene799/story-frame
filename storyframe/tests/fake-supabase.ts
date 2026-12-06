import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Fake values only. These are not real credentials. */
export const PUBLISHABLE_KEY = "test-publishable-key";
export const SERVICE_ROLE_KEY = "test-service-role-key";

interface FakeUser {
  token: string;
  id: string;
  email: string;
  emailVerified: boolean;
}

export const USER_A: FakeUser = {
  token: "test-session-user-a",
  id: "11111111-1111-4111-8111-111111111111",
  email: "owner@example.com",
  emailVerified: true,
};

export const USER_B: FakeUser = {
  token: "test-session-user-b",
  id: "22222222-2222-4222-8222-222222222222",
  email: "member@example.com",
  emailVerified: true,
};

/** Same account and email as USER_B, but the session has no confirmed email. */
export const USER_UNVERIFIED: FakeUser = {
  token: "test-session-user-unverified",
  id: USER_B.id,
  email: USER_B.email,
  emailVerified: false,
};

export const EXPIRED_TOKEN = "test-session-expired";

export interface FakeUsageRow {
  id: string;
  user_id: string;
  project_id: string | null;
  model_id: string;
  configured_model: string;
  returned_model: string | null;
  prompt_eval_count: number | null;
  eval_count: number | null;
  latency_ms: number;
  status: string;
  error_code: string | null;
  upstream_status: number | null;
  created_at: string;
  idempotency_key: string | null;
  request_hash: string | null;
  response_body: unknown;
  response_status: number | null;
}

export interface FakeProjectRow {
  id: string;
  owner_id: string;
  project_type: string;
  title: string;
  schema_version: number;
  document: unknown;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface FakeRevisionRow {
  id: string;
  project_id: string;
  owner_id: string;
  revision: number;
  schema_version: number;
  title: string;
  document: unknown;
  created_at: string;
}

export interface FakeProfileRow {
  owner_id: string;
  display_name: string | null;
  workspace_name: string;
  settings: unknown;
  created_at: string;
  updated_at: string;
}

export interface FakeSupabase {
  url: string;
  usage: FakeUsageRow[];
  projects: FakeProjectRow[];
  revisions: FakeRevisionRow[];
  profiles: FakeProfileRow[];
  /** Child tables, kept as plain rows so tests can inspect them directly. */
  scenes: Record<string, unknown>[];
  sources: Record<string, unknown>[];
  claims: Record<string, unknown>[];
  proposals: Record<string, unknown>[];
  jobs: Record<string, unknown>[];
  renders: Record<string, unknown>[];
  media: Record<string, unknown>[];
  mediaReferences: Record<string, unknown>[];
  modelHealth: Record<string, unknown>[];
  stockSearchCache: Record<string, unknown>[];
  imageGenerations: Record<string, unknown>[];
  narrationTracks: Record<string, unknown>[];
  narrationUsage: Record<string, unknown>[];
  videoUsage: Record<string, unknown>[];
  lipsyncExports: Record<string, unknown>[];
  lipsyncUsage: Record<string, unknown>[];
  /** Append-only project R2 operation rows. */
  r2Usage: Record<string, unknown>[];
  /** Phase 12A immutable footage source rows. */
  footageSources: Record<string, unknown>[];
  /** Phase 12B transcript head, revisions, and reservation ledger. */
  footageTranscripts: Record<string, unknown>[];
  footageTranscriptRevisions: Record<string, unknown>[];
  footageTranscriptionUsage: Record<string, unknown>[];
  /** Phase 12C reviewable clip proposals pinned to transcript revisions. */
  footageClipProposals: Record<string, unknown>[];
  /** Phase 13 proposed/applied edit plans. */
  editPlans: Record<string, unknown>[];
  /** Phase 14 customer/promotional credit rows. */
  accountCredits: Record<string, unknown>[];
  /** Phases 16–D1 generic studio rows. */
  studioRecords: Record<string, unknown>[];
  /** Phase 15 plan/subscription/checkout/event rows. */
  billingSubscriptions: Record<string, unknown>[];
  billingCheckouts: Record<string, unknown>[];
  billingEvents: Record<string, unknown>[];
  /** Provider subscriptions deliberately left without a local row. */
  billingOrphanedSubscriptions: Record<string, unknown>[];
  /** Server-only rate-card rows used by the spend views. */
  providerRates: Record<string, unknown>[];
  products: Record<string, unknown>[];
  campaigns: Record<string, unknown>[];
  productAdConcepts: Record<string, unknown>[];
  /** One row per sweep name, mirroring `job_leases` and its claim RPC. */
  jobLeases: Record<string, unknown>[];
  /** Every claim that reached the fake, whether granted or refused. */
  jobLeaseClaims: { name: string; holder: string; granted: boolean }[];
  /** Install a table-write failure after setup, for staged recovery tests. */
  failNextTableWrite: (failure: FakeTableWriteFailure) => void;
  close: () => Promise<void>;
}

export interface FakeTableWriteFailure {
  table: string;
  method: "POST" | "PATCH" | "DELETE";
  count?: number;
  /** Skip this many matching writes before failing, for a later-step failure. */
  skip?: number;
  /** Narrow a delete/update to one record kind, e.g. workspace_member. */
  kind?: string;
}

export interface FakeSupabaseOptions {
  /** Fail one dependency while leaving the rest of the fake healthy. */
  failure?: "auth" | "reads" | "complete" | "stockCache";
  /** Fail the first N ledger writes with 500, to exercise completion retries. */
  failWrites?: number;
  /** Fail the next N writes to one table with 500, to exercise rollback paths. */
  failTableWrite?: FakeTableWriteFailure;
  /** Make conditional updates match no rows, to exercise a lost takeover race. */
  loseConditionalUpdate?: boolean;
  /** Simulate the schema before the planning preflight migration. */
  missingProjectIdColumn?: boolean;
  /** Simulate one missing column from the Phase 11 variant-slot migration. */
  missingVariantIndex?: "render_snapshots" | "provider_jobs";
  /** Simulate a non-42703 schema-probe failure, which is an outage. */
  variantSchemaUnavailable?: boolean;
  /** Answer the next project-pending read as empty, to simulate a preflight/insert race. */
  hideNextPendingProjectAttempt?: boolean;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function eqFilter(value: string | null): string | null {
  return value?.startsWith("eq.") ? value.slice(3) : null;
}

function ltFilter(value: string | null): string | null {
  return value?.startsWith("lt.") ? value.slice(3) : null;
}

/**
 * Local stand-in for Supabase Auth and the PostgREST usage table. Tests exercise
 * real HTTP auth, reservation, completion, and replay calls against it; no
 * external service is contacted.
 */
export async function startFakeSupabase(
  options: FakeSupabaseOptions = {},
): Promise<FakeSupabase> {
  const usage: FakeUsageRow[] = [];
  let hideNextPendingRead = options.hideNextPendingProjectAttempt === true;
  const projects: FakeProjectRow[] = [];
  const revisions: FakeRevisionRow[] = [];
  const profiles: FakeProfileRow[] = [];
  const scenes: Record<string, unknown>[] = [];
  const sources: Record<string, unknown>[] = [];
  const claims: Record<string, unknown>[] = [];
  const proposals: Record<string, unknown>[] = [];
  const jobs: Record<string, unknown>[] = [];
  const renders: Record<string, unknown>[] = [];
  const media: Record<string, unknown>[] = [];
  const mediaReferences: Record<string, unknown>[] = [];
  const modelHealth: Record<string, unknown>[] = [];
  const stockSearchCache: Record<string, unknown>[] = [];
  const imageGenerations: Record<string, unknown>[] = [];
  const narrationTracks: Record<string, unknown>[] = [];
  const narrationUsage: Record<string, unknown>[] = [];
  const videoUsage: Record<string, unknown>[] = [];
  const lipsyncExports: Record<string, unknown>[] = [];
  const lipsyncUsage: Record<string, unknown>[] = [];
  const r2Usage: Record<string, unknown>[] = [];
  const footageSources: Record<string, unknown>[] = [];
  const footageTranscripts: Record<string, unknown>[] = [];
  const footageTranscriptRevisions: Record<string, unknown>[] = [];
  const footageTranscriptionUsage: Record<string, unknown>[] = [];
  const footageClipProposals: Record<string, unknown>[] = [];
  const editPlans: Record<string, unknown>[] = [];
  const accountCredits: Record<string, unknown>[] = [];
  const studioRecords: Record<string, unknown>[] = [];
  const billingSubscriptions: Record<string, unknown>[] = [];
  const billingCheckouts: Record<string, unknown>[] = [];
  const billingEvents: Record<string, unknown>[] = [];
  const billingOrphanedSubscriptions: Record<string, unknown>[] = [];
  const providerRates: Record<string, unknown>[] = [];
  const products: Record<string, unknown>[] = [];
  const campaigns: Record<string, unknown>[] = [];
  const productAdConcepts: Record<string, unknown>[] = [];
  const jobLeases: Record<string, unknown>[] = [];
  const jobLeaseClaims: { name: string; holder: string; granted: boolean }[] = [];
  const childTables: Record<string, Record<string, unknown>[]> = {
    scenes,
    sources,
    claims,
    generation_proposals: proposals,
    provider_jobs: jobs,
    render_snapshots: renders,
    media_metadata: media,
    media_references: mediaReferences,
    model_health: modelHealth,
    stock_search_cache: stockSearchCache,
    image_generations: imageGenerations,
    narration_tracks: narrationTracks,
    narration_usage: narrationUsage,
    video_usage: videoUsage,
    lipsync_exports: lipsyncExports,
    lipsync_usage: lipsyncUsage,
    r2_usage: r2Usage,
    footage_sources: footageSources,
    footage_transcripts: footageTranscripts,
    footage_transcript_revisions: footageTranscriptRevisions,
    footage_transcription_usage: footageTranscriptionUsage,
    footage_clip_proposals: footageClipProposals,
    edit_plans: editPlans,
    account_credit_ledger: accountCredits,
    studio_records: studioRecords,
    billing_subscriptions: billingSubscriptions,
    billing_checkout_sessions: billingCheckouts,
    billing_events: billingEvents,
    billing_orphaned_subscriptions: billingOrphanedSubscriptions,
    provider_rate_card: providerRates,
    products,
    campaigns,
    product_ad_concepts: productAdConcepts,
  };

  function ledgerNumber(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /** Mirrors the effective-dated rate-card lookup in project_spend. */
  function rateCardFor(row: Record<string, unknown>): {
    rate_card_version: string | null;
    rate_status: string;
    rate_usd: number | null;
  } {
    const occurred = Date.parse(String(row.occurred_at));
    const match = providerRates
      .filter((card) => {
        const effective = Date.parse(String(card.effective_from));
        return (
          Number.isFinite(occurred) &&
          Number.isFinite(effective) &&
          effective <= occurred &&
          card.provider === row.provider &&
          card.unit === row.unit &&
          (card.model_key === row.model_key || card.model_key === "*")
        );
      })
      .sort((left, right) => {
        const leftExact = left.model_key === row.model_key ? 1 : 0;
        const rightExact = right.model_key === row.model_key ? 1 : 0;
        if (leftExact !== rightExact) return rightExact - leftExact;
        return Date.parse(String(right.effective_from)) - Date.parse(String(left.effective_from));
      })[0];
    return {
      rate_card_version: typeof match?.rate_version === "string" ? match.rate_version : null,
      rate_status: typeof match?.rate_status === "string" ? match.rate_status : "unpriced",
      rate_usd: ledgerNumber(match?.rate_usd),
    };
  }

  /** Mirrors the rows the aggregate views consume. */
  function projectSpendRows(): Record<string, unknown>[] {
    const rows: Record<string, unknown>[] = [];
    const withRate = (row: Record<string, unknown>): Record<string, unknown> => ({
      ...row,
      ...rateCardFor(row),
    });
    for (const row of usage) {
      if (typeof row.project_id !== "string") continue;
      const tokens = (row.prompt_eval_count ?? 0) + (row.eval_count ?? 0);
      rows.push(withRate({
        owner_id: row.user_id,
        project_id: row.project_id,
        occurred_at: row.created_at,
        state: row.status === "pending" ? "reserved" : "settled",
        usd_counted: null,
        actual_usd: null,
        unpriced_quantity: tokens,
        unit: "token",
        provider: "ollama",
        model_key: row.returned_model ?? row.configured_model,
        rate_version: "unpriced",
      }));
    }
    for (const row of imageGenerations) {
      if (typeof row.project_id !== "string") continue;
      const actual = ledgerNumber(row.actual_usd);
      const counted = actual ?? ledgerNumber(row.estimated_usd);
      rows.push(withRate({
        owner_id: row.owner_id,
        project_id: row.project_id,
        occurred_at: row.created_at,
        state: row.status === "pending" ? "reserved" : "settled",
        usd_counted: counted,
        actual_usd: actual,
        unpriced_quantity: counted === null ? 1 : null,
        unit: "image",
        provider: row.provider,
        model_key: row.model_key,
        rate_version: row.rate_version,
      }));
    }
    for (const row of narrationUsage) {
      if (typeof row.project_id !== "string") continue;
      const cost = ledgerNumber(row.cost_usd) ?? 0;
      const pending = row.status === "pending";
      rows.push(withRate({
        owner_id: row.owner_id,
        project_id: row.project_id,
        occurred_at: row.created_at,
        state: pending ? "reserved" : "settled",
        usd_counted: cost,
        actual_usd: pending ? null : cost,
        unpriced_quantity: null,
        unit: "character",
        provider: "deepgram",
        model_key: "aura-2",
        rate_version: row.rate_version,
      }));
    }
    for (const row of videoUsage) {
      if (typeof row.project_id !== "string") continue;
      const credits = ledgerNumber(row.credits_counted) ?? 0;
      rows.push(withRate({
        owner_id: row.owner_id,
        project_id: row.project_id,
        occurred_at: row.created_at,
        state: row.status === "pending" ? "reserved" : "settled",
        usd_counted: null,
        actual_usd: null,
        unpriced_quantity: credits,
        unit: "credit",
        provider: "json2video",
        model_key: "video-export",
        rate_version: row.rate_version,
      }));
    }
    for (const row of lipsyncUsage) {
      if (typeof row.project_id !== "string") continue;
      const pending = row.status === "pending";
      rows.push(withRate({
        owner_id: row.owner_id,
        project_id: row.project_id,
        occurred_at: row.created_at,
        state: pending ? "reserved" : "settled",
        usd_counted: ledgerNumber(row.usd_estimate) ?? 0,
        actual_usd: null,
        unpriced_quantity: null,
        unit: "second",
        provider: "everypixel",
        model_key: "lipsync",
        rate_version: row.rate_version,
      }));
    }
    return rows;
  }

  function projectSpendBreakdown(): Record<string, unknown>[] {
    const grouped = new Map<
      string,
      {
        owner_id: string;
        project_id: string;
        provider: string;
        model_key: string | null;
        unit: string;
        rate_version: string | null;
        rate_card_version: string | null;
        rate_status: string;
        rate_usd: number | null;
        committed_usd: number;
        reserved_usd: number;
        actual_usd: number;
        unpriced_quantity: number;
        events: number;
      }
    >();
    for (const row of projectSpendRows()) {
      const key = JSON.stringify([
        row.owner_id,
        row.project_id,
        row.provider,
        row.model_key ?? null,
        row.unit,
        row.rate_version ?? null,
        row.rate_card_version ?? null,
        row.rate_status,
        row.rate_usd ?? null,
      ]);
      const total = grouped.get(key) ?? {
        owner_id: String(row.owner_id),
        project_id: String(row.project_id),
        provider: String(row.provider),
        model_key: typeof row.model_key === "string" ? row.model_key : null,
        unit: String(row.unit),
        rate_version: typeof row.rate_version === "string" ? row.rate_version : null,
        rate_card_version:
          typeof row.rate_card_version === "string" ? row.rate_card_version : null,
        rate_status: String(row.rate_status),
        rate_usd: ledgerNumber(row.rate_usd),
        committed_usd: 0,
        reserved_usd: 0,
        actual_usd: 0,
        unpriced_quantity: 0,
        events: 0,
      };
      const counted = ledgerNumber(row.usd_counted) ?? 0;
      total.committed_usd += counted;
      if (row.state === "reserved") total.reserved_usd += counted;
      if (row.state === "settled") total.actual_usd += ledgerNumber(row.actual_usd) ?? 0;
      total.unpriced_quantity += ledgerNumber(row.unpriced_quantity) ?? 0;
      total.events += 1;
      grouped.set(key, total);
    }
    return [...grouped.values()];
  }

  function projectSpendTotals(): Record<string, unknown>[] {
    const grouped = new Map<
      string,
      {
        owner_id: string;
        project_id: string;
        committed_usd: number;
        reserved_usd: number;
        actual_usd: number;
        unpriced_events: number;
      }
    >();
    for (const row of projectSpendRows()) {
      const key = `${String(row.owner_id)}\n${String(row.project_id)}`;
      const total = grouped.get(key) ?? {
        owner_id: String(row.owner_id),
        project_id: String(row.project_id),
        committed_usd: 0,
        reserved_usd: 0,
        actual_usd: 0,
        unpriced_events: 0,
      };
      const counted = ledgerNumber(row.usd_counted) ?? 0;
      total.committed_usd += counted;
      if (row.state === "reserved") total.reserved_usd += counted;
      if (row.state === "settled") total.actual_usd += ledgerNumber(row.actual_usd) ?? 0;
      if ((ledgerNumber(row.unpriced_quantity) ?? 0) > 0) total.unpriced_events += 1;
      grouped.set(key, total);
    }
    return [...grouped.values()];
  }

  function projectSpendUnpriced(): Record<string, unknown>[] {
    const grouped = new Map<string, { owner_id: string; project_id: string; unit: string; unpriced_quantity: number }>();
    for (const row of projectSpendRows()) {
      const quantity = ledgerNumber(row.unpriced_quantity) ?? 0;
      if (quantity <= 0) continue;
      const key = `${String(row.owner_id)}\n${String(row.project_id)}\n${String(row.unit)}`;
      const total = grouped.get(key) ?? {
        owner_id: String(row.owner_id),
        project_id: String(row.project_id),
        unit: String(row.unit),
        unpriced_quantity: 0,
      };
      total.unpriced_quantity += quantity;
      grouped.set(key, total);
    }
    return [...grouped.values()];
  }

  /** Mirrors project_r2_storage: current project-attributable byte-time. */
  function projectR2Storage(): Record<string, unknown>[] {
    const grouped = new Map<
      string,
      { owner_id: string; project_id: string; storage_bytes: number; byte_seconds: number }
    >();
    const now = Date.now();
    for (const row of media) {
      if (typeof row.owner_id !== "string" || typeof row.project_id !== "string") continue;
      const bytes = ledgerNumber(row.byte_size) ?? 0;
      if (bytes <= 0) continue;
      const status = String(row.status);
      if (status !== "ready" && status !== "deleted") continue;
      const started = Date.parse(String(row.ready_at ?? row.created_at));
      const ended = status === "deleted" ? Date.parse(String(row.deleted_at)) : now;
      if (!Number.isFinite(started) || !Number.isFinite(ended)) continue;
      const key = `${row.owner_id}\n${row.project_id}`;
      const total = grouped.get(key) ?? {
        owner_id: row.owner_id,
        project_id: row.project_id,
        storage_bytes: 0,
        byte_seconds: 0,
      };
      if (status === "ready") total.storage_bytes += bytes;
      total.byte_seconds += bytes * Math.max(0, (ended - started) / 1000);
      grouped.set(key, total);
    }
    const rate = rateCardFor({
      provider: "r2",
      unit: "gb_month",
      model_key: "standard",
      occurred_at: new Date(now).toISOString(),
    });
    return [...grouped.values()].map((row) => {
      const gbMonth = row.byte_seconds / 1_000_000_000 / 2_592_000;
      return {
        owner_id: row.owner_id,
        project_id: row.project_id,
        storage_bytes: row.storage_bytes,
        gb_month: gbMonth,
        rate_version: rate.rate_card_version,
        rate_usd: rate.rate_usd,
        usd_estimate:
          rate.rate_usd === null ? null : Number((gbMonth * rate.rate_usd).toFixed(9)),
      };
    });
  }

  /** Mirrors project_r2_operations: gross project-attributable class totals. */
  function r2OperationRate(rateVersion: unknown, operationClass: "a" | "b"): number {
    const modelKey = operationClass === "a" ? "class-a" : "class-b";
    const card = providerRates.find(
      (row) =>
        row.provider === "r2" &&
        row.unit === "operation" &&
        row.model_key === modelKey &&
        row.rate_version === rateVersion,
    );
    return ledgerNumber(card?.rate_usd) ?? 0;
  }

  function projectR2Operations(): Record<string, unknown>[] {
    const grouped = new Map<
      string,
      {
        owner_id: string;
        project_id: string;
        operation_class: string;
        quantity: number;
        usd_estimate: number;
        estimated: boolean;
        rate_version: string | null;
      }
    >();
    for (const row of r2Usage) {
      if (typeof row.owner_id !== "string" || typeof row.project_id !== "string") continue;
      const operationClass = row.operation_class === "a" || row.operation_class === "b"
        ? row.operation_class
        : null;
      if (operationClass === null) continue;
      const key = `${row.owner_id}\n${row.project_id}\n${operationClass}`;
      const total = grouped.get(key) ?? {
        owner_id: row.owner_id,
        project_id: row.project_id,
        operation_class: operationClass,
        quantity: 0,
        usd_estimate: 0,
        estimated: false,
        rate_version: null,
      };
      const quantity = ledgerNumber(row.quantity) ?? 0;
      total.quantity += quantity;
      total.usd_estimate += quantity * r2OperationRate(row.rate_version, operationClass);
      total.estimated = total.estimated || row.is_estimated === true;
      if (typeof row.rate_version === "string") total.rate_version = row.rate_version;
      grouped.set(key, total);
    }
    return [...grouped.values()].map((row) => ({ ...row, usd_estimate: Number(row.usd_estimate.toFixed(9)) }));
  }

  let failWritesRemaining = options.failWrites ?? 0;
  let failTableWrite: (FakeTableWriteFailure & { remaining: number; skip: number }) | null = options.failTableWrite
    ? {
        ...options.failTableWrite,
        remaining: options.failTableWrite.count ?? 1,
        skip: options.failTableWrite.skip ?? 0,
      }
    : null;

  /** Mirrors the projects_record_revision trigger: one revision per accepted write. */
  function recordRevision(project: FakeProjectRow): void {
    revisions.push({
      id: randomUUID(),
      project_id: project.id,
      owner_id: project.owner_id,
      revision: project.version,
      schema_version: project.schema_version,
      title: project.title,
      document: project.document,
      created_at: project.updated_at,
    });
  }
  const users = new Map([
    [USER_A.token, USER_A],
    [USER_B.token, USER_B],
    [USER_UNVERIFIED.token, USER_UNVERIFIED],
  ]);

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");

      if (request.method === "GET" && url.pathname.startsWith("/auth/v1/admin/users/")) {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const userId = decodeURIComponent(url.pathname.slice("/auth/v1/admin/users/".length));
        const found = [...users.values()].find((user) => user.id === userId);
        if (!found) {
          sendJson(response, 404, { message: "user not found" });
          return;
        }
        sendJson(response, 200, { id: userId, email: found.email });
        return;
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/auth/v1/admin/users/")) {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const userId = decodeURIComponent(url.pathname.slice("/auth/v1/admin/users/".length));
        const found = [...users.values()].find((user) => user.id === userId);
        if (!found) {
          sendJson(response, 404, { message: "user not found" });
          return;
        }
        for (const [token, user] of users) {
          if (user.id === userId) users.delete(token);
        }
        // Mirrors the auth.users foreign-key cascade for every owner-scoped
        // table the fake keeps. Shared catalogs and lease rows are untouched.
        const owned = [
          ...Object.values(childTables),
          usage,
          projects,
          revisions,
          profiles,
        ];
        for (const table of owned) {
          for (let position = table.length - 1; position >= 0; position -= 1) {
            const row = table[position] as Record<string, unknown>;
            if (row.owner_id === userId || row.user_id === userId) table.splice(position, 1);
          }
        }
        sendJson(response, 200, { id: userId, deleted: true });
        return;
      }

      if (request.method === "GET" && url.pathname === "/auth/v1/user") {
        if (options.failure === "auth") {
          sendJson(response, 503, { message: "simulated auth outage" });
          return;
        }
        if (request.headers.apikey !== PUBLISHABLE_KEY) {
          sendJson(response, 401, { message: "invalid apikey" });
          return;
        }
        const token = String(request.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
        if (token === EXPIRED_TOKEN) {
          sendJson(response, 401, { message: "JWT expired" });
          return;
        }
        const user = users.get(token);
        if (!user) {
          sendJson(response, 401, { message: "invalid JWT" });
          return;
        }
        sendJson(response, 200, {
          id: user.id,
          email: user.email,
          ...(user.emailVerified ? { email_confirmed_at: "2026-11-01T00:00:00.000Z" } : {}),
        });
        return;
      }

      if (url.pathname === "/rest/v1/ai_usage") {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }

        if (request.method === "POST") {
          const body = (await readJson(request)) as Record<string, unknown>;
          const userId = String(body.user_id);
          const idempotencyKey =
            typeof body.idempotency_key === "string" ? body.idempotency_key : null;

          if (
            idempotencyKey &&
            usage.some((row) => row.user_id === userId && row.idempotency_key === idempotencyKey)
          ) {
            sendJson(response, 409, { code: "23505", message: "duplicate idempotency key" });
            return;
          }
          const projectId = typeof body.project_id === "string" ? body.project_id : null;
          if (
            projectId &&
            body.status === "pending" &&
            usage.some((row) => row.project_id === projectId && row.status === "pending")
          ) {
            sendJson(response, 409, { code: "23505", message: "one pending attempt per project" });
            return;
          }

          const row: FakeUsageRow = {
            id: randomUUID(),
            user_id: userId,
            project_id: projectId,
            model_id: String(body.model_id),
            configured_model: String(body.configured_model),
            returned_model: null,
            prompt_eval_count: null,
            eval_count: null,
            latency_ms: Number(body.latency_ms ?? 0),
            status: String(body.status ?? "pending"),
            error_code: null,
            upstream_status: null,
            created_at: new Date().toISOString(),
            idempotency_key: idempotencyKey,
            request_hash: typeof body.request_hash === "string" ? body.request_hash : null,
            response_body: null,
            response_status: null,
          };
          usage.push(row);
          sendJson(response, 201, [row]);
          return;
        }

        if (request.method === "PATCH") {
          if (failWritesRemaining > 0) {
            failWritesRemaining -= 1;
            sendJson(response, 500, { message: "simulated ledger write failure" });
            return;
          }
          if (options.failure === "complete") {
            sendJson(response, 500, { message: "simulated ledger completion failure" });
            return;
          }
          const id = eqFilter(url.searchParams.get("id")) ?? "";
          const statusFilter = eqFilter(url.searchParams.get("status"));
          const userId = eqFilter(url.searchParams.get("user_id"));
          const createdBefore = ltFilter(url.searchParams.get("created_at"));
          const returnsRow = String(request.headers.prefer ?? "").includes("return=representation");
          const row = usage.find((candidate) => candidate.id === id);

          // PostgREST filters the update itself: a non-matching condition
          // updates zero rows rather than returning an error.
          const conditionsMatch =
            row !== undefined &&
            options.loseConditionalUpdate !== true &&
            (statusFilter === null || row.status === statusFilter) &&
            (userId === null || row.user_id === userId) &&
            (createdBefore === null || Date.parse(row.created_at) < Date.parse(createdBefore));

          if (!row || !conditionsMatch) {
            if (returnsRow) sendJson(response, 200, []);
            else {
              response.writeHead(204);
              response.end();
            }
            return;
          }

          const body = (await readJson(request)) as Record<string, unknown>;
          row.returned_model = typeof body.returned_model === "string" ? body.returned_model : null;
          row.prompt_eval_count = typeof body.prompt_eval_count === "number" ? body.prompt_eval_count : null;
          row.eval_count = typeof body.eval_count === "number" ? body.eval_count : null;
          row.latency_ms = Number(body.latency_ms ?? 0);
          row.status = String(body.status);
          row.error_code = typeof body.error_code === "string" ? body.error_code : null;
          row.upstream_status = typeof body.upstream_status === "number" ? body.upstream_status : null;
          row.response_status = typeof body.response_status === "number" ? body.response_status : null;
          row.response_body = body.response_body ?? null;
          if (returnsRow) sendJson(response, 200, [row]);
          else {
            response.writeHead(204);
            response.end();
          }
          return;
        }

        if (request.method === "GET") {
          if (options.failure === "reads") {
            sendJson(response, 500, { message: "simulated ledger read failure" });
            return;
          }
          if (
            options.missingProjectIdColumn &&
            url.searchParams.get("select")?.split(",").map((column) => column.trim()).includes("project_id")
          ) {
            sendJson(response, 400, {
              code: "42703",
              message: "column ai_usage.project_id does not exist",
            });
            return;
          }
          let rows = usage;

          const userId = eqFilter(url.searchParams.get("user_id"));
          if (userId) rows = rows.filter((row) => row.user_id === userId);

          const idempotencyKey = eqFilter(url.searchParams.get("idempotency_key"));
          if (idempotencyKey) {
            rows = rows.filter((row) => row.idempotency_key === idempotencyKey);
          }

          const projectId = eqFilter(url.searchParams.get("project_id"));
          if (projectId) rows = rows.filter((row) => row.project_id === projectId);

          const statusFilter = url.searchParams.get("status");
          if (hideNextPendingRead && projectId && statusFilter === "eq.pending") {
            hideNextPendingRead = false;
            sendJson(response, 200, []);
            return;
          }
          if (statusFilter?.startsWith("eq.")) {
            const status = statusFilter.slice(3);
            rows = rows.filter((row) => row.status === status);
          } else if (statusFilter?.startsWith("in.(") && statusFilter.endsWith(")")) {
            const allowed = statusFilter.slice(4, -1).split(",");
            rows = rows.filter((row) => allowed.includes(row.status));
          }

          const rawLimit = Number(url.searchParams.get("limit") ?? "20");
          const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(100, Math.floor(rawLimit))) : 20;
          if (url.searchParams.get("order") === "created_at.desc") rows = rows.slice().reverse();

          // PostgREST returns only the selected columns. Without this, a missing
          // column in a select list would pass tests that live would fail.
          const select = url.searchParams.get("select");
          const columns = select ? select.split(",").map((column) => column.trim()).filter(Boolean) : null;
          const page = rows.slice(0, limit).map((row) => {
            if (!columns || columns.includes("*")) return row;
            return Object.fromEntries(
              columns.map((column) => [column, (row as unknown as Record<string, unknown>)[column]]),
            );
          });
          sendJson(response, 200, page);
          return;
        }
      }

      if (url.pathname === "/rest/v1/profiles") {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }

        if (request.method === "GET") {
          const ownerId = eqFilter(url.searchParams.get("owner_id"));
          const rows = profiles.filter((row) => ownerId === null || row.owner_id === ownerId);
          const rawLimit = Number(url.searchParams.get("limit") ?? "1");
          const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(100, Math.floor(rawLimit))) : 1;
          sendJson(response, 200, rows.slice(0, limit));
          return;
        }

        if (request.method === "POST") {
          const body = (await readJson(request)) as Record<string, unknown>;
          const ownerId = String(body.owner_id);
          const now = new Date().toISOString();
          const displayName = typeof body.display_name === "string" ? body.display_name : null;
          const updatedAt = typeof body.updated_at === "string" ? body.updated_at : now;
          const existing = profiles.find((row) => row.owner_id === ownerId);

          // Mirrors `Prefer: resolution=merge-duplicates`: the primary key decides.
          if (existing) {
            existing.display_name = displayName;
            existing.workspace_name = String(body.workspace_name);
            existing.settings = body.settings ?? {};
            existing.updated_at = updatedAt;
            sendJson(response, 201, [existing]);
            return;
          }

          const row: FakeProfileRow = {
            owner_id: ownerId,
            display_name: displayName,
            workspace_name: String(body.workspace_name),
            settings: body.settings ?? {},
            created_at: now,
            updated_at: updatedAt,
          };
          profiles.push(row);
          sendJson(response, 201, [row]);
          return;
        }
      }

      if (url.pathname === "/rest/v1/projects" || url.pathname === "/rest/v1/project_revisions") {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }

        const isProjects = url.pathname === "/rest/v1/projects";
        const representation = String(request.headers.prefer ?? "").includes("return=representation");
        const reply = (status: number, payload: unknown) => {
          if (representation) sendJson(response, status, payload);
          else {
            response.writeHead(204);
            response.end();
          }
        };

        if (request.method === "POST" && isProjects) {
          const body = (await readJson(request)) as Record<string, unknown>;
          const now = new Date().toISOString();
          const row: FakeProjectRow = {
            id: randomUUID(),
            owner_id: String(body.owner_id),
            project_type: String(body.project_type),
            title: String(body.title),
            schema_version: Number(body.schema_version),
            document: body.document ?? null,
            version: Number(body.version ?? 1),
            created_at: now,
            updated_at: now,
          };
          projects.push(row);
          recordRevision(row);
          reply(201, [row]);
          return;
        }

        if (request.method === "PATCH" && isProjects) {
          const id = eqFilter(url.searchParams.get("id")) ?? "";
          const ownerId = eqFilter(url.searchParams.get("owner_id"));
          const version = eqFilter(url.searchParams.get("version"));
          const row = projects.find((candidate) => candidate.id === id);

          // PostgREST applies the filters to the update itself: a non-matching
          // condition updates zero rows instead of returning an error.
          const matches =
            row !== undefined &&
            (ownerId === null || row.owner_id === ownerId) &&
            (version === null || String(row.version) === version);
          if (!row || !matches) {
            reply(200, []);
            return;
          }

          const body = (await readJson(request)) as Record<string, unknown>;
          row.title = String(body.title);
          row.document = body.document ?? null;
          row.schema_version = Number(body.schema_version);
          row.version = Number(body.version);
          row.updated_at = typeof body.updated_at === "string" ? body.updated_at : new Date().toISOString();
          recordRevision(row);
          reply(200, [row]);
          return;
        }

        if (request.method === "DELETE" && isProjects) {
          const id = eqFilter(url.searchParams.get("id")) ?? "";
          const ownerId = eqFilter(url.searchParams.get("owner_id"));
          const index = projects.findIndex(
            (row) => row.id === id && (ownerId === null || row.owner_id === ownerId),
          );
          if (index === -1) {
            reply(200, []);
            return;
          }

          const [removed] = projects.splice(index, 1);
          for (let position = revisions.length - 1; position >= 0; position -= 1) {
            if (revisions[position].project_id === removed.id) revisions.splice(position, 1);
          }
          // Mirrors the child-table cascades. Spending ledgers survive a project
          // delete so a replacement project cannot reset a rolling window; a
          // campaign also survives, with its project reference cleared.
          for (const [table, data] of Object.entries(childTables)) {
            for (let position = data.length - 1; position >= 0; position -= 1) {
              if (data[position].project_id !== removed.id) continue;
              if (
                table === "image_generations" ||
                table === "narration_usage" ||
                table === "video_usage" ||
                table === "account_credit_ledger" ||
                table === "campaigns"
              ) {
                data[position].project_id = null;
              } else data.splice(position, 1);
            }
          }
          reply(200, [removed]);
          return;
        }

        if (request.method === "GET") {
          const table = (isProjects ? projects : revisions) as unknown as Record<string, unknown>[];
          const id = eqFilter(url.searchParams.get("id"));
          const ownerId = eqFilter(url.searchParams.get("owner_id"));
          const projectId = eqFilter(url.searchParams.get("project_id"));
          const revision = eqFilter(url.searchParams.get("revision"));
          let rows = table.filter(
            (row) =>
              (id === null || row.id === id) &&
              (ownerId === null || row.owner_id === ownerId) &&
              (projectId === null || row.project_id === projectId) &&
              (revision === null || String(row.revision) === revision),
          );

          const order = url.searchParams.get("order");
          if (order === "updated_at.desc") {
            rows = rows.slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
          } else if (order === "revision.desc") {
            rows = rows.slice().sort((a, b) => Number(b.revision) - Number(a.revision));
          }

          const rawLimit = Number(url.searchParams.get("limit") ?? "50");
          const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(100, Math.floor(rawLimit))) : 50;
          sendJson(response, 200, rows.slice(0, limit));
          return;
        }
      }

      if (
        request.method === "POST" &&
        url.pathname === "/rest/v1/rpc/reserve_narration_usage"
      ) {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const body = (await readJson(request)) as Record<string, unknown>;
        const ownerId = String(body.p_owner_id);
        const characters = Number(body.p_characters);
        const costUsd = Number(body.p_cost_usd);
        const characterLimit = Number(body.p_character_limit);
        const usdLimit = Number(body.p_usd_limit);
        const windowSeconds = Number(body.p_window_seconds);
        const cutoff = Date.now() - Math.max(0, windowSeconds) * 1000;
        const relevant = narrationUsage.filter(
          (row) =>
            row.owner_id === ownerId &&
            typeof row.created_at === "string" &&
            Date.parse(row.created_at) >= cutoff,
        );
        const usedCharacters = relevant.reduce((sum, row) => sum + Number(row.characters ?? 0), 0);
        const spentUsd = relevant.reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0);
        const oldestAt = relevant
          .map((row) => String(row.created_at))
          .sort((left, right) => left.localeCompare(right))[0] ?? null;
        const allowed =
          (characterLimit <= 0 || usedCharacters + characters <= characterLimit) &&
          (usdLimit <= 0 || spentUsd + costUsd <= usdLimit + 1e-9);
        if (!allowed) {
          sendJson(response, 200, [
            {
              usage_id: null,
              allowed: false,
              characters_used: usedCharacters,
              spent_usd: Number(spentUsd.toFixed(6)),
              oldest_at: oldestAt,
            },
          ]);
          return;
        }
        const now = new Date().toISOString();
        const row = {
          id: randomUUID(),
          owner_id: ownerId,
          project_id: String(body.p_project_id),
          kind: String(body.p_kind),
          status: "pending",
          characters,
          cost_usd: Number(costUsd.toFixed(6)),
          rate_version: String(body.p_rate_version),
          created_at: now,
          updated_at: now,
        };
        narrationUsage.push(row);
        sendJson(response, 200, [
          {
            usage_id: row.id,
            allowed: true,
            characters_used: usedCharacters + characters,
            spent_usd: Number((spentUsd + costUsd).toFixed(6)),
            oldest_at: oldestAt ?? now,
          },
        ]);
        return;
      }

      if (request.method === "POST" && url.pathname === "/rest/v1/rpc/reserve_video_usage") {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const body = (await readJson(request)) as Record<string, unknown>;
        const ownerId = String(body.p_owner_id);
        const credits = Number(body.p_credits_estimate);
        const limit = Number(body.p_credit_limit);
        const windowSeconds = Number(body.p_window_seconds);
        const cutoff = Date.now() - Math.max(0, windowSeconds) * 1000;
        const relevant = videoUsage.filter(
          (row) =>
            row.owner_id === ownerId &&
            typeof row.created_at === "string" &&
            Date.parse(row.created_at) >= cutoff,
        );
        const used = relevant.reduce((sum, row) => sum + Number(row.credits_counted ?? 0), 0);
        const oldestAt =
          relevant.map((row) => String(row.created_at)).sort((left, right) => left.localeCompare(right))[0] ??
          null;
        if (limit > 0 && used + credits > limit) {
          sendJson(response, 200, [
            { usage_id: null, allowed: false, credits_used: used, oldest_at: oldestAt },
          ]);
          return;
        }
        const now = new Date().toISOString();
        const row = {
          id: randomUUID(),
          owner_id: ownerId,
          project_id: typeof body.p_project_id === "string" ? body.p_project_id : null,
          render_id: typeof body.p_render_id === "string" ? body.p_render_id : null,
          status: "pending",
          credits_estimate: credits,
          credits_counted: credits,
          duration_seconds: null,
          rate_version: String(body.p_rate_version),
          created_at: now,
          updated_at: now,
        };
        videoUsage.push(row);
        sendJson(response, 200, [
          { usage_id: row.id, allowed: true, credits_used: used + credits, oldest_at: oldestAt ?? now },
        ]);
        return;
      }

      if (
        request.method === "POST" &&
        (url.pathname === "/rest/v1/rpc/claim_job_lease" ||
          url.pathname === "/rest/v1/rpc/renew_job_lease")
      ) {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const body = (await readJson(request)) as Record<string, unknown>;
        const name = String(body.p_name);
        const holder = String(body.p_holder);
        const ttl = Math.max(1, Number(body.p_ttl_seconds));
        const now = Date.now();
        const existing = jobLeases.find((row) => row.name === name);
        const expiresAt = new Date(now + ttl * 1000).toISOString();

        if (url.pathname === "/rest/v1/rpc/renew_job_lease") {
          if (!existing || existing.holder !== holder) {
            sendJson(response, 200, false);
            return;
          }
          existing.expires_at = expiresAt;
          sendJson(response, 200, true);
          return;
        }

        // Same rule as the SQL: a live lease refuses, an expired one is taken over.
        if (existing && Date.parse(String(existing.expires_at)) > now) {
          jobLeaseClaims.push({ name, holder, granted: false });
          sendJson(response, 200, false);
          return;
        }
        jobLeaseClaims.push({ name, holder, granted: true });
        if (existing) {
          existing.holder = holder;
          existing.expires_at = expiresAt;
        } else {
          jobLeases.push({ name, holder, expires_at: expiresAt });
        }
        sendJson(response, 200, true);
        return;
      }

      if (url.pathname === "/rest/v1/job_leases" && request.method === "DELETE") {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        const name = eqFilter(url.searchParams.get("name"));
        const holder = eqFilter(url.searchParams.get("holder"));
        for (let index = jobLeases.length - 1; index >= 0; index -= 1) {
          const row = jobLeases[index];
          if ((name === null || row.name === name) && (holder === null || row.holder === holder)) {
            jobLeases.splice(index, 1);
          }
        }
        response.writeHead(204);
        response.end();
        return;
      }

      if (
        url.pathname === "/rest/v1/project_spend_totals" ||
        url.pathname === "/rest/v1/project_spend_unpriced" ||
        url.pathname === "/rest/v1/project_spend_breakdown" ||
        url.pathname === "/rest/v1/project_r2_storage" ||
        url.pathname === "/rest/v1/project_r2_operations"
      ) {
        if (
          request.headers.apikey !== SERVICE_ROLE_KEY ||
          request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
        ) {
          sendJson(response, 401, { message: "unauthorized" });
          return;
        }
        if (request.method !== "GET") {
          sendJson(response, 405, { message: "method not allowed" });
          return;
        }
        const data =
          url.pathname === "/rest/v1/project_spend_totals"
            ? projectSpendTotals()
            : url.pathname === "/rest/v1/project_spend_unpriced"
              ? projectSpendUnpriced()
              : url.pathname === "/rest/v1/project_r2_storage"
                ? projectR2Storage()
                : url.pathname === "/rest/v1/project_r2_operations"
                  ? projectR2Operations()
                  : projectSpendBreakdown();
        const owner = url.searchParams.get("owner_id")?.replace(/^eq\./, "");
        const project = url.searchParams.get("project_id")?.replace(/^eq\./, "");
        const rows = data.filter(
          (row) =>
            (owner === undefined || row.owner_id === owner) &&
            (project === undefined || row.project_id === project),
        );
        const rawLimit = Number(url.searchParams.get("limit") ?? "100");
        const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(200, Math.floor(rawLimit))) : 100;
        const rawOffset = Number(url.searchParams.get("offset") ?? "0");
        const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
        const select = url.searchParams.get("select");
        const columns = select ? select.split(",").map((column) => column.trim()).filter(Boolean) : null;
        const page = rows.slice(offset, offset + limit).map((row) => {
          if (!columns || columns.includes("*")) return row;
          return Object.fromEntries(columns.map((column) => [column, row[column]]));
        });
        sendJson(response, 200, page);
        return;
      }

      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const rpc = url.pathname.slice("/rest/v1/rpc/".length);
        if (
          rpc === "reserve_footage_transcription" ||
          rpc === "create_footage_transcript" ||
          rpc === "append_footage_transcript_revision"
        ) {
          if (
            request.headers.apikey !== SERVICE_ROLE_KEY ||
            request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
          ) {
            sendJson(response, 401, { message: "unauthorized" });
            return;
          }
          const body = (await readJson(request)) as Record<string, unknown>;
          const now = new Date().toISOString();

          if (rpc === "reserve_footage_transcription") {
            const owner = String(body.p_owner_id);
            const key = String(body.p_idempotency_key);
            const existing = footageTranscriptionUsage.find(
              (row) => row.owner_id === owner && row.idempotency_key === key,
            );
            const totals = (rows: Record<string, unknown>[]) => ({
              minutes: rows.reduce(
                (total, row) =>
                  total +
                  (Number(row.actual_seconds ?? row.estimated_seconds) *
                    Number(row.actual_channels ?? row.channels)) /
                    60,
                0,
              ),
              usd: rows.reduce(
                (total, row) => total + Number(row.actual_cost_usd ?? row.estimated_cost_usd),
                0,
              ),
            });
            if (existing) {
              const sum = totals(footageTranscriptionUsage.filter((row) => row.owner_id === owner));
              sendJson(response, 200, [
                {
                  usage_id: existing.id,
                  allowed: true,
                  existing: true,
                  status: existing.status,
                  request_sha256: existing.request_sha256,
                  minutes_used: sum.minutes,
                  spent_usd: sum.usd,
                },
              ]);
              return;
            }
            const pending = footageTranscriptionUsage.find(
              (row) =>
                row.owner_id === owner &&
                row.footage_id === body.p_footage_id &&
                row.status === "pending",
            );
            if (pending) {
              const sum = totals(footageTranscriptionUsage.filter((row) => row.owner_id === owner));
              sendJson(response, 200, [
                {
                  usage_id: pending.id,
                  allowed: true,
                  existing: true,
                  status: pending.status,
                  request_sha256: pending.request_sha256,
                  minutes_used: sum.minutes,
                  spent_usd: sum.usd,
                },
              ]);
              return;
            }
            const sum = totals(footageTranscriptionUsage.filter((row) => row.owner_id === owner));
            const estimatedSeconds = Number(body.p_estimated_seconds);
            const channels = Number(body.p_channels);
            const estimatedCost = Number(body.p_estimated_cost_usd);
            const overMinutes =
              Number(body.p_daily_minutes) > 0 &&
              sum.minutes + (estimatedSeconds * channels) / 60 > Number(body.p_daily_minutes);
            const overUsd =
              Number(body.p_daily_usd) > 0 && sum.usd + estimatedCost > Number(body.p_daily_usd);
            if (overMinutes || overUsd) {
              sendJson(response, 200, [
                {
                  usage_id: null,
                  allowed: false,
                  existing: false,
                  status: null,
                  request_sha256: null,
                  minutes_used: sum.minutes,
                  spent_usd: sum.usd,
                },
              ]);
              return;
            }
            const row = {
              id: randomUUID(),
              owner_id: owner,
              project_id: body.p_project_id,
              footage_id: body.p_footage_id,
              idempotency_key: key,
              request_sha256: body.p_request_sha256,
              status: "pending",
              estimated_seconds: estimatedSeconds,
              channels,
              estimated_cost_usd: estimatedCost,
              actual_seconds: null,
              actual_channels: null,
              actual_cost_usd: null,
              rate_version: "deepgram-nova-3-prerecorded-2026-11-28",
              provider_request_id: null,
              created_at: now,
              updated_at: now,
            };
            footageTranscriptionUsage.push(row);
            sendJson(response, 200, [
              {
                usage_id: row.id,
                allowed: true,
                existing: false,
                status: "pending",
                request_sha256: row.request_sha256,
                minutes_used: sum.minutes,
                spent_usd: sum.usd,
              },
            ]);
            return;
          }

          if (rpc === "create_footage_transcript") {
            const footageId = String(body.p_footage_id);
            const source = footageSources.find(
              (row) =>
                row.id === footageId &&
                row.owner_id === body.p_owner_id &&
                row.project_id === body.p_project_id,
            );
            if (!source) {
              sendJson(response, 404, { code: "P0002", message: "footage source not found" });
              return;
            }
            if (source.sha256 !== body.p_source_sha256) {
              sendJson(response, 409, { code: "40001", message: "footage source changed" });
              return;
            }
            if (footageTranscripts.some((row) => row.footage_id === footageId)) {
              sendJson(response, 409, { code: "23505", message: "duplicate transcript" });
              return;
            }
            const head = {
              id: body.p_transcript_id,
              owner_id: body.p_owner_id,
              project_id: body.p_project_id,
              footage_id: footageId,
              source_sha256: body.p_source_sha256,
              current_revision: 1,
              current_sha256: body.p_content_sha256,
              created_at: now,
              updated_at: now,
            };
            footageTranscripts.push(head);
            footageTranscriptRevisions.push({
              id: body.p_revision_id,
              transcript_id: body.p_transcript_id,
              owner_id: body.p_owner_id,
              revision: 1,
              origin: "original",
              parent_revision: null,
              body: body.p_body,
              content_sha256: body.p_content_sha256,
              request_sha256: null,
              idempotency_key: null,
              created_at: now,
            });
            sendJson(response, 200, head);
            return;
          }

          const head = footageTranscripts.find(
            (row) => row.id === body.p_transcript_id && row.owner_id === body.p_owner_id,
          );
          if (!head) {
            sendJson(response, 404, { code: "P0002", message: "transcript not found" });
            return;
          }
          const key = String(body.p_idempotency_key);
          const prior = footageTranscriptRevisions.find(
            (row) => row.transcript_id === head.id && row.idempotency_key === key,
          );
          if (prior) {
            if (prior.request_sha256 !== body.p_request_sha256) {
              sendJson(response, 409, { code: "22000", message: "idempotency key reused" });
              return;
            }
            sendJson(response, 200, [
              {
                revision_id: prior.id,
                revision: prior.revision,
                origin: prior.origin,
                parent_revision: prior.parent_revision,
                body: prior.body,
                content_sha256: prior.content_sha256,
                created_at: prior.created_at,
                current_revision: head.current_revision,
                idempotent: true,
              },
            ]);
            return;
          }
          if (head.current_revision !== Number(body.p_base_revision)) {
            sendJson(response, 409, { code: "40001", message: "transcript revision conflict" });
            return;
          }
          const revision = Number(head.current_revision) + 1;
          const row = {
            id: body.p_revision_id,
            transcript_id: head.id,
            owner_id: body.p_owner_id,
            revision,
            origin: "correction",
            parent_revision: head.current_revision,
            body: body.p_body,
            content_sha256: body.p_content_sha256,
            request_sha256: body.p_request_sha256,
            idempotency_key: key,
            created_at: now,
          };
          footageTranscriptRevisions.push(row);
          head.current_revision = revision;
          head.current_sha256 = body.p_content_sha256;
          head.updated_at = now;
          sendJson(response, 200, [
            {
              revision_id: row.id,
              revision: row.revision,
              origin: row.origin,
              parent_revision: row.parent_revision,
              body: row.body,
              content_sha256: row.content_sha256,
              created_at: row.created_at,
              current_revision: revision,
              idempotent: false,
            },
          ]);
          return;
        }

        if (rpc === "apply_edit_plan") {
          if (
            request.headers.apikey !== SERVICE_ROLE_KEY ||
            request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
          ) {
            sendJson(response, 401, { message: "unauthorized" });
            return;
          }
          const body = (await readJson(request)) as Record<string, unknown>;
          const plan = editPlans.find(
            (row) =>
              row.id === body.p_plan_id &&
              row.owner_id === body.p_owner_id &&
              row.project_id === body.p_project_id,
          );
          if (!plan) {
            sendJson(response, 404, { code: "P0002", message: "edit plan not found" });
            return;
          }
          if (plan.status !== "proposed") {
            sendJson(response, 409, { code: "55000", message: "edit plan is no longer proposed" });
            return;
          }
          if (Date.parse(String(plan.expires_at)) <= Date.now()) {
            sendJson(response, 409, { code: "55000", message: "edit plan expired" });
            return;
          }
          if (
            Number(plan.base_version) !== Number(body.p_expected_version) ||
            plan.base_fingerprint !== body.p_expected_fingerprint
          ) {
            sendJson(response, 409, { code: "40001", message: "edit plan base changed" });
            return;
          }
          const project = projects.find(
            (row) => row.id === body.p_project_id && row.owner_id === body.p_owner_id,
          );
          if (!project || project.version !== Number(body.p_expected_version)) {
            sendJson(response, 409, { code: "40001", message: "project changed" });
            return;
          }
          const document = body.p_document;
          if (!document || typeof document !== "object" || Array.isArray(document)) {
            sendJson(response, 422, { code: "22023", message: "document must be an object" });
            return;
          }
          const nextVersion = Number(project.version) + 1;
          const now = new Date().toISOString();
          project.document = document;
          project.schema_version = Number((document as Record<string, unknown>).schemaVersion) || 2;
          project.version = nextVersion;
          project.updated_at = now;
          revisions.push({
            id: randomUUID(),
            project_id: String(project.id),
            owner_id: String(project.owner_id),
            revision: nextVersion,
            schema_version: project.schema_version,
            title: String(project.title),
            document,
            created_at: now,
          });
          plan.status = "applied";
          plan.applied_at = now;
          plan.applied_version = nextVersion;
          sendJson(response, 200, nextVersion);
          return;
        }
      }

      if (url.pathname.startsWith("/rest/v1/")) {
        const table = url.pathname.slice("/rest/v1/".length);
        const data = childTables[table];
        if (data) {
          if (
            request.headers.apikey !== SERVICE_ROLE_KEY ||
            request.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`
          ) {
            sendJson(response, 401, { message: "unauthorized" });
            return;
          }
          if (
            failTableWrite &&
            failTableWrite.table === table &&
            failTableWrite.method === request.method &&
            (failTableWrite.kind === undefined ||
              url.searchParams.get("kind") === `eq.${failTableWrite.kind}`) &&
            failTableWrite.remaining > 0
          ) {
            if (failTableWrite.skip > 0) {
              failTableWrite.skip -= 1;
            } else {
              failTableWrite.remaining -= 1;
              sendJson(response, 500, { message: "simulated table write failure" });
              return;
            }
          }

          if (table === "stock_search_cache" && options.failure === "stockCache") {
            sendJson(response, 500, { message: "simulated stock cache outage" });
            return;
          }

          const representation = String(request.headers.prefer ?? "").includes("return=representation");
          const reply = (status: number, payload: unknown) => {
            if (representation) sendJson(response, status, payload);
            else {
              response.writeHead(204);
              response.end();
            }
          };

          // PostgREST filters every update/read itself. These are the operator
          // shapes the server uses: eq, lt, neq, in, and is.null.
          const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict"]);
          const matches = (row: Record<string, unknown>) => {
            for (const [name, raw] of url.searchParams) {
              if (RESERVED.has(name)) continue;
              // PostgREST JSON path filter, used by the imported-media lookup.
              if (name.startsWith("provenance->>")) {
                const field = name.slice("provenance->>".length);
                const provenance = row.provenance;
                const value =
                  provenance && typeof provenance === "object"
                    ? (provenance as Record<string, unknown>)[field]
                    : undefined;
                if (!raw.startsWith("eq.") || String(value ?? "") !== raw.slice(3)) return false;
                continue;
              }
              const value = row[name];
              if (raw.startsWith("eq.")) {
                if (String(value ?? "") !== raw.slice(3)) return false;
              } else if (raw.startsWith("lt.")) {
                if (value === null || value === undefined || String(value) >= raw.slice(3)) return false;
              } else if (raw.startsWith("lte.")) {
                if (value === null || value === undefined || String(value) > raw.slice(4)) return false;
              } else if (raw.startsWith("gt.")) {
                if (value === null || value === undefined || String(value) <= raw.slice(3)) return false;
              } else if (raw.startsWith("gte.")) {
                if (value === null || value === undefined || String(value) < raw.slice(4)) return false;
              } else if (raw.startsWith("neq.")) {
                if (String(value ?? "") === raw.slice(4)) return false;
              } else if (raw.startsWith("in.(") && raw.endsWith(")")) {
                if (!raw.slice(4, -1).split(",").includes(String(value ?? ""))) return false;
              } else if (raw === "is.null") {
                if (value !== null && value !== undefined) return false;
              } else {
                return false;
              }
            }
            return true;
          };

          if (request.method === "POST") {
            // PostgREST accepts one object or an array of rows in the same call.
            const payload = await readJson(request);
            const bodies = (Array.isArray(payload) ? payload : [payload]) as Record<string, unknown>[];
            const now = new Date().toISOString();
            const created: Record<string, unknown>[] = [];

            for (const body of bodies) {
              // Mirrors the R2 ledger's unique lifecycle key when the client
              // asks PostgREST to ignore conflicts on it.
              if (
                table === "r2_usage" &&
                typeof body.dedupe_key === "string" &&
                url.searchParams.get("on_conflict") === "dedupe_key" &&
                data.some((row) => row.dedupe_key === body.dedupe_key)
              ) {
                if (String(request.headers.prefer ?? "").includes("ignore-duplicates")) {
                  continue;
                }
                sendJson(response, 409, { code: "23505", message: "duplicate R2 lifecycle key" });
                return;
              }

              // Mirrors the partial unique index: one pending image generation
              // per owner, across instances.
              if (
                table === "image_generations" &&
                body.status === "pending" &&
                data.some((row) => row.owner_id === body.owner_id && row.status === "pending")
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate pending generation" });
                return;
              }

              // Mirrors billing_events_provider_event_key: one row per provider event.
              if (
                table === "billing_events" &&
                data.some((row) => row.provider_event_id === body.provider_event_id)
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate billing event id" });
                return;
              }

              // Mirrors footage_sources' primary key and unique (project_id, sha256).
              if (
                table === "footage_sources" &&
                data.some(
                  (row) =>
                    row.id === body.id ||
                    (row.project_id === body.project_id && row.sha256 === body.sha256),
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate footage source" });
                return;
              }

              // Uniqueness the server relies on for idempotent media writes.
              if (
                table === "media_metadata" &&
                data.some((row) => row.object_key === body.object_key)
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate object key" });
                return;
              }
              if (
                table === "media_references" &&
                data.some(
                  (row) =>
                    row.media_id === body.media_id &&
                    row.ref_kind === body.ref_kind &&
                    row.ref_id === body.ref_id,
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate media reference" });
                return;
              }

              // Mirrors the kind-scoped partial unique indexes: only video
              // exports are constrained, so generic render/job rows still insert.
              if (
                table === "render_snapshots" &&
                body.kind === "video-export" &&
                body.status === "pending" &&
                data.some(
                  (row) =>
                    row.kind === "video-export" &&
                    row.project_id === body.project_id &&
                    row.status === "pending" &&
                    (row.variant_index ?? 0) === (body.variant_index ?? 0),
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "one live video export per project slot" });
                return;
              }
              if (
                table === "render_snapshots" &&
                typeof body.idempotency_key === "string" &&
                data.some(
                  (row) => row.owner_id === body.owner_id && row.idempotency_key === body.idempotency_key,
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate idempotency key" });
                return;
              }
              if (
                table === "provider_jobs" &&
                body.kind === "video-export" &&
                (body.status === "queued" || body.status === "running") &&
                data.some(
                  (row) =>
                    row.kind === "video-export" &&
                    row.project_id === body.project_id &&
                    (row.status === "queued" || row.status === "running") &&
                    (row.variant_index ?? 0) === (body.variant_index ?? 0),
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "one live export job per project slot" });
                return;
              }

              // The render table's composite foreign key: a revision must exist.
              if (table === "render_snapshots") {
                const revisionExists = revisions.some(
                  (revision) =>
                    revision.project_id === body.project_id &&
                    revision.revision === Number(body.project_revision),
                );
                if (!revisionExists) {
                  sendJson(response, 409, { code: "23503", message: "revision does not exist" });
                  return;
                }
              }

              // Mirrors `Prefer: resolution=merge-duplicates` on (project_id, scene_key).
              if (table === "scenes" && url.searchParams.get("on_conflict") === "project_id,scene_key") {
                const existing = data.find(
                  (row) => row.project_id === body.project_id && row.scene_key === body.scene_key,
                );
                if (existing) {
                  existing.position = body.position;
                  existing.heading = body.heading;
                  existing.body = body.body;
                  existing.updated_at = body.updated_at ?? now;
                  created.push(existing);
                  continue;
                }
              }

              if (
                table === "studio_records" &&
                data.some(
                  (row) =>
                    row.owner_id === body.owner_id &&
                    row.kind === body.kind &&
                    row.record_key === body.record_key,
                )
              ) {
                sendJson(response, 409, { code: "23505", message: "duplicate studio record key" });
                return;
              }

              // The durable stock cache is keyed by cache_key and relies on
              // `Prefer: resolution=ignore-duplicates` for its atomic claim.
              if (table === "stock_search_cache") {
                const conflict = data.some((row) => row.cache_key === body.cache_key);
                if (conflict) {
                  if (String(request.headers.prefer ?? "").includes("ignore-duplicates")) {
                    reply(201, []);
                    return;
                  }
                  sendJson(response, 409, { code: "23505", message: "duplicate cache key" });
                  return;
                }
                const row: Record<string, unknown> = { ...body, created_at: now, updated_at: now };
                data.push(row);
                created.push(row);
                continue;
              }

              const row: Record<string, unknown> = {
                ...body,
                id: typeof body.id === "string" ? body.id : randomUUID(),
                created_at: now,
              };
              switch (table) {
                case "scenes":
                  row.created_at = now;
                  row.updated_at = now;
                  row.body = body.body ?? "";
                  break;
                case "claims":
                  row.status = body.status ?? "unverified";
                  break;
                case "generation_proposals":
                  row.status = body.status ?? "proposed";
                  break;
                case "provider_jobs":
                  row.status = body.status ?? "queued";
                  row.updated_at = now;
                  row.request = body.request ?? null;
                  row.result = null;
                  break;
                case "render_snapshots":
                  row.status = body.status ?? "pending";
                  break;
                case "media_metadata":
                  row.status = body.status ?? "pending";
                  row.ready_at = null;
                  row.deleted_at = null;
                  row.upload_expires_at = body.upload_expires_at ?? null;
                  row.updated_at = now;
                  break;
                case "studio_records":
                  row.updated_at = now;
                  break;
              }
              data.push(row);
              created.push(row);
            }

            reply(201, created);
            return;
          }

          if (request.method === "PATCH") {
            const body = (await readJson(request)) as Record<string, unknown>;
            const matched = data.filter(matches);
            // Mirrors media_metadata_ready_stock_import_key: one ready copy of a
            // stock rendition per project, reported as PostgreSQL's 23505.
            if (table === "media_metadata" && body.status === "ready") {
              const identity = (row: Record<string, unknown>): string | null => {
                const provenance = row.provenance;
                if (!provenance || typeof provenance !== "object") return null;
                const value = provenance as Record<string, unknown>;
                return `${value.provider}|${value.providerId}|${value.rendition}`;
              };
              for (const row of matched) {
                const key = identity(row);
                const conflict = data.some(
                  (other) =>
                    other !== row &&
                    other.status === "ready" &&
                    other.owner_id === row.owner_id &&
                    other.project_id === row.project_id &&
                    key !== null &&
                    identity(other) === key,
                );
                if (conflict) {
                  sendJson(response, 409, {
                    code: "23505",
                    message:
                      'duplicate key value violates unique constraint "media_metadata_ready_stock_import_key"',
                  });
                  return;
                }
              }
            }
            // Mirrors studio_records_publication_video_key: at most one
            // published publication per owner may point at a video.
            if (table === "studio_records") {
              const nextData = body.data;
              if (nextData && typeof nextData === "object") {
                const candidate = nextData as Record<string, unknown>;
                if (
                  candidate.status === "published" &&
                  typeof candidate.providerPostId === "string"
                ) {
                  for (const row of matched) {
                    const conflict = data.some((other) => {
                      if (other === row || other.owner_id !== row.owner_id) return false;
                      if (other.kind !== "publication") return false;
                      const otherData = other.data;
                      if (!otherData || typeof otherData !== "object") return false;
                      const value = otherData as Record<string, unknown>;
                      return (
                        value.status === "published" &&
                        value.providerPostId === candidate.providerPostId
                      );
                    });
                    if (conflict) {
                      sendJson(response, 409, {
                        code: "23505",
                        message:
                          'duplicate key value violates unique constraint "studio_records_publication_video_key"',
                      });
                      return;
                    }
                  }
                }
              }
            }
            for (const row of matched) {
              for (const [key, value] of Object.entries(body)) {
                if (key === "id" || key === "owner_id") continue;
                // A campaign's render project is mutable; other child rows keep
                // their project binding fixed.
                if (key === "project_id" && table !== "campaigns") continue;
                row[key] = value;
              }
            }
            reply(200, matched);
            return;
          }

          if (request.method === "DELETE") {
            const removed: Record<string, unknown>[] = [];
            for (let position = data.length - 1; position >= 0; position -= 1) {
              if (matches(data[position])) removed.push(...data.splice(position, 1));
            }
            // Mirrors the product cascades: campaigns and ad-concept sets go
            // with the product, and each campaign's sets go with the campaign.
            if (table === "products") {
              const productIds = new Set(removed.map((row) => row.id));
              const campaignIds = new Set(
                campaigns.filter((row) => productIds.has(row.product_id)).map((row) => row.id),
              );
              for (let position = campaigns.length - 1; position >= 0; position -= 1) {
                if (campaignIds.has(campaigns[position].id)) campaigns.splice(position, 1);
              }
              for (let position = productAdConcepts.length - 1; position >= 0; position -= 1) {
                const row = productAdConcepts[position];
                if (productIds.has(row.product_id) || campaignIds.has(row.campaign_id)) {
                  productAdConcepts.splice(position, 1);
                }
              }
            }
            if (table === "campaigns") {
              const campaignIds = new Set(removed.map((row) => row.id));
              for (let position = productAdConcepts.length - 1; position >= 0; position -= 1) {
                if (campaignIds.has(productAdConcepts[position].campaign_id)) {
                  productAdConcepts.splice(position, 1);
                }
              }
            }
            reply(200, removed);
            return;
          }

          if (request.method === "GET") {
            const selected = url.searchParams
              .get("select")
              ?.split(",")
              .map((column) => column.trim());
            if (
              options.missingVariantIndex === table &&
              selected?.includes("variant_index")
            ) {
              sendJson(response, 400, {
                code: "42703",
                message: `column ${table}.variant_index does not exist`,
              });
              return;
            }
            if (options.variantSchemaUnavailable && selected?.includes("variant_index")) {
              sendJson(response, 404, { message: "schema endpoint unavailable" });
              return;
            }
            let rows = data.filter(matches);
            const order = url.searchParams.get("order");
            if (order === "owner_id.asc") {
              // UUID columns compare bytewise; canonical lowercase strings sort
              // in the same order as the `gt.` cursor the billing store uses.
              rows = rows.slice().sort((a, b) => {
                const left = String(a.owner_id);
                const right = String(b.owner_id);
                return left < right ? -1 : left > right ? 1 : 0;
              });
            } else if (order === "position.asc") {
              rows = rows.slice().sort((a, b) => Number(a.position) - Number(b.position));
            } else if (order === "created_at.asc") {
              rows = rows.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
            } else if (order === "created_at.desc") {
              rows = rows
                .slice()
                .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
            } else if (order === "updated_at.desc") {
              rows = rows
                .slice()
                .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
            } else if (order === "id.asc") {
              // Match the lexicographic order used by the gt. cursor, not locale collation.
              rows = rows.slice().sort((a, b) => {
                const left = String(a.id);
                const right = String(b.id);
                return left < right ? -1 : left > right ? 1 : 0;
              });
            } else if (order === "created_at.asc,id.asc") {
              rows = rows.slice().sort((a, b) => {
                const byCreated = String(a.created_at).localeCompare(String(b.created_at));
                if (byCreated !== 0) return byCreated;
                const left = String(a.id);
                const right = String(b.id);
                return left < right ? -1 : left > right ? 1 : 0;
              });
            }
            const rawLimit = Number(url.searchParams.get("limit") ?? "100");
            const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.min(200, Math.floor(rawLimit))) : 100;
            const rawOffset = Number(url.searchParams.get("offset") ?? "0");
            const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

            // PostgREST returns only the selected columns. A select list that
            // omits a column the server reads must fail here, not only live.
            const select = url.searchParams.get("select");
            const columns = select ? select.split(",").map((column) => column.trim()).filter(Boolean) : null;
            const page = rows.slice(offset, offset + limit).map((row) => {
              if (!columns || columns.includes("*")) return row;
              return Object.fromEntries(columns.map((column) => [column, row[column]]));
            });
            sendJson(response, 200, page);
            return;
          }
        }
      }

      sendJson(response, 404, { message: "not found" });
    } catch {
      sendJson(response, 500, { message: "fake Supabase error" });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    usage,
    projects,
    revisions,
    profiles,
    scenes,
    sources,
    claims,
    proposals,
    jobs,
    renders,
    media,
    mediaReferences,
    modelHealth,
    stockSearchCache,
    imageGenerations,
    narrationTracks,
    narrationUsage,
    videoUsage,
    lipsyncExports,
    lipsyncUsage,
    r2Usage,
    footageSources,
    footageTranscripts,
    footageTranscriptRevisions,
    footageTranscriptionUsage,
    footageClipProposals,
    editPlans,
    accountCredits,
    studioRecords,
    billingSubscriptions,
    billingCheckouts,
    billingEvents,
    billingOrphanedSubscriptions,
    providerRates,
    products,
    campaigns,
    productAdConcepts,
    jobLeases,
    jobLeaseClaims,
    failNextTableWrite: (failure) => {
      failTableWrite = { ...failure, remaining: failure.count ?? 1, skip: failure.skip ?? 0 };
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** A reservation exactly as the server writes it before calling the provider. */
export function pendingUsageRow(input: {
  userId: string;
  idempotencyKey: string;
  requestHash: string;
  createdAt: string;
  modelId?: string;
  configuredModel?: string;
  projectId?: string | null;
}): FakeUsageRow {
  return {
    id: randomUUID(),
    user_id: input.userId,
    project_id: input.projectId ?? null,
    model_id: input.modelId ?? "gemma",
    configured_model: input.configuredModel ?? "gemma4:31b",
    returned_model: null,
    prompt_eval_count: null,
    eval_count: null,
    latency_ms: 0,
    status: "pending",
    error_code: null,
    upstream_status: null,
    created_at: input.createdAt,
    idempotency_key: input.idempotencyKey,
    request_hash: input.requestHash,
    response_body: null,
    response_status: null,
  };
}
