import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DiscoveryStateResponse } from "../shared/studio-contract";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

const PREFERENCES = {
  niche: "home coffee",
  subniches: ["budget setups"],
  audience: "first-time buyers",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 60,
  longFormDurationSeconds: 600,
  avoidTopics: [],
};

interface StudioRecord {
  id: string;
  owner_id: string;
  kind: string;
  record_key: string;
  data: Record<string, unknown>;
  version: number;
}

function rows(app: TestApp, kind: string): StudioRecord[] {
  return app.supabase.studioRecords
    .filter((row) => row.kind === kind)
    .map((row) => row as unknown as StudioRecord);
}

async function seed(app: TestApp): Promise<DiscoveryStateResponse> {
  const saved = await apiRequest(app.url, "/api/studio/preferences", {
    method: "PUT",
    body: JSON.stringify(PREFERENCES),
  });
  expect(saved.status).toBe(200);
  return refresh(app);
}

function refresh(app: TestApp): Promise<DiscoveryStateResponse> {
  return apiRequest(app.url, "/api/studio/discover/refresh?format=short", { method: "POST" }).then(
    async (response) => {
      expect(response.status).toBe(200);
      return (await response.json()) as DiscoveryStateResponse;
    },
  );
}

function discover(app: TestApp): Promise<DiscoveryStateResponse> {
  return apiRequest(app.url, "/api/studio/discover").then(
    async (response) => {
      expect(response.status).toBe(200);
      return (await response.json()) as DiscoveryStateResponse;
    },
  );
}

describe("discovery evidence expiry and demo labels", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("refreshes stored evidence once expiresAt has passed", async () => {
    const first = await seed(app);
    const stored = rows(app, "evidence");
    expect(stored.length).toBeGreaterThan(0);
    expect(first.evidence).toHaveLength(stored.length);

    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    for (const row of stored) row.data.expiresAt = expiredAt;

    const waiting = await discover(app);
    expect(waiting.needsBatch).toBe(true);
    expect(waiting.savedBatch).toBe(true);
    expect(waiting.ideas).toHaveLength(0);
    expect(waiting.evidence).toHaveLength(0);
    // GET is read-only: it does not create a replacement batch.
    expect(rows(app, "idea_batch")).toHaveLength(1);

    const second = await refresh(app);
    expect(second.needsBatch).toBe(false);
    expect(second.savedBatch).toBe(true);
    expect(second.evidence.length).toBeGreaterThan(0);
    expect(second.evidence.every((item) => Date.parse(item.expiresAt) > Date.now())).toBe(true);
    // The same deterministic source ids were refreshed in place, not duplicated.
    expect(rows(app, "evidence")).toHaveLength(stored.length);
    expect(second.evidence.some((item) => first.evidence.some((old) => old.id === item.id))).toBe(true);
    expect(rows(app, "idea_batch")).toHaveLength(2);
  });

  it("computes state.demo from stored idea and evidence flags", async () => {
    await seed(app);

    for (const row of rows(app, "evidence")) row.data.demo = false;
    const mixed = await discover(app);
    expect(mixed.demo).toBe(true);
    expect(mixed.evidence.every((item) => !item.demo)).toBe(true);
    expect(mixed.ideas.every((idea) => idea.demo)).toBe(true);

    for (const row of rows(app, "idea")) row.data.demo = false;
    const live = await discover(app);
    expect(live.demo).toBe(false);
    expect(live.ideas.every((idea) => !idea.demo)).toBe(true);
    expect(live.evidence.every((item) => !item.demo)).toBe(true);
  });

  it("refuses to replace an idea whose evidence has expired", async () => {
    const state = await seed(app);
    const idea = state.ideas[0];
    expect(idea).toBeDefined();

    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    for (const row of rows(app, "evidence")) row.data.expiresAt = expiredAt;

    const response = await apiRequest(app.url, `/api/studio/ideas/${idea!.id}/replace`, {
      method: "POST",
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "EVIDENCE_EXPIRED",
    );
  });

  it("treats missing or unreadable expiresAt as expired", async () => {
    await seed(app);
    const stored = rows(app, "evidence");
    expect(stored.length).toBeGreaterThan(1);
    delete stored[0]!.data.expiresAt;
    stored[1]!.data.expiresAt = "not-a-date";

    const waiting = await discover(app);
    expect(waiting.needsBatch).toBe(true);
    const next = await refresh(app);
    expect(next.evidence.length).toBeGreaterThan(0);
    expect(next.evidence.every((item) => Date.parse(item.expiresAt) > Date.now())).toBe(true);
    expect(rows(app, "idea_batch")).toHaveLength(2);
  });

  it("refuses to replace when a cited evidence row is missing", async () => {
    const state = await seed(app);
    const idea = state.ideas[0];
    expect(idea).toBeDefined();
    const cited = idea!.evidenceIds[0];
    const target = rows(app, "evidence").find((row) => row.data.id === cited);
    expect(target).toBeDefined();
    const index = app.supabase.studioRecords.findIndex((row) => row === (target as unknown));
    expect(index).toBeGreaterThanOrEqual(0);
    app.supabase.studioRecords.splice(index, 1);

    const response = await apiRequest(app.url, `/api/studio/ideas/${idea!.id}/replace`, {
      method: "POST",
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "EVIDENCE_EXPIRED",
    );
  });
});
