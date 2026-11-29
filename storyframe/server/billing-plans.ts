import {
  BILLING_PLAN_IDS,
  BILLING_TERMS,
  type BillingAllowances,
  type BillingPlan,
  type BillingPlanId,
  type BillingTerm,
} from "../shared/billing-contract";

/**
 * Phase 15 provisional catalog. The prices are the owner-approved trial values
 * ($29 / $79 / $199 monthly; $290 / $790 / $1990 annually). Included
 * allowances remain provisional until real workflow measurements exist, so
 * every plan carries `provisional: true` instead of implying a settled quota.
 *
 * The configuration is editable without code changes through
 * `BILLING_PLANS_JSON`, an array of complete plan objects. This is deliberately
 * a server-side config seam: entitlements are never read from the browser.
 */
export const DEFAULT_BILLING_PLANS: readonly BillingPlan[] = [
  {
    id: "creator",
    name: "Creator",
    description:
      "One-maker plan for short-form stories, explainers, and reviewed clips. Long-form needs Pro or Studio.",
    prices: { month: 29, year: 290 },
    allowances: {
      seats: 1,
      storageGb: 25,
      brandKits: 1,
      aiTokensPerMonth: 250_000,
      sourceMinutesPerMonth: 60,
      // Long-form assembly is plan-gated to Pro/Studio, so this allowance is
      // never expected to cover the 180-second minimum.
      renderCreditsPerMonth: 120,
      concurrency: 1,
      batchSize: 3,
    },
    provisional: true,
  },
  {
    id: "pro",
    name: "Pro",
    description:
      "For a small team producing product ads, a regular publishing cadence, and long-form video.",
    prices: { month: 79, year: 790 },
    allowances: {
      seats: 3,
      storageGb: 100,
      brandKits: 5,
      aiTokensPerMonth: 1_000_000,
      sourceMinutesPerMonth: 300,
      renderCreditsPerMonth: 600,
      concurrency: 2,
      batchSize: 6,
    },
    provisional: true,
  },
  {
    id: "studio",
    name: "Studio",
    description:
      "Shared production capacity for an agency or a larger content team, including long-form video.",
    prices: { month: 199, year: 1990 },
    allowances: {
      seats: 10,
      storageGb: 500,
      brandKits: 20,
      aiTokensPerMonth: 5_000_000,
      sourceMinutesPerMonth: 1_500,
      renderCreditsPerMonth: 3_000,
      concurrency: 4,
      batchSize: 10,
    },
    provisional: true,
  },
];

function positiveInteger(value: unknown, field: string, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`BILLING_PLANS_JSON ${field} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, field: string, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`BILLING_PLANS_JSON ${field} must be an integer between 0 and ${max}.`);
  }
  return value;
}

function money(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100_000) {
    throw new Error(`BILLING_PLANS_JSON ${field} must be a non-negative number.`);
  }
  return Math.round(value * 100) / 100;
}

function parseAllowances(value: unknown, id: string): BillingAllowances {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`BILLING_PLANS_JSON ${id}.allowances must be an object.`);
  }
  const record = value as Record<string, unknown>;
  return {
    seats: positiveInteger(record.seats, `${id}.allowances.seats`, 10_000),
    storageGb: positiveInteger(record.storageGb, `${id}.allowances.storageGb`, 10_000_000),
    brandKits: nonNegativeInteger(record.brandKits, `${id}.allowances.brandKits`, 10_000),
    aiTokensPerMonth: positiveInteger(
      record.aiTokensPerMonth,
      `${id}.allowances.aiTokensPerMonth`,
      10_000_000_000,
    ),
    sourceMinutesPerMonth: positiveInteger(
      record.sourceMinutesPerMonth,
      `${id}.allowances.sourceMinutesPerMonth`,
      10_000_000,
    ),
    renderCreditsPerMonth: positiveInteger(
      record.renderCreditsPerMonth,
      `${id}.allowances.renderCreditsPerMonth`,
      10_000_000,
    ),
    concurrency: positiveInteger(record.concurrency, `${id}.allowances.concurrency`, 1_000),
    batchSize: positiveInteger(record.batchSize, `${id}.allowances.batchSize`, 1_000),
  };
}

function parsePlan(value: unknown): BillingPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("BILLING_PLANS_JSON must contain plan objects.");
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !BILLING_PLAN_IDS.includes(record.id as BillingPlanId)) {
    throw new Error("BILLING_PLANS_JSON plan ids must be creator, pro, or studio.");
  }
  const id = record.id as BillingPlanId;
  if (typeof record.name !== "string" || record.name.trim().length === 0) {
    throw new Error(`BILLING_PLANS_JSON ${id}.name is required.`);
  }
  if (typeof record.description !== "string" || record.description.trim().length === 0) {
    throw new Error(`BILLING_PLANS_JSON ${id}.description is required.`);
  }
  if (!record.prices || typeof record.prices !== "object" || Array.isArray(record.prices)) {
    throw new Error(`BILLING_PLANS_JSON ${id}.prices is required.`);
  }
  const prices = record.prices as Record<string, unknown>;
  return {
    id,
    name: record.name.trim(),
    description: record.description.trim(),
    prices: {
      month: money(prices.month, `${id}.prices.month`),
      year: money(prices.year, `${id}.prices.year`),
    },
    allowances: parseAllowances(record.allowances, id),
    provisional: true,
  };
}

/**
 * Reads the optional editable plan JSON. Invalid configuration fails startup
 * instead of silently billing against a guessed entitlement.
 */
export function loadBillingPlans(env: NodeJS.ProcessEnv = process.env): BillingPlan[] {
  const raw = env.BILLING_PLANS_JSON?.trim();
  if (!raw) return DEFAULT_BILLING_PLANS.map((plan) => ({ ...plan, prices: { ...plan.prices }, allowances: { ...plan.allowances } }));
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("BILLING_PLANS_JSON must be valid JSON.");
  }
  if (!Array.isArray(parsed) || parsed.length !== BILLING_PLAN_IDS.length) {
    throw new Error("BILLING_PLANS_JSON must contain exactly the three configured plans.");
  }
  const plans = parsed.map(parsePlan);
  const ids = new Set(plans.map((plan) => plan.id));
  if (BILLING_PLAN_IDS.some((id) => !ids.has(id))) {
    throw new Error("BILLING_PLANS_JSON must define creator, pro, and studio.");
  }
  return plans;
}

export function findBillingPlan(plans: readonly BillingPlan[], id: string): BillingPlan | null {
  return plans.find((plan) => plan.id === id) ?? null;
}

/**
 * Render credits included in one paid period. A yearly subscription pays for
 * twelve monthly allowances up front, so metering it against a single month's
 * credits would exhaust the plan's capacity after the first month.
 */
export function renderCreditsPerPeriod(plan: BillingPlan, term: BillingTerm): number {
  return plan.allowances.renderCreditsPerMonth * (term === "year" ? 12 : 1);
}

export function termIsValid(term: string): term is BillingTerm {
  return (BILLING_TERMS as readonly string[]).includes(term);
}
