import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import {
  buildEditPlan,
  parseEditPlanApplyRequest,
  parseEditPlanInput,
  projectFingerprint,
} from "../server/edit-plans";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT: ProjectDocumentV2 = {
  schemaVersion: 2,
  summary: "A short explainer.",
  brief: {
    topic: "Why trains are efficient",
    audience: "Curious commuters",
    goal: "Explain steel wheels",
    mode: "factual",
    format: "short",
    targetDurationSeconds: 20,
    tone: "clear",
    preset: "explainer",
    voicePreference: "warm",
    planningBudgetUsd: 0.2,
  },
  scenes: [
    {
      id: "scene-1",
      heading: "The hook",
      body: "Trains move more people with less energy.",
      visualDirection: "A train leaving a station.",
      assetIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
      onScreenText: "Steel on steel",
      durationSeconds: 8,
      approved: true,
      approvedFingerprint: "a".repeat(64),
      locks: { narration: false, visualDirection: false, onScreenText: false, duration: false },
    },
    {
      id: "scene-2",
      heading: "The reason",
      body: "Steel wheels have very little rolling resistance.",
      visualDirection: "Close-up of a wheel.",
      assetIds: [],
      onScreenText: "Less friction",
      durationSeconds: 12,
      approved: true,
      approvedFingerprint: "b".repeat(64),
      locks: { narration: false, visualDirection: false, onScreenText: false, duration: false },
    },
  ],
};

const PROJECT: ProjectRecord = {
  id: PROJECT_ID,
  projectType: "story",
  title: "Train explainer",
  schemaVersion: 2,
  version: 4,
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
  document: DOCUMENT,
};

function build(commands: Parameters<typeof buildEditPlan>[0]["commands"], ready = new Set<string>()) {
  return buildEditPlan({ projectId: PROJECT_ID, project: PROJECT, commands, readyImageIds: ready, now: 1_800_000_000_000 });
}

describe("Phase 13 scoped edit plans", () => {
  it("changes only the hook and preserves the untouched scene", () => {
    const result = build([{ type: "rewrite_hook", narration: "A train can move a city on a fraction of the energy." }]);
    expect(result.plan.canApply).toBe(true);
    expect(result.plan.affectedComponents).toContain("scene:scene-1:narration");
    expect(result.plan.preservedComponents).toContain("scene:scene-2:narration");
    expect(result.document.scenes[0].body).toBe("A train can move a city on a fraction of the energy.");
    expect(result.document.scenes[0].visualDirection).toBe(DOCUMENT.scenes[0].visualDirection);
    expect(result.document.scenes[0].approved).toBe(false);
    expect(result.document.scenes[1]).toEqual(DOCUMENT.scenes[1]);
    expect(result.plan.providerJobs.map((job) => job.kind)).toEqual(["narration", "video-render"]);
    expect(result.plan.estimatedCosts.map((cost) => cost.currency)).toEqual(["USD", "CREDITS"]);
  });

  it("reports a lock conflict and leaves the locked component unchanged", () => {
    const locked: ProjectRecord = {
      ...PROJECT,
      document: {
        ...DOCUMENT,
        scenes: DOCUMENT.scenes.map((scene, index) =>
          index === 0 ? { ...scene, locks: { ...scene.locks, narration: true } } : scene,
        ),
      },
    };
    const result = buildEditPlan({
      projectId: PROJECT_ID,
      project: locked,
      commands: [{ type: "rewrite_hook", narration: "A replacement hook." }],
      readyImageIds: new Set(),
    });
    expect(result.plan.canApply).toBe(false);
    expect(result.plan.lockConflicts).toHaveLength(1);
    expect(result.document.scenes[0].body).toBe(DOCUMENT.scenes[0].body);
    expect(result.plan.providerJobs).toEqual([]);
  });

  it("shows timing changes without touching other scenes", () => {
    const result = build([{ type: "adjust_scene_duration", sceneId: "scene-2", durationSeconds: 15 }]);
    expect(result.plan.timingChanges).toEqual([
      { sceneId: "scene-2", sceneHeading: "The reason", beforeSeconds: 12, afterSeconds: 15, deltaSeconds: 3 },
    ]);
    expect(result.document.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0)).toBe(23);
    expect(result.document.scenes[0]).toEqual(DOCUMENT.scenes[0]);
  });

  it("accepts only a ready image owned by the project", () => {
    const mediaId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    expect(() =>
      build([{ type: "replace_scene_image", sceneId: "scene-1", mediaId }]),
    ).toThrow(/not a ready image/);
    const result = build([{ type: "replace_scene_image", sceneId: "scene-1", mediaId }], new Set([mediaId]));
    expect(result.document.scenes[0].assetIds).toEqual([mediaId]);
    expect(result.document.scenes[0].visualDirection).toBe(DOCUMENT.scenes[0].visualDirection);
    expect(result.plan.affectedComponents).toContain("scene:scene-1:assets");
  });

  it("rejects duplicate component commands and unknown fields", () => {
    expect(() =>
      build([
        { type: "rewrite_scene_narration", sceneId: "scene-1", narration: "One." },
        { type: "keep_visuals_change_narration", sceneId: "scene-1", narration: "Two." },
      ]),
    ).toThrow(/same component/);
    expect(() =>
      parseEditPlanInput({ version: 1, commands: [{ type: "rewrite_hook", narration: "x", extra: true }] }),
    ).toThrow(/unknown field/);
    expect(() => parseEditPlanInput({ version: 1, commands: [] })).toThrow(/between 1/);
  });

  it("updates ad CTA only when the project carries an applied manifest", () => {
    expect(() => build([{ type: "update_cta", cta: "Book a seat" }])).toThrow(/CTA/);
    const ad: ProjectRecord = {
      ...PROJECT,
      document: {
        ...DOCUMENT,
        productAd: {
          conceptId: "concept",
          productId: "product",
          campaignId: "campaign",
          snapshotHash: "c".repeat(64),
          logoMediaId: null,
          price: 19.99,
          currency: "USD",
          aspectRatio: "16:9",
          cta: "Learn more",
        },
      },
    };
    const result = buildEditPlan({
      projectId: PROJECT_ID,
      project: ad,
      commands: [{ type: "update_cta", cta: "Book a seat" }],
      readyImageIds: new Set(),
    });
    expect(result.document.productAd?.cta).toBe("Book a seat");
    expect(result.document.scenes).toEqual(DOCUMENT.scenes);
    expect(result.plan.affectedComponents).toEqual(["productAd:cta"]);
  });

  it("fingerprints the exact base document and validates apply requests", () => {
    const first = projectFingerprint(DOCUMENT);
    const second = projectFingerprint(structuredClone(DOCUMENT));
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(projectFingerprint({ ...DOCUMENT, summary: "Changed." })).not.toBe(first);
    expect(parseEditPlanApplyRequest({ version: 4, fingerprint: first })).toEqual({
      version: 4,
      fingerprint: first,
    });
    expect(() => parseEditPlanApplyRequest({ version: 4, fingerprint: "short" })).toThrow(/fingerprint/);
  });
});
