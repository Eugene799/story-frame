import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import type { MediaRecord } from "../shared/media-contract";
import type {
  ApiKeyCreated,
  BackupBundle,
  BrandRecipe,
  DiscoveryIdea,
  DiscoveryPreferences,
  DiscoveryStateResponse,
  FormatPlan,
  LanguageVariant,
  ProjectApproval,
  ProjectComment,
  Publication,
  PublishingAccount,
  TeamMember,
} from "../shared/studio-contract";
import { discoveryPreferencesFingerprint } from "../server/studio";
import {
  createFakeStudioProviders,
  type IdeaDraft,
  type StudioProviders,
} from "../server/fake-studio";
import { USER_A, USER_B, USER_UNVERIFIED } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

const MEMBER_EMAIL = USER_B.email;

function documentFor(): ProjectDocumentV2 {
  const document = emptyDocument("story");
  document.summary = "A test story";
  document.scenes = [
    {
      id: `scene-${randomUUID()}`,
      heading: "Opening",
      body: "A short opening about the niche.",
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

async function acceptInvite(app: TestApp, role: "admin" | "editor" | "reviewer"): Promise<TeamMember> {
  const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
    method: "POST",
    body: JSON.stringify({ email: MEMBER_EMAIL, role }),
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
  return ((await accepted.json()) as { member: TeamMember }).member;
}

async function createProject(app: TestApp, token = USER_A.token): Promise<ProjectRecord> {
  const response = await apiRequest(
    app.url,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "Studio fixture", document: documentFor() }),
    },
    token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

/**
 * Forces acceptance-time invitation cleanup to fail, leaving an active member
 * with a live token. Callers must use a fresh app with no pending failures.
 */
async function acceptInviteWithLeftoverToken(
  app: TestApp,
): Promise<{ project: ProjectRecord; member: TeamMember; invitation: TeamMember & { inviteToken: string } }> {
  app.supabase.failNextTableWrite({
    table: "studio_records",
    method: "DELETE",
    kind: "invitation",
    count: 1,
  });
  const project = await createProject(app);
  const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
    method: "POST",
    body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
  });
  expect(invite.status).toBe(201);
  const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
  const accepted = await apiRequest(
    app.url,
    "/api/studio/team/accept",
    { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
    USER_B.token,
  );
  expect(accepted.status).toBe(503);
  expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);
  const team = (await (await apiRequest(app.url, "/api/studio/team")).json()) as { members: TeamMember[] };
  const member = team.members.find((entry) => entry.email === MEMBER_EMAIL && entry.status === "active");
  expect(member).toBeTruthy();
  return { project, member: member!, invitation };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120, 7)]);

interface MediaInitiateResponse {
  media: MediaRecord;
  upload: { url: string; method: "PUT"; headers: Record<string, string> };
}

async function uploadImage(
  app: TestApp,
  projectId: string,
  token = USER_A.token,
  bytes = PNG,
): Promise<MediaRecord> {
  const initiated = await apiRequest(
    app.url,
    `/api/projects/${projectId}/media`,
    {
      method: "POST",
      body: JSON.stringify({ kind: "image", contentType: "image/png", byteSize: bytes.length }),
    },
    token,
  );
  expect(initiated.status).toBe(201);
  const ticket = (await initiated.json()) as MediaInitiateResponse;
  const put = await fetch(ticket.upload.url, {
    method: "PUT",
    headers: ticket.upload.headers,
    body: new Uint8Array(bytes),
  });
  expect(put.status).toBe(200);
  const completed = await apiRequest(
    app.url,
    `/api/projects/${projectId}/media/${ticket.media.id}/complete`,
    { method: "POST" },
    token,
  );
  expect(completed.status).toBe(200);
  return ((await completed.json()) as { media: MediaRecord }).media;
}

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

describe("studio fake expansion", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("persists discovery preferences and labels all demo evidence and ideas", async () => {
    const empty = await apiRequest(app.url, "/api/studio/discover");
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as DiscoveryStateResponse).needsPreferences).toBe(true);

    const saved = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(saved.status).toBe(200);

    const waiting = await apiRequest(app.url, "/api/studio/discover");
    expect(waiting.status).toBe(200);
    const waitingState = (await waiting.json()) as DiscoveryStateResponse;
    expect(waitingState.needsBatch).toBe(true);
    expect(waitingState.ideas).toHaveLength(0);
    expect(waitingState.evidence).toHaveLength(0);
    // GET is read-only: no batch exists until the refresh route runs.
    expect(app.supabase.studioRecords.filter((record) => record.kind === "idea_batch")).toHaveLength(0);

    const discovered = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(discovered.status).toBe(200);
    const state = (await discovered.json()) as DiscoveryStateResponse;
    expect(state.needsBatch).toBe(false);
    expect(state.demo).toBe(true);
    expect(state.quota).toMatchObject({ status: "demo", canRefresh: true, reason: "demo" });
    expect(state.needsPreferences).toBe(false);
    expect(state.ideas).toHaveLength(6);
    expect(state.evidence.length).toBeGreaterThan(0);
    expect(state.evidence.every((evidence) => evidence.demo && evidence.provider === "fake-demo")).toBe(true);
    expect(state.ideas.every((idea) => idea.demo && idea.evidenceClass === "demo")).toBe(true);
    expect(state.ideas[0].evidenceIds.every((id) => state.evidence.some((evidence) => evidence.id === id))).toBe(true);

    const other = await apiRequest(app.url, "/api/studio/discover", {}, USER_B.token);
    expect(((await other.json()) as DiscoveryStateResponse).needsPreferences).toBe(true);

    const changed = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify({ ...PREFERENCES, niche: "home espresso" }),
    });
    expect(changed.status).toBe(200);
    const waitingForChange = await apiRequest(app.url, "/api/studio/discover");
    const waitingForChangeState = (await waitingForChange.json()) as DiscoveryStateResponse;
    expect(waitingForChangeState.needsBatch).toBe(true);
    expect(waitingForChangeState.preferences?.niche).toBe("home espresso");
    expect(waitingForChangeState.ideas).toHaveLength(0);
    expect(app.supabase.studioRecords.filter((record) => record.kind === "idea_batch")).toHaveLength(1);

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    const refreshedState = (await refreshed.json()) as DiscoveryStateResponse;
    expect(refreshedState.preferences?.niche).toBe("home espresso");
    expect(refreshedState.ideas[0].title).toContain("home espresso");
    expect(app.supabase.studioRecords.filter((record) => record.kind === "idea_batch")).toHaveLength(2);
  });

  it("requires short-form ideas to be at least 60 seconds", async () => {
    const tooShort = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify({ ...PREFERENCES, shortFormDurationSeconds: 59 }),
    });
    expect(tooShort.status).toBe(400);

    const exact = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify({ ...PREFERENCES, shortFormDurationSeconds: 60 }),
    });
    expect(exact.status).toBe(200);
    const body = (await exact.json()) as { preferences: DiscoveryPreferences };
    expect(body.preferences.shortFormDurationSeconds).toBe(60);
  });

  it("caps a short-form preference at the 60-second movie limit", async () => {
    const tooLong = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify({ ...PREFERENCES, shortFormDurationSeconds: 61 }),
    });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toMatchObject({
      ok: false,
      error: { code: "INVALID_STUDIO_INPUT" },
    });
  });

  it("loads a stored 45-second preference as the 60-second floor", async () => {
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "preference",
      record_key: "default",
      data: { preferences: { ...PREFERENCES, shortFormDurationSeconds: 45 } },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const loaded = await apiRequest(app.url, "/api/studio/preferences");
    expect(loaded.status).toBe(200);
    const body = (await loaded.json()) as { preferences: DiscoveryPreferences };
    expect(body.preferences.shortFormDurationSeconds).toBe(60);

    const discover = await apiRequest(app.url, "/api/studio/discover");
    expect(discover.status).toBe(200);
    const state = (await discover.json()) as DiscoveryStateResponse;
    expect(state.preferences?.shortFormDurationSeconds).toBe(60);

    // Reading must not rewrite the legacy row; the first write persists 60.
    const stored = app.supabase.studioRecords.find((record) => record.kind === "preference");
    const storedPreferences = (stored!.data as { preferences: DiscoveryPreferences }).preferences;
    expect(storedPreferences.shortFormDurationSeconds).toBe(45);
  });

  it("loads a stored 180-second preference as the 60-second cap", async () => {
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "preference",
      record_key: "default",
      data: { preferences: { ...PREFERENCES, shortFormDurationSeconds: 180 } },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const loaded = await apiRequest(app.url, "/api/studio/preferences");
    expect(loaded.status).toBe(200);
    const body = (await loaded.json()) as { preferences: DiscoveryPreferences };
    expect(body.preferences.shortFormDurationSeconds).toBe(60);

    // Reading must not rewrite the stored row either.
    const stored = app.supabase.studioRecords.find((record) => record.kind === "preference");
    const storedPreferences = (stored!.data as { preferences: DiscoveryPreferences }).preferences;
    expect(storedPreferences.shortFormDurationSeconds).toBe(180);
  });

  it("does not present a complete legacy batch generated below the 60-second floor", async () => {
    const stamp = new Date().toISOString();
    const legacyPreferences = { ...PREFERENCES, shortFormDurationSeconds: 45 };
    const evidenceId = `legacy-evidence-${randomUUID()}`;
    const ideaId = randomUUID();
    app.supabase.studioRecords.push(
      {
        id: randomUUID(),
        owner_id: USER_A.id,
        kind: "preference",
        record_key: "default",
        data: { preferences: legacyPreferences },
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      },
      {
        id: randomUUID(),
        owner_id: USER_A.id,
        kind: "idea_batch",
        record_key: "legacy-45-batch",
        data: {
          id: "legacy-45-batch",
          format: "short",
          preferencesFingerprint: discoveryPreferencesFingerprint(legacyPreferences),
          createdAt: stamp,
          stale: false,
        },
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      },
      {
        id: randomUUID(),
        owner_id: USER_A.id,
        kind: "evidence",
        record_key: evidenceId,
        data: {
          id: evidenceId,
          provider: "fake-demo",
          sourceUrl: "https://example.test/legacy-45",
          sourceId: "legacy-45-source",
          title: "Legacy 45-second evidence",
          publishedAt: stamp,
          retrievedAt: stamp,
          region: "US",
          language: "en",
          metrics: { views: 1000 },
          metricObservedAt: stamp,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          demo: true,
        },
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      },
      {
        id: ideaId,
        owner_id: USER_A.id,
        kind: "idea",
        record_key: ideaId,
        data: {
          id: ideaId,
          batchId: "legacy-45-batch",
          format: "short",
          index: 0,
          state: "new",
          projectId: null,
          createdAt: stamp,
          title: "Legacy 45-second idea",
          hook: "A legacy hook",
          angle: "A legacy angle",
          audienceFit: "returning viewers",
          durationSeconds: 45,
          contentGoal: "educate",
          prompt: "Make a legacy card.",
          outline: ["Open", "Middle", "Close"],
          evidenceIds: [evidenceId],
          evidenceClass: "demo",
          demo: true,
          limitations: ["demo evidence"],
        },
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      },
    );

    const discover = await apiRequest(app.url, "/api/studio/discover");
    expect(discover.status).toBe(200);
    const state = (await discover.json()) as DiscoveryStateResponse;
    expect(state.preferences?.shortFormDurationSeconds).toBe(60);
    expect(state.needsBatch).toBe(true);
    expect(state.ideas).toHaveLength(0);
    expect(state.evidence).toHaveLength(0);
    expect(state.ideas.some((idea) => idea.id === ideaId)).toBe(false);

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(refreshed.status).toBe(200);
    const refreshedState = (await refreshed.json()) as DiscoveryStateResponse;
    expect(refreshedState.ideas.length).toBeGreaterThan(0);
    expect(refreshedState.ideas.some((idea) => idea.id === ideaId)).toBe(false);
    expect(app.supabase.studioRecords.some((record) => record.record_key === "legacy-45-batch")).toBe(true);
    expect(app.supabase.studioRecords.some((record) => record.record_key === ideaId)).toBe(true);
    expect(app.supabase.studioRecords.some((record) => record.record_key === evidenceId)).toBe(true);
  });

  it("returns an explicit null audience fit when a stored card has none", async () => {
    const stamp = new Date().toISOString();
    const withFit = randomUUID();
    const withoutFit = randomUUID();
    const ideaRow = (id: string, title: string, extra: Record<string, unknown>) => ({
      id,
      owner_id: USER_A.id,
      kind: "idea",
      record_key: id,
      data: {
        id,
        batchId: "audience-fit-batch",
        format: "short",
        index: 0,
        state: "saved",
        projectId: null,
        createdAt: stamp,
        title,
        hook: "Hook",
        angle: "Angle",
        durationSeconds: 30,
        contentGoal: "educate",
        prompt: "Prompt",
        outline: ["One"],
        evidenceIds: [],
        evidenceClass: "none",
        demo: true,
        limitations: [],
        ...extra,
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });
    app.supabase.studioRecords.push(
      ideaRow(withFit, "Card with audience fit", { audienceFit: "returning viewers" }),
      // Legacy rows can predate the field entirely; the API must still answer
      // with a shape the contract describes.
      ideaRow(withoutFit, "Card without audience fit", {}),
    );

    const response = await apiRequest(app.url, "/api/studio/ideas");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ideas: DiscoveryIdea[] };
    expect(body.ideas.find((idea) => idea.id === withFit)?.audienceFit).toBe("returning viewers");
    const bare = body.ideas.find((idea) => idea.id === withoutFit);
    expect(bare).toBeDefined();
    expect(bare?.audienceFit).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(bare, "audienceFit")).toBe(true);
  });

  it("applies the 60-second floor to new short-form projects only", async () => {
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "preference",
      record_key: "default",
      data: { preferences: PREFERENCES },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const seedIdea = (
      format: "short" | "long" | undefined,
      durationSeconds: number,
      title: string,
    ): string => {
      const id = randomUUID();
      app.supabase.studioRecords.push({
        id,
        owner_id: USER_A.id,
        kind: "idea",
        record_key: id,
        data: {
          id,
          batchId: `batch-${id}`,
          ...(format ? { format } : {}),
          index: 0,
          state: "new",
          projectId: null,
          createdAt: stamp,
          title,
          hook: "Hook",
          angle: "Angle",
          audienceFit: "",
          durationSeconds,
          contentGoal: "educate",
          prompt: "Prompt",
          outline: ["One", "Two", "Three"],
          evidenceIds: [],
          evidenceClass: "none",
          demo: true,
          limitations: [],
        },
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      });
      return id;
    };

    const shortId = seedIdea("short", 45, "Legacy short idea");
    const shortResponse = await apiRequest(app.url, `/api/studio/ideas/${shortId}/project`, { method: "POST" });
    expect(shortResponse.status).toBe(201);
    const shortProject = ((await shortResponse.json()) as { project: ProjectRecord }).project;
    expect(shortProject.document.brief.format).toBe("short");
    expect(shortProject.document.brief.targetDurationSeconds).toBe(60);
    expect(
      shortProject.document.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBeCloseTo(60, 5);

    // A short idea created on a wider plan is clamped instead of producing a
    // project whose brief the render gate would refuse.
    const cappedId = seedIdea("short", 120, "Over-cap short idea");
    const cappedResponse = await apiRequest(app.url, `/api/studio/ideas/${cappedId}/project`, { method: "POST" });
    expect(cappedResponse.status).toBe(201);
    const cappedProject = ((await cappedResponse.json()) as { project: ProjectRecord }).project;
    expect(cappedProject.document.brief).toMatchObject({ format: "short", targetDurationSeconds: 60 });
    expect(
      cappedProject.document.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBeCloseTo(60, 5);

    const legacyId = seedIdea(undefined, 45, "Unmarked legacy idea");
    const legacyResponse = await apiRequest(app.url, `/api/studio/ideas/${legacyId}/project`, { method: "POST" });
    expect(legacyResponse.status).toBe(201);
    const legacyProject = ((await legacyResponse.json()) as { project: ProjectRecord }).project;
    expect(legacyProject.document.brief.format).toBe("short");
    expect(legacyProject.document.brief.targetDurationSeconds).toBe(60);

    const longId = seedIdea("long", 120, "Long idea");
    const longResponse = await apiRequest(app.url, `/api/studio/ideas/${longId}/project`, { method: "POST" });
    expect(longResponse.status).toBe(201);
    const longProject = ((await longResponse.json()) as { project: ProjectRecord }).project;
    expect(longProject.document.brief.format).toBe("long");
    expect(longProject.document.brief.targetDurationSeconds).toBe(120);
  });

  it("creates the project from the reviewed summary and refuses an empty outline", async () => {
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: randomUUID(),
      owner_id: USER_A.id,
      kind: "preference",
      record_key: "default",
      data: { preferences: PREFERENCES },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });
    const ideaId = randomUUID();
    app.supabase.studioRecords.push({
      id: ideaId,
      owner_id: USER_A.id,
      kind: "idea",
      record_key: ideaId,
      data: {
        id: ideaId,
        batchId: `batch-${ideaId}`,
        format: "short",
        index: 0,
        state: "new",
        projectId: null,
        createdAt: stamp,
        title: "Original card title",
        hook: "Original hook",
        angle: "Original angle",
        audienceFit: "",
        durationSeconds: 45,
        contentGoal: "educate",
        prompt: "Prompt",
        outline: ["Original one", "Original two"],
        evidenceIds: [],
        evidenceClass: "none",
        demo: true,
        limitations: [],
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    const draft = {
      title: "Reviewed project",
      topic: "Reviewed topic",
      audience: "returning viewers",
      goal: "entertain",
      tone: "warm",
      durationSeconds: 60,
      summary: "An edited summary.",
      outline: ["First beat", "Second beat", "Third beat"],
    };

    const emptyOutline = await apiRequest(app.url, `/api/studio/ideas/${ideaId}/project`, {
      method: "POST",
      body: JSON.stringify({ ...draft, outline: [] }),
    });
    expect(emptyOutline.status).toBe(422);
    expect(await emptyOutline.json()).toMatchObject({ error: { code: "IDEA_OUTLINE_MISSING" } });
    const projectsBefore = (await (await apiRequest(app.url, "/api/projects")).json()) as {
      projects: unknown[];
    };
    expect(projectsBefore.projects).toHaveLength(0);

    const response = await apiRequest(app.url, `/api/studio/ideas/${ideaId}/project`, {
      method: "POST",
      body: JSON.stringify(draft),
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { project: ProjectRecord; idea: DiscoveryIdea };
    expect(created.project.title).toBe("Reviewed project");
    expect(created.project.document.summary).toBe("An edited summary.");
    expect(created.project.document.brief).toMatchObject({
      topic: "Reviewed topic",
      audience: "returning viewers",
      goal: "entertain",
      tone: "warm",
      format: "short",
      targetDurationSeconds: 60,
      mode: "factual",
    });
    expect(created.project.document.scenes.map((scene) => scene.body)).toEqual([
      "First beat",
      "Second beat",
      "Third beat",
    ]);
    expect(
      created.project.document.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBeCloseTo(60, 5);
    expect(created.idea).toMatchObject({ state: "used", projectId: created.project.id });
    // The accepted summary shapes the project; the stored card keeps its own
    // fields so its provenance stays intact.
    expect(created.idea.title).toBe("Original card title");
  });

  it("floors a long-form template at the store boundary", async () => {
    const id = randomUUID();
    const stamp = new Date().toISOString();
    const document = emptyDocument("story", "long");
    document.brief.targetDurationSeconds = 30;
    app.supabase.studioRecords.push({
      id,
      owner_id: USER_A.id,
      kind: "template",
      record_key: id,
      data: {
        name: "Below-floor long template",
        projectType: "story",
        document,
        sceneCount: 0,
      },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });

    // The template route copies this raw document into a new project without
    // the HTTP project parser, so only the store boundary can enforce the floor.
    const applied = await apiRequest(app.url, `/api/studio/templates/${id}/apply`, { method: "POST" });
    expect(applied.status).toBe(201);
    const project = ((await applied.json()) as { project: ProjectRecord }).project;
    expect(project.document.brief).toMatchObject({ format: "long", targetDurationSeconds: 120 });
    expect(app.supabase.projects[0].document).toMatchObject({
      brief: { format: "long", targetDurationSeconds: 120 },
    });
  });

  it("advances a template revision when it is refreshed from an edited project", async () => {
    const project = await createProject(app);
    const source = app.supabase.projects.find((row) => row.id === project.id)!;
    const privateAssetId = randomUUID();
    (source.document as ProjectDocumentV2).scenes[0].assetIds = [privateAssetId];
    const created = await apiRequest(app.url, "/api/studio/templates", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, name: "Versioned opening" }),
    });
    expect(created.status).toBe(201);
    const first = ((await created.json()) as {
      template: {
        id: string;
        version: number;
        sceneCount: number;
        placeholderAssetSlots: { sceneId: string; sceneHeading: string; count: number }[];
      };
    }).template;
    expect(first).toMatchObject({ version: 1, sceneCount: 1 });
    const firstStored = app.supabase.studioRecords.find((row) => row.id === first.id)!;
    const firstDocument = (firstStored.data as { document: ProjectDocumentV2 }).document;
    expect(first.placeholderAssetSlots).toEqual([
      { sceneId: firstDocument.scenes[0].id, sceneHeading: "Opening", count: 1 },
    ]);
    expect(first.placeholderAssetSlots[0].sceneId).not.toBe(project.document.scenes[0].id);

    // A row captured before versioning existed still reads as revision 1.
    const legacyId = randomUUID();
    const stamp = new Date().toISOString();
    app.supabase.studioRecords.push({
      id: legacyId,
      owner_id: USER_A.id,
      kind: "template",
      record_key: legacyId,
      data: { name: "Legacy template", projectType: "story", document: documentFor(), sceneCount: 1 },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });
    const listed = ((await (
      await apiRequest(app.url, "/api/studio/templates")
    ).json()) as {
      templates: { id: string; version: number; placeholderAssetSlots: unknown[] }[];
    }).templates;
    const legacy = listed.find((row) => row.id === legacyId);
    expect(legacy?.version).toBe(1);
    expect(legacy?.placeholderAssetSlots).toEqual([]);

    // A second two-scene project becomes the refreshed snapshot source.
    const twoScenes = documentFor();
    twoScenes.scenes.push({
      ...documentFor().scenes[0],
      id: `scene-${randomUUID()}`,
      heading: "Second beat",
    });
    const secondSource = await apiRequest(app.url, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "Second source", document: twoScenes }),
    });
    expect(secondSource.status).toBe(201);
    const secondProject = ((await secondSource.json()) as { project: ProjectRecord }).project;
    const secondRow = app.supabase.projects.find((row) => row.id === secondProject.id)!;
    const secondAssets = [randomUUID(), randomUUID()];
    (secondRow.document as ProjectDocumentV2).scenes[1].assetIds = secondAssets;

    const refreshed = await apiRequest(app.url, `/api/studio/templates/${first.id}`, {
      method: "PUT",
      body: JSON.stringify({ projectId: secondProject.id }),
    });
    expect(refreshed.status).toBe(200);
    const second = ((await refreshed.json()) as {
      template: {
        id: string;
        version: number;
        sceneCount: number;
        placeholderAssetSlots: { sceneId: string; sceneHeading: string; count: number }[];
      };
    }).template;
    expect(second).toMatchObject({ id: first.id, version: 2, sceneCount: 2 });

    // The stored snapshot keeps no private asset id, records the revision, and
    // points each slot at its own scene rather than at the source project's.
    const stored = app.supabase.studioRecords.find((row) => row.id === first.id)!;
    const storedDocument = (stored.data as { document: ProjectDocumentV2 }).document;
    expect(JSON.stringify(stored.data)).not.toContain(privateAssetId);
    for (const assetId of secondAssets) expect(JSON.stringify(stored.data)).not.toContain(assetId);
    expect((stored.data as { version: number }).version).toBe(2);
    expect(second.placeholderAssetSlots).toEqual([
      { sceneId: storedDocument.scenes[1].id, sceneHeading: "Second beat", count: 2 },
    ]);

    const applied = await apiRequest(app.url, `/api/studio/templates/${first.id}/apply`, { method: "POST" });
    expect(applied.status).toBe(201);
    const appliedProject = ((await applied.json()) as { project: ProjectRecord }).project;
    expect(appliedProject.id).not.toBe(project.id);
    expect(appliedProject.document.scenes).toHaveLength(2);
    expect(appliedProject.document.scenes.every((scene) => scene.assetIds.length === 0)).toBe(true);
    const sourceIds = new Set([
      ...secondProject.document.scenes.map((scene) => scene.id),
      ...storedDocument.scenes.map((scene) => scene.id),
    ]);
    expect(appliedProject.document.scenes.some((scene) => sourceIds.has(scene.id))).toBe(false);
  });

  it("marks each applied template scene with the media slots it must fill", async () => {
    const document = documentFor();
    document.scenes.push({
      ...document.scenes[0],
      id: `scene-${randomUUID()}`,
      heading: "Second beat",
      assetIds: [],
    });
    const created = await apiRequest(app.url, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "Two-scene source", document }),
    });
    expect(created.status).toBe(201);
    const project = ((await created.json()) as { project: ProjectRecord }).project;
    const row = app.supabase.projects.find((entry) => entry.id === project.id)!;
    const assets = [randomUUID(), randomUUID(), randomUUID()];
    (row.document as ProjectDocumentV2).scenes[0].assetIds = [assets[0]];
    (row.document as ProjectDocumentV2).scenes[1].assetIds = [assets[1], assets[2]];

    const captured = await apiRequest(app.url, "/api/studio/templates", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, name: "Two-scene template" }),
    });
    expect(captured.status).toBe(201);
    const template = ((await captured.json()) as { template: { id: string } }).template;

    const applied = await apiRequest(app.url, `/api/studio/templates/${template.id}/apply`, { method: "POST" });
    expect(applied.status).toBe(201);
    const appliedProject = ((await applied.json()) as { project: ProjectRecord }).project;
    expect(appliedProject.document.scenes.map((scene) => scene.placeholderAssetCount)).toEqual([1, 2]);
    expect(appliedProject.document.scenes.every((scene) => scene.assetIds.length === 0)).toBe(true);

    // A normal edit sends the document back through the strict parser; the
    // per-scene slots must survive so the project keeps showing what is missing.
    const edited = {
      ...appliedProject.document,
      scenes: appliedProject.document.scenes.map((scene, index) =>
        index === 0 ? { ...scene, body: "Revised first beat" } : scene,
      ),
    };
    const updated = await apiRequest(app.url, `/api/projects/${appliedProject.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: appliedProject.title,
        document: edited,
        version: appliedProject.version,
      }),
    });
    expect(updated.status).toBe(200);
    const saved = ((await updated.json()) as { project: ProjectRecord }).project;
    expect(saved.document.scenes[0].body).toBe("Revised first beat");
    expect(saved.document.scenes.map((scene) => scene.placeholderAssetCount)).toEqual([1, 2]);
  });

  it("refuses to refresh a template owned by another account", async () => {
    const project = await createProject(app);
    const created = await apiRequest(app.url, "/api/studio/templates", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, name: "Owner template" }),
    });
    expect(created.status).toBe(201);
    const template = ((await created.json()) as { template: { id: string } }).template;
    const otherProject = await createProject(app, USER_B.token);
    const attempt = await apiRequest(
      app.url,
      `/api/studio/templates/${template.id}`,
      { method: "PUT", body: JSON.stringify({ projectId: otherProject.id }) },
      USER_B.token,
    );
    expect(attempt.status).toBe(404);
    expect(((await attempt.json()) as { error: { code: string } }).error.code).toBe("TEMPLATE_NOT_FOUND");
  });

  it("supports feedback, replacement, saving, and project creation from an idea", async () => {
    // The deterministic fake offers two distinct sets, so the replacement (its
    // third idea call) gets a scripted fresh card that the dedupe accepts.
    const base = createFakeStudioProviders();
    let ideaCalls = 0;
    const replacementDrafts: IdeaDraft[] = Array.from({ length: 6 }, (_, index) => ({
      title: `A fresh replacement direction ${index + 1}`,
      hook: "A direct opening for the replacement.",
      angle: `Replacement angle ${index + 1} explains a distinct trade-off.`,
      audienceFit: "For first-time buyers in the same region.",
      durationSeconds: 60,
      contentGoal: "educate",
      prompt: "Make a short video about the replacement direction.",
      outline: ["Open with the question.", "Show one bounded test.", "Close with a next step."],
      evidenceIds: [],
      evidenceClass: "demo",
      demo: true,
      limitations: ["Demo content: no live trend provider was queried."],
    }));
    const providers: StudioProviders = {
      ...base,
      ideas: async (input) => {
        ideaCalls += 1;
        if (ideaCalls < 3) return base.ideas(input);
        const evidenceIds = input.evidence.slice(0, 2).map((item) => item.id);
        return replacementDrafts.map((item) => ({ ...item, evidenceIds }));
      },
    };
    await app.close();
    app = await startTestServer({ studioProviders: providers });

    await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    const discovered = (await (
      await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" })
    ).json()) as DiscoveryStateResponse;
    const idea = discovered.ideas[0];

    const saved = await apiRequest(app.url, `/api/studio/ideas/${idea.id}/feedback`, {
      method: "POST",
      body: JSON.stringify({ action: "save" }),
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { idea: DiscoveryIdea }).idea.state).toBe("saved");

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh", { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as DiscoveryStateResponse).ideas).toHaveLength(6);

    const replace = await apiRequest(app.url, `/api/studio/ideas/${idea.id}/replace`, { method: "POST" });
    expect(replace.status).toBe(200);
    const replacement = ((await replace.json()) as { idea: DiscoveryIdea }).idea;
    expect(replacement.id).not.toBe(idea.id);
    expect(replacement.title).toBe("A fresh replacement direction 1");

    const project = await apiRequest(app.url, `/api/studio/ideas/${replacement.id}/project`, { method: "POST" });
    expect(project.status).toBe(201);
    const created = (await project.json()) as { project: ProjectRecord; idea: DiscoveryIdea };
    expect(created.project.document.brief.topic).toBe(replacement.title);
    expect(created.project.document.scenes.length).toBeGreaterThan(0);
    expect(created.idea.state).toBe("used");
    expect(created.idea.projectId).toBe(created.project.id);

    const dismissed = await apiRequest(app.url, `/api/studio/ideas/${replacement.id}/feedback`, {
      method: "POST",
      body: JSON.stringify({ action: "not_relevant" }),
    });
    expect(((await dismissed.json()) as { idea: DiscoveryIdea }).idea.state).toBe("dismissed");
  });

  it("covers brands, backups, formats, and language variants", async () => {
    const project = await createProject(app);
    const projectRow = app.supabase.projects.find((row) => row.id === project.id)!;
    const storedDocument = projectRow.document as ProjectDocumentV2;
    storedDocument.scenes[0].assetIds = ["private-asset-1"];
    const brand = await apiRequest(app.url, "/api/studio/brands", {
      method: "POST",
      body: JSON.stringify({
        name: "House style",
        colors: { background: "#111111", foreground: "#ffffff", accent: "#ff9900" },
        fonts: { heading: "Inter", body: "Inter" },
        pacing: "balanced",
      }),
    });
    expect(brand.status).toBe(201);
    const recipe = ((await brand.json()) as { brand: BrandRecipe }).brand;
    expect(recipe.name).toBe("House style");
    expect(recipe.colors.accent).toBe("#ff9900");

    const backup = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backup.status).toBe(200);
    const bundle = ((await backup.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.media.some((item) => item.id === "private-asset-1")).toBe(true);
    expect(bundle.mediaBytesIncluded).toBe(false);
    expect(bundle.checksum).toHaveLength(64);

    const imported = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(imported.status).toBe(201);
    const importedBody = (await imported.json()) as { project: ProjectRecord; warnings: string[] };
    const importedProject = importedBody.project;
    expect(importedProject.id).not.toBe(project.id);
    expect(importedProject.title).toBe(project.title);
    expect(importedBody.warnings.join(" ")).toContain("private-asset-1");
    expect(importedProject.document.scenes[0].assetIds).toEqual([]);

    const tampered = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify({ ...bundle, checksum: "0".repeat(64) }),
    });
    expect(tampered.status).toBe(400);
    expect(((await tampered.json()) as { error: { code: string } }).error.code).toBe("BACKUP_CHECKSUM_MISMATCH");

    const format = await apiRequest(app.url, `/api/studio/projects/${project.id}/formats`, {
      method: "POST",
      body: JSON.stringify({ format: "square" }),
    });
    expect(format.status).toBe(201);
    const plan = ((await format.json()) as { format: FormatPlan }).format;
    expect(plan.aspectRatio).toBe("1:1");
    expect(plan.scenePlans).toHaveLength(1);

    const language = await apiRequest(app.url, `/api/studio/projects/${project.id}/languages`, {
      method: "POST",
      body: JSON.stringify({ language: "fr", glossary: ["home coffee"] }),
    });
    expect(language.status).toBe(201);
    const variant = ((await language.json()) as { variant: LanguageVariant }).variant;
    expect(variant.originalPreserved).toBe(true);
    expect(variant.scenes[0].text).toContain("[Français");
    expect(variant.glossary).toContain("home coffee");
  });

  it("imports a pre-long-form backup with its project-only checksum", async () => {
    // Fixed fixture: a schema-1 export from before longForm was added. The
    // checksum deliberately covers the project payload alone.
    const legacyBundle = {
      schemaVersion: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      checksum: "45ad7e9b5ae1e50500b82d63a4f517ead0b48ce50303684bca8952cfa169c8c1",
      appVersion: "storyframe-fake-0",
      project: {
        title: "Legacy backup",
        projectType: "story",
        schemaVersion: 2,
        document: {
          schemaVersion: 2,
          summary: "Imported from before long-form plans existed.",
          brief: {
            topic: "",
            audience: "",
            goal: "",
            mode: "fiction",
            targetDurationSeconds: 60,
            tone: "Warm",
            preset: "Story short",
            voicePreference: "warm",
            planningBudgetUsd: 0,
          },
          scenes: [],
        },
      },
      media: [],
      mediaBytesIncluded: true,
      warnings: [],
    } as unknown as BackupBundle;

    const imported = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(legacyBundle),
    });
    expect(imported.status).toBe(201);
    const project = ((await imported.json()) as { project: ProjectRecord }).project;
    expect(project.title).toBe("Legacy backup");
    expect(project.document.scenes).toEqual([]);

    const planResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
    expect(planResponse.status).toBe(200);
    expect(((await planResponse.json()) as { plan: unknown }).plan).toBeNull();
  });

  it("includes referenced media bytes in a backup and restores them with the project", async () => {
    const project = await createProject(app);
    const media = await uploadImage(app, project.id);
    const document = structuredClone(project.document);
    document.scenes[0].assetIds = [media.id];
    const saved = await apiRequest(app.url, `/api/projects/${project.id}`, {
      method: "PUT",
      body: JSON.stringify({ title: project.title, document, version: project.version }),
    });
    expect(saved.status).toBe(200);

    const backup = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backup.status).toBe(200);
    const bundle = ((await backup.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.mediaBytesIncluded).toBe(true);
    const entry = bundle.media.find((item) => item.id === media.id)!;
    expect(entry.included).toBe(true);
    expect(entry.contentType).toBe("image/png");
    expect(entry.byteSize).toBe(PNG.length);
    expect(Buffer.from(entry.dataBase64!, "base64")).toEqual(PNG);

    const imported = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(imported.status).toBe(201);
    const importedProject = ((await imported.json()) as { project: ProjectRecord }).project;
    expect(importedProject.id).not.toBe(project.id);
    expect(importedProject.document.scenes[0].assetIds).toHaveLength(1);
    const restoredId = importedProject.document.scenes[0].assetIds[0];
    expect(restoredId).not.toBe(media.id);
    const restored = [...app.r2.objects.entries()].find(([key]) => key.endsWith(restoredId));
    expect(restored?.[1].body).toEqual(PNG);

    const tampered = structuredClone(bundle);
    tampered.media[0].dataBase64 = Buffer.from("not the same bytes").toString("base64");
    const rejected = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(tampered),
    });
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe(
      "BACKUP_MEDIA_SIZE_MISMATCH",
    );
  });

  it("excludes media that would exceed the backup bundle limit and reports it on import", async () => {
    await app.close();
    app = await startTestServer({ backupBundleMaxBytes: 8192 });
    const project = await createProject(app);
    const oversized = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(20 * 1024, 5),
    ]);
    const media = await uploadImage(app, project.id, USER_A.token, oversized);
    const document = structuredClone(project.document);
    document.scenes[0].assetIds = [media.id];
    const saved = await apiRequest(app.url, `/api/projects/${project.id}`, {
      method: "PUT",
      body: JSON.stringify({ title: project.title, document, version: project.version }),
    });
    expect(saved.status).toBe(200);

    const backup = await apiRequest(app.url, `/api/studio/projects/${project.id}/backup`);
    expect(backup.status).toBe(200);
    const bundle = ((await backup.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.mediaBytesIncluded).toBe(false);
    const entry = bundle.media.find((item) => item.id === media.id)!;
    expect(entry.included).toBe(false);
    expect(entry.dataBase64).toBeNull();
    expect(entry.byteSize).toBe(oversized.length);
    expect(bundle.warnings.join(" ")).toContain(media.id);
    expect(Buffer.byteLength(JSON.stringify(bundle))).toBeLessThanOrEqual(8192);

    const imported = await apiRequest(app.url, "/api/studio/backups/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    });
    expect(imported.status).toBe(201);
    const result = (await imported.json()) as { project: ProjectRecord; warnings: string[] };
    expect(result.warnings.join(" ")).toContain(media.id);
    expect(result.project.document.scenes[0].assetIds).toEqual([]);
  });

  it("removes legacy backup rows when their project is deleted", async () => {
    const project = await createProject(app);
    const other = await createProject(app);
    const stamp = new Date().toISOString();
    const row = (id: string, key: string, projectId: string) => ({
      id,
      owner_id: USER_A.id,
      kind: "backup",
      record_key: key,
      data: { projectId },
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    });
    app.supabase.studioRecords.push(
      row(randomUUID(), `${project.id}-timestamp`, project.id),
      row(randomUUID(), "manual-legacy-key", project.id),
      row(randomUUID(), `${other.id}-timestamp`, other.id),
    );

    const deleted = await apiRequest(app.url, `/api/projects/${project.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "backup" && (record.record_key as string).startsWith(`${project.id}-`),
      ),
    ).toBe(false);
    expect(
      app.supabase.studioRecords.filter(
        (record) =>
          record.kind === "backup" &&
          (record.data as Record<string, unknown>).projectId === project.id,
      ),
    ).toHaveLength(0);
    expect(
      app.supabase.studioRecords.some(
        (record) =>
          record.kind === "backup" &&
          (record.data as Record<string, unknown>).projectId === other.id,
      ),
    ).toBe(true);
  });

  it("grants a project to an accepted invite and revokes it on removal", async () => {
    const project = await createProject(app);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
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
    const membership = (await accepted.json()) as { workspaceOwnerId: string; member: TeamMember };
    expect(membership.workspaceOwnerId).toBe(USER_A.id);
    expect(membership.member.status).toBe("active");

    const shared = await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token);
    expect(shared.status).toBe(200);
    const sharedProject = ((await shared.json()) as { project: ProjectRecord }).project;
    expect(sharedProject.id).toBe(project.id);
    const list = (await (
      await apiRequest(app.url, "/api/projects", {}, USER_B.token)
    ).json()) as { projects: { id: string }[] };
    expect(list.projects.map((entry) => entry.id)).toContain(project.id);

    const edited = await apiRequest(
      app.url,
      `/api/projects/${project.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "Shared edit",
          document: sharedProject.document,
          version: sharedProject.version,
        }),
      },
      USER_B.token,
    );
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as { project: ProjectRecord }).project.title).toBe("Shared edit");

    const revoked = await apiRequest(app.url, `/api/studio/team/members/${membership.member.id}`, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
  });

  it("blocks a revoked member when the membership cleanup delete fails", async () => {
    await app.close();
    app = await startTestServer({
      supabase: {
        failTableWrite: {
          table: "studio_records",
          method: "DELETE",
          kind: "workspace_member",
          count: 1,
        },
      },
    });

    const project = await createProject(app);
    const member = await acceptInvite(app, "editor");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);

    const revoked = await apiRequest(
      app.url,
      `/api/studio/team/members/${member.id}`,
      { method: "DELETE" },
    );
    expect(revoked.status).toBe(503);
    expect(((await revoked.json()) as { error: { code: string } }).error.code).toBe(
      "STUDIO_STORE_UNAVAILABLE",
    );

    // The cleanup row survived, but the authoritative team row is revoked.
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
      ),
    ).toBe(true);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
    const list = (await (
      await apiRequest(app.url, "/api/projects", {}, USER_B.token)
    ).json()) as { projects: { id: string }[] };
    expect(list.projects.some((entry) => entry.id === project.id)).toBe(false);

    const team = (await (await apiRequest(app.url, "/api/studio/team")).json()) as { members: TeamMember[] };
    expect(team.members.find((entry) => entry.id === member.id)?.status).toBe("revoked");

    // Retrying finishes the cleanup and still leaves no access.
    const retry = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(retry.status).toBe(200);
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
      ),
    ).toBe(false);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
  });

  it("revives a partially revoked member from a fresh invitation and consumes it", async () => {
    await app.close();
    app = await startTestServer({
      supabase: {
        failTableWrite: {
          table: "studio_records",
          method: "DELETE",
          kind: "workspace_member",
          count: 1,
        },
      },
    });

    const project = await createProject(app);
    const member = await acceptInvite(app, "editor");
    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(503);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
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
    const revived = (await accepted.json()) as { workspaceOwnerId: string; member: TeamMember };
    expect(revived.workspaceOwnerId).toBe(USER_A.id);
    expect(revived.member.id).toBe(member.id);
    expect(revived.member.status).toBe("active");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);

    const memberships = app.supabase.studioRecords.filter(
      (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
    );
    expect(memberships).toHaveLength(1);
    expect((memberships[0].data as Record<string, unknown>).memberId).toBe(member.id);

    const consumed = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(consumed.status).toBe(404);
    expect(((await consumed.json()) as { error: { code: string } }).error.code).toBe("INVITATION_NOT_FOUND");
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "invitation" && record.id === invitation.id,
      ),
    ).toBe(false);
  });

  it("revives a cleanly revoked member from a fresh invitation and consumes it", async () => {
    const project = await createProject(app);
    const member = await acceptInvite(app, "editor");
    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
    expect(
      app.supabase.studioRecords.filter(
        (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
      ),
    ).toHaveLength(0);

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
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
    const revived = (await accepted.json()) as { workspaceOwnerId: string; member: TeamMember };
    expect(revived.workspaceOwnerId).toBe(USER_A.id);
    expect(revived.member.id).toBe(member.id);
    expect(revived.member.status).toBe("active");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);

    const memberships = app.supabase.studioRecords.filter(
      (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
    );
    expect(memberships).toHaveLength(1);
    expect((memberships[0].data as Record<string, unknown>).memberId).toBe(member.id);

    const consumed = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(consumed.status).toBe(404);
    expect(((await consumed.json()) as { error: { code: string } }).error.code).toBe("INVITATION_NOT_FOUND");
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "invitation" && record.id === invitation.id,
      ),
    ).toBe(false);
  });

  it("invalidates a pending invitation left by failed cleanup when the member is revoked", async () => {
    const { project, member, invitation } = await acceptInviteWithLeftoverToken(app);

    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);

    const leftover = app.supabase.studioRecords.find(
      (record) => record.kind === "invitation" && record.id === invitation.id,
    );
    expect((leftover!.data as Record<string, unknown>).status).toBe("revoked");

    const replay = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(replay.status).toBe(404);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe("INVITATION_NOT_FOUND");
  });

  it("rejects a pre-revocation token even when its invitation row survives", async () => {
    const { project, member, invitation } = await acceptInviteWithLeftoverToken(app);

    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);

    // Simulate a missed revocation cleanup: the invitation still looks live,
    // but the member's generation has moved past it.
    const leftover = app.supabase.studioRecords.find(
      (record) => record.kind === "invitation" && record.id === invitation.id,
    );
    (leftover!.data as Record<string, unknown>).status = "invited";

    const replay = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe("INVITATION_STALE");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
  });

  it("rejects an old-email token after the verified email changes", async () => {
    const newEmail = "changed-member@example.com";
    try {
      const { invitation } = await acceptInviteWithLeftoverToken(app);
      USER_B.email = newEmail;

      const replay = await apiRequest(
        app.url,
        "/api/studio/team/accept",
        { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
        USER_B.token,
      );
      expect(replay.status).toBe(403);
      expect(((await replay.json()) as { error: { code: string } }).error.code).toBe(
        "INVITATION_IDENTITY_MISMATCH",
      );
    } finally {
      USER_B.email = MEMBER_EMAIL;
    }
  });

  it("refuses an invitation acceptance when the email is unverified", async () => {
    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;

    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_UNVERIFIED.token,
    );
    expect(accepted.status).toBe(403);
    expect(((await accepted.json()) as { error: { code: string } }).error.code).toBe(
      "INVITATION_IDENTITY_MISMATCH",
    );
    expect(
      app.supabase.studioRecords.some(
        (record) => record.kind === "team_member" || record.kind === "workspace_member",
      ),
    ).toBe(false);
  });

  it("revives a member whose verified email changed through a fresh invitation", async () => {
    const newEmail = "changed-member@example.com";
    try {
      const project = await createProject(app);
      const member = await acceptInvite(app, "editor");
      USER_B.email = newEmail;

      const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
      expect(revoked.status).toBe(200);

      const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
        method: "POST",
        body: JSON.stringify({ email: newEmail, role: "editor" }),
      });
      expect(invite.status).toBe(201);
      const fresh = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
      const accepted = await apiRequest(
        app.url,
        "/api/studio/team/accept",
        { method: "POST", body: JSON.stringify({ token: fresh.inviteToken }) },
        USER_B.token,
      );
      expect(accepted.status).toBe(200);
      expect(((await accepted.json()) as { member: TeamMember }).member.email).toBe(newEmail);
      expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);
    } finally {
      USER_B.email = MEMBER_EMAIL;
    }
  });

  it("keeps the member active when invitation invalidation fails during revocation", async () => {
    const { project, member, invitation } = await acceptInviteWithLeftoverToken(app);
    app.supabase.failNextTableWrite({
      table: "studio_records",
      method: "PATCH",
      kind: "invitation",
      count: 1,
    });

    const failed = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(failed.status).toBe(503);
    expect(((await failed.json()) as { error: { code: string } }).error.code).toBe(
      "STUDIO_STORE_UNAVAILABLE",
    );
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);
    const team = (await (await apiRequest(app.url, "/api/studio/team")).json()) as { members: TeamMember[] };
    expect(team.members.find((entry) => entry.id === member.id)?.status).toBe("active");
    const leftover = app.supabase.studioRecords.find(
      (record) => record.kind === "invitation" && record.id === invitation.id,
    );
    expect((leftover!.data as Record<string, unknown>).status).toBe("invited");

    const retry = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(retry.status).toBe(200);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
    const revokedInvitation = app.supabase.studioRecords.find(
      (record) => record.kind === "invitation" && record.id === invitation.id,
    );
    expect((revokedInvitation!.data as Record<string, unknown>).status).toBe("revoked");

    const replay = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(replay.status).toBe(404);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe("INVITATION_NOT_FOUND");
  });

  it.each([
    ["membership", "workspace_member"],
    ["activation", "team_member"],
  ] as const)("keeps access closed when the %s write fails during recovery", async (_label, kind) => {
    await app.close();
    app = await startTestServer({
      supabase: {
        failTableWrite: {
          table: "studio_records",
          method: "DELETE",
          kind: "workspace_member",
          count: 1,
        },
      },
    });

    const project = await createProject(app);
    const member = await acceptInvite(app, "editor");
    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(503);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);

    app.supabase.failNextTableWrite({
      table: "studio_records",
      method: "PATCH",
      kind,
      count: 1,
    });

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
    const failed = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(failed.status).toBe(503);
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(404);
    expect(
      app.supabase.studioRecords.some((record) => record.kind === "invitation" && record.id === invitation.id),
    ).toBe(true);
    const team = (await (await apiRequest(app.url, "/api/studio/team")).json()) as { members: TeamMember[] };
    expect(team.members.find((entry) => entry.id === member.id)?.status).toBe("revoked");

    const retry = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(retry.status).toBe(200);
    const revived = (await retry.json()) as { member: TeamMember };
    expect(revived.member.id).toBe(member.id);
    expect(revived.member.status).toBe("active");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);

    const consumed = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(consumed.status).toBe(404);
  });

  it("lets an accepted member use media and child project routes while outsiders stay 404", async () => {
    const project = await createProject(app);
    const blockedPaths = [
      `/api/projects/${project.id}/media`,
      `/api/projects/${project.id}/scenes`,
      `/api/projects/${project.id}/revisions`,
      `/api/projects/${project.id}/spend`,
    ];
    for (const path of blockedPaths) {
      expect((await apiRequest(app.url, path, {}, USER_B.token)).status).toBe(404);
    }
    expect(
      (
        await apiRequest(
          app.url,
          `/api/projects/${project.id}/media`,
          {
            method: "POST",
            body: JSON.stringify({ kind: "image", contentType: "image/png", byteSize: PNG.length }),
          },
          USER_B.token,
        )
      ).status,
    ).toBe(404);

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: MEMBER_EMAIL, role: "editor" }),
    });
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ inviteToken: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(accepted.status).toBe(200);
    const member = ((await accepted.json()) as { member: TeamMember }).member;

    const media = await uploadImage(app, project.id, USER_B.token);
    const listedMedia = await apiRequest(app.url, `/api/projects/${project.id}/media`, {}, USER_B.token);
    expect(listedMedia.status).toBe(200);
    const mediaList = (await listedMedia.json()) as { media: MediaRecord[] };
    expect(mediaList.media.map((item) => item.id)).toContain(media.id);
    expect(app.supabase.media.find((row) => row.id === media.id)?.owner_id).toBe(USER_A.id);
    expect(
      (await apiRequest(app.url, `/api/projects/${project.id}/media/${media.id}/url`, {}, USER_B.token)).status,
    ).toBe(200);

    const scenes = await apiRequest(
      app.url,
      `/api/projects/${project.id}/scenes`,
      {
        method: "PUT",
        body: JSON.stringify({ scenes: [{ key: "scene-1", heading: "INT. SHARED", body: "Edited by a member." }] }),
      },
      USER_B.token,
    );
    expect(scenes.status).toBe(200);
    expect(app.supabase.scenes.every((row) => row.owner_id === USER_A.id)).toBe(true);
    expect((await apiRequest(app.url, `/api/projects/${project.id}/scenes`, {}, USER_B.token)).status).toBe(200);
    expect((await apiRequest(app.url, `/api/projects/${project.id}/revisions`, {}, USER_B.token)).status).toBe(200);
    for (const path of [
      `/api/projects/${project.id}/spend`,
      `/api/projects/${project.id}/narration`,
      `/api/projects/${project.id}/planning/status`,
    ]) {
      expect((await apiRequest(app.url, path, {}, USER_B.token)).status).toBe(200);
    }

    const exported = await apiRequest(
      app.url,
      `/api/projects/${project.id}/export`,
      { method: "POST", body: JSON.stringify({ title: project.title, document: project.document }) },
      USER_B.token,
    );
    expect(exported.status).toBe(200);

    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    for (const path of blockedPaths) {
      expect((await apiRequest(app.url, path, {}, USER_B.token)).status).toBe(404);
    }
  });

  it("forbids even an admin from deleting the project or spending owner credits", async () => {
    const project = await createProject(app);
    const member = await acceptInvite(app, "admin");
    expect(member.status).toBe("active");

    const deleted = await apiRequest(
      app.url,
      `/api/projects/${project.id}`,
      { method: "DELETE" },
      USER_B.token,
    );
    expect(deleted.status).toBe(403);
    expect(((await deleted.json()) as { error: { code: string } }).error.code).toBe("WORKSPACE_ROLE_FORBIDDEN");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`)).status).toBe(200);

    for (const path of [
      `/api/projects/${project.id}/planning`,
      `/api/projects/${project.id}/image-generations`,
      `/api/projects/${project.id}/narration`,
      `/api/projects/${project.id}/exports/video`,
      `/api/projects/${project.id}/exports/lipsync`,
      `/api/projects/${project.id}/footage/00000000-0000-4000-8000-000000000000/transcribe`,
    ]) {
      const response = await apiRequest(app.url, path, { method: "POST", body: "{}" }, USER_B.token);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "WORKSPACE_ROLE_FORBIDDEN",
      );
    }

    // An admin still has normal content access.
    const shared = (await (
      await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)
    ).json()) as { project: ProjectRecord };
    const edited = await apiRequest(
      app.url,
      `/api/projects/${project.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "Editor still edits",
          document: shared.project.document,
          version: shared.project.version,
        }),
      },
      USER_B.token,
    );
    expect(edited.status).toBe(200);
  });

  it("refuses reviewer publications and templates from a shared project", async () => {
    const project = await createProject(app);
    await acceptInvite(app, "reviewer");

    const publication = await apiRequest(
      app.url,
      "/api/studio/publications",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          accountId: "00000000-0000-4000-8000-000000000000",
          title: "Reviewer publish attempt",
          description: "Should be refused before the account lookup.",
          visibility: "private",
          scheduledAt: "2027-01-01T12:00:00.000Z",
          timezone: "UTC",
        }),
      },
      USER_B.token,
    );
    expect(publication.status).toBe(403);
    expect(((await publication.json()) as { error: { code: string } }).error.code).toBe(
      "WORKSPACE_ROLE_FORBIDDEN",
    );

    const template = await apiRequest(
      app.url,
      "/api/studio/templates",
      { method: "POST", body: JSON.stringify({ projectId: project.id, name: "Reviewer copy" }) },
      USER_B.token,
    );
    expect(template.status).toBe(403);
    expect(((await template.json()) as { error: { code: string } }).error.code).toBe(
      "WORKSPACE_ROLE_FORBIDDEN",
    );

    const refresh = await apiRequest(
      app.url,
      `/api/studio/templates/${randomUUID()}`,
      { method: "PUT", body: JSON.stringify({ projectId: project.id }) },
      USER_B.token,
    );
    expect(refresh.status).toBe(403);
    expect(((await refresh.json()) as { error: { code: string } }).error.code).toBe(
      "WORKSPACE_ROLE_FORBIDDEN",
    );
  });

  it("rechecks the role before confirming a shared-project publication", async () => {
    const project = await createProject(app);
    await acceptInvite(app, "editor");

    const accountResponse = await apiRequest(
      app.url,
      "/api/studio/publishing/accounts",
      { method: "POST", body: JSON.stringify({ displayName: "Editor channel" }) },
      USER_B.token,
    );
    expect(accountResponse.status).toBe(201);
    const account = ((await accountResponse.json()) as { account: PublishingAccount }).account;

    const template = await apiRequest(
      app.url,
      "/api/studio/templates",
      { method: "POST", body: JSON.stringify({ projectId: project.id, name: "Editor copy" }) },
      USER_B.token,
    );
    expect(template.status).toBe(201);

    const draft = await apiRequest(
      app.url,
      "/api/studio/publications",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          accountId: account.id,
          title: "Editor publication",
          description: "Shared project draft",
          visibility: "private",
          scheduledAt: "2027-01-01T12:00:00.000Z",
          timezone: "UTC",
        }),
      },
      USER_B.token,
    );
    expect(draft.status).toBe(201);
    const publication = ((await draft.json()) as { publication: Publication }).publication;

    const editorEdit = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "Editor correction",
          visibility: "private",
          scheduledAt: "2027-01-01T12:00:00.000Z",
          timezone: "UTC",
        }),
      },
      USER_B.token,
    );
    expect(editorEdit.status).toBe(403);
    expect(((await editorEdit.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_OWNER_EDIT_REQUIRED",
    );
    const editorCancel = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}`,
      { method: "DELETE" },
      USER_B.token,
    );
    expect(editorCancel.status).toBe(403);
    expect(((await editorCancel.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_OWNER_CANCEL_REQUIRED",
    );

    const membership = app.supabase.studioRecords.find(
      (record) => record.kind === "workspace_member" && record.owner_id === USER_B.id,
    );
    const teamMember = app.supabase.studioRecords.find(
      (record) =>
        record.kind === "team_member" &&
        record.owner_id === USER_A.id &&
        (record.data as Record<string, unknown>).userId === USER_B.id,
    );
    expect(membership).toBeTruthy();
    expect(teamMember).toBeTruthy();
    (membership!.data as Record<string, unknown>).role = "reviewer";
    (teamMember!.data as Record<string, unknown>).role = "reviewer";

    const confirm = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({ confirmed: true, expectedFingerprint: publication.renderFingerprint }),
      },
      USER_B.token,
    );
    expect(confirm.status).toBe(403);
    expect(((await confirm.json()) as { error: { code: string } }).error.code).toBe(
      "WORKSPACE_ROLE_FORBIDDEN",
    );
  });

  it("keeps API-key project access owner-only, never workspace membership", async () => {
    const project = await createProject(app);
    await acceptInvite(app, "editor");
    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);

    const created = await apiRequest(
      app.url,
      "/api/studio/api-keys",
      {
        method: "POST",
        body: JSON.stringify({
          label: "Member key",
          scopes: ["projects:read", "projects:write", "jobs:read", "jobs:write"],
          dailyQuota: 5,
        }),
      },
      USER_B.token,
    );
    expect(created.status).toBe(201);
    const key = ((await created.json()) as { key: ApiKeyCreated }).key;

    const publicRead = await fetch(`${app.url}/api/public/projects/${project.id}`, {
      headers: { Authorization: `Bearer ${key.token}` },
    });
    expect(publicRead.status).toBe(404);
    expect(((await publicRead.json()) as { error: { code: string } }).error.code).toBe("PROJECT_NOT_FOUND");

    const publicJob = await fetch(`${app.url}/api/public/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: project.id, kind: "render", idempotencyKey: "shared-member-key" }),
    });
    expect(publicJob.status).toBe(404);
    expect(((await publicJob.json()) as { error: { code: string } }).error.code).toBe("PROJECT_NOT_FOUND");
  });

  it("keeps reviewers read-only while allowing comments and approvals", async () => {
    const project = await createProject(app);
    await acceptInvite(app, "reviewer");

    expect((await apiRequest(app.url, `/api/projects/${project.id}`, {}, USER_B.token)).status).toBe(200);
    for (const request of [
      {
        path: `/api/projects/${project.id}`,
        init: { method: "PUT", body: JSON.stringify({ title: "No", document: project.document, version: project.version }) },
      },
      {
        path: `/api/projects/${project.id}/media`,
        init: {
          method: "POST",
          body: JSON.stringify({ kind: "image", contentType: "image/png", byteSize: PNG.length }),
        },
      },
      {
        path: `/api/studio/projects/${project.id}/formats`,
        init: { method: "POST", body: JSON.stringify({ format: "square" }) },
      },
    ]) {
      const response = await apiRequest(app.url, request.path, request.init, USER_B.token);
      expect(response.status).toBe(403);
    }

    const comment = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/comments`,
      { method: "POST", body: JSON.stringify({ body: "Reviewer note" }) },
      USER_B.token,
    );
    expect(comment.status).toBe(201);
    const saved = ((await comment.json()) as { comment: ProjectComment }).comment;
    expect(saved.authorRole).toBe("reviewer");

    const approval = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/approval`,
      { method: "POST", body: JSON.stringify({ fingerprint: saved.fingerprint }) },
      USER_B.token,
    );
    expect(approval.status).toBe(201);

    const backup = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/backup`,
      {},
      USER_B.token,
    );
    expect(backup.status).toBe(200);
  });

  it("includes the owner's media bytes in a backup exported by a member", async () => {
    const project = await createProject(app);
    const media = await uploadImage(app, project.id);
    const document = structuredClone(project.document);
    document.scenes[0].assetIds = [media.id];
    const saved = await apiRequest(app.url, `/api/projects/${project.id}`, {
      method: "PUT",
      body: JSON.stringify({ title: project.title, document, version: project.version }),
    });
    expect(saved.status).toBe(200);
    await acceptInvite(app, "editor");

    const backup = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/backup`,
      {},
      USER_B.token,
    );
    expect(backup.status).toBe(200);
    const bundle = ((await backup.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.mediaBytesIncluded).toBe(true);
    const entry = bundle.media.find((item) => item.id === media.id)!;
    expect(entry.included).toBe(true);
    expect(Buffer.from(entry.dataBase64!, "base64")).toEqual(PNG);
    expect(app.supabase.studioRecords.some((record) => record.kind === "backup")).toBe(false);
  });

  it("ties comments and approvals to the exact content fingerprint", async () => {
    const project = await createProject(app);
    const comment = await apiRequest(app.url, `/api/studio/projects/${project.id}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: "Please review the opening." }),
    });
    expect(comment.status).toBe(201);
    const savedComment = ((await comment.json()) as { comment: ProjectComment }).comment;
    expect(savedComment.reviewStatus).toBe("open");

    const approval = await apiRequest(app.url, `/api/studio/projects/${project.id}/approval`, {
      method: "POST",
      body: JSON.stringify({ fingerprint: savedComment.fingerprint }),
    });
    expect(approval.status).toBe(201);
    const savedApproval = ((await approval.json()) as { approval: ProjectApproval }).approval;
    expect(savedApproval.fingerprint).toBe(savedComment.fingerprint);

    const stateResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/approval`);
    expect(stateResponse.status).toBe(200);
    const state = (await stateResponse.json()) as {
      currentFingerprint: string;
      approval: ProjectApproval | null;
    };
    expect(state.currentFingerprint).toBe(savedComment.fingerprint);
    expect(state.approval?.id).toBe(savedApproval.id);

    const stale = await apiRequest(app.url, `/api/studio/projects/${project.id}/approval`, {
      method: "POST",
      body: JSON.stringify({ fingerprint: "0".repeat(64) }),
    });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("APPROVAL_FINGERPRINT_STALE");

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: "reviewer@example.com", role: "reviewer" }),
    });
    expect(invite.status).toBe(201);
    const member = ((await invite.json()) as { member: TeamMember & { inviteToken: string } }).member;
    expect(member.status).toBe("invited");
    expect(member.expiresAt).toBeTruthy();
    expect(member.inviteToken).toHaveLength(32);

    const revoked = await apiRequest(app.url, `/api/studio/team/members/${member.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    const team = (await (await apiRequest(app.url, "/api/studio/team")).json()) as { members: TeamMember[] };
    expect(team.members[0].status).toBe("revoked");
  });

  it("requires explicit publication confirmation and labels analytics as demo", async () => {
    const project = await createProject(app);
    const account = await apiRequest(app.url, "/api/studio/publishing/accounts", {
      method: "POST",
      body: JSON.stringify({ displayName: "Fake channel" }),
    });
    expect(account.status).toBe(201);
    const connected = ((await account.json()) as { account: PublishingAccount }).account;
    expect(connected.provider).toBe("fake");

    const draft = await apiRequest(app.url, "/api/studio/publications", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        accountId: connected.id,
        title: "A test publication",
        description: "Demo only",
        visibility: "private",
        scheduledAt: "2027-01-01T12:00:00.000Z",
        timezone: "UTC",
      }),
    });
    expect(draft.status).toBe(201);
    const publication = ((await draft.json()) as { publication: Publication }).publication;
    expect(publication.status).toBe("draft");

    const noConfirmation = await apiRequest(app.url, `/api/studio/publications/${publication.id}/confirm`, {
      method: "POST",
      body: JSON.stringify({ expectedFingerprint: publication.renderFingerprint }),
    });
    expect(noConfirmation.status).toBe(400);

    const confirmed = await apiRequest(app.url, `/api/studio/publications/${publication.id}/confirm`, {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        expectedFingerprint: publication.renderFingerprint,
      }),
    });
    expect(confirmed.status).toBe(200);
    const published = ((await confirmed.json()) as { publication: Publication }).publication;
    expect(published.status).toBe("published");
    expect(published.demo).toBe(true);

    const analytics = await apiRequest(app.url, `/api/studio/publications/${publication.id}/analytics`);
    expect(analytics.status).toBe(200);
    const observations = ((await analytics.json()) as { analytics: { demo: boolean; definition: string }[] }).analytics;
    expect(observations).toHaveLength(3);
    expect(observations.every((item) => item.demo && item.definition.includes("not public performance evidence"))).toBe(true);

    const editPublished = await apiRequest(app.url, `/api/studio/publications/${publication.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "Too late",
        visibility: "public",
        scheduledAt: "2027-03-01T12:00:00.000Z",
        timezone: "UTC",
      }),
    });
    expect(editPublished.status).toBe(409);
    expect(((await editPublished.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_NOT_DRAFT",
    );
    const cancelPublished = await apiRequest(app.url, `/api/studio/publications/${publication.id}`, {
      method: "DELETE",
    });
    expect(cancelPublished.status).toBe(409);
    expect(((await cancelPublished.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_NOT_DRAFT",
    );
  });

  it("lets the owner correct and cancel a publication draft before confirmation", async () => {
    const project = await createProject(app);
    const accountResponse = await apiRequest(app.url, "/api/studio/publishing/accounts", {
      method: "POST",
      body: JSON.stringify({ displayName: "Fake channel" }),
    });
    expect(accountResponse.status).toBe(201);
    const account = ((await accountResponse.json()) as { account: PublishingAccount }).account;

    const draftResponse = await apiRequest(app.url, "/api/studio/publications", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        accountId: account.id,
        title: "A title to correct",
        description: "Demo only",
        visibility: "private",
        scheduledAt: "2027-01-01T12:00:00.000Z",
        timezone: "UTC",
      }),
    });
    expect(draftResponse.status).toBe(201);
    const draft = ((await draftResponse.json()) as { publication: Publication }).publication;

    const invalid = await apiRequest(app.url, `/api/studio/publications/${draft.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "Corrected title",
        visibility: "friends",
        scheduledAt: "2027-02-01T09:30:00.000Z",
        timezone: "America/New_York",
      }),
    });
    expect(invalid.status).toBe(400);

    const updatedResponse = await apiRequest(app.url, `/api/studio/publications/${draft.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "Corrected title",
        visibility: "unlisted",
        scheduledAt: "2027-02-01T09:30:00.000Z",
        timezone: "America/New_York",
      }),
    });
    expect(updatedResponse.status).toBe(200);
    const corrected = ((await updatedResponse.json()) as { publication: Publication }).publication;
    expect(corrected).toMatchObject({
      id: draft.id,
      title: "Corrected title",
      visibility: "unlisted",
      scheduledAt: "2027-02-01T09:30:00.000Z",
      timezone: "America/New_York",
      status: "draft",
      projectVersion: draft.projectVersion,
      renderFingerprint: draft.renderFingerprint,
    });
    const listed = await apiRequest(app.url, "/api/studio/publications");
    const listedRows = ((await listed.json()) as { publications: Publication[] }).publications;
    expect(listedRows.find((row) => row.id === draft.id)?.title).toBe("Corrected title");

    const canceledResponse = await apiRequest(app.url, `/api/studio/publications/${draft.id}`, {
      method: "DELETE",
    });
    expect(canceledResponse.status).toBe(200);
    const canceled = ((await canceledResponse.json()) as { publication: Publication }).publication;
    expect(canceled.status).toBe("canceled");
    const after = await apiRequest(app.url, "/api/studio/publications");
    const afterRows = ((await after.json()) as { publications: Publication[] }).publications;
    expect(afterRows.some((row) => row.id === draft.id)).toBe(false);

    const confirm = await apiRequest(app.url, `/api/studio/publications/${draft.id}/confirm`, {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        expectedFingerprint: draft.renderFingerprint,
      }),
    });
    expect(confirm.status).toBe(409);
    expect(((await confirm.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_CANCELED",
    );
  });

  it("issues one-time API keys, enforces scopes, and sanitizes templates", async () => {
    const project = await createProject(app);
    const projectRow = app.supabase.projects.find((row) => row.id === project.id)!;
    (projectRow.document as ProjectDocumentV2).scenes[0].assetIds = ["private-asset-1"];
    const created = await apiRequest(app.url, "/api/studio/api-keys", {
      method: "POST",
      body: JSON.stringify({
        label: "External client",
        scopes: ["projects:read", "projects:write", "jobs:read", "jobs:write"],
        dailyQuota: 1,
        webhookUrl: "https://example.invalid/storyframe-webhook",
      }),
    });
    expect(created.status).toBe(201);
    const key = ((await created.json()) as { key: ApiKeyCreated }).key;
    expect(key.token.startsWith("sf_")).toBe(true);
    expect(key.token).not.toContain(key.id);
    expect(key.webhookSecret?.startsWith("whsec_")).toBe(true);

    const publicCreate = await fetch(`${app.url}/api/public/projects`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectType: "story", title: "External project", document: documentFor() }),
    });
    expect(publicCreate.status).toBe(201);
    const external = ((await publicCreate.json()) as { project: ProjectRecord }).project;

    const publicRead = await fetch(`${app.url}/api/public/projects/${external.id}`, {
      headers: { Authorization: `Bearer ${key.token}` },
    });
    expect(publicRead.status).toBe(200);

    const jobCreate = await fetch(`${app.url}/api/public/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: external.id, kind: "render", idempotencyKey: "job-1" }),
    });
    expect(jobCreate.status).toBe(201);
    const job = ((await jobCreate.json()) as {
      job: { id: string; status: string; demo: boolean; webhook: { signature: string; url: string } | null };
    }).job;
    expect(job.status).toBe("succeeded");
    expect(job.demo).toBe(true);
    expect(job.webhook?.url).toBe("https://example.invalid/storyframe-webhook");
    expect(job.webhook?.signature.startsWith("sha256=")).toBe(true);
    const jobReplay = await fetch(`${app.url}/api/public/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: external.id, kind: "render", idempotencyKey: "job-1" }),
    });
    expect(((await jobReplay.json()) as { job: { id: string } }).job.id).toBe(job.id);
    const overQuota = await fetch(`${app.url}/api/public/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: external.id, kind: "clip", idempotencyKey: "job-2" }),
    });
    expect(overQuota.status).toBe(429);
    const jobRead = await fetch(`${app.url}/api/public/jobs/${job.id}`, {
      headers: { Authorization: `Bearer ${key.token}` },
    });
    expect(jobRead.status).toBe(200);

    const template = await apiRequest(app.url, "/api/studio/templates", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, name: "Reusable opening" }),
    });
    expect(template.status).toBe(201);
    const templateView = ((await template.json()) as {
      template: { id: string; sceneCount: number; version: number };
    }).template;
    expect(templateView.sceneCount).toBe(1);
    expect(templateView.version).toBe(1);

    const applied = await apiRequest(app.url, `/api/studio/templates/${templateView.id}/apply`, { method: "POST" });
    expect(applied.status).toBe(201);
    const appliedProject = ((await applied.json()) as { project: ProjectRecord }).project;
    expect(appliedProject.id).not.toBe(project.id);
    expect(appliedProject.document.scenes[0].assetIds).toEqual([]);
    expect(appliedProject.document.scenes[0].id).not.toBe(project.document.scenes[0].id);

    const revokeResponse = await apiRequest(app.url, `/api/studio/api-keys/${key.id}`, { method: "DELETE" });
    expect(revokeResponse.status).toBe(200);
    const revokedRead = await fetch(`${app.url}/api/public/projects/${external.id}`, {
      headers: { Authorization: `Bearer ${key.token}` },
    });
    expect(revokedRead.status).toBe(401);
  });
});
