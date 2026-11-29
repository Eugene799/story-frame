import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSON2VIDEO_MOVIES_URL } from "../server/json2video";
import type {
  ClipExportBatchResponse,
  ClipExportDetailResponse,
  ClipExportListResponse,
  ClipExportPlaybackResponse,
  ClipExportResponse,
} from "../shared/clip-export-contract";
import type { ProjectRecord, ProjectResponse } from "../shared/project-contract";
import { USER_A, USER_B } from "./fake-supabase";
import { documentFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Supabase and R2 are local fakes over real HTTP. Every JSON2Video
// call, including polling and output download, is answered below; no network
// provider is contacted.

const FOOTAGE_ID = "12121212-1212-4212-8212-121212121212";
const TRANSCRIPT_ID = "13131313-1313-4313-8313-131313131313";
const REVISION_ID = "14141414-1414-4414-8414-141414141414";
const PROPOSAL_A = "15151515-1515-4515-8515-151515151515";
const PROPOSAL_B = "16161616-1616-4616-8616-161616161616";
const EXPORT_ID = "17171717-1717-4717-8717-171717171717";
const OUTPUT_MEDIA_ID = "18181818-1818-4818-8818-181818181818";
const HASH = "a".repeat(64);
const NOW = new Date().toISOString();
const PROVIDER_OUTPUT = "https://assets.json2video.com/clip/abcdefghijklmnop.mp4";

/** A 64-byte ftyp box: enough for the magic-byte check to see video/mp4. */
function mp4Bytes(): Buffer {
  const bytes = Buffer.alloc(64);
  bytes.writeUInt32BE(24, 0);
  bytes.write("ftyp", 4);
  bytes.write("isom", 8);
  bytes.write("isomiso2mp41", 12);
  return bytes;
}

const OUTPUT_BYTES = mp4Bytes();

// Capture the real scheduler's one-pass function without adding a test-only
// branch to the server. Interval sweep is disabled in these tests; this hook
// lets a test drive the same pass when it wants to.
const schedulerHook = vi.hoisted(() => ({
  runClipSweep: null as (() => Promise<void>) | null,
}));

vi.mock("../server/job-scheduler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/job-scheduler")>();
  return {
    ...actual,
    startJobScheduler: (options: Parameters<typeof actual.startJobScheduler>[0]) => {
      const instance = actual.startJobScheduler(options);
      if (options.code === "CLIP_SWEEP") schedulerHook.runClipSweep = instance.runNow;
      return instance;
    },
  };
});

const transcriptBody = {
  schemaVersion: 1,
  language: "en",
  durationSeconds: 12,
  channels: 2,
  cues: [
    {
      id: "cue-a",
      startSeconds: 0,
      endSeconds: 2,
      text: "Hello there.",
      speaker: "Speaker 1",
      confidence: 0.95,
    },
    {
      id: "cue-b",
      startSeconds: 2.5,
      endSeconds: 5,
      text: "This is the part worth keeping.",
      speaker: "Speaker 1",
      confidence: 0.94,
    },
    {
      id: "cue-c",
      startSeconds: 6,
      endSeconds: 9,
      text: "A closing thought.",
      speaker: "Speaker 1",
      confidence: 0.91,
    },
  ],
};

function makeProviderFetch(
  calls: string[],
  options: {
    pollFailure?: boolean;
    pollSuccess?: boolean;
    outputFailure?: "download" | "storage";
    app?: () => TestApp;
  } = {},
): typeof fetch {
  let polls = 0;
  return async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://assets.json2video.com/")) {
      if (options.outputFailure === "download") {
        return new Response("provider output unavailable", { status: 500 });
      }
      return new Response(new Uint8Array(OUTPUT_BYTES), {
        status: 200,
        headers: { "Content-Type": "video/mp4" },
      });
    }
    if (url.startsWith("https://r2.example.test/")) {
      if (options.outputFailure === "storage" && String(init?.method ?? "GET").toUpperCase() === "PUT") {
        return new Response("bucket rejected the upload", { status: 500 });
      }
      if (!options.app) throw new Error(`unexpected R2 request: ${url}`);
      const target = new URL(url);
      const local = `${options.app().r2.url}${target.pathname}${target.search}`;
      return globalThis.fetch(local, init);
    }
    if (url.startsWith(JSON2VIDEO_MOVIES_URL)) {
      const method = String(init?.method ?? "GET").toUpperCase();
      calls.push(`${method} ${url}`);
      if (method === "POST") {
        return new Response(JSON.stringify({ success: true, project: "abcdefghijklmnop" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (method === "GET" && options.pollFailure) {
        polls += 1;
        const movie =
          polls === 1
            ? { project: "abcdefghijklmnop", status: "running", success: true, created_at: NOW }
            : {
                project: "abcdefghijklmnop",
                status: "error",
                success: true,
                message: "The provider rejected this clip.",
                created_at: NOW,
              };
        return new Response(JSON.stringify({ success: true, movie }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "GET" && options.pollSuccess) {
        const movie = {
          project: "abcdefghijklmnop",
          status: "done",
          success: true,
          url: PROVIDER_OUTPUT,
          duration: 5,
          size: OUTPUT_BYTES.length,
          width: 1280,
          height: 720,
          consumed_credits: [5],
          created_at: NOW,
        };
        return new Response(JSON.stringify({ success: true, movie }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected provider ${method} ${url}`);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

async function createProject(app: TestApp): Promise<ProjectRecord> {
  const response = await apiRequest(
    app.url,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({
        projectType: "repurpose",
        title: "Clip export routes",
        document: documentFixture(),
      }),
    },
    USER_A.token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as ProjectResponse).project;
}

function seedSource(app: TestApp, projectId: string): void {
  app.supabase.media.push({
    id: FOOTAGE_ID,
    owner_id: USER_A.id,
    project_id: projectId,
    kind: "video",
    status: "ready",
    object_key: `media/${USER_A.id}/${FOOTAGE_ID}.mp4`,
    content_type: "video/mp4",
    byte_size: 1_000,
    created_at: NOW,
    updated_at: NOW,
  });
  app.supabase.footageSources.push({
    id: FOOTAGE_ID,
    owner_id: USER_A.id,
    project_id: projectId,
    filename: "take-01.mp4",
    content_type: "video/mp4",
    byte_size: 1_000,
    sha256: HASH,
    duration_seconds: 12,
    width: 1280,
    height: 720,
    frame_rate: 25,
    video_codec: "avc1",
    audio_channels: 2,
    range_verified_at: NOW,
    range_check_offset: 0,
    range_check_bytes: 1_000,
    created_at: NOW,
  });
  app.supabase.footageTranscripts.push({
    id: TRANSCRIPT_ID,
    owner_id: USER_A.id,
    project_id: projectId,
    footage_id: FOOTAGE_ID,
    source_sha256: HASH,
    current_revision: 1,
    current_sha256: HASH,
    created_at: NOW,
    updated_at: NOW,
  });
  app.supabase.footageTranscriptRevisions.push({
    id: REVISION_ID,
    transcript_id: TRANSCRIPT_ID,
    owner_id: USER_A.id,
    revision: 1,
    origin: "original",
    parent_revision: null,
    body: transcriptBody,
    content_sha256: HASH,
    request_sha256: null,
    idempotency_key: null,
    created_at: NOW,
  });
  app.supabase.footageClipProposals.push({
    id: PROPOSAL_A,
    owner_id: USER_A.id,
    project_id: projectId,
    footage_id: FOOTAGE_ID,
    transcript_id: TRANSCRIPT_ID,
    transcript_revision: 1,
    transcript_sha256: HASH,
    start_cue_id: "cue-a",
    end_cue_id: "cue-b",
    start_seconds: 0,
    end_seconds: 5,
    quote: "Hello there. This is the part worth keeping.",
    heading: "The useful thought",
    rationale: "The two cues make one complete clip.",
    warnings: [],
    model_id: "gemma",
    created_at: NOW,
  });
  app.supabase.footageClipProposals.push({
    id: PROPOSAL_B,
    owner_id: USER_A.id,
    project_id: projectId,
    footage_id: FOOTAGE_ID,
    transcript_id: TRANSCRIPT_ID,
    transcript_revision: 0,
    transcript_sha256: HASH,
    start_cue_id: "cue-b",
    end_cue_id: "cue-b",
    start_seconds: 2.5,
    end_seconds: 5,
    quote: "This is the part worth keeping.",
    heading: "Stale proposal",
    rationale: "This proposal cites an older transcript revision.",
    warnings: [],
    model_id: "gemma",
    created_at: NOW,
  });
}

function clipUrl(projectId: string, suffix = ""): string {
  return `/api/projects/${projectId}/footage/${FOOTAGE_ID}/clip-exports${suffix}`;
}

function createBody(baseTranscriptRevision = 1) {
  return {
    proposalId: PROPOSAL_A,
    baseTranscriptRevision,
    framing: "vertical",
    captions: true,
  };
}

describe("clip-export routes", () => {
  let app: TestApp;
  let calls: string[];

  beforeEach(async () => {
    calls = [];
    schedulerHook.runClipSweep = null;
    app = await startTestServer({
      fetchImpl: makeProviderFetch(calls),
      env: {
        JSON2VIDEO_API_KEY: "TEST_ONLY_FAKE_JSON2VIDEO_KEY",
        VIDEO_DAILY_CREDITS_LIMIT: "1000",
        VIDEO_SWEEP_INTERVAL_MS: "0",
        // The clip planner requires an https playback URL even when no provider
        // or bucket request is made. Keep the local fake out of that URL.
        R2_ENDPOINT: "https://r2.example.test",
        R2_BUCKET_NAME: "storyframe-test-media",
      },
    });
  });

  afterEach(async () => {
    await app.close();
  });

  async function submitCopyWithFailure(
    failure: "download" | "storage",
  ): Promise<{ projectId: string; exportId: string }> {
    await app.close();
    schedulerHook.runClipSweep = null;
    calls.length = 0;
    let proxyApp: TestApp | null = null;
    app = await startTestServer({
      fetchImpl: makeProviderFetch(calls, {
        pollSuccess: true,
        outputFailure: failure,
        app: () => {
          if (proxyApp === null) throw new Error("R2 proxy was used before the app started");
          return proxyApp;
        },
      }),
      env: {
        JSON2VIDEO_API_KEY: "TEST_ONLY_FAKE_JSON2VIDEO_KEY",
        VIDEO_DAILY_CREDITS_LIMIT: "1000",
        VIDEO_SWEEP_INTERVAL_MS: "0",
        R2_ENDPOINT: "https://r2.example.test",
        R2_BUCKET_NAME: "storyframe-test-media",
      },
    });
    proxyApp = app;
    const project = await createProject(app);
    seedSource(app, project.id);
    expect(schedulerHook.runClipSweep).not.toBeNull();

    const submitted = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": `clip-route-copy-failure-${failure}` },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    expect(submitted.status).toBe(201);
    return {
      projectId: project.id,
      exportId: ((await submitted.json()) as ClipExportResponse).export.id,
    };
  }

  async function assertFailedCopy(
    projectId: string,
    exportId: string,
    failure: "download" | "storage",
  ): Promise<void> {
    // The first two failures only defer the copy; the third settles the export.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await schedulerHook.runClipSweep!();
    }
    const response = await apiRequest(
      app.url,
      clipUrl(projectId, `/${exportId}`),
      {},
      USER_A.token,
    );
    expect(response.status).toBe(200);
    const detail = (await response.json()) as ClipExportDetailResponse;
    expect(detail.export).toMatchObject({
      status: "failed",
      failureCode: "VIDEO_OUTPUT_COPY_FAILED",
      creditsConsumed: 5,
    });
    expect(detail.export.failureMessage).toContain(
      failure === "download" ? "provider output download failed" : "Private storage rejected",
    );
    expect(detail.media).toBeNull();
    expect(app.supabase.jobs[0]).toMatchObject({
      status: "failed",
      result: { failureCode: "VIDEO_OUTPUT_COPY_FAILED" },
    });
    expect(app.supabase.videoUsage[0]).toMatchObject({
      status: "failed",
      credits_counted: 5,
    });

    // A failed copy must not leave a usable partial row or any object. Storage
    // failures leave only the pending row's deleted tombstone; downloads leave
    // no output row at all.
    const outputRows = app.supabase.media.filter((row) => row.id !== FOOTAGE_ID);
    expect(outputRows.filter((row) => row.status === "pending" || row.status === "ready")).toHaveLength(0);
    expect(outputRows.every((row) => row.status === "deleted")).toBe(true);
    expect(app.r2.objects.size).toBe(0);

    const playback = await apiRequest(
      app.url,
      clipUrl(projectId, `/${exportId}/playback`),
      {},
      USER_A.token,
    );
    expect(playback.status).toBe(409);
    expect((await playback.json()) as { error?: { code?: string } }).toMatchObject({
      error: { code: "VIDEO_RENDER_NOT_READY" },
    });
  }

  it("refuses a stale transcript revision before submitting or reserving anything", async () => {
    const project = await createProject(app);
    seedSource(app, project.id);

    const response = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-stale-1" },
        body: JSON.stringify(createBody(2)),
      },
      USER_A.token,
    );

    expect(response.status).toBe(409);
    expect((await response.json()) as { error?: { code?: string } }).toMatchObject({
      error: { code: "TRANSCRIPT_REVISION_CONFLICT" },
    });
    expect(calls).toHaveLength(0);
    expect(app.supabase.renders).toHaveLength(0);
    expect(app.supabase.videoUsage).toHaveLength(0);
  });

  it("submits one reviewed clip, replays the same key, and exposes list/detail/captions", async () => {
    const project = await createProject(app);
    seedSource(app, project.id);

    const first = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-once-1" },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as ClipExportResponse;
    expect(firstBody.replayed).toBe(false);
    expect(firstBody.export).toMatchObject({
      projectId: project.id,
      footageId: FOOTAGE_ID,
      proposalId: PROPOSAL_A,
      transcriptRevision: 1,
      status: "pending",
      providerStatus: "running",
      framing: "vertical",
      captionsEnabled: true,
    });
    expect(firstBody.export.creditsEstimate).toBeGreaterThan(0);
    expect(calls).toEqual([`POST ${JSON2VIDEO_MOVIES_URL}`]);
    expect(app.supabase.renders).toHaveLength(1);
    expect(app.supabase.renders[0]).toMatchObject({
      kind: "footage-clip",
      project_id: project.id,
      proposal_id: PROPOSAL_A,
      status: "pending",
    });
    expect(app.supabase.jobs).toHaveLength(1);
    expect(app.supabase.videoUsage).toHaveLength(1);

    const replay = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-once-1" },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as ClipExportResponse).replayed).toBe(true);
    expect(calls).toHaveLength(1);

    const list = await apiRequest(app.url, clipUrl(project.id), {}, USER_A.token);
    expect(list.status).toBe(200);
    const listed = (await list.json()) as ClipExportListResponse;
    expect(listed.exports).toHaveLength(1);
    expect(listed.exports[0]?.id).toBe(firstBody.export.id);

    const detail = await apiRequest(
      app.url,
      clipUrl(project.id, `/${firstBody.export.id}`),
      {},
      USER_A.token,
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as ClipExportDetailResponse;
    expect(detailBody.media).toBeNull();
    expect(detailBody.manifest).toMatchObject({
      proposalId: PROPOSAL_A,
      footageId: FOOTAGE_ID,
      transcriptRevision: 1,
      framing: "vertical",
      captions: { enabled: true, format: "srt" },
    });
    expect(detailBody.captionsSrt).toContain("Hello there.");

    const captions = await apiRequest(
      app.url,
      clipUrl(project.id, `/${firstBody.export.id}/captions.srt`),
      {},
      USER_A.token,
    );
    expect(captions.status).toBe(200);
    expect(captions.headers.get("content-type")).toContain("application/x-subrip");
    expect(await captions.text()).toBe(detailBody.captionsSrt);
  });

  it("polls a submitted clip and settles a failed render", async () => {
    await app.close();
    schedulerHook.runClipSweep = null;
    app = await startTestServer({
      fetchImpl: makeProviderFetch(calls, { pollFailure: true }),
      env: {
        JSON2VIDEO_API_KEY: "TEST_ONLY_FAKE_JSON2VIDEO_KEY",
        VIDEO_DAILY_CREDITS_LIMIT: "1000",
        VIDEO_SWEEP_INTERVAL_MS: "0",
        R2_ENDPOINT: "https://r2.example.test",
        R2_BUCKET_NAME: "storyframe-test-media",
      },
    });
    const project = await createProject(app);
    seedSource(app, project.id);
    expect(schedulerHook.runClipSweep).not.toBeNull();

    const submitted = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-poll-1" },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    expect(submitted.status).toBe(201);
    const exportId = ((await submitted.json()) as ClipExportResponse).export.id;

    // One explicit sweep per provider poll makes this deterministic; no timer
    // or sleep participates in the assertions.
    await schedulerHook.runClipSweep!();
    const running = await apiRequest(
      app.url,
      clipUrl(project.id, `/${exportId}`),
      {},
      USER_A.token,
    );
    expect(running.status).toBe(200);
    expect(((await running.json()) as ClipExportDetailResponse).export.providerStatus).toBe("running");

    await schedulerHook.runClipSweep!();
    const finished = await apiRequest(
      app.url,
      clipUrl(project.id, `/${exportId}`),
      {},
      USER_A.token,
    );
    expect(finished.status).toBe(200);
    const failed = (await finished.json()) as ClipExportDetailResponse;
    expect(failed.export).toMatchObject({
      status: "failed",
      failureCode: "VIDEO_PROVIDER_REJECTED",
      creditsConsumed: 0,
    });
    expect(failed.export.failureMessage).toContain("provider rejected");
    expect(app.supabase.jobs[0]).toMatchObject({
      status: "failed",
      result: { failureCode: "VIDEO_PROVIDER_REJECTED" },
    });
    expect(app.supabase.videoUsage[0]).toMatchObject({ status: "failed", credits_counted: 0 });
    expect(calls.filter((call) => call.startsWith("GET "))).toHaveLength(2);
  });

  it("copies a finished provider output into storage and exposes it for playback", async () => {
    await app.close();
    schedulerHook.runClipSweep = null;
    let proxyApp: TestApp | null = null;
    app = await startTestServer({
      fetchImpl: makeProviderFetch(calls, {
        pollSuccess: true,
        app: () => {
          if (proxyApp === null) throw new Error("R2 proxy was used before the app started");
          return proxyApp;
        },
      }),
      env: {
        JSON2VIDEO_API_KEY: "TEST_ONLY_FAKE_JSON2VIDEO_KEY",
        VIDEO_DAILY_CREDITS_LIMIT: "1000",
        VIDEO_SWEEP_INTERVAL_MS: "0",
        // The clip planner needs an https source URL. This test's fetch
        // forwards the resulting fake-R2 requests to the local bucket fake.
        R2_ENDPOINT: "https://r2.example.test",
        R2_BUCKET_NAME: "storyframe-test-media",
      },
    });
    proxyApp = app;
    const project = await createProject(app);
    seedSource(app, project.id);
    expect(schedulerHook.runClipSweep).not.toBeNull();

    const submitted = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-copy-1" },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    expect(submitted.status).toBe(201);
    const exportId = ((await submitted.json()) as ClipExportResponse).export.id;

    // The provider finishes; the sweep downloads and stores the output, then
    // settles the render as ready.
    await schedulerHook.runClipSweep!();
    const detailResponse = await apiRequest(
      app.url,
      clipUrl(project.id, `/${exportId}`),
      {},
      USER_A.token,
    );
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as ClipExportDetailResponse;
    expect(detail.export).toMatchObject({
      status: "ready",
      providerStatus: "done",
      failureCode: null,
      creditsConsumed: 5,
      byteSize: OUTPUT_BYTES.length,
      durationSeconds: 5,
    });
    expect(detail.media).toMatchObject({
      kind: "video",
      status: "ready",
      contentType: "video/mp4",
      byteSize: OUTPUT_BYTES.length,
    });
    expect(app.supabase.jobs[0]).toMatchObject({ status: "succeeded" });
    expect(app.supabase.videoUsage[0]).toMatchObject({
      status: "succeeded",
      credits_counted: 5,
      duration_seconds: 5,
    });
    expect(app.r2.objects.size).toBe(1);
    const storedMedia = app.supabase.media.find((row) => row.id === detail.media?.id);
    const objectKey = String(storedMedia?.object_key);
    expect(objectKey).toContain(`media/${USER_A.id}/`);
    expect(app.r2.objects.get(objectKey)?.body.equals(OUTPUT_BYTES)).toBe(true);
    expect(calls.some((call) => call.startsWith("DELETE "))).toBe(true);

    const playbackResponse = await apiRequest(
      app.url,
      clipUrl(project.id, `/${exportId}/playback`),
      {},
      USER_A.token,
    );
    expect(playbackResponse.status).toBe(200);
    const playback = (await playbackResponse.json()) as ClipExportPlaybackResponse;
    expect(playback).toMatchObject({
      ok: true,
      contentType: "video/mp4",
      byteSize: OUTPUT_BYTES.length,
    });
    expect(playback.url).toContain(objectKey);
    expect(playback.url).not.toContain("json2video");
    const playbackUrl = new URL(playback.url);
    const downloaded = await fetch(`${app.r2.url}${playbackUrl.pathname}${playbackUrl.search}`);
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(OUTPUT_BYTES)).toBe(true);
  });

  it("fails the export when the provider output download fails", async () => {
    const target = await submitCopyWithFailure("download");
    await assertFailedCopy(target.projectId, target.exportId, "download");
  });

  it("fails the export when the fake bucket write fails", async () => {
    const target = await submitCopyWithFailure("storage");
    await assertFailedCopy(target.projectId, target.exportId, "storage");
  });

  it("returns a successful batch alongside an independently rejected proposal", async () => {
    const project = await createProject(app);
    seedSource(app, project.id);

    const response = await apiRequest(
      app.url,
      clipUrl(project.id, "/batch"),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-batch-1" },
        body: JSON.stringify({
          proposalIds: [PROPOSAL_A, PROPOSAL_B],
          baseTranscriptRevision: 1,
          framing: "source",
          captions: true,
        }),
      },
      USER_A.token,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as ClipExportBatchResponse;
    expect(body.results).toHaveLength(2);
    expect(body.results.find((result) => result.proposalId === PROPOSAL_B)).toMatchObject({
      error: { code: "CLIP_PROPOSAL_STALE" },
    });
    expect(body.results.find((result) => result.proposalId === PROPOSAL_A)).toMatchObject({
      export: { status: "pending", providerStatus: "running" },
    });
    expect(calls).toHaveLength(1);
    expect(app.supabase.renders).toHaveLength(1);
  });

  it("does not expose another account's export by id", async () => {
    const project = await createProject(app);
    seedSource(app, project.id);

    const created = await apiRequest(
      app.url,
      clipUrl(project.id),
      {
        method: "POST",
        headers: { "Idempotency-Key": "clip-route-owner-1" },
        body: JSON.stringify(createBody()),
      },
      USER_A.token,
    );
    const exportId = ((await created.json()) as ClipExportResponse).export.id;

    const foreign = await apiRequest(
      app.url,
      clipUrl(project.id, `/${exportId}`),
      {},
      USER_B.token,
    );
    expect(foreign.status).toBe(404);
  });
});

describe("clip playback route", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it("returns a presigned playback URL only after the stored clip is ready", async () => {
    const project = await createProject(app);
    seedSource(app, project.id);
    const outputKey = `media/${USER_A.id}/${OUTPUT_MEDIA_ID}.mp4`;
    app.supabase.media.push({
      id: OUTPUT_MEDIA_ID,
      owner_id: USER_A.id,
      project_id: project.id,
      kind: "video",
      status: "ready",
      object_key: outputKey,
      content_type: "video/mp4",
      byte_size: 512,
      created_at: NOW,
      updated_at: NOW,
    });
    app.r2.objects.set(outputKey, { body: Buffer.alloc(512, 7), contentType: "video/mp4" });
    app.supabase.renders.push({
      id: EXPORT_ID,
      owner_id: USER_A.id,
      project_id: project.id,
      project_revision: project.version,
      kind: "footage-clip",
      status: "ready",
      provider_status: "done",
      media_id: OUTPUT_MEDIA_ID,
      job_id: null,
      output_key: outputKey,
      failure_code: null,
      failure_message: null,
      duration_seconds: 5,
      byte_size: 512,
      width: 1280,
      height: 720,
      credits_estimate: 4,
      credits_consumed: 4,
      footage_id: FOOTAGE_ID,
      proposal_id: PROPOSAL_A,
      transcript_revision: 1,
      transcript_sha256: HASH,
      start_seconds: 0,
      end_seconds: 5,
      framing: "source",
      captions_enabled: true,
      captions_srt: "1\n00:00:00,000 --> 00:00:02,000\nHello there.\n",
      manifest: {
        schemaVersion: 1,
        proposalId: PROPOSAL_A,
        footageId: FOOTAGE_ID,
        transcriptRevision: 1,
        framing: "source",
        captions: { enabled: true, format: "srt", cueCount: 1 },
      },
      created_at: NOW,
      updated_at: NOW,
    });

    const response = await apiRequest(
      app.url,
      clipUrl(project.id, `/${EXPORT_ID}/playback`),
      {},
      USER_A.token,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ClipExportPlaybackResponse;
    expect(body).toMatchObject({ ok: true, contentType: "video/mp4", byteSize: 512 });
    expect(body.url).toContain(outputKey);
    expect(body.expiresAt).toEqual(expect.any(String));
  });
});
