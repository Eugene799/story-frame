import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/account-contract";
import { ApiError } from "./api-error";
import type { R2Client } from "./r2";
import type { AuthenticatedUser } from "./supabase-auth";

/** Bounds one account export so a large library cannot exhaust the instance. */
export const ACCOUNT_EXPORT_MAX_BYTES = 32 * 1024 * 1024;
const PAGE_SIZE = 200;
const MAX_PAGES = 500;

interface AccountTable {
  /** Stable section name in the exported JSON. */
  key: string;
  table: string;
  ownerColumn: "owner_id" | "user_id";
  order: "created_at.asc" | "id.asc";
}

/**
 * Every owner-scoped account table. Shared catalogs, provider rate cards, job
 * leases, and provider webhook events are deliberately excluded: they are not
 * personal account data, and billing events have no owner column at all.
 */
const ACCOUNT_TABLES: AccountTable[] = [
  { key: "profile", table: "profiles", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "projects", table: "projects", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "projectRevisions", table: "project_revisions", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "products", table: "products", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "campaigns", table: "campaigns", ownerColumn: "owner_id", order: "created_at.asc" },
  {
    key: "productAdConcepts",
    table: "product_ad_concepts",
    ownerColumn: "owner_id",
    order: "created_at.asc",
  },
  { key: "scenes", table: "scenes", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "sources", table: "sources", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "claims", table: "claims", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "generationProposals", table: "generation_proposals", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "providerJobs", table: "provider_jobs", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "renderSnapshots", table: "render_snapshots", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "media", table: "media_metadata", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "mediaReferences", table: "media_references", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "imageGenerations", table: "image_generations", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "narrationTracks", table: "narration_tracks", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "narrationUsage", table: "narration_usage", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "videoUsage", table: "video_usage", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "lipsyncExports", table: "lipsync_exports", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "lipsyncUsage", table: "lipsync_usage", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "r2Usage", table: "r2_usage", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "footageSources", table: "footage_sources", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "footageTranscripts", table: "footage_transcripts", ownerColumn: "owner_id", order: "created_at.asc" },
  {
    key: "footageTranscriptRevisions",
    table: "footage_transcript_revisions",
    ownerColumn: "owner_id",
    order: "created_at.asc",
  },
  {
    key: "footageTranscriptionUsage",
    table: "footage_transcription_usage",
    ownerColumn: "owner_id",
    order: "created_at.asc",
  },
  { key: "footageClipProposals", table: "footage_clip_proposals", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "editPlans", table: "edit_plans", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "accountCredits", table: "account_credit_ledger", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "studioRecords", table: "studio_records", ownerColumn: "owner_id", order: "created_at.asc" },
  { key: "billingSubscription", table: "billing_subscriptions", ownerColumn: "owner_id", order: "created_at.asc" },
  {
    key: "billingCheckoutSessions",
    table: "billing_checkout_sessions",
    ownerColumn: "owner_id",
    order: "created_at.asc",
  },
  { key: "aiUsage", table: "ai_usage", ownerColumn: "user_id", order: "created_at.asc" },
];

/**
 * Credentials and transient machine payloads outside the account export.
 * The corresponding table rows are still deleted with the account; they are
 * simply not handed back to the browser as a portable file.
 */
const EXCLUDED_STUDIO_KINDS = new Set([
  "api_key",
  "youtube_oauth",
  "invitation",
  "backup",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeStudioRow(row: Record<string, unknown>): Record<string, unknown> | null {
  const kind = row.kind;
  if (typeof kind !== "string" || EXCLUDED_STUDIO_KINDS.has(kind)) return null;

  const data = isRecord(row.data) ? { ...row.data } : {};
  if (kind === "public_job" && isRecord(data.webhook)) {
    // The signed request body and signature are delivery internals. Keep the
    // destination and delivery state, which describe what the account asked for.
    const { signature: _signature, body: _body, ...webhook } = data.webhook;
    data.webhook = webhook;
  }
  return { ...row, data };
}

function sanitizeRow(table: string, row: Record<string, unknown>): Record<string, unknown> | null {
  if (table === "studio_records") return sanitizeStudioRow(row);
  if (table === "media_metadata") {
    // Object keys are server-addressed storage details, but the rest of the
    // media metadata is the account's data.
    const { object_key: _objectKey, ...rest } = row;
    return rest;
  }
  return row;
}

export interface AccountService {
  exportData(user: AuthenticatedUser): Promise<Record<string, unknown>>;
  /** Remove memberships and team rows that live in other users' workspaces. */
  cleanupWorkspaceLinks(userId: string): Promise<void>;
  /** True only while the auth user still exists. */
  userExists(userId: string): Promise<boolean>;
  /** The account's verified email, or null when the auth user is gone. */
  ownerEmail(userId: string): Promise<string | null>;
  deleteAuthUser(userId: string): Promise<void>;
}

export function parseAccountDeleteRequest(input: unknown): void {
  if (!isRecord(input)) {
    throw new ApiError(400, "INVALID_ACCOUNT_DELETE", "The deletion request must be a JSON object.");
  }
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "confirmation") {
    throw new ApiError(400, "UNEXPECTED_FIELD", "The deletion request may only contain confirmation.");
  }
  if (input.confirmation !== ACCOUNT_DELETE_CONFIRMATION) {
    throw new ApiError(
      400,
      "ACCOUNT_DELETE_CONFIRMATION_REQUIRED",
      `Type "${ACCOUNT_DELETE_CONFIRMATION}" exactly to delete the account.`,
    );
  }
}

interface SupabaseAccountOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

export function createSupabaseAccountService(options: SupabaseAccountOptions): AccountService {
  const base = options.url.replace(/\/+$/, "");
  const authHeaders = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
    Accept: "application/json",
  };

  async function request(target: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(options.timeoutMs) });
    } catch {
      throw new ApiError(503, "ACCOUNT_STORE_UNAVAILABLE", "The account store is unreachable.");
    }
    if (!response.ok) {
      throw new ApiError(
        503,
        "ACCOUNT_STORE_UNAVAILABLE",
        `The account store rejected the request (HTTP ${response.status}).`,
      );
    }
    return response;
  }

  async function exportTable(spec: AccountTable, ownerId: string): Promise<unknown[]> {
    const rows: unknown[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        select: "*",
        [spec.ownerColumn]: `eq.${ownerId}`,
        order: spec.order,
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      const response = await request(`${base}/rest/v1/${spec.table}?${query}`, {
        headers: authHeaders,
      });
      const payload = await response.json().catch(() => null);
      if (!Array.isArray(payload)) {
        throw new ApiError(
          503,
          "ACCOUNT_EXPORT_UNAVAILABLE",
          `The ${spec.table} export returned an unreadable page.`,
        );
      }
      for (const row of payload) {
        if (!isRecord(row)) continue;
        const sanitized = sanitizeRow(spec.table, row);
        if (sanitized) rows.push(sanitized);
      }
      if (payload.length < PAGE_SIZE) return rows;
    }
    throw new ApiError(
      503,
      "ACCOUNT_EXPORT_TOO_LARGE",
      "The account export exceeded its page bound. Contact support to complete the export.",
    );
  }

  return {
    async exportData(user): Promise<Record<string, unknown>> {
      const data: Record<string, unknown> = {};
      for (const spec of ACCOUNT_TABLES) {
        data[spec.key] = await exportTable(spec, user.id);
      }
      return {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        account: { id: user.id, email: user.email ?? null },
        notice:
          "This export contains account records and project content. Media file bytes are not included; use each project's backup export for asset bytes. Provider credentials, YouTube OAuth tokens, API keys, invitation tokens, and legacy backup rows are excluded from this file and are deleted with the account.",
        excludedStudioKinds: [...EXCLUDED_STUDIO_KINDS],
        data,
      };
    },

    async cleanupWorkspaceLinks(userId): Promise<void> {
      const matches: Record<string, unknown>[] = [];
      for (const kind of ["workspace_member", "team_member"]) {
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const query = new URLSearchParams({
            select: "id,owner_id,kind,data",
            kind: `eq.${kind}`,
            // A stable order is required for offset paging; without it two
            // pages can overlap or skip a row on a large account.
            order: "id.asc",
            limit: String(PAGE_SIZE),
            offset: String(page * PAGE_SIZE),
          });
          const response = await request(`${base}/rest/v1/studio_records?${query}`, {
            headers: authHeaders,
          });
          const rows = await response.json().catch(() => null);
          if (!Array.isArray(rows)) {
            throw new ApiError(
              503,
              "ACCOUNT_DELETE_UNAVAILABLE",
              "Workspace memberships could not be read for deletion.",
            );
          }
          for (const row of rows) {
            if (!isRecord(row) || !isRecord(row.data)) continue;
            const belongsToUser =
              kind === "workspace_member"
                ? row.data.workspaceOwnerId === userId
                : row.data.userId === userId;
            if (belongsToUser) matches.push(row);
          }
          if (rows.length < PAGE_SIZE) break;
        }
      }

      for (const row of matches) {
        if (typeof row.id !== "string" || typeof row.owner_id !== "string") continue;
        const query = new URLSearchParams({ id: `eq.${row.id}`, owner_id: `eq.${row.owner_id}` });
        await request(`${base}/rest/v1/studio_records?${query}`, {
          method: "DELETE",
          headers: authHeaders,
        });
      }
    },

    async userExists(userId): Promise<boolean> {
      let response: Response;
      try {
        response = await fetch(`${base}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        throw new ApiError(503, "ACCOUNT_STORE_UNAVAILABLE", "The account store is unreachable.");
      }
      if (response.status === 404) return false;
      if (!response.ok) {
        throw new ApiError(
          503,
          "ACCOUNT_STORE_UNAVAILABLE",
          `The account store rejected the request (HTTP ${response.status}).`,
        );
      }
      return true;
    },

    async ownerEmail(userId): Promise<string | null> {
      let response: Response;
      try {
        response = await fetch(`${base}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        throw new ApiError(503, "ACCOUNT_STORE_UNAVAILABLE", "The account store is unreachable.");
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new ApiError(
          503,
          "ACCOUNT_STORE_UNAVAILABLE",
          `The account store rejected the request (HTTP ${response.status}).`,
        );
      }
      const body: unknown = await response.json().catch(() => null);
      const email = isRecord(body) && typeof body.email === "string" ? body.email.trim() : "";
      return email.includes("@") ? email : null;
    },

    async deleteAuthUser(userId): Promise<void> {
      await request(`${base}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        headers: authHeaders,
      });
    },
  };
}

/**
 * Every R2 object that belongs to one account. Media, generated assets, renders,
 * and footage all live under owner-prefixed keys, so deleting the auth user's
 * rows without these keys would leave private bytes behind.
 */
export async function listAccountObjectKeys(objects: R2Client, ownerId: string): Promise<string[]> {
  const keys: string[] = [];
  for (const prefix of [`media/${ownerId}/`, `footage/${ownerId}/`]) {
    let continuationToken: string | null = null;
    do {
      let page;
      try {
        page = await objects.listObjects(prefix, {
          continuationToken,
          maxKeys: 1000,
        });
      } catch {
        throw new ApiError(
          503,
          "ACCOUNT_MEDIA_UNAVAILABLE",
          "Private media could not be listed for deletion. Retry after storage is reachable.",
        );
      }
      for (const object of page.objects) keys.push(object.key);
      continuationToken = page.nextToken;
    } while (continuationToken);
  }
  return keys;
}
