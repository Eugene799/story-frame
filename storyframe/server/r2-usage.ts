import {
  R2_RATE_VERSION,
  type R2Operation,
  type R2OperationClass,
  type R2UsageSource,
} from "../shared/r2-contract";

/** One append-only operation record, attributed to one project. */
export interface R2UsageEntry {
  ownerId: string;
  projectId: string;
  mediaId: string;
  objectKey?: string | null;
  operationClass: R2OperationClass;
  operation: R2Operation;
  quantity: number;
  source: R2UsageSource;
  estimated: boolean;
  /** Suppresses duplicate lifecycle writes on a retried completion. */
  dedupeKey?: string | null;
}

export interface R2UsageStore {
  record(entries: readonly R2UsageEntry[]): Promise<void>;
}

interface SupabaseR2UsageStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

/**
 * Best-effort accounting: an R2 media operation must never fail because the
 * append-only ledger is missing (for example before migration 28 is applied).
 */
export async function recordR2UsageBestEffort(
  store: R2UsageStore | null | undefined,
  entries: readonly R2UsageEntry[],
  logger: { error(message: string): void } = console,
): Promise<void> {
  if (!store || entries.length === 0) return;
  try {
    await store.record(entries);
  } catch {
    logger.error("[r2] R2_USAGE_WRITE_FAILED");
  }
}

export function createSupabaseR2UsageStore(
  options: SupabaseR2UsageStoreOptions,
): R2UsageStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1/r2_usage`;
  return {
    async record(entries) {
      if (entries.length === 0) return;
      const rows = entries.map((entry) => ({
        owner_id: entry.ownerId,
        project_id: entry.projectId,
        media_id: entry.mediaId,
        object_key: entry.objectKey ?? null,
        operation_class: entry.operationClass,
        operation: entry.operation,
        quantity: entry.quantity,
        source: entry.source,
        is_estimated: entry.estimated,
        rate_version: R2_RATE_VERSION,
        dedupe_key: entry.dedupeKey ?? null,
      }));

      let response: Response;
      try {
        response = await fetch(`${base}?on_conflict=dedupe_key`, {
          method: "POST",
          headers: {
            apikey: options.serviceRoleKey,
            Authorization: `Bearer ${options.serviceRoleKey}`,
            "Content-Type": "application/json",
            Prefer: "resolution=ignore-duplicates,return=minimal",
          },
          body: JSON.stringify(rows),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        throw new Error("R2_USAGE_STORE_UNAVAILABLE");
      }
      if (!response.ok) {
        throw new Error(`R2_USAGE_STORE_UNAVAILABLE (HTTP ${response.status})`);
      }
    },
  };
}
