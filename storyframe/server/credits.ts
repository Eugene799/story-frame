import type { ProjectCreditSummary } from "../shared/credit-contract";
import { ApiError } from "./api-error";

export interface ProjectCreditStore {
  get(ownerId: string, projectId: string): Promise<ProjectCreditSummary>;
}

interface SupabaseProjectCreditStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

function amount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Reads the server-only credit summary. A missing row means no credit events,
 * which is a real zero rather than an unavailable ledger.
 */
export function createSupabaseProjectCreditStore(
  options: SupabaseProjectCreditStoreOptions,
): ProjectCreditStore {
  const endpoint = `${options.url.replace(/\/+$/, "")}/rest/v1/project_credit_summary`;
  const headers = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
    Accept: "application/json",
  };

  return {
    async get(ownerId, projectId): Promise<ProjectCreditSummary> {
      const query = new URLSearchParams({
        select:
          "customer_credit_usd,customer_pending_usd,promotional_credit_usd,provider_credit_units," +
          "adjustment_usd,unreconciled_events,reconciled_events",
        owner_id: `eq.${ownerId}`,
        project_id: `eq.${projectId}`,
        limit: "1",
      });
      let response: Response;
      try {
        response = await fetch(`${endpoint}?${query}`, {
          headers,
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        throw new ApiError(503, "CREDITS_UNAVAILABLE", "The credit ledger is unreachable.");
      }
      if (!response.ok) {
        throw new ApiError(
          503,
          "CREDITS_UNAVAILABLE",
          `The credit ledger rejected the read (HTTP ${response.status}).`,
        );
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!Array.isArray(payload)) {
        throw new ApiError(503, "CREDITS_UNAVAILABLE", "The credit ledger returned an unreadable response.");
      }
      const row = (payload[0] ?? {}) as Record<string, unknown>;
      return {
        projectId,
        currency: "USD",
        customerCreditUsd: amount(row.customer_credit_usd),
        customerPendingUsd: amount(row.customer_pending_usd),
        promotionalCreditUsd: amount(row.promotional_credit_usd),
        providerCreditUnits: amount(row.provider_credit_units),
        adjustmentUsd: amount(row.adjustment_usd),
        unreconciledEvents: amount(row.unreconciled_events),
        reconciledEvents: amount(row.reconciled_events),
      };
    },
  };
}
