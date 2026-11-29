import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  EditPlan,
  EditPlanApplyResponse,
  EditPlanResponse,
} from "../shared/edit-plan-contract";
import type { ProjectDocumentV2, ProjectRecord, ProjectResponse } from "../shared/project-contract";
import { USER_A, USER_B } from "./fake-supabase";
import { documentFixture, sceneFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Supabase is the local PostgREST fake; apply_edit_plan is its atomic
// stand-in. These tests never contact a provider or a hosted database.

const NARRATION = "The letter was meant for the courier.";

async function createProject(app: TestApp, document: ProjectDocumentV2 = documentFixture()): Promise<ProjectRecord> {
  const response = await apiRequest(
    app.url,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "The Late Letter", document }),
    },
    USER_A.token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as ProjectResponse).project;
}

function propose(
  app: TestApp,
  project: ProjectRecord,
  commands: EditPlan["commands"] = [
    { type: "rewrite_scene_narration", sceneId: "scene-1", narration: NARRATION },
  ],
  token = USER_A.token,
): Promise<Response> {
  return apiRequest(
    app.url,
    `/api/projects/${project.id}/edit-plans`,
    {
      method: "POST",
      body: JSON.stringify({ version: project.version, commands }),
    },
    token,
  );
}

function apply(
  app: TestApp,
  project: ProjectRecord,
  plan: EditPlan,
  body: { version: number; fingerprint: string } = {
    version: plan.baseVersion,
    fingerprint: plan.baseFingerprint,
  },
  token = USER_A.token,
): Promise<Response> {
  return apiRequest(
    app.url,
    `/api/projects/${project.id}/edit-plans/${plan.id}/apply`,
    { method: "POST", body: JSON.stringify(body) },
    token,
  );
}

async function saveProject(app: TestApp, project: ProjectRecord, document: ProjectDocumentV2): Promise<Response> {
  return apiRequest(
    app.url,
    `/api/projects/${project.id}`,
    {
      method: "PUT",
      body: JSON.stringify({ title: project.title, document, version: project.version }),
    },
    USER_A.token,
  );
}

describe("edit-plan routes", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("proposes without saving, then applies project and plan together", async () => {
    const project = await createProject(app);

    const proposed = await propose(app, project);
    expect(proposed.status).toBe(200);
    const plan = ((await proposed.json()) as EditPlanResponse).plan;
    expect(plan).toMatchObject({
      projectId: project.id,
      baseVersion: 1,
      status: "proposed",
      canApply: true,
      undoRevision: 1,
    });
    expect(plan.baseFingerprint).toHaveLength(64);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_A.token)).status).toBe(200);
    expect(app.supabase.projects[0]).toMatchObject({ version: 1 });
    expect(app.supabase.revisions).toHaveLength(1);

    const applied = await apply(app, project, plan);
    expect(applied.status).toBe(200);
    const body = (await applied.json()) as EditPlanApplyResponse;
    expect(body).toMatchObject({ ok: true, planId: plan.id, undoRevision: 1 });
    const saved = body.project as ProjectRecord;
    expect(saved.version).toBe(2);
    expect(saved.document.scenes[0]?.body).toBe(NARRATION);

    expect(app.supabase.projects[0]).toMatchObject({ version: 2 });
    expect(app.supabase.editPlans[0]).toMatchObject({
      status: "applied",
      applied_version: 2,
    });
    expect(app.supabase.revisions).toHaveLength(2);
    expect(app.supabase.revisions[1]).toMatchObject({
      revision: 2,
      document: { scenes: [{ body: NARRATION }] },
    });

    const replay = await apply(app, project, plan);
    expect(replay.status).toBe(409);
    expect(((await replay.json()) as { error?: { code?: string } }).error?.code).toBe(
      "EDIT_PLAN_ALREADY_USED",
    );
    expect(app.supabase.revisions).toHaveLength(2);
  });

  it("refuses a plan whose base version is no longer current", async () => {
    const project = await createProject(app);
    const proposed = await propose(app, project);
    const plan = ((await proposed.json()) as EditPlanResponse).plan;

    const moved = await saveProject(app, project, {
      ...project.document,
      summary: "A different summary.",
    });
    expect(moved.status).toBe(200);
    expect(app.supabase.projects[0]?.version).toBe(2);

    const response = await apply(app, project, plan);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
      "EDIT_PLAN_STALE",
    );
    expect(app.supabase.projects[0]).toMatchObject({ version: 2 });
    expect(app.supabase.editPlans[0]?.status).toBe("proposed");
    expect(app.supabase.revisions).toHaveLength(2);
  });

  it("refuses a plan that would overwrite a locked narration component", async () => {
    const locked = documentFixture({
      scenes: [
        sceneFixture({
          locks: { narration: true, visualDirection: false, onScreenText: false, duration: false },
        }),
      ],
    });
    const project = await createProject(app, locked);

    const proposed = await propose(app, project);
    expect(proposed.status).toBe(200);
    const plan = ((await proposed.json()) as EditPlanResponse).plan;
    expect(plan.canApply).toBe(false);
    expect(plan.blockedReasons.join(" ")).toContain("Unlock narration");

    const response = await apply(app, project, plan);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
      "EDIT_PLAN_LOCKED",
    );
    expect(app.supabase.projects[0]).toMatchObject({ version: 1 });
    expect(app.supabase.revisions).toHaveLength(1);
  });

  it("discards a proposed plan and refuses to apply it afterwards", async () => {
    const project = await createProject(app);
    const proposed = await propose(app, project);
    const plan = ((await proposed.json()) as EditPlanResponse).plan;

    const discarded = await apiRequest(
      app.url,
      `/api/projects/${project.id}/edit-plans/${plan.id}`,
      { method: "DELETE" },
      USER_A.token,
    );
    expect(discarded.status).toBe(200);
    expect(app.supabase.editPlans[0]?.status).toBe("discarded");

    const response = await apply(app, project, plan);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
      "EDIT_PLAN_ALREADY_USED",
    );
    expect(app.supabase.projects[0]).toMatchObject({ version: 1 });
  });

  it("rejects another account's plan and project", async () => {
    const project = await createProject(app);
    const proposed = await propose(app, project);
    const plan = ((await proposed.json()) as EditPlanResponse).plan;

    const foreignRead = await apiRequest(
      app.url,
      `/api/projects/${project.id}/edit-plans/${plan.id}`,
      {},
      USER_B.token,
    );
    expect(foreignRead.status).toBe(404);

    const foreignApply = await apply(app, project, plan, undefined, USER_B.token);
    expect(foreignApply.status).toBe(404);
    expect(app.supabase.projects[0]).toMatchObject({ version: 1 });
  });
});
