import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USER_A, USER_B, pendingUsageRow } from "./fake-supabase";
import { documentFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMPTY_PROJECT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNKNOWN_PROJECT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = "2026-11-28T00:00:00.000Z";

function seedProject(app: TestApp, id: string, ownerId = USER_A.id): void {
  app.supabase.projects.push({
    id,
    owner_id: ownerId,
    project_type: "story",
    title: "Spend fixture",
    schema_version: 2,
    document: documentFixture(),
    version: 1,
    created_at: NOW,
    updated_at: NOW,
  });
}

function seedSpend(app: TestApp): void {
  app.supabase.providerRates.push(
    {
      provider: "ollama",
      model_key: "*",
      unit: "token",
      rate_usd: null,
      rate_status: "unpriced",
      rate_version: "ollama-unpriced-2026-11-28",
      effective_from: "2026-11-28T00:00:00Z",
    },
    {
      provider: "cloudflare",
      model_key: "cloudflare:flux-1-schnell",
      unit: "image",
      rate_usd: null,
      rate_status: "variable",
      rate_version: "cloudflare-flux-schnell-2026-11-25",
      effective_from: "2026-11-25T00:00:00Z",
    },
    {
      provider: "deepgram",
      model_key: "aura-2",
      unit: "character",
      rate_usd: 0.00003,
      rate_status: "fixed",
      rate_version: "deepgram-aura-2-2026-11-25",
      effective_from: "2026-11-25T00:00:00Z",
    },
    {
      provider: "json2video",
      model_key: "video-export",
      unit: "credit",
      rate_usd: null,
      rate_status: "provider_unit",
      rate_version: "json2video-2026-11-25",
      effective_from: "2026-11-25T00:00:00Z",
    },
    {
      provider: "everypixel",
      model_key: "lipsync",
      unit: "second",
      rate_usd: 0.0075,
      rate_status: "estimated",
      rate_version: "everypixel-lipsync-2026-11",
      effective_from: "2026-11-25T00:00:00Z",
    },
  );

  const usage = pendingUsageRow({
    userId: USER_A.id,
    idempotencyKey: "spend-fixture-planning",
    requestHash: "spend-fixture",
    createdAt: NOW,
    projectId: PROJECT_ID,
  });
  usage.status = "success";
  usage.prompt_eval_count = 100;
  usage.eval_count = 50;
  app.supabase.usage.push(usage);
  app.supabase.imageGenerations.push({
    id: randomUUID(),
    owner_id: USER_A.id,
    project_id: PROJECT_ID,
    provider: "cloudflare",
    model_key: "cloudflare:flux-1-schnell",
    status: "succeeded",
    estimated_usd: 0.6,
    actual_usd: 0.5,
    rate_version: "cloudflare-flux-schnell-2026-11-25",
    created_at: NOW,
  });
  app.supabase.narrationUsage.push(
    {
      id: randomUUID(),
      owner_id: USER_A.id,
      project_id: PROJECT_ID,
      kind: "generation",
      status: "succeeded",
      characters: 100,
      cost_usd: 0.2,
      rate_version: "deepgram-aura-2-2026-11-25",
      created_at: NOW,
    },
    {
      id: randomUUID(),
      owner_id: USER_A.id,
      project_id: PROJECT_ID,
      kind: "generation",
      status: "pending",
      characters: 100,
      cost_usd: 0.1,
      rate_version: "deepgram-aura-2-2026-11-25",
      created_at: NOW,
    },
  );
  app.supabase.videoUsage.push({
    id: randomUUID(),
    owner_id: USER_A.id,
    project_id: PROJECT_ID,
    status: "succeeded",
    credits_estimate: 30,
    credits_counted: 30,
    rate_version: "json2video-2026-11-25",
    created_at: NOW,
  });
}

describe("project spend", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
    seedProject(app, PROJECT_ID);
    seedProject(app, EMPTY_PROJECT_ID);
    seedSpend(app);
  });

  afterEach(async () => {
    await app.close();
  });

  it("reports committed, reserved, actual, and unpriced totals for the owner", async () => {
    const response = await apiRequest(app.url, `/api/projects/${PROJECT_ID}/spend`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      spend: {
        projectId: PROJECT_ID,
        currency: "USD",
        committedUsd: 0.8,
        reservedUsd: 0.1,
        actualUsd: 0.7,
        unpriced: {
          events: 2,
          tokens: 150,
          images: 0,
          characters: 0,
          credits: 30,
          seconds: 0,
        },
        byProvider: [
          {
            provider: "cloudflare",
            modelKey: "cloudflare:flux-1-schnell",
            unit: "image",
            rateVersion: "cloudflare-flux-schnell-2026-11-25",
            rateCardVersion: "cloudflare-flux-schnell-2026-11-25",
            rateStatus: "variable",
            rateUsd: null,
            committedUsd: 0.5,
            reservedUsd: 0,
            actualUsd: 0.5,
            unpricedQuantity: 0,
            events: 1,
          },
          {
            provider: "deepgram",
            modelKey: "aura-2",
            unit: "character",
            rateVersion: "deepgram-aura-2-2026-11-25",
            rateCardVersion: "deepgram-aura-2-2026-11-25",
            rateStatus: "fixed",
            rateUsd: 0.00003,
            committedUsd: 0.3,
            reservedUsd: 0.1,
            actualUsd: 0.2,
            unpricedQuantity: 0,
            events: 2,
          },
          {
            provider: "json2video",
            modelKey: "video-export",
            unit: "credit",
            rateVersion: "json2video-2026-11-25",
            rateCardVersion: "json2video-2026-11-25",
            rateStatus: "provider_unit",
            rateUsd: null,
            committedUsd: 0,
            reservedUsd: 0,
            actualUsd: 0,
            unpricedQuantity: 30,
            events: 1,
          },
          {
            provider: "ollama",
            modelKey: "gemma4:31b",
            unit: "token",
            rateVersion: "unpriced",
            rateCardVersion: "ollama-unpriced-2026-11-28",
            rateStatus: "unpriced",
            rateUsd: null,
            committedUsd: 0,
            reservedUsd: 0,
            actualUsd: 0,
            unpricedQuantity: 150,
            events: 1,
          },
        ],
      },
    });
  });

  it("reports lip sync provenance from the matched rate card", async () => {
    app.supabase.lipsyncUsage.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      project_id: PROJECT_ID,
      status: "succeeded",
      seconds_estimate: 10,
      seconds_counted: 10,
      usd_estimate: 0.075,
      rate_version: "everypixel-lipsync-2026-11",
      created_at: NOW,
    });

    const response = await apiRequest(app.url, `/api/projects/${PROJECT_ID}/spend`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      spend: { byProvider: { provider: string }[] };
    };
    expect(body.spend.byProvider.find((row) => row.provider === "everypixel")).toEqual({
      provider: "everypixel",
      modelKey: "lipsync",
      unit: "second",
      rateVersion: "everypixel-lipsync-2026-11",
      rateCardVersion: "everypixel-lipsync-2026-11",
      rateStatus: "estimated",
      rateUsd: 0.0075,
      committedUsd: 0.075,
      reservedUsd: 0,
      actualUsd: 0,
      unpricedQuantity: 0,
      events: 1,
    });
  });

  it("pages the breakdown instead of truncating after 200 groups", async () => {
    for (let index = 0; index < 201; index += 1) {
      app.supabase.imageGenerations.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        project_id: PROJECT_ID,
        provider: "cloudflare",
        model_key: `bulk-model-${index}`,
        status: "succeeded",
        estimated_usd: 0,
        actual_usd: 0,
        rate_version: "bulk-rate",
        created_at: NOW,
      });
    }

    const response = await apiRequest(app.url, `/api/projects/${PROJECT_ID}/spend`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      spend: { byProvider: { provider: string }[] };
    };
    expect(body.spend.byProvider).toHaveLength(205);
    expect(body.spend.byProvider.filter((row) => row.provider === "cloudflare")).toHaveLength(202);
  });

  it("returns zero totals for a project with no ledger rows", async () => {
    const response = await apiRequest(app.url, `/api/projects/${EMPTY_PROJECT_ID}/spend`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      spend: {
        projectId: EMPTY_PROJECT_ID,
        currency: "USD",
        committedUsd: 0,
        reservedUsd: 0,
        actualUsd: 0,
        unpriced: {
          events: 0,
          tokens: 0,
          images: 0,
          characters: 0,
          credits: 0,
          seconds: 0,
        },
        byProvider: [],
      },
    });
  });

  it("does not expose another account's project", async () => {
    const response = await apiRequest(
      app.url,
      `/api/projects/${PROJECT_ID}/spend`,
      {},
      USER_B.token,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "PROJECT_NOT_FOUND" },
    });
  });

  it("requires authentication", async () => {
    const response = await apiRequest(app.url, `/api/projects/${PROJECT_ID}/spend`, {}, null);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "UNAUTHORIZED" },
    });
  });

  it("returns 404 for an unknown project", async () => {
    const response = await apiRequest(app.url, `/api/projects/${UNKNOWN_PROJECT_ID}/spend`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "PROJECT_NOT_FOUND" },
    });
  });

  it("rejects a non-GET method", async () => {
    const response = await apiRequest(app.url, `/api/projects/${PROJECT_ID}/spend`, {
      method: "POST",
    });
    expect(response.status).toBe(405);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "METHOD_NOT_ALLOWED" },
    });
  });
});
