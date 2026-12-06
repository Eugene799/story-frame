import { ApiError } from "./api-error";

export type StudioKind =
  | "preference"
  | "brand"
  | "team_member"
  | "invitation"
  | "comment"
  | "approval"
  | "format_plan"
  | "backup"
  | "language_variant"
  | "publish_account"
  | "publication"
  | "api_key"
  | "template"
  | "idea_batch"
  | "idea"
  | "evidence"
  | "public_job"
  | "workspace_member"
  | "long_form"
  | "youtube_oauth";

export interface StudioRow {
  id: string;
  ownerId: string;
  kind: StudioKind;
  recordKey: string;
  data: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudioStore {
  /** Rows are newest-first by `updated_at`. */
  list(ownerId: string, kind: StudioKind): Promise<StudioRow[]>;
  /**
   * Service-role-only scan used by durable background work that must find due
   * rows across owners (webhook delivery). Never expose this to a browser route.
   * The id cursor makes the scan keyset-paginated instead of stuck on the same
   * oldest page.
   */
  listAll(kind: StudioKind, options?: { limit?: number; afterId?: string }): Promise<StudioRow[]>;
  get(ownerId: string, kind: StudioKind, id: string): Promise<StudioRow | null>;
  findByKey(ownerId: string, kind: StudioKind, recordKey: string): Promise<StudioRow | null>;
  findByRecordKey(kind: StudioKind, recordKey: string): Promise<StudioRow | null>;
  create(ownerId: string, kind: StudioKind, recordKey: string, data: Record<string, unknown>): Promise<StudioRow>;
  update(
    ownerId: string,
    kind: StudioKind,
    id: string,
    data: Record<string, unknown>,
    version: number,
  ): Promise<StudioRow>;
  /**
   * Persists an internal checkpoint (for example a paid long-form artifact)
   * without advancing the optimistic version the caller is holding. The
   * checkpoint is still conditional on the supplied version, so a concurrent
   * user edit wins instead of being overwritten.
   */
  patch(
    ownerId: string,
    kind: StudioKind,
    id: string,
    data: Record<string, unknown>,
    version: number,
  ): Promise<StudioRow>;
  remove(ownerId: string, kind: StudioKind, id: string): Promise<void>;
}

const KINDS: StudioKind[] = [
  "preference",
  "brand",
  "team_member",
  "invitation",
  "comment",
  "approval",
  "format_plan",
  "backup",
  "language_variant",
  "publish_account",
  "publication",
  "api_key",
  "template",
  "idea_batch",
  "idea",
  "evidence",
  "public_job",
  "workspace_member",
  "long_form",
  "youtube_oauth",
];

const COLUMNS = "id,owner_id,kind,record_key,data,version,created_at,updated_at";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function row(raw: Record<string, unknown>): StudioRow {
  const kind = raw.kind;
  if (
    typeof raw.id !== "string" ||
    typeof raw.owner_id !== "string" ||
    typeof kind !== "string" ||
    !KINDS.includes(kind as StudioKind) ||
    typeof raw.record_key !== "string" ||
    !isRecord(raw.data) ||
    typeof raw.version !== "number" ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    throw new ApiError(503, "STUDIO_STORE_CORRUPT", "The studio store returned a malformed row.");
  }
  return {
    id: raw.id,
    ownerId: raw.owner_id,
    kind: kind as StudioKind,
    recordKey: raw.record_key,
    data: raw.data,
    version: raw.version,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

export function createSupabaseStudioStore(input: {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}): StudioStore {
  const base = `${input.url.replace(/\/+$/, "")}/rest/v1/studio_records`;
  const authHeaders = {
    apikey: input.serviceRoleKey,
    Authorization: `Bearer ${input.serviceRoleKey}`,
  };
  const readHeaders = { ...authHeaders, Accept: "application/json" };
  const writeHeaders = {
    ...authHeaders,
    "Content-Type": "application/json",
    Accept: "application/json",
    Prefer: "return=representation",
  };

  async function request(target: string, init: RequestInit, action: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(input.timeoutMs) });
    } catch {
      throw new ApiError(503, "STUDIO_STORE_UNAVAILABLE", "The studio store is unreachable.");
    }
    if (!response.ok) {
      // A unique-constraint violation is a real conflict, not an outage. The
      // caller decides whether it is recoverable (for example, an already
      // linked video); every other status is treated as unavailable.
      if (response.status === 409) {
        throw new ApiError(
          409,
          "STUDIO_STORE_CONFLICT",
          `The studio store rejected ${action} because it conflicts with another record.`,
        );
      }
      throw new ApiError(
        503,
        "STUDIO_STORE_UNAVAILABLE",
        `The studio store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  function rows(payload: unknown): StudioRow[] {
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "STUDIO_STORE_UNAVAILABLE", "The studio store returned an unreadable response.");
    }
    return payload.filter(isRecord).map(row);
  }

  function table(query: Record<string, string>): string {
    return `${base}?${new URLSearchParams(query)}`;
  }

  return {
    async list(ownerId, kind) {
      return rows(
        await request(
          table({
            select: COLUMNS,
            owner_id: `eq.${ownerId}`,
            kind: `eq.${kind}`,
            order: "updated_at.desc",
            limit: "500",
          }),
          { headers: readHeaders },
          "the studio list read",
        ),
      );
    },

    async listAll(kind, options = {}) {
      const query: Record<string, string> = {
        select: COLUMNS,
        kind: `eq.${kind}`,
        order: "id.asc",
        limit: String(Math.max(1, Math.min(500, options.limit ?? 500))),
      };
      if (options.afterId) query.id = `gt.${options.afterId}`;
      return rows(
        await request(
          table(query),
          { headers: readHeaders },
          "the studio background list read",
        ),
      );
    },

    async get(ownerId, kind, id) {
      const found = rows(
        await request(
          table({ select: COLUMNS, owner_id: `eq.${ownerId}`, kind: `eq.${kind}`, id: `eq.${id}`, limit: "1" }),
          { headers: readHeaders },
          "the studio record read",
        ),
      );
      return found[0] ?? null;
    },

    async findByKey(ownerId, kind, recordKey) {
      const found = rows(
        await request(
          table({
            select: COLUMNS,
            owner_id: `eq.${ownerId}`,
            kind: `eq.${kind}`,
            record_key: `eq.${recordKey}`,
            limit: "1",
          }),
          { headers: readHeaders },
          "the studio key read",
        ),
      );
      return found[0] ?? null;
    },

    async findByRecordKey(kind, recordKey) {
      const found = rows(
        await request(
          table({ select: COLUMNS, kind: `eq.${kind}`, record_key: `eq.${recordKey}`, limit: "1" }),
          { headers: readHeaders },
          "the studio public-key read",
        ),
      );
      return found[0] ?? null;
    },

    async create(ownerId, kind, recordKey, data) {
      const created = rows(
        await request(
          base,
          {
            method: "POST",
            headers: writeHeaders,
            body: JSON.stringify({
              owner_id: ownerId,
              kind,
              record_key: recordKey,
              data,
              version: 1,
            }),
          },
          "the studio create",
        ),
      );
      if (!created[0]) {
        throw new ApiError(503, "STUDIO_STORE_UNAVAILABLE", "The studio store did not return the created row.");
      }
      return created[0];
    },

    async update(ownerId, kind, id, data, version) {
      const updated = rows(
        await request(
          table({
            owner_id: `eq.${ownerId}`,
            kind: `eq.${kind}`,
            id: `eq.${id}`,
            version: `eq.${version}`,
          }),
          {
            method: "PATCH",
            headers: writeHeaders,
            body: JSON.stringify({ data, version: version + 1, updated_at: new Date().toISOString() }),
          },
          "the studio update",
        ),
      );
      if (!updated[0]) {
        throw new ApiError(409, "STUDIO_RECORD_STALE", "The studio record changed before this update.");
      }
      return updated[0];
    },

    async patch(ownerId, kind, id, data, version) {
      const updated = rows(
        await request(
          table({
            owner_id: `eq.${ownerId}`,
            kind: `eq.${kind}`,
            id: `eq.${id}`,
            version: `eq.${version}`,
          }),
          {
            method: "PATCH",
            headers: writeHeaders,
            // Deliberately no version column: this is an internal checkpoint,
            // not a user edit. The final update consumes the version.
            body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
          },
          "the studio checkpoint",
        ),
      );
      if (!updated[0]) {
        throw new ApiError(409, "STUDIO_RECORD_STALE", "The studio record changed before this checkpoint.");
      }
      return updated[0];
    },

    async remove(ownerId, kind, id) {
      await request(
        table({ owner_id: `eq.${ownerId}`, kind: `eq.${kind}`, id: `eq.${id}` }),
        { method: "DELETE", headers: readHeaders },
        "the studio delete",
      );
    },
  };
}
