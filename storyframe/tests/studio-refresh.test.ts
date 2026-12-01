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
  shortFormDurationSeconds: 45,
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
});
