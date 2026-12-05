import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryStateResponse } from "../shared/studio-contract";
import { DiscoveryQuotaError } from "../server/discovery-quota";
import { createFakeStudioProviders, type StudioProviders } from "../server/fake-studio";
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

describe("discovery refresh", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("reuses the saved batch ids instead of asking the evidence provider for a new search batch", async () => {
    const base = createFakeStudioProviders();
    const evidence = vi.fn(base.evidence);
    const refreshEvidence = vi.fn(base.refreshEvidence);
    const providers: StudioProviders = { ...base, evidence, refreshEvidence };

    await app.close();
    app = await startTestServer({ studioProviders: providers });

    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });

    const firstResponse = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as DiscoveryStateResponse;
    expect(evidence).toHaveBeenCalledTimes(1);
    expect(refreshEvidence).not.toHaveBeenCalled();

    const secondResponse = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as DiscoveryStateResponse;

    expect(evidence).toHaveBeenCalledTimes(1);
    expect(refreshEvidence).toHaveBeenCalledTimes(1);
    const call = refreshEvidence.mock.calls[0];
    expect(call?.[1]).toEqual(first.evidence.map((item) => item.id));
    expect(second.evidence.map((item) => item.id)).toEqual(first.evidence.map((item) => item.id));
    expect(second.ideas).toHaveLength(6);
  });

  it("does not reuse saved ids across a provider mode change", async () => {
    await app.close();
    const demo = createFakeStudioProviders();
    const demoApp = await startTestServer({ studioProviders: demo });
    app = demoApp;

    await apiRequest(demoApp.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect((await apiRequest(demoApp.url, "/api/studio/discover/refresh", { method: "POST" })).status).toBe(200);

    const evidence = vi.fn(demo.evidence);
    const refreshEvidence = vi.fn(demo.refreshEvidence);
    const changed: StudioProviders = {
      ...demo,
      evidenceMode: "youtube",
      evidence,
      refreshEvidence,
    };
    const changedApp = await startTestServer({
      shared: { supabase: demoApp.supabase, r2: demoApp.r2 },
      studioProviders: changed,
    });

    try {
      const response = await apiRequest(changedApp.url, "/api/studio/discover/refresh", { method: "POST" });
      expect(response.status).toBe(200);
      expect(refreshEvidence).not.toHaveBeenCalled();
      expect(evidence).toHaveBeenCalledTimes(1);

      const state = (await response.json()) as DiscoveryStateResponse;
      expect(state.evidence.length).toBeGreaterThan(0);
      expect(state.savedBatch).toBe(false);
      const batches = demoApp.supabase.studioRecords.filter((row) => row.kind === "idea_batch");
      expect(batches).toHaveLength(2);
    } finally {
      await changedApp.close();
    }
  });

  it("falls back to a new search when saved videos disappear", async () => {
    await app.close();
    const demo = createFakeStudioProviders();
    const evidence = vi.fn(demo.evidence);
    const providers: StudioProviders = {
      ...demo,
      evidence,
      refreshEvidence: vi.fn(async () => []),
    };
    const testApp = await startTestServer({ studioProviders: providers });
    app = testApp;

    await apiRequest(testApp.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect((await apiRequest(testApp.url, "/api/studio/discover/refresh", { method: "POST" })).status).toBe(200);

    const response = await apiRequest(testApp.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(response.status).toBe(200);
    expect(providers.refreshEvidence).toHaveBeenCalledTimes(1);
    expect(evidence).toHaveBeenCalledTimes(2);
    const state = (await response.json()) as DiscoveryStateResponse;
    expect(state.evidence.length).toBeGreaterThan(0);
    expect(testApp.supabase.studioRecords.filter((row) => row.kind === "idea_batch")).toHaveLength(2);
  });

  it("returns 503 without creating a batch when refresh and fallback evidence are empty", async () => {
    await app.close();
    const demo = createFakeStudioProviders();
    const seedApp = await startTestServer({ studioProviders: demo });
    app = seedApp;

    await apiRequest(seedApp.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect((await apiRequest(seedApp.url, "/api/studio/discover/refresh", { method: "POST" })).status).toBe(200);
    const before = seedApp.supabase.studioRecords.filter((row) => row.kind === "idea_batch").length;

    const empty: StudioProviders = {
      ...demo,
      evidence: vi.fn(async () => []),
      refreshEvidence: vi.fn(async () => []),
    };
    const emptyApp = await startTestServer({
      shared: { supabase: seedApp.supabase, r2: seedApp.r2 },
      studioProviders: empty,
    });
    try {
      const response = await apiRequest(emptyApp.url, "/api/studio/discover/refresh", { method: "POST" });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "DISCOVERY_EVIDENCE_EMPTY",
      );
      expect(seedApp.supabase.studioRecords.filter((row) => row.kind === "idea_batch")).toHaveLength(before);
    } finally {
      await emptyApp.close();
    }
  });

  it("returns 429 when a saved refresh is refused by the account cap", async () => {
    const base = createFakeStudioProviders();
    const providers: StudioProviders = {
      ...base,
      refreshEvidence: async () => {
        throw new DiscoveryQuotaError(
          "DISCOVERY_ACCOUNT_LIMIT",
          "The account discovery refresh limit was reached.",
        );
      },
    };

    await app.close();
    app = await startTestServer({ studioProviders: providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect((await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })).status).toBe(200);

    const refused = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "DISCOVERY_ACCOUNT_LIMIT",
    );
  });

  it("builds new ideas from saved evidence without a provider call", async () => {
    // "New ideas" is the cheap action: it rebuilds the cards from evidence the
    // account already stored, so no search and no videos.list is spent.
    const base = createFakeStudioProviders();
    const evidence = vi.fn(base.evidence);
    const refreshEvidence = vi.fn(base.refreshEvidence);
    const providers: StudioProviders = { ...base, evidence, refreshEvidence };

    await app.close();
    app = await startTestServer({ studioProviders: providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });

    const firstResponse = await apiRequest(app.url, "/api/studio/discover/refresh?action=ideas", {
      method: "POST",
    });
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as DiscoveryStateResponse;
    // No saved batch exists yet, so the first call is one search batch.
    expect(evidence).toHaveBeenCalledTimes(1);

    const secondResponse = await apiRequest(app.url, "/api/studio/discover/refresh?action=ideas", {
      method: "POST",
    });
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as DiscoveryStateResponse;

    expect(evidence).toHaveBeenCalledTimes(1);
    expect(refreshEvidence).not.toHaveBeenCalled();
    expect(second.ideas).toHaveLength(6);
    // A second batch may not hand back the titles the first one showed.
    const shown = new Set(first.ideas.map((idea) => idea.title.toLowerCase()));
    for (const idea of second.ideas) {
      expect(shown.has(idea.title.toLowerCase())).toBe(false);
    }
  });

  it("updates the saved sources without replacing the cards", async () => {
    const base = createFakeStudioProviders();
    const refreshEvidence = vi.fn(base.refreshEvidence);

    await app.close();
    app = await startTestServer({ studioProviders: { ...base, refreshEvidence } });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    const first = (await (
      await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })
    ).json()) as DiscoveryStateResponse;
    const evidenceIds = first.evidence.map((item) => item.id);

    const updated = await apiRequest(app.url, "/api/studio/discover/refresh?action=evidence", {
      method: "POST",
    });
    expect(updated.status).toBe(200);
    const state = (await updated.json()) as DiscoveryStateResponse;

    expect(refreshEvidence).toHaveBeenCalledTimes(1);
    expect(refreshEvidence.mock.calls[0]?.[1]).toEqual(evidenceIds);
    // The cards keep their ids and their citations; only the source rows moved.
    // The store returns rows in its own order, so compare the ids as a set.
    expect(state.ideas.map((idea) => idea.id)).toEqual(first.ideas.map((idea) => idea.id));
    expect(state.evidence.map((item) => item.id).sort()).toEqual([...evidenceIds].sort());
    expect(state.staleBatch).toBe(false);
  });

  it("refuses a batch whose titles all repeat recently shown ideas", async () => {
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    // The deterministic provider can offer two distinct sets: the base angles,
    // then the alternatives it returns for avoided topics. A third request
    // repeats both, and the duplicate window refuses it instead of silently
    // reopening the same cards.
    expect((await apiRequest(app.url, "/api/studio/discover/refresh?action=ideas", { method: "POST" })).status).toBe(200);
    expect((await apiRequest(app.url, "/api/studio/discover/refresh?action=ideas", { method: "POST" })).status).toBe(200);

    const repeated = await apiRequest(app.url, "/api/studio/discover/refresh?action=ideas", {
      method: "POST",
    });
    expect(repeated.status).toBe(409);
    expect(((await repeated.json()) as { error: { code: string } }).error.code).toBe(
      "DISCOVERY_IDEAS_REPEATED",
    );
  });

  it("rejects an unknown refresh action instead of spending quota", async () => {
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    const response = await apiRequest(app.url, "/api/studio/discover/refresh?action=search", {
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_DISCOVERY_ACTION",
    );
  });
});
