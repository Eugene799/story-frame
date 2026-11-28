import { ApiError } from "./api-error";
import {
  SPEND_CURRENCY,
  type ProjectSpend,
  type ProjectSpendBreakdown,
  type SpendRateStatus,
  type SpendUnit,
  type UnpricedSpend,
} from "../shared/spend-contract";

interface SupabaseProjectSpendStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

export interface ProjectSpendStore {
  get(ownerId: string, projectId: string): Promise<ProjectSpend>;
}

const TOTALS_COLUMNS = "committed_usd,reserved_usd,actual_usd,unpriced_events";
const BREAKDOWN_COLUMNS = [
  "provider",
  "model_key",
  "unit",
  "rate_version",
  "rate_card_version",
  "rate_status",
  "rate_usd",
  "committed_usd",
  "reserved_usd",
  "actual_usd",
  "unpriced_quantity",
  "events",
].join(",");
const RATE_STATUSES: readonly SpendRateStatus[] = [
  "fixed",
  "estimated",
  "variable",
  "provider_unit",
  "unpriced",
];
const BREAKDOWN_PAGE_SIZE = 200;
const BREAKDOWN_ORDER = [
  "provider.asc",
  "model_key.asc",
  "unit.asc",
  "rate_version.asc",
  "rate_card_version.asc",
  "rate_status.asc",
  "rate_usd.asc",
].join(",");

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(503, "SPEND_STORE_CORRUPT", `The spend store returned an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return text(value, field);
}

function amount(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ApiError(503, "SPEND_STORE_CORRUPT", "The spend store returned a malformed amount.");
  }
  return parsed;
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

const UNIT_FIELD: Record<SpendUnit, keyof UnpricedSpend> = {
  token: "tokens",
  image: "images",
  character: "characters",
  credit: "credits",
  second: "seconds",
};

function spendUnit(value: unknown): SpendUnit {
  if (typeof value === "string" && Object.prototype.hasOwnProperty.call(UNIT_FIELD, value)) {
    return value as SpendUnit;
  }
  throw new ApiError(503, "SPEND_STORE_CORRUPT", "The spend store returned an unknown unit.");
}

function rateStatus(value: unknown): SpendRateStatus {
  if (typeof value === "string" && (RATE_STATUSES as readonly string[]).includes(value)) {
    return value as SpendRateStatus;
  }
  throw new ApiError(503, "SPEND_STORE_CORRUPT", "The spend store returned an unknown rate status.");
}

function nullableAmount(value: unknown): number | null {
  return value === null || value === undefined ? null : amount(value);
}

function parseBreakdown(row: Record<string, unknown>): ProjectSpendBreakdown {
  return {
    provider: text(row.provider, "provider"),
    modelKey: nullableText(row.model_key, "model key"),
    unit: spendUnit(row.unit),
    rateVersion: nullableText(row.rate_version, "rate version"),
    rateCardVersion: nullableText(row.rate_card_version, "rate-card version"),
    rateStatus: rateStatus(row.rate_status),
    rateUsd: nullableAmount(row.rate_usd),
    committedUsd: rounded(amount(row.committed_usd)),
    reservedUsd: rounded(amount(row.reserved_usd)),
    actualUsd: rounded(amount(row.actual_usd)),
    unpricedQuantity: amount(row.unpriced_quantity),
    events: amount(row.events),
  };
}

function breakdownSortKey(row: ProjectSpendBreakdown): string {
  return [
    row.provider,
    row.modelKey ?? "",
    row.unit,
    row.rateVersion ?? "",
    row.rateCardVersion ?? "",
    row.rateStatus,
    row.rateUsd === null ? "" : String(row.rateUsd),
  ].join("\u0000");
}

/**
 * Reads the read-only spend views. Every query carries the verified owner id,
 * so the service role can never aggregate another account's project.
 */
export function createSupabaseProjectSpendStore(
  options: SupabaseProjectSpendStoreOptions,
): ProjectSpendStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1`;
  const headers = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
    Accept: "application/json",
  };

  async function read(target: string, query: URLSearchParams, action: string): Promise<Record<string, unknown>[]> {
    let response: Response;
    try {
      response = await fetch(`${base}/${target}?${query}`, {
        headers,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      throw new ApiError(503, "SPEND_UNAVAILABLE", "The spend store is unreachable.");
    }
    if (!response.ok) {
      throw new ApiError(
        503,
        "SPEND_UNAVAILABLE",
        `The spend store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "SPEND_STORE_CORRUPT", "The spend store returned an unreadable response.");
    }
    return payload.filter(
      (row): row is Record<string, unknown> => Boolean(row) && typeof row === "object",
    );
  }

  return {
    async get(ownerId, projectId): Promise<ProjectSpend> {
      const totalsQuery = new URLSearchParams({
        select: TOTALS_COLUMNS,
        owner_id: `eq.${ownerId}`,
        project_id: `eq.${projectId}`,
        limit: "1",
      });
      const totals = await read("project_spend_totals", totalsQuery, "the totals read");
      const total = totals[0] ?? {};
      const unpriced: UnpricedSpend = {
        events: amount(total.unpriced_events),
        tokens: 0,
        images: 0,
        characters: 0,
        credits: 0,
        seconds: 0,
      };

      const unpricedQuery = new URLSearchParams({
        select: "unit,unpriced_quantity",
        owner_id: `eq.${ownerId}`,
        project_id: `eq.${projectId}`,
        limit: "20",
      });
      const units = await read("project_spend_unpriced", unpricedQuery, "the unpriced read");
      for (const row of units) {
        unpriced[UNIT_FIELD[spendUnit(row.unit)]] += amount(row.unpriced_quantity);
      }

      const byProvider: ProjectSpendBreakdown[] = [];
      for (let offset = 0; ; offset += BREAKDOWN_PAGE_SIZE) {
        const breakdownQuery = new URLSearchParams({
          select: BREAKDOWN_COLUMNS,
          owner_id: `eq.${ownerId}`,
          project_id: `eq.${projectId}`,
          order: BREAKDOWN_ORDER,
          limit: String(BREAKDOWN_PAGE_SIZE),
          offset: String(offset),
        });
        const page = await read("project_spend_breakdown", breakdownQuery, "the breakdown read");
        byProvider.push(...page.map(parseBreakdown));
        if (page.length < BREAKDOWN_PAGE_SIZE) break;
      }
      byProvider.sort((left, right) =>
        breakdownSortKey(left).localeCompare(breakdownSortKey(right)),
      );

      return {
        projectId,
        currency: SPEND_CURRENCY,
        committedUsd: rounded(amount(total.committed_usd)),
        reservedUsd: rounded(amount(total.reserved_usd)),
        actualUsd: rounded(amount(total.actual_usd)),
        unpriced,
        byProvider,
      };
    },
  };
}
