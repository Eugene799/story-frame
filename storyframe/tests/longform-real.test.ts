import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { BillingStateResponse } from "../shared/billing-contract";
import type { LongFormPlan } from "../shared/longform-contract";
import type { ProjectRecord } from "../shared/project-contract";
import type { BackupBundle } from "../shared/studio-contract";
import { createRealLongFormProduction } from "../server/longform-real";
import type { UsageLedger } from "../server/usage-ledger";
import { USER_A } from "./fake-supabase";
import { FAKE_KEY, apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Ollama, Deepgram, and JSON2Video are local stubs. Supabase and R2 are
// the local fakes. This proves the real provider slice wires the existing
// planning, narration, and video-export paths without making a paid call.

const CHAT_URL = "https://ollama.com/api/chat";
const SPEAK_PREFIX = "https://api.deepgram.com/v1/speak";
const JSON2VIDEO_URL = "https://api.json2video.com/v2/movies";
const PROVIDER_ID = "abcdefghijklmnop";

function wavBytes(seconds = 1): Buffer {
  const sampleRate = 8000;
  const dataSize = sampleRate * seconds * 2;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + dataSize, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(dataSize, 40);
  return bytes;
}

const WAV = wavBytes(1);

function chatReply(payload: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      model: "gemma4:31b",
      message: { content: JSON.stringify(payload) },
      done: true,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function payloadFor(prompt: string): Record<string, unknown> {
  const chapter = /Write the full narration script for chapter "([^"]+)"/.exec(prompt);
  if (chapter) {
    return {
      summary: `Script for ${chapter[1]}.`,
      notes: ["One chapter beat."],
      angles: [],
      clips: [],
      claims: [],
      scenes: [
        {
          heading: `${chapter[1]} beat`,
          // Longer than Deepgram's 2,000-character single-request cap, so the
          // real path must narrate in chunks and still fingerprint the whole plan.
          narration: `The workshop story continues in ${chapter[1]}. `.concat(
            "One measured sentence at a time, the workbench and its tools stay in view. ".repeat(12),
          ),
          visualDirection: "Slow push across the workbench.",
          onScreenText: chapter[1],
          durationSeconds: 60,
        },
      ],
    };
  }
  const outline = /Create a (\d+)-chapter outline/.exec(prompt);
  if (outline) {
    const count = Number(outline[1]);
    return {
      summary: "A three-part workshop story.",
      notes: ["Keep the workshop as the through-line."],
      angles: [],
      clips: [],
      claims: [],
      scenes: Array.from({ length: count }, (_, index) => ({
        heading: ["Arrival", "The work", "Departure"][index] ?? `Chapter ${index + 1}`,
        narration: `Chapter ${index + 1} summary.`,
        visualDirection: "",
        onScreenText: "",
        durationSeconds: 60,
      })),
    };
  }
  throw new Error(`Unexpected planning prompt: ${prompt.slice(0, 120)}`);
}

interface RealApp extends TestApp {
  calls: { deepgram: number; renderSubmits: number };
  failRenderSubmits: (fail: boolean) => void;
  holdDeepgram: () => () => void;
  setDeepgramSeconds: (seconds: number) => void;
}

async function startRealApp(shared?: Pick<TestApp, "supabase" | "r2">): Promise<RealApp> {
  // JSON2Video only accepts https inputs. Sign against an https origin and
  // forward those requests to the local fake bucket.
  let r2Base = "";
  const calls = { deepgram: 0, renderSubmits: 0 };
  let failRenders = false;
  let deepgramHold: Promise<void> | null = null;
  let deepgramWav = WAV;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://r2.example.test/")) {
      return fetch(url.replace("https://r2.example.test", r2Base), init);
    }
    if (url === CHAT_URL) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        model?: string;
        messages?: { content?: string }[];
      };
      return chatReply(payloadFor(body.messages?.[0]?.content ?? ""));
    }
    if (url.startsWith(SPEAK_PREFIX)) {
      calls.deepgram += 1;
      if (deepgramHold) await deepgramHold;
      return new Response(new Uint8Array(deepgramWav), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    }
    if (url === JSON2VIDEO_URL && init?.method === "POST") {
      calls.renderSubmits += 1;
      if (failRenders) {
        return new Response(JSON.stringify({ message: "simulated render outage" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ success: true, project: PROVIDER_ID, timestamp: 1 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.startsWith(JSON2VIDEO_URL) && url.includes("project=")) {
      return new Response(
        JSON.stringify({
          success: true,
          movie: {
            project: PROVIDER_ID,
            status: "running",
            success: true,
            message: "",
            url: null,
            thumbnail: null,
            duration: null,
            size: null,
            width: null,
            height: null,
            consumed_credits: null,
            created_at: new Date().toISOString(),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return fetch(input, init);
  }) as typeof fetch;

  const app = await startTestServer({
    fetchImpl,
    shared,
    env: {
      R2_ENDPOINT: "https://r2.example.test",
      LONG_FORM_PROVIDER: "real",
      DEEPGRAM_API_KEY: "dg-test-key",
      JSON2VIDEO_API_KEY: "json2video-test-key",
      // This fixture models a plan that allows the 120-second long-form floor;
      // the free plan's default would refuse the 180-second fixture plan.
      VIDEO_MAX_SECONDS: "600",
      // Keep the render at its submitted state; this test is not a sweep test.
      VIDEO_SWEEP_INTERVAL_MS: "0",
      VIDEO_DOWNLOAD_TIMEOUT_MS: "2000",
    },
  });
  r2Base = app.r2.url;
  return Object.assign(app, {
    calls,
    failRenderSubmits: (fail: boolean) => {
      failRenders = fail;
    },
    holdDeepgram: () => {
      let release = () => {};
      deepgramHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        deepgramHold = null;
        release();
      };
    },
    setDeepgramSeconds: (seconds: number) => {
      deepgramWav = wavBytes(seconds);
    },
  });
}

function documentFor() {
  const document = emptyDocument("story");
  document.brief.topic = "a small workshop";
  return document;
}

async function createProject(app: TestApp): Promise<ProjectRecord> {
  const response = await apiRequest(app.url, "/api/projects", {
    method: "POST",
    body: JSON.stringify({
      projectType: "story",
      title: "Real long-form fixture",
      document: documentFor(),
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

async function importCraftedLongForm(
  app: TestApp,
  chapters: Record<string, unknown>[],
  totalDurationSeconds: number,
): Promise<{ project: ProjectRecord; plan: LongFormPlan }> {
  const source = await createProject(app);
  const stamp = new Date().toISOString();
  app.supabase.studioRecords.push({
    id: randomUUID(),
    owner_id: USER_A.id,
    kind: "long_form",
    record_key: `project-${source.id}`,
    data: {
      projectId: source.id,
      projectVersion: source.version,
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

  const exported = await apiRequest(app.url, `/api/studio/projects/${source.id}/backup`);
  expect(exported.status).toBe(200);
  const bundle = ((await exported.json()) as { bundle: BackupBundle }).bundle;
  const imported = await apiRequest(app.url, "/api/studio/backups/import", {
    method: "POST",
    body: JSON.stringify(bundle),
  });
  expect(imported.status).toBe(201);
  const project = ((await imported.json()) as { project: ProjectRecord }).project;
  const planResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
  expect(planResponse.status).toBe(200);
  return { project, plan: ((await planResponse.json()) as { plan: LongFormPlan }).plan };
}

async function plan(app: TestApp, project: ProjectRecord): Promise<LongFormPlan> {
  const response = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form/plan`, {
    method: "POST",
    body: JSON.stringify({
      projectVersion: project.version,
      chapterCount: 3,
      targetDurationSeconds: 300,
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function approve(app: TestApp, project: ProjectRecord, planVersion: number): Promise<LongFormPlan> {
  const response = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form/approve`, {
    method: "POST",
    body: JSON.stringify({ planVersion }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function generate(
  app: TestApp,
  project: ProjectRecord,
  chapterId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/generate`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function review(
  app: TestApp,
  project: ProjectRecord,
  chapterId: string,
  planVersion: number,
): Promise<LongFormPlan> {
  const response = await apiRequest(
    app.url,
    `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/review`,
    { method: "POST", body: JSON.stringify({ planVersion }) },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function readyPlan(app: TestApp, project: ProjectRecord): Promise<LongFormPlan> {
  let current = await plan(app, project);
  current = await approve(app, project, current.version);
  for (const chapter of current.chapters) {
    current = await generate(app, project, chapter.id, current.version);
  }
  for (const chapter of current.chapters) {
    current = await review(app, project, chapter.id, current.version);
  }
  return current;
}

function assembleRequest(
  app: TestApp,
  project: ProjectRecord,
  planVersion: number,
): Promise<Response> {
  return apiRequest(app.url, `/api/studio/projects/${project.id}/long-form/assemble`, {
    method: "POST",
    body: JSON.stringify({ planVersion, voiceModel: "aura-2-thalia-en" }),
  });
}

async function loadPlan(app: TestApp, project: ProjectRecord): Promise<LongFormPlan> {
  const response = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { plan: LongFormPlan }).plan;
}

async function subscribe(
  app: TestApp,
  planId: "creator" | "pro" | "studio",
  term: "month" | "year",
): Promise<void> {
  const checkout = await apiRequest(app.url, "/api/billing/checkout", {
    method: "POST",
    headers: { "Idempotency-Key": `long-form-subscribe-${planId}-${term}` },
    body: JSON.stringify({ planId, term, seats: 1 }),
  });
  expect(checkout.status).toBe(201);
  const body = (await checkout.json()) as { checkout: { id: string } };
  const activated = await apiRequest(
    app.url,
    `/api/billing/fake-checkout/${body.checkout.id}/complete`,
    { method: "POST" },
  );
  expect(activated.status).toBe(200);
}

describe("real long-form production", () => {
  it("normalizes skewed model durations to the requested total", async () => {
    const ledger = {
      reserve: async () => ({ state: "reserved" as const, id: "usage-1" }),
      complete: async () => true,
    } as unknown as UsageLedger;
    const fetchImpl = (async () =>
      chatReply({
        summary: "Outline.",
        notes: [],
        angles: [],
        clips: [],
        claims: [],
        scenes: [
          { heading: "Long", narration: "One.", visualDirection: "", onScreenText: "", durationSeconds: 600 },
          { heading: "Short", narration: "Two.", visualDirection: "", onScreenText: "", durationSeconds: 1 },
          { heading: "Shortest", narration: "Three.", visualDirection: "", onScreenText: "", durationSeconds: 1 },
        ],
      })) as typeof fetch;
    const provider = createRealLongFormProduction({
      planning: {
        routes: [
          {
            route: "script",
            modelId: "gemma",
            requestId: "gemma4:31b",
            available: true,
            reason: null,
            capabilities: ["script"],
            outputTokenLimit: 1024,
            inputLimitChars: 20_000,
          },
        ],
        apiKey: FAKE_KEY,
        timeoutMs: 1000,
        fetchImpl,
        ledger,
      },
      narrate: async () => {
        throw new Error("not used");
      },
      submitRender: async () => {
        throw new Error("not used");
      },
      renderStatus: async () => null,
    });
    const project: ProjectRecord = {
      id: "project-1",
      projectType: "story",
      title: "Long-form",
      schemaVersion: 2,
      version: 1,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      document: { ...emptyDocument("story"), brief: { ...emptyDocument("story").brief, topic: "a workshop" } },
    };

    const plan = await provider.plan("user-1", project, {
      projectVersion: 1,
      chapterCount: 3,
      targetDurationSeconds: 180,
    });
    expect(plan.demo).toBe(false);
    expect(plan.chapters.map((chapter) => chapter.targetDurationSeconds)).toEqual([178, 1, 1]);
    expect(plan.totalDurationSeconds).toBe(180);
    expect(plan.chapters.reduce((sum, chapter) => sum + chapter.targetDurationSeconds, 0)).toBe(180);
  });

  let app: RealApp;
  let secondApp: RealApp | null = null;

  afterEach(async () => {
    await secondApp?.close();
    secondApp = null;
    await app?.close();
  });

  it("refuses long-form assembly before narration when the render allowance is spent", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const built = await plan(app, project);

    await subscribe(app, "pro", "month");

    // Pro includes 600 credits and this plan needs 300 seconds, so 500 settled
    // credits already cross the allowance.
    app.supabase.videoUsage.push({
      id: "usage-long-form-preflight",
      owner_id: USER_A.id,
      project_id: project.id,
      render_id: "render-long-form-preflight",
      status: "settled",
      credits_counted: 500,
      created_at: new Date().toISOString(),
    });

    // Readiness wins over the exhausted allowance: the plan is approved but
    // has no reviewed chapters yet, so that is the error the caller sees.
    let current = await approve(app, project, built.version);
    const notReady = await assembleRequest(app, project, current.version);
    expect(notReady.status).toBe(409);
    expect(await notReady.json()).toMatchObject({
      error: { code: "LONG_FORM_NOT_READY" },
    });
    expect(app.calls.deepgram).toBe(0);

    for (const chapter of current.chapters) {
      current = await generate(app, project, chapter.id, current.version);
    }
    for (const chapter of current.chapters) {
      current = await review(app, project, chapter.id, current.version);
    }

    const blocked = await assembleRequest(app, project, current.version);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({
      error: { code: "BILLING_RENDER_QUOTA_EXCEEDED" },
    });
    expect(app.calls.deepgram).toBe(0);
    expect(app.calls.renderSubmits).toBe(0);
  });

  it("refuses an annual Creator at assembly even with enough render credits", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const current = await readyPlan(app, project);
    await subscribe(app, "creator", "year");

    const stateResponse = await apiRequest(app.url, "/api/billing/subscription");
    const state = (await stateResponse.json()) as BillingStateResponse;
    expect(state.usage).toMatchObject({ renderCreditsUsed: 0, renderCreditsLimit: 1_440 });

    const blocked = await assembleRequest(app, project, current.version);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({
      error: { code: "BILLING_PLAN_UPGRADE_REQUIRED" },
    });
    expect(app.calls.deepgram).toBe(0);
    expect(app.calls.renderSubmits).toBe(0);
  });

  it("refuses a Creator at plan creation and chapter generation", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const built = await plan(app, project);
    const approved = await approve(app, project, built.version);
    const usageRows = app.supabase.usage.length;
    await subscribe(app, "creator", "year");

    // Domain errors keep precedence over the entitlement gate.
    const stalePlan = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      {
        method: "POST",
        body: JSON.stringify({
          projectVersion: project.version + 1,
          chapterCount: 3,
          targetDurationSeconds: 180,
        }),
      },
    );
    expect(stalePlan.status).toBe(409);
    expect(await stalePlan.json()).toMatchObject({ error: { code: "LONG_FORM_STALE" } });

    const planAttempt = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/plan`,
      {
        method: "POST",
        body: JSON.stringify({
          projectVersion: project.version,
          chapterCount: 3,
          targetDurationSeconds: 180,
        }),
      },
    );
    expect(planAttempt.status).toBe(403);
    expect(await planAttempt.json()).toMatchObject({
      error: { code: "BILLING_PLAN_UPGRADE_REQUIRED" },
    });

    const staleGenerate = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/chapters/${approved.chapters[0]!.id}/generate`,
      { method: "POST", body: JSON.stringify({ planVersion: approved.version + 1 }) },
    );
    expect(staleGenerate.status).toBe(409);
    expect(await staleGenerate.json()).toMatchObject({ error: { code: "LONG_FORM_CONFLICT" } });

    const generateAttempt = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/chapters/${approved.chapters[0]!.id}/generate`,
      { method: "POST", body: JSON.stringify({ planVersion: approved.version }) },
    );
    expect(generateAttempt.status).toBe(403);
    expect(await generateAttempt.json()).toMatchObject({
      error: { code: "BILLING_PLAN_UPGRADE_REQUIRED" },
    });

    // Neither blocked request reached the planning provider.
    expect(app.supabase.usage).toHaveLength(usageRows);
  });

  it("refuses an assembly on a second server instance until the first releases the durable lease", async () => {
    app = await startRealApp();
    const second = await startRealApp({ supabase: app.supabase, r2: app.r2 });
    secondApp = second;

    const firstProject = await createProject(app);
    const secondProject = await createProject(app);
    const firstPlan = await readyPlan(app, firstProject);
    const secondPlan = await readyPlan(app, secondProject);

    const release = app.holdDeepgram();
    try {
      const firstRequest = assembleRequest(app, firstProject, firstPlan.version);
      // Wait until the first instance owns the durable claim and is parked in
      // paid narration, so the second request is testing the lease, not timing.
      const deadline = Date.now() + 5_000;
      while (app.calls.deepgram === 0) {
        if (Date.now() > deadline) throw new Error("The first instance never started narration.");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      const blocked = await assembleRequest(second, secondProject, secondPlan.version);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({
        error: { code: "LONG_FORM_ASSEMBLY_IN_FLIGHT" },
      });
      // The second instance was refused before it could narrate or render.
      expect(second.calls.deepgram).toBe(0);
      expect(second.calls.renderSubmits).toBe(0);

      release();
      const firstResponse = await firstRequest;
      expect(firstResponse.status).toBe(200);
      expect(app.calls.renderSubmits).toBe(1);
    } finally {
      release();
    }

    // The first assembly released its durable claim, so the second instance
    // can now assemble the other project.
    const retry = await assembleRequest(second, secondProject, secondPlan.version);
    expect(retry.status).toBe(200);
    expect(second.calls.renderSubmits).toBe(1);
  });

  it("refuses a second concurrent assembly for the same owner", async () => {
    app = await startRealApp();
    const firstProject = await createProject(app);
    const secondProject = await createProject(app);
    const firstPlan = await readyPlan(app, firstProject);
    const secondPlan = await readyPlan(app, secondProject);

    const release = app.holdDeepgram();
    const requests = [
      assembleRequest(app, firstProject, firstPlan.version),
      assembleRequest(app, secondProject, secondPlan.version),
    ];
    try {
      // Both start together. The winner holds the owner guard while parked in
      // narration, so the refused request is the first to settle.
      const refused = await Promise.race(requests);
      expect(refused.status).toBe(409);
      expect(app.calls.renderSubmits).toBe(0);
      expect(await refused.json()).toMatchObject({
        error: { code: "LONG_FORM_ASSEMBLY_IN_FLIGHT" },
      });
    } finally {
      release();
    }

    const responses = await Promise.all(requests);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(app.calls.renderSubmits).toBe(1);
  });

  it("refuses a restored plan whose narration is too long before paying Deepgram", async () => {
    app = await startRealApp();
    // 600 four-letter words per scene is 2,999 characters; the two scenes
    // plus separators need 400 seconds at 15 cps, above the 300-second timeline.
    const line = "word ".repeat(600).trim();
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        {
          id: "chapter-1",
          title: "1. Long narration",
          summary: "A crafted chapter.",
          targetDurationSeconds: 300,
          status: "scripted",
          reviewed: true,
          script: `${line}\n\n${line}`,
          scenes: [
            {
              heading: "Beat 1",
              narration: line,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
            {
              heading: "Beat 2",
              narration: line,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      ],
      300,
    );
    // If the preflight regresses, this paid 301-second track would be measured
    // and then rejected against the 300-second scene timeline.
    app.setDeepgramSeconds(301);
    await subscribe(app, "pro", "month");

    const blocked = await assembleRequest(app, project, restored.version);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("LONG_FORM_NOT_RENDERABLE");
    expect(body.error?.message).toContain("narration");
    expect(body.error?.message).toContain("300 seconds");

    // The text/timeline check runs before the Deepgram reservation or call, so
    // an overflowing restored plan cannot spend narration money.
    expect(app.calls.deepgram).toBe(0);
    expect(app.calls.renderSubmits).toBe(0);
    expect(app.supabase.narrationUsage).toHaveLength(0);
    const loaded = await loadPlan(app, project);
    expect(loaded.narration).toBeNull();
    expect(loaded.render).toBeNull();
  });

  it("refuses a restored plan with unspaced narration before paying Deepgram", async () => {
    app = await startRealApp();
    // Each scene is one token with no word boundary. The hard character budget
    // must reject it regardless of whitespace.
    const token = "x".repeat(3900);
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        {
          id: "chapter-1",
          title: "1. Unspaced narration",
          summary: "A crafted chapter.",
          targetDurationSeconds: 300,
          status: "scripted",
          reviewed: true,
          script: token,
          scenes: [
            {
              heading: "Beat 1",
              narration: token,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
            {
              heading: "Beat 2",
              narration: token,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      ],
      300,
    );
    app.setDeepgramSeconds(301);
    await subscribe(app, "pro", "month");

    const blocked = await assembleRequest(app, project, restored.version);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("LONG_FORM_NOT_RENDERABLE");
    expect(body.error?.message).toContain("narration");
    expect(body.error?.message).toContain("300 seconds");

    expect(app.calls.deepgram).toBe(0);
    expect(app.calls.renderSubmits).toBe(0);
    expect(app.supabase.narrationUsage).toHaveLength(0);
    const loaded = await loadPlan(app, project);
    expect(loaded.narration).toBeNull();
    expect(loaded.render).toBeNull();
  });

  it("refuses a restored plan with whitespace-separated chunks before paying Deepgram", async () => {
    app = await startRealApp();
    // Spaces every 40 characters do not change the character count; the hard
    // timeline budget must reject it.
    const spaced = Array.from({ length: 97 }, () => "x".repeat(40)).join(" ");
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        {
          id: "chapter-1",
          title: "1. Spaced narration",
          summary: "A crafted chapter.",
          targetDurationSeconds: 300,
          status: "scripted",
          reviewed: true,
          script: spaced,
          scenes: [
            {
              heading: "Beat 1",
              narration: spaced,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
            {
              heading: "Beat 2",
              narration: spaced,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 150,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      ],
      300,
    );
    app.setDeepgramSeconds(301);
    await subscribe(app, "pro", "month");

    const blocked = await assembleRequest(app, project, restored.version);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("LONG_FORM_NOT_RENDERABLE");
    expect(body.error?.message).toContain("narration");
    expect(body.error?.message).toContain("300 seconds");

    expect(app.calls.deepgram).toBe(0);
    expect(app.calls.renderSubmits).toBe(0);
    expect(app.supabase.narrationUsage).toHaveLength(0);
    const loaded = await loadPlan(app, project);
    expect(loaded.narration).toBeNull();
    expect(loaded.render).toBeNull();
  });

  it("refuses to submit a render when measured narration overflows the timeline", async () => {
    app = await startRealApp();
    const line = "A measured line that fits the character budget.";
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        {
          id: "chapter-1",
          title: "1. Measured narration",
          summary: "A crafted chapter.",
          targetDurationSeconds: 300,
          status: "scripted",
          reviewed: true,
          script: line,
          scenes: [
            {
              heading: "Beat 1",
              narration: line,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 300,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      ],
      300,
    );
    // The text is well under the 4,500-character preflight budget; only the
    // measured track reveals the overflow.
    app.setDeepgramSeconds(301);
    await subscribe(app, "pro", "month");

    const blocked = await assembleRequest(app, project, restored.version);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("LONG_FORM_NARRATION_OVERFLOW");
    expect(body.error?.message).toContain("301");
    expect(body.error?.message).toContain("300 seconds");

    // Narration is paid for and persisted, but the render is never submitted.
    expect(app.calls.deepgram).toBe(1);
    expect(app.calls.renderSubmits).toBe(0);
    expect(app.supabase.narrationUsage).toHaveLength(1);
    expect(app.supabase.videoUsage).toHaveLength(0);
    const loaded = await loadPlan(app, project);
    expect(loaded.narration).toMatchObject({ durationSeconds: 301 });
    expect(loaded.render).toBeNull();

    // A retry reuses the persisted track and refuses again without another
    // Deepgram call or render submission.
    const retry = await assembleRequest(app, project, restored.version);
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({
      error: { code: "LONG_FORM_NARRATION_OVERFLOW" },
    });
    expect(app.calls.deepgram).toBe(1);
    expect(app.calls.renderSubmits).toBe(0);
    expect(app.supabase.videoUsage).toHaveLength(0);
  });

  it("submits the render when measured narration exactly fills the timeline", async () => {
    app = await startRealApp();
    const line = "A measured line that fits the character budget.";
    const { project, plan: restored } = await importCraftedLongForm(
      app,
      [
        {
          id: "chapter-1",
          title: "1. Exact narration",
          summary: "A crafted chapter.",
          targetDurationSeconds: 300,
          status: "scripted",
          reviewed: true,
          script: line,
          scenes: [
            {
              heading: "Beat 1",
              narration: line,
              visualDirection: "",
              onScreenText: "",
              durationSeconds: 300,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      ],
      300,
    );
    // The gate is a strict comparison: exactly filling the timeline is valid.
    app.setDeepgramSeconds(300);
    await subscribe(app, "pro", "month");

    const response = await assembleRequest(app, project, restored.version);
    expect(response.status).toBe(200);
    const assembled = ((await response.json()) as { plan: LongFormPlan }).plan;
    expect(assembled.narration?.durationSeconds).toBe(300);
    expect(assembled.render?.exportId).toEqual(expect.any(String));
    expect(app.calls.deepgram).toBe(1);
    expect(app.calls.renderSubmits).toBe(1);
    expect(app.supabase.narrationUsage).toHaveLength(1);
    expect(app.supabase.videoUsage).toHaveLength(1);

    const loaded = await loadPlan(app, project);
    expect(loaded.narration?.durationSeconds).toBe(300);
    expect(loaded.render?.exportId).toBe(assembled.render?.exportId);
  });

  it("uses the planning route, narrates, meters usage, and submits a render", async () => {
    app = await startRealApp();
    const project = await createProject(app);

    const built = await plan(app, project);
    expect(built.demo).toBe(false);
    expect(built.outline).toBe("A three-part workshop story.");
    expect(built.chapters).toHaveLength(3);
    expect(built.totalDurationSeconds).toBe(300);
    expect(built.chapters.reduce((sum, chapter) => sum + chapter.targetDurationSeconds, 0)).toBe(300);
    expect(built.chapters.map((chapter) => chapter.title)).toEqual([
      "1. Arrival",
      "2. The work",
      "3. Departure",
    ]);

    let current = await approve(app, project, built.version);
    for (const chapter of current.chapters) {
      current = await generate(app, project, chapter.id, current.version);
    }
    expect(current.chapters.every((chapter) => chapter.status === "scripted")).toBe(true);
    expect(current.chapters[0]!.script).toContain("The workshop story continues in 1. Arrival.");
    expect(
      current.chapters[0]!.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    ).toBe(current.chapters[0]!.targetDurationSeconds);

    for (const chapter of current.chapters) {
      current = await review(app, project, chapter.id, current.version);
    }
    expect(current.chapters.every((chapter) => chapter.reviewed)).toBe(true);

    const assembledResponse = await apiRequest(
      app.url,
      `/api/studio/projects/${project.id}/long-form/assemble`,
      {
        method: "POST",
        body: JSON.stringify({ planVersion: current.version, voiceModel: "aura-2-thalia-en" }),
      },
    );
    expect(assembledResponse.status).toBe(200);
    const assembled = ((await assembledResponse.json()) as { plan: LongFormPlan }).plan;
    expect(assembled.demo).toBe(false);
    expect(assembled.status).toBe("assembled");
    expect(assembled.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(assembled.narration).toMatchObject({
      contentType: "audio/wav",
      durationSeconds: 1,
      characters: expect.any(Number),
      voiceModel: "aura-2-thalia-en",
      rateVersion: "deepgram-aura-2-2026-11-25",
    });
    expect(assembled.narration!.characters).toBeGreaterThan(2000);
    expect(assembled.render).toMatchObject({
      exportId: expect.any(String),
      status: expect.stringMatching(/^(pending|running)$/),
    });

    // The planning route was metered once for the outline and once per chapter.
    expect(app.supabase.usage).toHaveLength(4);
    expect(
      app.supabase.usage.every(
        (row) => row.status === "success" && row.model_id === "gemma" && row.project_id === project.id,
      ),
    ).toBe(true);

    // Narration and the render use the existing usage ledgers, and the whole
    // long-form script is one reservation rather than one per provider chunk.
    expect(app.supabase.narrationUsage).toHaveLength(1);
    expect(
      app.supabase.narrationUsage.every(
        (row) => row.kind === "generation" && row.status === "succeeded" && row.project_id === project.id,
      ),
    ).toBe(true);
    expect(app.supabase.videoUsage).toHaveLength(1);
    expect(app.supabase.videoUsage[0]).toMatchObject({
      project_id: project.id,
      status: "pending",
    });

    const loadedResponse = await apiRequest(app.url, `/api/studio/projects/${project.id}/long-form`);
    expect(loadedResponse.status).toBe(200);
    const loaded = ((await loadedResponse.json()) as { plan: LongFormPlan }).plan;
    expect(loaded.narration?.mediaId).toBe(assembled.narration?.mediaId);
    expect(loaded.render?.exportId).toBe(assembled.render?.exportId);
  });

  it("persists narration before a failed render submit and reuses it on retry", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const current = await readyPlan(app, project);

    app.failRenderSubmits(true);
    const first = await assembleRequest(app, project, current.version);
    expect(first.status).toBeGreaterThanOrEqual(500);

    const failed = await loadPlan(app, project);
    expect(failed.status).toBe("approved");
    expect(failed.version).toBe(current.version);
    expect(failed.narration).toMatchObject({ mediaId: expect.any(String) });
    expect(failed.render).toBeNull();
    const narrationCalls = app.calls.deepgram;
    expect(narrationCalls).toBeGreaterThan(0);

    app.failRenderSubmits(false);
    const retry = await assembleRequest(app, project, current.version);
    expect(retry.status).toBe(200);
    const assembled = ((await retry.json()) as { plan: LongFormPlan }).plan;

    // The retry reused the narration checkpoint and submitted the render once.
    expect(app.calls.deepgram).toBe(narrationCalls);
    expect(assembled.status).toBe("assembled");
    expect(assembled.narration?.mediaId).toBe(failed.narration?.mediaId);
    expect(assembled.render?.exportId).toEqual(expect.any(String));
  });

  it("reuses a submitted render when the render checkpoint fails", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const current = await readyPlan(app, project);

    // Fail the second long-form patch: narration is durable, but the render
    // checkpoint does not land after JSON2Video accepted the movie.
    app.supabase.failNextTableWrite({
      table: "studio_records",
      method: "PATCH",
      kind: "long_form",
      skip: 1,
    });
    const first = await assembleRequest(app, project, current.version);
    expect(first.status).toBeGreaterThanOrEqual(500);

    const failed = await loadPlan(app, project);
    expect(failed.status).toBe("approved");
    expect(failed.version).toBe(current.version);
    expect(failed.narration?.mediaId).toEqual(expect.any(String));
    expect(failed.render).toBeNull();
    const narrationCalls = app.calls.deepgram;
    const renderCalls = app.calls.renderSubmits;
    expect(renderCalls).toBe(1);

    const retry = await assembleRequest(app, project, current.version);
    expect(retry.status).toBe(200);
    const assembled = ((await retry.json()) as { plan: LongFormPlan }).plan;

    // The plan-scoped idempotency key replays the accepted render, so neither
    // paid provider is called again.
    expect(app.calls.deepgram).toBe(narrationCalls);
    expect(app.calls.renderSubmits).toBe(renderCalls);
    expect(assembled.status).toBe("assembled");
    expect(assembled.render?.exportId).toEqual(expect.any(String));
  });

  it("persists the render before a failed final write and reuses it on retry", async () => {
    app = await startRealApp();
    const project = await createProject(app);
    const current = await readyPlan(app, project);

    // Fail the third long-form checkpoint/write: after narration and render,
    // the final assembled plan write is the one that fails.
    app.supabase.failNextTableWrite({
      table: "studio_records",
      method: "PATCH",
      kind: "long_form",
      skip: 2,
    });
    const first = await assembleRequest(app, project, current.version);
    expect(first.status).toBeGreaterThanOrEqual(500);

    const failed = await loadPlan(app, project);
    expect(failed.status).toBe("approved");
    expect(failed.version).toBe(current.version);
    expect(failed.narration?.mediaId).toEqual(expect.any(String));
    expect(failed.render?.exportId).toEqual(expect.any(String));
    const narrationCalls = app.calls.deepgram;
    const renderCalls = app.calls.renderSubmits;

    const retry = await assembleRequest(app, project, current.version);
    expect(retry.status).toBe(200);
    const assembled = ((await retry.json()) as { plan: LongFormPlan }).plan;

    // Both paid steps were already durable, so the retry made no provider call.
    expect(app.calls.deepgram).toBe(narrationCalls);
    expect(app.calls.renderSubmits).toBe(renderCalls);
    expect(assembled.status).toBe("assembled");
    expect(assembled.render?.exportId).toBe(failed.render?.exportId);
  });
});
