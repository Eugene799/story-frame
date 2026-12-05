import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryIdea, DiscoveryStateResponse } from "../shared/studio-contract";
import { DiscoveryQuotaError } from "../server/discovery-quota";
import {
  createFakeStudioProviders,
  type IdeaDraft,
  type StudioProviders,
} from "../server/fake-studio";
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

const IDEA_ANGLES = [
  "Start with the decision the viewer is avoiding.",
  "Name the mistake almost everyone repeats.",
  "Show one bounded experiment and its result.",
  "Compare the two honest choices side by side.",
  "Turn the topic into a repeatable first pass.",
  "Put cost and evidence before action.",
];

function ideaDraft(number: number, overrides: Partial<IdeaDraft> = {}): IdeaDraft {
  return {
    title: `Original angle ${number}`,
    hook: `A direct opening for card ${number}.`,
    angle: IDEA_ANGLES[(number - 1) % IDEA_ANGLES.length] ?? `A distinct angle for card ${number}.`,
    audienceFit: "For first-time buyers in US.",
    durationSeconds: 60,
    contentGoal: "educate",
    prompt: `Make a short video about angle ${number}.`,
    outline: ["Open with the question.", "Show one bounded test.", "Close with a next step."],
    evidenceIds: [],
    evidenceClass: "demo",
    demo: true,
    limitations: ["Demo content: no live trend provider was queried."],
    ...overrides,
  };
}

/**
 * A provider that returns scripted cards, so a test can prove the server
 * filters near-duplicates instead of trusting the provider to avoid them.
 */
function scriptedIdeas(scripts: IdeaDraft[][]): {
  providers: StudioProviders;
  calls: { avoid: string[]; avoidAngles: string[] }[];
} {
  const base = createFakeStudioProviders();
  const calls: { avoid: string[]; avoidAngles: string[] }[] = [];
  let index = 0;
  return {
    calls,
    providers: {
      ...base,
      ideas: async (input) => {
        calls.push({ avoid: [...input.avoid], avoidAngles: [...input.avoidAngles] });
        const script = scripts[index] ?? scripts[scripts.length - 1] ?? [];
        index += 1;
        const evidenceIds = input.evidence.slice(0, 2).map((item) => item.id);
        return script.map((item) => ({ ...item, evidenceIds }));
      },
    },
  };
}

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

  it("refuses a refresh whose titles are near-duplicates of the last batch", async () => {
    const first = [
      ideaDraft(1, {
        title: "The one decision that changes the outcome",
        angle: "Start with the decision, not the tool.",
      }),
      ideaDraft(2, {
        title: "What most people get wrong first",
        angle: "Name the common failure and repair it.",
      }),
      ideaDraft(3, {
        title: "A 10-minute field test",
        angle: "Show one bounded experiment and its result.",
      }),
      ideaDraft(4, {
        title: "The trade-off nobody mentions",
        angle: "Compare two valid choices honestly.",
      }),
      ideaDraft(5, {
        title: "A checklist for the first attempt",
        angle: "Turn the topic into a repeatable first pass.",
      }),
      ideaDraft(6, {
        title: "The question to ask before spending",
        angle: "Put cost and evidence before action.",
      }),
    ];
    const second = [
      // Case, punctuation, a niche suffix, and a light rewording all resolve to
      // a card the account has already seen.
      ideaDraft(1, { title: "THE ONE DECISION THAT CHANGES THE OUTCOME" }),
      ideaDraft(2, { title: "The one decision that changes the outcome for home coffee" }),
      ideaDraft(3, { title: "What most people get wrong first, again" }),
      ideaDraft(4, { title: "A 10 minute field test!" }),
      ideaDraft(5, { title: "The trade off nobody mentions" }),
      ideaDraft(6, { title: "A checklist for your first attempt" }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(
      (await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })).status,
    ).toBe(200);

    const repeated = await apiRequest(app.url, "/api/studio/discover/refresh", {
      method: "POST",
    });
    expect(repeated.status).toBe(409);
    expect(((await repeated.json()) as { error: { code: string } }).error.code).toBe(
      "DISCOVERY_IDEAS_REPEATED",
    );
    expect(app.supabase.studioRecords.filter((row) => row.kind === "idea_batch")).toHaveLength(1);

    // The provider was told what the account just saw, angles included.
    expect(new Set(scripted.calls[1]?.avoid)).toEqual(new Set(first.map((item) => item.title)));
    expect(new Set(scripted.calls[1]?.avoidAngles)).toEqual(
      new Set(first.map((item) => item.angle)),
    );
  });

  it("refuses a refresh whose non-Latin titles repeat the last batch", async () => {
    const first = [
      ideaDraft(1, { title: "Как выбрать кофемолку" }),
      ideaDraft(2, { title: "Пять ошибок при заваривании" }),
      ideaDraft(3, { title: "Утренний кофе без сахара" }),
      ideaDraft(4, { title: "Бюджетная кофемолка для дома" }),
      ideaDraft(5, { title: "Одна ошибка, которая всё портит" }),
      ideaDraft(6, { title: "自宅で作るラテ" }),
    ];
    const second = [
      // Case, punctuation, a suffix, a diacritic, and a kana suffix all resolve
      // to a card the account has already seen. Before normalization kept
      // non-Latin letters, every key here was empty and nothing collided.
      ideaDraft(10, { title: "КАК ВЫБРАТЬ КОФЕМОЛКУ!", angle: "Первый новый угол." }),
      ideaDraft(11, { title: "Пять ошибок при заваривании кофе", angle: "Второй новый угол." }),
      ideaDraft(12, { title: "Утренний кофе без сахара и спешки", angle: "Третий новый угол." }),
      ideaDraft(13, { title: "Бюджетная кофемолка для дома — тест", angle: "Четвёртый новый угол." }),
      ideaDraft(14, { title: "Одна ошибка, которая все портит", angle: "Пятый новый угол." }),
      ideaDraft(15, { title: "自宅で作るラテ5選", angle: "Шестой новый угол." }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(
      (await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })).status,
    ).toBe(200);

    const repeated = await apiRequest(app.url, "/api/studio/discover/refresh", {
      method: "POST",
    });
    expect(repeated.status).toBe(409);
    expect(((await repeated.json()) as { error: { code: string } }).error.code).toBe(
      "DISCOVERY_IDEAS_REPEATED",
    );
    expect(app.supabase.studioRecords.filter((row) => row.kind === "idea_batch")).toHaveLength(1);
  });

  it("drops a new title whose non-Latin angle repeats a recently shown one", async () => {
    const repeatedAngle =
      "Покажите одно ограниченное измерение и его результат, затем назовите цену решения";
    const first = Array.from({ length: 6 }, (_, index) =>
      ideaDraft(index + 1, index === 0 ? { angle: repeatedAngle } : {}),
    );
    const second = [
      ideaDraft(10, {
        title: "Dial in a grinder without a scale",
        // The same angle with one added word, in Cyrillic throughout.
        angle: `${repeatedAngle} честно`,
      }),
      ideaDraft(11, { title: "The cheapest grinder upgrade that works", angle: "Второй новый угол." }),
      ideaDraft(12, { title: "A five-minute morning routine", angle: "Третий новый угол." }),
      ideaDraft(13, { title: "When to replace a burr set", angle: "Четвёртый новый угол." }),
      ideaDraft(14, { title: "One number to watch every week", angle: "Пятый новый угол." }),
      ideaDraft(15, { title: "A completely different title", angle: "Шестой новый угол." }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(
      (await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })).status,
    ).toBe(200);

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh", {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    const state = (await refreshed.json()) as DiscoveryStateResponse;
    expect(state.ideas).toHaveLength(5);
    expect(state.ideas.map((idea) => idea.title)).not.toContain(
      "Dial in a grinder without a scale",
    );
  });

  it("drops a new title whose angle repeats a recently shown one", async () => {
    const first = Array.from({ length: 6 }, (_, index) => ideaDraft(index + 1));
    const second = [
      ideaDraft(10, {
        title: "Dial in a grinder without a scale",
        angle: "Open on the problem the viewer already feels.",
      }),
      ideaDraft(11, {
        title: "The cheapest grinder upgrade that works",
        angle: "Compare two real setups side by side.",
      }),
      ideaDraft(12, {
        title: "A five-minute morning routine",
        angle: "Walk through one bounded experiment.",
      }),
      ideaDraft(13, {
        title: "When to replace a burr set",
        angle: "Name the trade-off and who should choose which side.",
      }),
      ideaDraft(14, {
        title: "One number to watch every week",
        angle: "Close with one step the viewer can take today.",
      }),
      // A new title is not enough: this is the same angle the account already
      // saw, only shouted.
      ideaDraft(15, {
        title: "A completely different title",
        angle: "NAME THE MISTAKE ALMOST EVERYONE REPEATS!",
      }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(
      (await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })).status,
    ).toBe(200);

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh", {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    const state = (await refreshed.json()) as DiscoveryStateResponse;
    expect(state.ideas).toHaveLength(5);
    expect(state.ideas.map((idea) => idea.title)).not.toContain("A completely different title");
    expect(app.supabase.studioRecords.filter((row) => row.kind === "idea_batch")).toHaveLength(2);
  });

  it("refuses a replacement that repeats the batch and keeps the card active", async () => {
    const first = Array.from({ length: 6 }, (_, index) => ideaDraft(index + 1));
    const second = [
      // Case, punctuation, and a sibling title are all the same card after
      // normalization; the angles are new so the titles are what is compared.
      ideaDraft(10, { title: "ORIGINAL ANGLE 1!", angle: "Первый новый угол." }),
      ideaDraft(11, { title: "Original angle 2", angle: "Второй новый угол." }),
      ideaDraft(12, { title: "Original angle 3", angle: "Третий новый угол." }),
      ideaDraft(13, { title: "Original angle 4", angle: "Четвёртый новый угол." }),
      ideaDraft(14, { title: "Original angle 5", angle: "Пятый новый угол." }),
      ideaDraft(15, { title: "Original angle 6", angle: "Шестой новый угол." }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    const state = (await (
      await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })
    ).json()) as DiscoveryStateResponse;
    const target = state.ideas.find((idea) => idea.title === "Original angle 1")!;

    const replaced = await apiRequest(app.url, `/api/studio/ideas/${target.id}/replace`, {
      method: "POST",
    });
    expect(replaced.status).toBe(409);
    expect(((await replaced.json()) as { error: { code: string } }).error.code).toBe(
      "DISCOVERY_IDEAS_REPEATED",
    );

    const ideaRows = app.supabase.studioRecords.filter((row) => row.kind === "idea");
    expect(ideaRows).toHaveLength(6);
    expect((ideaRows.find((row) => row.id === target.id)?.data as { state?: string } | undefined)?.state).not.toBe("dismissed");
    // The provider was told the whole window, not only the card being replaced.
    expect(new Set(scripted.calls[1]?.avoid)).toEqual(new Set(first.map((item) => item.title)));
  });

  it("skips a near-duplicate replacement and saves the first distinct card", async () => {
    const first = Array.from({ length: 6 }, (_, index) => ideaDraft(index + 1));
    const second = [
      ideaDraft(10, { title: "ORIGINAL ANGLE 1!", angle: "Первый новый угол." }),
      ideaDraft(11, { title: "Original angle 2", angle: "Второй новый угол." }),
      ideaDraft(12, { title: "Original angle 3", angle: "Третий новый угол." }),
      ideaDraft(13, { title: "Original angle 4", angle: "Четвёртый новый угол." }),
      ideaDraft(14, { title: "Original angle 5", angle: "Пятый новый угол." }),
      ideaDraft(15, {
        title: "A distinct replacement",
        angle: "A distinct replacement angle.",
      }),
    ];
    const scripted = scriptedIdeas([first, second]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    const state = (await (
      await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })
    ).json()) as DiscoveryStateResponse;
    const target = state.ideas.find((idea) => idea.title === "Original angle 1")!;

    const replaced = await apiRequest(app.url, `/api/studio/ideas/${target.id}/replace`, {
      method: "POST",
    });
    expect(replaced.status).toBe(200);
    const replacement = ((await replaced.json()) as { idea: DiscoveryIdea }).idea;
    expect(replacement.title).toBe("A distinct replacement");
    expect(replacement.angle).toContain("A distinct replacement angle");

    const ideaRows = app.supabase.studioRecords.filter((row) => row.kind === "idea");
    expect(ideaRows).toHaveLength(7);
    expect((ideaRows.find((row) => row.id === target.id)?.data as { state?: string } | undefined)?.state).toBe("dismissed");
    expect(new Set(scripted.calls[1]?.avoidAngles)).toEqual(new Set(IDEA_ANGLES));
  });

  it("keeps the short and long refresh windows separate", async () => {
    const cards = Array.from({ length: 6 }, (_, index) => ideaDraft(index + 1));
    const scripted = scriptedIdeas([cards, cards]);

    await app.close();
    app = await startTestServer({ studioProviders: scripted.providers });
    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });

    const short = await apiRequest(app.url, "/api/studio/discover/refresh?format=short", {
      method: "POST",
    });
    expect(short.status).toBe(200);

    // The long tab is a separate window: the same cards are not a repeat of
    // what the short tab showed.
    const long = await apiRequest(app.url, "/api/studio/discover/refresh?format=long", {
      method: "POST",
    });
    expect(long.status).toBe(200);
    expect(((await long.json()) as DiscoveryStateResponse).ideas).toHaveLength(6);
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
