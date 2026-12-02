import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import type { LongFormEntitlementResponse, LongFormPlan } from "../shared/longform-contract";
import type { BackupBundle, TeamMember } from "../shared/studio-contract";
import { assertLongFormRenderable, type LongFormPlanData } from "../server/longform";
import { USER_A, USER_B } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

function documentFor(): ProjectDocumentV2 {
  const document = emptyDocument("story");
  document.brief.topic = "a small workshop";
  document.summary = "A test story";
  document.scenes = [
    {
      id: "scene-1",
      heading: "Opening",
      body: "A short opening about the workshop.",
      visualDirection: "A neutral desk.",
      assetIds: [],
      onScreenText: "The opening",
      durationSeconds: 20,
      approved: false,
      approvedFingerprint: null,
      locks: { narration: false, visualDirection: false, onScreenText: false, duration: false },
    },
  ];
  return document;
}

async function createProject(app: TestApp, token = USER_A.token): Promise<ProjectRecord> {
  const response = await apiRequest(
    app.url,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "Long-form fixture", document: documentFor() }),
    },
    token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

async function plan(
  app: TestApp,
  project: ProjectRecord,
  input: { chapterCount?: number; targetDurationSeconds?: number; projectVersion?: number } = {},
  token = USER_A.token,
): Promise<LongFormPlan> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/plan`,
    {
      method: "POST",
      body: JSON.stringify({
        projectVersion: input.projectVersion ?? project.version,
        chapterCount: input.chapterCount ?? 4,
        targetDurationSeconds: input.targetDurationSeconds ?? 240,
      }),
    },
    token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function approve(
  app: TestApp,
  project: ProjectRecord,
  planVersion: number,
  token = USER_A.token,
): Promise<LongFormPlan> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/approve`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
    token,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function generate(
  app: TestApp,
  project: ProjectRecord,
  chapterId: string,
  planVersion: number,
  token = USER_A.token,
): Promise<Response> {
  return apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/generate`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
    token,
  );
}

async function review(
  app: TestApp,
  project: ProjectRecord,
  chapterId: string,
  planVersion: number,
  token = USER_A.token,
): Promise<LongFormPlan> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/review`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
    token,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function assemble(
  app: TestApp,
  project: ProjectRecord,
  planVersion: number,
  token = USER_A.token,
): Promise<Response> {
  return apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/assemble`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
    token,
  );
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error?: { code?: string } }).error?.code ?? "";
}

function craftedLongFormChapter(
  index: number,
  scenes: { durationSeconds: number; heading?: string }[],
  targetDurationSeconds = scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0) || 1,
): Record<string, unknown> {
  return {
    id: `chapter-${index + 1}`,
    title: `${index + 1}. Crafted`,
    summary: "A crafted chapter.",
    targetDurationSeconds,
    status: "scripted",
    reviewed: true,
    script: "A crafted reviewed script.",
    scenes: scenes.map((scene, sceneIndex) => ({
      heading: scene.heading ?? `Beat ${sceneIndex + 1}`,
      narration: "A crafted reviewed line.",
      visualDirection: "A neutral desk.",
      onScreenText: "Beat",
      durationSeconds: scene.durationSeconds,
    })),
    generatedAt: new Date().toISOString(),
  };
}

async function exportCraftedLongForm(
  app: TestApp,
  chapters: Record<string, unknown>[],
  totalDurationSeconds: number,
): Promise<BackupBundle> {
  const project = await createProject(app);
  const stamp = new Date().toISOString();
  app.supabase.studioRecords.push({
    id: randomUUID(),
    owner_id: USER_A.id,
    kind: "long_form",
    record_key: `project-${project.id}`,
    data: {
      projectId: project.id,
      projectVersion: project.version,
      outline: "A crafted long-form plan.",
      continuityNotes: "",
      chapters,
      outlineApproved: true,
      status: "approved",
      totalDurationSeconds,
      assembledAt: null,
      manifestHash: null,
      demo: true,
      narration: null,
      renderExportId: null,
    },
    version: 1,
    created_at: stamp,
    updated_at: stamp,
  });

  const backupResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
  expect(backupResponse.status).toBe(200);
  return ((await backupResponse.json()) as { bundle: BackupBundle }).bundle;
}

async function importCraftedLongForm(
  app: TestApp,
  chapters: Record<string, unknown>[],
  totalDurationSeconds: number,
): Promise<{ project: ProjectRecord; plan: LongFormPlan }> {
  const bundle = await exportCraftedLongForm(app, chapters, totalDurationSeconds);
  const importedResponse = await apiRequest(app.url, "/api/studio/backups/import", {
    method: "POST",
    body: JSON.stringify(bundle),
  });
  expect(importedResponse.status).toBe(201);
  const imported = ((await importedResponse.json()) as { project: ProjectRecord }).project;
  const planResponse = await apiRequest(app.url, `/api/studio/projects/${imported.id}/long-form`);
  expect(planResponse.status).toBe(200);
  const plan = ((await planResponse.json()) as { plan: LongFormPlan }).plan;
  return { project: imported, plan };
}

async function expectNoLongFormArtifacts(app: TestApp, project: ProjectRecord): Promise<void> {
  const response = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
  expect(response.status).toBe(200);
  const plan = ((await response.json()) as { plan: LongFormPlan }).plan;
  expect(plan.status).toBe("approved");
  expect(plan.narration).toBeNull();
  expect(plan.render).toBeNull();
}

let subscriptionSequence = 0;

async function subscribe(
  app: TestApp,
  token: string,
  planId: "creator" | "pro",
  term: "month" | "year" = "month",
): Promise<void> {
  subscriptionSequence += 1;
  const checkout = await apiRequest(
    app.url,
    "/api/billing/checkout",
    {
      method: "POST",
      headers: { "Idempotency-Key": `longform-owner-member-${subscriptionSequence}` },
      body: JSON.stringify({ planId, term, seats: 1 }),
    },
    token,
  );
  expect(checkout.status).toBe(201);
  const body = (await checkout.json()) as { checkout: { id: string } };
  const completed = await apiRequest(
    app.url,
    `/api/billing/fake-checkout/${body.checkout.id}/complete`,
    { method: "POST" },
    token,
  );
  expect(completed.status).toBe(200);
}

async function addEditor(app: TestApp): Promise<void> {
  const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
    method: "POST",
    body: JSON.stringify({ email: USER_B.email, role: "editor" }),
  });
  expect(invite.status).toBe(201);
  const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
  const accepted = await apiRequest(
    app.url,
    "/api/studio/team/accept",
    { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
    USER_B.token,
  );
  expect(accepted.status).toBe(200);
}

async function entitlement(
  app: TestApp,
  project: ProjectRecord,
  token = USER_A.token,
): Promise<LongFormEntitlementResponse> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/entitlement`,
    {},
    token,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as LongFormEntitlementResponse;
}

function renderablePlanWithWords(words: number, word = "word"): LongFormPlanData {
  const perScene = Math.floor(words / 2);
  const narration = Array.from({ length: perScene }, () => word).join(" ");
  return {
    projectId: "project-1",
    projectVersion: 1,
    outline: "",
    continuityNotes: "",
    chapters: [
      {
        id: "chapter-1",
        title: "1. Test",
        summary: "",
        targetDurationSeconds: 300,
        status: "scripted",
        reviewed: true,
        script: `${narration}\n\n${narration}`,
        scenes: [
          { heading: "Beat 1", narration, visualDirection: "", onScreenText: "", durationSeconds: 150 },
          { heading: "Beat 2", narration, visualDirection: "", onScreenText: "", durationSeconds: 150 },
        ],
        generatedAt: null,
      },
    ],
    outlineApproved: true,
    status: "approved",
    totalDurationSeconds: 300,
    assembledAt: null,
    manifestHash: null,
    demo: true,
    narration: null,
    renderExportId: null,
  };
}

describe("fake long-form production", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("keeps a normal 300-second plan with 700 narration words renderable", () => {
    // 700 four-letter words plus spaces total 3,500 characters, below the
    // 4,500-character budget for a 300-second timeline.
    expect(() => assertLongFormRenderable(renderablePlanWithWords(700))).not.toThrow();
  });

  it("rejects 700 long words that exceed a 300-second timeline", () => {
    // 700 eighteen-letter words plus spaces total 13,300 characters, which
    // needs about 887 seconds at 15 characters per second.
    expect(() =>
      assertLongFormRenderable(renderablePlanWithWords(700, "characteristically")),
    ).toThrow(/scene timeline is 300 seconds/);
  });

  it("enforces the 4,500-character budget at the exact boundary", () => {
    // One 300-second scene gives a 300 × 15 = 4,500-character budget. The
    // comparison is inclusive at the limit and rejects the next character.
    const atBudget = renderablePlanWithWords(2);
    atBudget.chapters[0]!.script = "x".repeat(4_500);
    atBudget.chapters[0]!.scenes = [
      {
        heading: "Beat 1",
        narration: "x".repeat(4_500),
        visualDirection: "",
        onScreenText: "",
        durationSeconds: 300,
      },
    ];
    expect(() => assertLongFormRenderable(atBudget)).not.toThrow();

    const overBudget = structuredClone(atBudget);
    overBudget.chapters[0]!.script = "x".repeat(4_501);
    overBudget.chapters[0]!.scenes[0]!.narration = "x".repeat(4_501);
    expect(() => assertLongFormRenderable(overBudget)).toThrow(
      /has 4501 characters, but the scene timeline is 300 seconds and allows at most 4500 characters/,
    );
  });

  it("builds a persisted chapter outline pinned to the project version", async () => {
    const project = await createProject(app);
    const empty = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { plan: LongFormPlan | null }).plan).toBeNull();

    const stale = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      {
        method: "POST",
        body: JSON.stringify({ projectVersion: project.version + 1 }),
      },
    );
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe("LONG_FORM_STALE");

    const built = await plan(app, project, { chapterCount: 5, targetDurationSeconds: 300 });
    expect(built.status).toBe("draft");
    expect(built.chapters).toHaveLength(5);
    expect(built.chapters.reduce((sum, chapter) => sum + chapter.targetDurationSeconds, 0)).toBe(300);
    expect(built.chapters.every((chapter) => chapter.status === "planned")).toBe(true);
    expect(built.demo).toBe(true);
    expect(built.continuityNotes).toContain("workshop");
    expect(built.version).toBe(1);
    expect(built.stale).toBe(false);

    const loaded = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
    expect(loaded.status).toBe(200);
    expect(((await loaded.json()) as { plan: LongFormPlan }).plan.id).toBe(built.id);

    const invalid = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      {
        method: "POST",
        body: JSON.stringify({ projectVersion: project.version, chapterCount: 2 }),
      },
    );
    expect(invalid.status).toBe(400);
    expect(await errorCode(invalid)).toBe("INVALID_LONG_FORM_INPUT");

    const unknownField = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      {
        method: "POST",
        body: JSON.stringify({ projectVersion: project.version, provider: "real" }),
      },
    );
    expect(unknownField.status).toBe(400);
    expect(await errorCode(unknownField)).toBe("UNEXPECTED_FIELD");
  });

  it("requires outline approval and keeps chapter generation idempotent", async () => {
    const project = await createProject(app);
    const draft = await plan(app, project);

    const beforeApproval = await generate(app, project, "chapter-1", draft.version);
    expect(beforeApproval.status).toBe(409);
    expect(await errorCode(beforeApproval)).toBe("LONG_FORM_OUTLINE_NOT_APPROVED");

    const approved = await approve(app, project, draft.version);
    expect(approved.outlineApproved).toBe(true);
    expect(approved.status).toBe("approved");
    expect(approved.version).toBe(draft.version + 1);

    const conflict = await generate(app, project, "chapter-1", draft.version);
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("LONG_FORM_CONFLICT");

    const earlyReview = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/chapters/chapter-1/review`,
      { method: "POST", body: JSON.stringify({ planVersion: approved.version }) },
    );
    expect(earlyReview.status).toBe(409);
    expect(await errorCode(earlyReview)).toBe("LONG_FORM_CHAPTER_NOT_GENERATED");

    const generatedResponse = await generate(app, project, "chapter-1", approved.version);
    expect(generatedResponse.status).toBe(200);
    const generated = ((await generatedResponse.json()) as { plan: LongFormPlan }).plan;
    expect(generated.chapters[0]!.status).toBe("scripted");
    expect(generated.chapters.slice(1).every((chapter) => chapter.status === "planned")).toBe(true);
    expect(generated.chapters[0]!.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0)).toBe(
      generated.chapters[0]!.targetDurationSeconds,
    );

    const repeatedResponse = await generate(app, project, "chapter-1", generated.version);
    expect(repeatedResponse.status).toBe(200);
    const repeated = ((await repeatedResponse.json()) as { plan: LongFormPlan }).plan;
    expect(repeated.version).toBe(generated.version);
    expect(repeated.chapters[0]!.script).toBe(generated.chapters[0]!.script);
    expect(repeated.chapters[0]!.reviewed).toBe(false);

    const reviewed = await review(app, project, "chapter-1", repeated.version);
    expect(reviewed.chapters[0]!.reviewed).toBe(true);
    expect(reviewed.version).toBe(repeated.version + 1);
    const repeatedReview = await review(app, project, "chapter-1", reviewed.version);
    expect(repeatedReview.version).toBe(reviewed.version);

    const missingChapter = await generate(app, project, "chapter-99", repeatedReview.version);
    expect(missingChapter.status).toBe(404);
    expect(await errorCode(missingChapter)).toBe("LONG_FORM_CHAPTER_NOT_FOUND");

    const earlyAssembly = await assemble(app, project, repeatedReview.version);
    expect(earlyAssembly.status).toBe(409);
    expect(await errorCode(earlyAssembly)).toBe("LONG_FORM_NOT_READY");
  });

  it("assembles only after every chapter and fences a project edit", async () => {
    const project = await createProject(app);
    let current = await approve(app, project, (await plan(app, project)).version);

    for (const chapter of current.chapters) {
      const response = await generate(app, project, chapter.id, current.version);
      expect(response.status).toBe(200);
      current = ((await response.json()) as { plan: LongFormPlan }).plan;
    }
    expect(current.chapters.every((chapter) => chapter.status === "scripted")).toBe(true);

    const unverifiedAssembly = await assemble(app, project, current.version);
    expect(unverifiedAssembly.status).toBe(409);
    expect(await errorCode(unverifiedAssembly)).toBe("LONG_FORM_NOT_READY");

    for (const chapter of current.chapters) {
      current = await review(app, project, chapter.id, current.version);
    }
    expect(current.chapters.every((chapter) => chapter.reviewed)).toBe(true);

    const assembledResponse = await assemble(app, project, current.version);
    expect(assembledResponse.status).toBe(200);
    const assembled = ((await assembledResponse.json()) as { plan: LongFormPlan }).plan;
    expect(assembled.status).toBe("assembled");
    expect(assembled.assembledAt).toBeTruthy();
    expect(assembled.manifestHash).toMatch(/^[a-f0-9]{64}$/);

    const repeated = await assemble(app, project, assembled.version);
    expect(repeated.status).toBe(200);
    const repeatedPlan = ((await repeated.json()) as { plan: LongFormPlan }).plan;
    expect(repeatedPlan.version).toBe(assembled.version);
    expect(repeatedPlan.manifestHash).toBe(assembled.manifestHash);

    const changed = await apiRequest(
      app.url,
      `/api/projects/${project.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: `${project.title} changed`,
          document: project.document,
          version: project.version,
        }),
      },
    );
    expect(changed.status).toBe(200);
    const changedProject = ((await changed.json()) as { project: ProjectRecord }).project;

    const stale = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
    const stalePlan = ((await stale.json()) as { plan: LongFormPlan }).plan;
    expect(stalePlan.stale).toBe(true);
    expect(stalePlan.projectVersion).toBe(project.version);
    expect(changedProject.version).toBe(project.version + 1);

    const blocked = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/approve`,
      { method: "POST", body: JSON.stringify({ planVersion: stalePlan.version }) },
    );
    expect(blocked.status).toBe(409);
    expect(await errorCode(blocked)).toBe("LONG_FORM_STALE");
  });

  it("includes the long-form plan in a backup and restores it under a new project", async () => {
    const project = await createProject(app);
    const draft = await plan(app, project);
    const approved = await approve(app, project, draft.version);
    const generatedResponse = await generate(app, project, "chapter-1", approved.version);
    expect(generatedResponse.status).toBe(200);
    const generated = ((await generatedResponse.json()) as { plan: LongFormPlan }).plan;
    const reviewed = await review(app, project, "chapter-1", generated.version);
    expect(reviewed.chapters[0]!.reviewed).toBe(true);

    const backupResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backupResponse.status).toBe(200);
    const bundle = ((await backupResponse.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.longForm).toBeTruthy();
    expect(bundle.longForm!.chapters[0]!.reviewed).toBe(true);
    expect(bundle.longForm!.status).toBe("approved");

    const tampered = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify({
        ...bundle,
        longForm: { ...bundle.longForm!, outline: "Tampered outline" },
      }),
    });
    expect(tampered.status).toBe(400);
    expect(await errorCode(tampered)).toBe("BACKUP_CHECKSUM_MISMATCH");

    const importedResponse = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(importedResponse.status).toBe(201);
    const imported = ((await importedResponse.json()) as { project: ProjectRecord }).project;
    expect(imported.id).not.toBe(project.id);

    const restoredResponse = await apiRequest(app.url, `/api/studio/projects/${imported.id}/long-form`);
    expect(restoredResponse.status).toBe(200);
    const restored = ((await restoredResponse.json()) as { plan: LongFormPlan }).plan;
    expect(restored.projectId).toBe(imported.id);
    expect(restored.projectVersion).toBe(imported.version);
    expect(restored.chapters[0]!.reviewed).toBe(true);
    expect(restored.chapters[0]!.script).toBe(reviewed.chapters[0]!.script);
    expect(restored.status).toBe("approved");
    expect(restored.manifestHash).toBeNull();
  });

  it("clamps a long-form plan restored from a backup to the configured floor", async () => {
    // A 120-second floor proves the restore uses the deployment's configured
    // plan minimum, not the 180-second default.
    await app.close();
    app = await startTestServer({ env: { LONG_FORM_MIN_SECONDS: "120" } });
    const project = await createProject(app);
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "long_form",
      record_key: `project-${project.id}`,
      data: {
        projectId: project.id,
        projectVersion: project.version,
        outline: "A below-floor restored outline.",
        continuityNotes: "",
        chapters: [
          {
            id: "chapter-1",
            title: "1. Opening",
            summary: "A short chapter.",
            targetDurationSeconds: 30,
            status: "planned",
            reviewed: false,
            script: "",
            scenes: [],
            generatedAt: null,
          },
        ],
        outlineApproved: false,
        status: "draft",
        totalDurationSeconds: 30,
        assembledAt: null,
        manifestHash: null,
        demo: true,
        narration: null,
        renderExportId: null,
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const backupResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backupResponse.status).toBe(200);
    const bundle = ((await backupResponse.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.longForm!.totalDurationSeconds).toBe(30);

    const importedResponse = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(importedResponse.status).toBe(201);
    const imported = ((await importedResponse.json()) as { project: ProjectRecord }).project;

    const restoredResponse = await apiRequest(app.url, `/api/studio/projects/${imported.id}/long-form`);
    expect(restoredResponse.status).toBe(200);
    const restored = ((await restoredResponse.json()) as { plan: LongFormPlan }).plan;
    expect(restored.totalDurationSeconds).toBe(120);
    expect(restored.chapters).toHaveLength(1);
    // The planned chapter must fill the floor too, or its generated scenes
    // would still render a sub-floor movie.
    expect(restored.chapters[0]!.targetDurationSeconds).toBe(120);
  });

  it("restores a scripted plan's scene timeline to the configured floor", async () => {
    await app.close();
    app = await startTestServer({ env: { LONG_FORM_MIN_SECONDS: "120" } });
    const project = await createProject(app);
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "long_form",
      record_key: `project-${project.id}`,
      data: {
        projectId: project.id,
        projectVersion: project.version,
        outline: "A below-floor reviewed outline.",
        continuityNotes: "",
        chapters: [
          {
            id: "chapter-1",
            title: "1. Opening",
            summary: "A short chapter.",
            targetDurationSeconds: 30,
            status: "scripted",
            reviewed: true,
            script: "A short reviewed script.",
            scenes: [
              {
                heading: "Opening",
                narration: "One short reviewed line.",
                visualDirection: "A neutral desk.",
                onScreenText: "Opening",
                durationSeconds: 30,
              },
            ],
            generatedAt: stamp,
          },
        ],
        outlineApproved: true,
        status: "approved",
        totalDurationSeconds: 30,
        assembledAt: null,
        manifestHash: null,
        demo: true,
        narration: null,
        renderExportId: null,
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const backupResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backupResponse.status).toBe(200);
    const bundle = ((await backupResponse.json()) as { bundle: BackupBundle }).bundle;

    const importedResponse = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(importedResponse.status).toBe(201);
    const imported = ((await importedResponse.json()) as { project: ProjectRecord }).project;

    const restoredResponse = await apiRequest(app.url, `/api/studio/projects/${imported.id}/long-form`);
    expect(restoredResponse.status).toBe(200);
    const restored = ((await restoredResponse.json()) as { plan: LongFormPlan }).plan;
    expect(restored.totalDurationSeconds).toBe(120);
    expect(restored.chapters[0]!.targetDurationSeconds).toBe(120);
    expect(
      restored.chapters[0]!.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBe(120);
    expect(restored.chapters[0]!.reviewed).toBe(true);
  });

  it("clamps a crafted declared total to the 300-second maximum at the reader bound", async () => {
    // The reader accepts a declared total at its 86,400-second bound, but the
    // fixed plan maximum is stricter. The scene timeline is already 300, so
    // this also proves the boundary itself is accepted.
    const { plan: restored } = await importCraftedLongForm(
      app,
      [
        craftedLongFormChapter(0, [{ durationSeconds: 150 }], 150),
        craftedLongFormChapter(1, [{ durationSeconds: 150 }], 150),
      ],
      86_400,
    );
    expect(restored.totalDurationSeconds).toBe(300);
    expect(restored.chapters.reduce((sum, chapter) => sum + chapter.targetDurationSeconds, 0)).toBe(300);
    expect(
      restored.chapters
        .flatMap((chapter) => chapter.scenes)
        .reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBe(300);
  });

  it("rejects a restored scene timeline one second above the 300-second maximum", async () => {
    const bundle = await exportCraftedLongForm(
      app,
      [craftedLongFormChapter(0, [{ durationSeconds: 301 }], 301)],
      // A short declared total must not hide the oversized scene timeline.
      240,
    );
    // The checksum covers the project and long-form plan, not media, so this
    // valid entry must be rejected by the long-form parse before it is decoded
    // or written.
    const mediaBytes = Buffer.from([0]);
    bundle.media.push({
      id: "crafted-media",
      source: "scene-asset",
      kind: "image",
      contentType: "image/png",
      byteSize: mediaBytes.length,
      sha256: createHash("sha256").update(mediaBytes).digest("hex"),
      dataBase64: mediaBytes.toString("base64"),
      included: true,
    });
    bundle.mediaBytesIncluded = true;

    const projectsBefore = app.supabase.projects.length;
    const mediaBefore = app.supabase.media.length;
    const studioRecordsBefore = app.supabase.studioRecords.length;

    const response = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("INVALID_BACKUP");
    expect(body.error?.message).toContain("301 seconds");
    expect(body.error?.message).toContain("above the 300-second plan maximum");
    // The rejection happens before any project, media, or long-form row write.
    expect(app.supabase.projects).toHaveLength(projectsBefore);
    expect(app.supabase.media).toHaveLength(mediaBefore);
    expect(app.supabase.studioRecords).toHaveLength(studioRecordsBefore);
  });

  it("refuses to narrate a restored plan with a zero-duration scene", async () => {
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [craftedLongFormChapter(0, [{ durationSeconds: 240 }, { durationSeconds: 0 }], 240)],
      240,
    );
    const response = await assemble(app, project, restored.version);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("LONG_FORM_NOT_RENDERABLE");
    await expectNoLongFormArtifacts(app, project);
  });

  it("refuses to narrate a restored plan with an empty scripted chapter", async () => {
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        craftedLongFormChapter(0, [{ durationSeconds: 240 }], 240),
        craftedLongFormChapter(1, [], 1),
      ],
      240,
    );
    const response = await assemble(app, project, restored.version);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("LONG_FORM_NOT_RENDERABLE");
    await expectNoLongFormArtifacts(app, project);
  });

  it("refuses to narrate a restored plan above the renderer's scene limit", async () => {
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      Array.from({ length: 3 }, (_, index) =>
        craftedLongFormChapter(
          index,
          Array.from({ length: 20 }, () => ({ durationSeconds: 1 })),
          20,
        ),
      ),
      // The 60-second timeline is raised to the floor on import; the scene
      // count, not the timeline, is what must fail at assembly.
      60,
    );
    const response = await assemble(app, project, restored.version);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("LONG_FORM_NOT_RENDERABLE");
    await expectNoLongFormArtifacts(app, project);
  });

  it("refuses to assemble reviewed scenes that render below the long-form floor", async () => {
    const project = await createProject(app);
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "long_form",
      record_key: `project-${project.id}`,
      data: {
        projectId: project.id,
        projectVersion: project.version,
        outline: "A reviewed outline with a short scene timeline.",
        continuityNotes: "",
        chapters: [
          {
            id: "chapter-1",
            title: "1. Opening",
            summary: "A short chapter.",
            targetDurationSeconds: 30,
            status: "scripted",
            reviewed: true,
            script: "A short reviewed script.",
            scenes: [
              {
                heading: "Opening",
                narration: "One short reviewed line.",
                visualDirection: "A neutral desk.",
                onScreenText: "Opening",
                durationSeconds: 30,
              },
            ],
            generatedAt: stamp,
          },
        ],
        outlineApproved: true,
        status: "approved",
        // A declared total alone must not pass the gate: the renderer uses the
        // 30 seconds of scene durations above.
        totalDurationSeconds: 240,
        assembledAt: null,
        manifestHash: null,
        demo: true,
        narration: null,
        renderExportId: null,
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const response = await assemble(app, project, 1);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("LONG_FORM_BELOW_MINIMUM");
  });

  it("restores an assembled plan as reviewed content and clears the source manifest", async () => {
    const project = await createProject(app);
    let current = await approve(app, project, (await plan(app, project)).version);
    for (const chapter of current.chapters) {
      const response = await generate(app, project, chapter.id, current.version);
      expect(response.status).toBe(200);
      current = ((await response.json()) as { plan: LongFormPlan }).plan;
    }
    for (const chapter of current.chapters) {
      current = await review(app, project, chapter.id, current.version);
    }
    const assembledResponse = await assemble(app, project, current.version);
    expect(assembledResponse.status).toBe(200);
    const assembled = ((await assembledResponse.json()) as { plan: LongFormPlan }).plan;
    expect(assembled.status).toBe("assembled");
    expect(assembled.manifestHash).toMatch(/^[a-f0-9]{64}$/);

    const backupResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    const bundle = ((await backupResponse.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.longForm!.status).toBe("assembled");
    expect(bundle.longForm!.manifestHash).toBe(assembled.manifestHash);

    const importedResponse = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(importedResponse.status).toBe(201);
    const imported = ((await importedResponse.json()) as { project: ProjectRecord }).project;

    const restoredResponse = await apiRequest(app.url, `/api/studio/projects/${imported.id}/long-form`);
    const restored = ((await restoredResponse.json()) as { plan: LongFormPlan }).plan;
    expect(restored.status).toBe("approved");
    expect(restored.assembledAt).toBeNull();
    expect(restored.manifestHash).toBeNull();
    expect(restored.chapters.every((chapter) => chapter.status === "scripted" && chapter.reviewed)).toBe(true);
    expect(restored.chapters[0]!.script).toBe(assembled.chapters[0]!.script);

    const reassembledResponse = await assemble(app, imported, restored.version);
    expect(reassembledResponse.status).toBe(200);
    const reassembled = ((await reassembledResponse.json()) as { plan: LongFormPlan }).plan;
    expect(reassembled.status).toBe("assembled");
    expect(reassembled.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(reassembled.manifestHash).not.toBe(assembled.manifestHash);
  });

  it("deletes a long-form plan with its project", async () => {
    const project = await createProject(app);
    await plan(app, project);
    const key = `project-${project.id}`;
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "long_form" && record.record_key === key,
      ),
    ).toBe(true);

    const deleted = await apiRequest(app.url, `/api/projects/${project.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "long_form" && record.record_key === key,
      ),
    ).toBe(false);
  });

  it("lets a reviewer read but not edit the long-form plan", async () => {
    const project = await createProject(app);
    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: USER_B.email, role: "reviewer" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(accepted.status).toBe(200);

    const read = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form`,
      {},
      USER_B.token,
    );
    expect(read.status).toBe(200);
    expect(((await read.json()) as { plan: LongFormPlan | null }).plan).toBeNull();

    const write = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      { method: "POST", body: JSON.stringify({ projectVersion: project.version }) },
      USER_B.token,
    );
    expect(write.status).toBe(403);
  });

  it("gates a member's plan, chapter, and assembly on the project owner's Creator plan", async () => {
    const planProject = await createProject(app);
    const generateProject = await createProject(app);
    const assembleProject = await createProject(app);
    await addEditor(app);

    // Set up generation and assembly before the owner subscribes, so the
    // owner's later Creator plan is the only thing under test.
    const generateDraft = await plan(app, generateProject);
    const approved = await approve(app, generateProject, generateDraft.version);
    const assemblyDraft = await plan(app, assembleProject);
    let ready = await approve(app, assembleProject, assemblyDraft.version);
    for (const chapter of ready.chapters) {
      const generated = await generate(app, assembleProject, chapter.id, ready.version);
      expect(generated.status).toBe(200);
      ready = ((await generated.json()) as { plan: LongFormPlan }).plan;
    }
    for (const chapter of ready.chapters) {
      ready = await review(app, assembleProject, chapter.id, ready.version);
    }

    // The member has Pro; the project owner has Creator. The owner's plan must
    // win, so none of the member's long-form actions may start work.
    await subscribe(app, USER_A.token, "creator");
    await subscribe(app, USER_B.token, "pro");

    const gate = await entitlement(app, planProject, USER_B.token);
    expect(gate.callerOwnsProject).toBe(false);
    expect(gate.entitlement).toMatchObject({
      allowed: false,
      planId: "creator",
      planName: "Creator",
      reason: "creator",
    });
    const ownerGate = await entitlement(app, planProject);
    expect(ownerGate.callerOwnsProject).toBe(true);
    expect(ownerGate.entitlement).toMatchObject({ allowed: false, reason: "creator" });

    const planAttempt = await apiRequest(
      app.url,
      `/api/studio/projects/${planProject.id}/long-form/plan`,
      { method: "POST", body: JSON.stringify({ projectVersion: planProject.version }) },
      USER_B.token,
    );
    expect(planAttempt.status).toBe(403);
    expect(await errorCode(planAttempt)).toBe("BILLING_PLAN_UPGRADE_REQUIRED");

    const generateAttempt = await generate(
      app,
      generateProject,
      approved.chapters[0]!.id,
      approved.version,
      USER_B.token,
    );
    expect(generateAttempt.status).toBe(403);
    expect(await errorCode(generateAttempt)).toBe("BILLING_PLAN_UPGRADE_REQUIRED");

    const assembleAttempt = await assemble(app, assembleProject, ready.version, USER_B.token);
    expect(assembleAttempt.status).toBe(403);
    expect(await errorCode(assembleAttempt)).toBe("BILLING_PLAN_UPGRADE_REQUIRED");
    // The entitlement gate runs before the durable assembly claim, so a
    // refused request never holds the owner's lock.
    expect(
      app.supabase.jobLeaseClaims.some(
        (claim) => claim.name === `long-form-assembly:${USER_A.id}`,
      ),
    ).toBe(false);
  });

  it("uses the project owner's Pro plan for a Creator member", async () => {
    const project = await createProject(app);
    await addEditor(app);
    await subscribe(app, USER_A.token, "pro");
    await subscribe(app, USER_B.token, "creator");

    const gate = await entitlement(app, project, USER_B.token);
    expect(gate.callerOwnsProject).toBe(false);
    expect(gate.entitlement).toMatchObject({
      allowed: true,
      planId: "pro",
      planName: "Pro",
      reason: null,
    });

    // The member's own Creator plan must not block work on the owner's Pro
    // workspace: plan, chapters, review, and assembly all use the owner gate.
    const draft = await plan(app, project, {}, USER_B.token);
    let current = await approve(app, project, draft.version, USER_B.token);
    for (const chapter of current.chapters) {
      const generated = await generate(app, project, chapter.id, current.version, USER_B.token);
      expect(generated.status).toBe(200);
      current = ((await generated.json()) as { plan: LongFormPlan }).plan;
    }
    for (const chapter of current.chapters) {
      current = await review(app, project, chapter.id, current.version, USER_B.token);
    }

    const assembled = await assemble(app, project, current.version, USER_B.token);
    expect(assembled.status).toBe(200);
    const planBody = ((await assembled.json()) as { plan: LongFormPlan }).plan;
    expect(planBody.status).toBe("assembled");
  });

  it("reports an unready plan before the owner's Creator gate", async () => {
    const project = await createProject(app);
    const draft = await plan(app, project);
    const approved = await approve(app, project, draft.version);
    await subscribe(app, USER_A.token, "creator");

    const response = await assemble(app, project, approved.version);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("LONG_FORM_NOT_READY");
    expect(
      app.supabase.jobLeaseClaims.some(
        (claim) => claim.name === `long-form-assembly:${USER_A.id}`,
      ),
    ).toBe(false);
  });
});
