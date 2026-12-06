import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import type {
  AnalyticsObservation,
  Publication,
  PublicationCandidate,
  PublishingAccount,
  TeamMember,
} from "../shared/studio-contract";
import type { VideoExportRecord, VideoExportStatus, VideoUsageSummary } from "../shared/video-contract";
import { ApiError } from "../server/api-error";
import {
  createFakeStudioProviders,
  type StudioProviders,
  type StudioPublishInput,
} from "../server/fake-studio";
import type { StudioPublicationDeps } from "../server/studio";
import type {
  YouTubeReconcileInput,
  YouTubeReconcileOutcome,
  YouTubeUpload,
} from "../server/youtube-reconcile";
import { USER_A, USER_B } from "./fake-supabase";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

const USAGE: VideoUsageSummary = {
  windowHours: 24,
  creditsUsed: 0,
  creditsLimit: null,
  resetAt: null,
};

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

function render(
  projectId: string,
  id: string,
  projectRevision: number,
  status: VideoExportStatus,
  createdAt: string,
): VideoExportRecord {
  return {
    id,
    projectId,
    projectRevision,
    status,
    provider: "json2video",
    providerStatus: status === "ready" ? "done" : "running",
    jobId: null,
    mediaId: status === "ready" ? `media-${id}` : null,
    outputKey: status === "ready" ? `exports/${id}.mp4` : null,
    failureCode: null,
    failureMessage: null,
    durationSeconds: status === "ready" ? 20 : null,
    byteSize: status === "ready" ? 1024 : null,
    width: 1920,
    height: 1080,
    creditsEstimate: 20,
    creditsConsumed: status === "ready" ? 20 : null,
    createdAt,
    updatedAt: createdAt,
  };
}

async function createProject(app: TestApp): Promise<ProjectRecord> {
  const response = await apiRequest(app.url, "/api/projects", {
    method: "POST",
    body: JSON.stringify({ projectType: "story", title: "Publishing fixture", document: documentFor() }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

async function connectAccount(app: TestApp): Promise<PublishingAccount> {
  const response = await apiRequest(app.url, "/api/studio/publishing/accounts", {
    method: "POST",
    body: JSON.stringify({ displayName: "Authorized channel" }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { account: PublishingAccount }).account;
}

async function draftPublication(app: TestApp, projectId: string, accountId: string): Promise<Publication> {
  const response = await apiRequest(app.url, "/api/studio/publications", {
    method: "POST",
    body: JSON.stringify({
      projectId,
      accountId,
      title: "A live publication",
      description: "Uploaded through the adapter.",
      visibility: "private",
      scheduledAt: "2027-01-01T12:00:00.000Z",
      timezone: "UTC",
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { publication: Publication }).publication;
}

function confirm(app: TestApp, publication: Publication) {
  return apiRequest(app.url, `/api/studio/publications/${publication.id}/confirm`, {
    method: "POST",
    body: JSON.stringify({ confirmed: true, expectedFingerprint: publication.renderFingerprint }),
  });
}

function reconcile(app: TestApp, publication: Publication, body?: unknown) {
  return apiRequest(app.url, `/api/studio/publications/${publication.id}/reconcile`, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("YouTube publication confirmation", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    await app.close();
  });

  async function liveApp(options: {
    records: (projectId: string) => VideoExportRecord[];
    accessToken?: (ownerId: string) => Promise<string>;
    channel?: (ownerId: string) => Promise<{ id: string; title: string }>;
    captured: StudioPublishInput[];
    beforePublish?: () => Promise<void>;
    failures?: ApiError[];
    reconcile?: (input: YouTubeReconcileInput) => Promise<YouTubeReconcileOutcome>;
    recentUploads?: (input: { accessToken: string }) => Promise<YouTubeUpload[]>;
    analytics?: (input: {
      accessToken: string;
      postId: string;
      now: number;
    }) => Promise<AnalyticsObservation[]>;
    now?: () => number;
  }): Promise<{
    tokenOwnerIds: string[];
    channelOwnerIds: string[];
    listed: string[];
    played: string[];
    reconciled: YouTubeReconcileInput[];
  }> {
    const tokenOwnerIds: string[] = [];
    const channelOwnerIds: string[] = [];
    const listed: string[] = [];
    const played: string[] = [];
    const reconciled: YouTubeReconcileInput[] = [];
    const failures = [...(options.failures ?? [])];
    const base = createFakeStudioProviders();
    const providers: StudioProviders = {
      ...base,
      publishMode: "youtube",
      ...(options.analytics
        ? {
            analyticsMode: "youtube" as const,
            async liveAnalytics(input: { accessToken: string; postId: string; now: number }) {
              return options.analytics!(input);
            },
          }
        : {}),
      async publish(input) {
        options.captured.push(input);
        if (options.beforePublish) await options.beforePublish();
        const failure = failures.shift();
        if (failure) throw failure;
        return {
          postId: "yt_video_1",
          url: "https://www.youtube.com/watch?v=yt_video_1",
        };
      },
      ...(options.reconcile
        ? {
            async reconcile(input: YouTubeReconcileInput) {
              reconciled.push(input);
              return options.reconcile!(input);
            },
          }
        : {}),
      ...(options.recentUploads
        ? {
            async recentUploads(input: { accessToken: string }) {
              return options.recentUploads!(input);
            },
          }
        : {}),
    };
    const publication: StudioPublicationDeps = {
      videoExports: {
        async list(ownerId, projectId) {
          listed.push(`${ownerId}:${projectId}`);
          return { exports: options.records(projectId), usage: USAGE };
        },
        async playback(_ownerId, _projectId, exportId) {
          played.push(exportId);
          return {
            url: `https://media.example.invalid/${exportId}.mp4?sig=test`,
            expiresAt: "2026-12-05T13:00:00.000Z",
            contentType: "video/mp4",
            byteSize: 1024,
          };
        },
      },
      async accessToken(ownerId) {
        tokenOwnerIds.push(ownerId);
        return options.accessToken ? options.accessToken(ownerId) : "channel-token";
      },
      async channel(ownerId) {
        channelOwnerIds.push(ownerId);
        return options.channel
          ? options.channel(ownerId)
          : { id: "channel-1", title: "Authorized channel" };
      },
    };

    await app.close();
    app = await startTestServer({
      studioProviders: providers,
      publicationDeps: publication,
      ...(options.now ? { now: options.now } : {}),
    });
    return { tokenOwnerIds, channelOwnerIds, listed, played, reconciled };
  }

  it("uploads the newest finished render with the authorized channel token", async () => {
    const captured: StudioPublishInput[] = [];
    let renderRevision = 1;
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-older", renderRevision, "ready", "2026-12-01T10:00:00.000Z"),
        render(projectId, "render-newer", renderRevision, "ready", "2026-12-01T11:00:00.000Z"),
        // Newer, but for a different project version and must not be chosen.
        render(projectId, "render-next-version", renderRevision + 1, "ready", "2026-12-01T14:00:00.000Z"),
        render(projectId, "render-failed", renderRevision, "failed", "2026-12-01T12:00:00.000Z"),
        render(projectId, "render-pending", renderRevision, "pending", "2026-12-01T13:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const confirmed = await confirm(app, publication);
    expect(confirmed.status).toBe(200);
    const published = ((await confirmed.json()) as { publication: Publication }).publication;
    expect(published.status).toBe("published");
    expect(published.demo).toBe(false);
    expect(published.providerPostId).toBe("yt_video_1");
    expect(published.providerUrl).toBe("https://www.youtube.com/watch?v=yt_video_1");

    expect(calls.tokenOwnerIds).toEqual([USER_A.id]);
    expect(calls.listed).toEqual([`${USER_A.id}:${project.id}`]);
    expect(calls.played).toEqual(["render-newer"]);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      title: "A live publication",
      description: expect.stringContaining("Uploaded through the adapter."),
      visibility: "private",
      scheduledAt: "2027-01-01T12:00:00.000Z",
      videoUrl: "https://media.example.invalid/render-newer.mp4?sig=test",
      accessToken: "channel-token",
    });
  });

  it("reads live analytics with the owner's channel token", async () => {
    const captured: StudioPublishInput[] = [];
    const analyticsCalls: { accessToken: string; postId: string; now: number }[] = [];
    const observations: AnalyticsObservation[] = [
      {
        metric: "views",
        value: 42,
        definition: "YouTube Analytics views for the requested window.",
        windowStart: "2026-11-30T00:00:00.000Z",
        windowEnd: "2026-12-06T23:59:59.999Z",
        observedAt: "2026-12-06T12:00:00.000Z",
        demo: false,
      },
      {
        metric: "likes",
        value: 7,
        definition: "YouTube Analytics likes for the requested window.",
        windowStart: "2026-11-30T00:00:00.000Z",
        windowEnd: "2026-12-06T23:59:59.999Z",
        observedAt: "2026-12-06T12:00:00.000Z",
        demo: false,
      },
      {
        metric: "comments",
        value: 3,
        definition: "YouTube Analytics comments for the requested window.",
        windowStart: "2026-11-30T00:00:00.000Z",
        windowEnd: "2026-12-06T23:59:59.999Z",
        observedAt: "2026-12-06T12:00:00.000Z",
        demo: false,
      },
    ];
    await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-ready", 1, "ready", "2026-12-01T12:00:00.000Z"),
      ],
      analytics: async (input) => {
        analyticsCalls.push(input);
        return observations;
      },
      now: () => Date.parse("2026-12-06T12:00:00.000Z"),
    });

    const project = await createProject(app);
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    const confirmed = await confirm(app, publication);
    expect(confirmed.status).toBe(200);
    const published = ((await confirmed.json()) as { publication: Publication }).publication;
    expect(published.demo).toBe(false);

    const response = await apiRequest(app.url, `/api/studio/publications/${published.id}/analytics`);
    expect(response.status).toBe(200);
    const rows = ((await response.json()) as { analytics: AnalyticsObservation[] }).analytics;
    expect(rows).toEqual(observations);
    expect(analyticsCalls).toHaveLength(1);
    expect(analyticsCalls[0]).toMatchObject({ accessToken: "channel-token", postId: "yt_video_1" });
  });

  it("refuses to publish when no finished render exists", async () => {
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-pending", 1, "pending", "2026-12-01T12:00:00.000Z"),
        render(projectId, "render-failed", 1, "failed", "2026-12-01T13:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const refused = await confirm(app, publication);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_RENDER_REQUIRED",
    );
    expect(calls.tokenOwnerIds).toEqual([USER_A.id]);
    expect(calls.played).toEqual([]);
    expect(captured).toHaveLength(0);
  });

  it("refuses to publish before the owner authorizes a channel", async () => {
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      accessToken: async () => {
        throw new ApiError(409, "YOUTUBE_NOT_CONNECTED", "Connect a YouTube channel before publishing.");
      },
      records: (projectId) => [
        render(projectId, "render-ready", 1, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const refused = await confirm(app, publication);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "YOUTUBE_NOT_CONNECTED",
    );
    expect(calls.tokenOwnerIds).toEqual([USER_A.id]);
    expect(calls.listed).toEqual([]);
    expect(calls.played).toEqual([]);
    expect(captured).toHaveLength(0);
  });

  it("refuses a finished render from a different project version", async () => {
    const captured: StudioPublishInput[] = [];
    let renderRevision = 1;
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-other-version", renderRevision + 1, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const refused = await confirm(app, publication);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_RENDER_STALE",
    );
    expect(calls.played).toEqual([]);
    expect(captured).toHaveLength(0);
  });

  it("allows only one upload when confirmations overlap", async () => {
    const captured: StudioPublishInput[] = [];
    let renderRevision = 1;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredPublish = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
      beforePublish: async () => {
        entered();
        await gate;
      },
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const first = confirm(app, publication);
    await enteredPublish;
    const second = await confirm(app, publication);
    release();
    const firstResponse = await first;

    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_IN_PROGRESS",
    );
    expect(firstResponse.status).toBe(200);
    expect(captured).toHaveLength(1);
    expect(calls.tokenOwnerIds).toHaveLength(1);
  });

  it("does not retry an ambiguous confirmation", async () => {
    const captured: StudioPublishInput[] = [];
    let renderRevision = 1;
    const calls = await liveApp({
      captured,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    const first = await confirm(app, publication);
    expect(first.status).toBe(502);
    expect(((await first.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );

    const listed = await apiRequest(app.url, "/api/studio/publications");
    const rows = ((await listed.json()) as { publications: Publication[] }).publications;
    expect(rows.find((row) => row.id === publication.id)?.status).toBe("ambiguous");

    const second = await confirm(app, publication);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );
    expect(captured).toHaveLength(1);
    expect(calls.tokenOwnerIds).toHaveLength(1);
  });

  it("runs one reconciliation at a time", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => {
        entered();
        await gate;
        return { status: "not-found" };
      },
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);
    clock += 61_000;

    const first = reconcile(app, publication);
    await started;
    const second = await reconcile(app, publication);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_RECONCILIATION_IN_PROGRESS",
    );

    release();
    const firstResponse = await first;
    expect(firstResponse.status).toBe(409);
    expect(((await firstResponse.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );
    expect(calls.reconciled).toHaveLength(1);

    // The failed lookup released the claim, so a later attempt runs again.
    const later = await reconcile(app, publication);
    expect(later.status).toBe(409);
    expect(calls.reconciled).toHaveLength(2);
  });

  it("uploads a correlation token and reconciles by it", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    const uploaded = captured[0]!.description;
    expect(uploaded).toContain("Uploaded through the adapter.");
    const token = /\[storyframe:([^\]]+)\]/.exec(uploaded)?.[1];
    expect(token).toBeTruthy();

    clock += 61_000;
    await reconcile(app, publication);
    expect(calls.reconciled).toHaveLength(1);
    expect(calls.reconciled[0]!.correlationToken).toBe(token);
    // The stored description stays clean; only the upload carries the marker.
    expect(calls.reconciled[0]!.description).toBe("Uploaded through the adapter.");
  });

  it("mints a fresh correlation token for each publish attempt", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
      ],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    const firstToken = /\[storyframe:([^\]]+)\]/.exec(captured[0]!.description)?.[1];
    expect(firstToken).toBeTruthy();

    clock += 61_000;
    const reopened = await reconcile(app, publication, { confirmedNotUploaded: true });
    expect(reopened.status).toBe(200);
    expect(calls.reconciled[0]!.correlationToken).toBe(firstToken);

    expect((await confirm(app, publication)).status).toBe(502);
    const secondToken = /\[storyframe:([^\]]+)\]/.exec(captured[1]!.description)?.[1];
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);

    clock += 61_000;
    await reconcile(app, publication);
    expect(calls.reconciled).toHaveLength(2);
    expect(calls.reconciled[1]!.correlationToken).toBe(secondToken);
  });

  it("lists matching uploads and attaches the chosen video", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    await liveApp({
      captured,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      recentUploads: async () => [
        {
          postId: "video-match",
          title: "Title edited in YouTube Studio",
          description: captured[0]!.description,
          publishedAt: "2026-12-05T12:01:00.000Z",
          url: "https://www.youtube.com/watch?v=video-match",
        },
        {
          postId: "video-other",
          title: "An unrelated upload",
          description: "Unrelated",
          publishedAt: "2026-12-05T12:00:00.000Z",
          url: "https://www.youtube.com/watch?v=video-other",
        },
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    const listed = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/candidates`,
    );
    expect(listed.status).toBe(200);
    const { candidates } = (await listed.json()) as { candidates: PublicationCandidate[] };
    expect(candidates).toEqual([
      {
        videoId: "video-match",
        title: "Title edited in YouTube Studio",
        publishedAt: "2026-12-05T12:01:00.000Z",
        url: "https://www.youtube.com/watch?v=video-match",
      },
    ]);

    const attached = await reconcile(app, publication, { videoId: "video-match" });
    expect(attached.status).toBe(200);
    const resolved = (await attached.json()) as { publication: Publication };
    expect(resolved.publication).toMatchObject({
      status: "published",
      providerPostId: "video-match",
      providerUrl: "https://www.youtube.com/watch?v=video-match",
      demo: false,
    });
  });

  it("accepts a watch URL and refuses a video outside the channel", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    await liveApp({
      captured,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      recentUploads: async () => [
        {
          postId: "video-match",
          title: "A live upload",
          description: captured[0]!.description,
          publishedAt: "2026-12-05T12:01:00.000Z",
          url: "https://www.youtube.com/watch?v=video-match",
        },
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    const missing = await reconcile(app, publication, {
      videoUrl: "https://youtu.be/vid-missing",
    });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_VIDEO_NOT_FOUND",
    );

    const attached = await reconcile(app, publication, {
      videoUrl: "https://www.youtube.com/watch?v=video-match&t=30",
    });
    expect(attached.status).toBe(200);
    const resolved = (await attached.json()) as { publication: Publication };
    expect(resolved.publication).toMatchObject({
      status: "published",
      providerPostId: "video-match",
    });
  });

  it("refuses to attach the same video to a second publication", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    await liveApp({
      captured,
      failures: [
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
      ],
      reconcile: async () => ({ status: "not-found" }),
      recentUploads: async () => [
        {
          postId: "vid-shared1",
          title: "A live upload",
          description: captured[0]!.description,
          publishedAt: "2026-12-05T12:01:00.000Z",
          url: "https://www.youtube.com/watch?v=vid-shared1",
        },
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const account = await connectAccount(app);
    const firstProject = await createProject(app);
    renderRevision = firstProject.version;
    const first = await draftPublication(app, firstProject.id, account.id);
    expect((await confirm(app, first)).status).toBe(502);
    expect((await reconcile(app, first, { videoId: "vid-shared1" })).status).toBe(200);

    const secondProject = await createProject(app);
    renderRevision = secondProject.version;
    const second = await draftPublication(app, secondProject.id, account.id);
    expect((await confirm(app, second)).status).toBe(502);

    const conflict = await reconcile(app, second, { videoId: "vid-shared1" });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_VIDEO_ALREADY_LINKED",
    );
    const listed = await apiRequest(app.url, "/api/studio/publications");
    const { publications } = (await listed.json()) as { publications: Publication[] };
    expect(publications.find((item) => item.id === second.id)?.status).toBe("ambiguous");
  });

  it("lets the owner release a mistakenly linked video for the right publication", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    await liveApp({
      captured,
      failures: [
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
      ],
      reconcile: async () => ({ status: "not-found" }),
      recentUploads: async () => [
        {
          postId: "vid-reasign",
          title: "The intended upload",
          description: captured[0]!.description,
          publishedAt: "2026-12-05T12:01:00.000Z",
          url: "https://www.youtube.com/watch?v=vid-reasign",
        },
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const account = await connectAccount(app);
    const wrongProject = await createProject(app);
    renderRevision = wrongProject.version;
    const wrong = await draftPublication(app, wrongProject.id, account.id);
    expect((await confirm(app, wrong)).status).toBe(502);
    expect((await reconcile(app, wrong, { videoId: "vid-reasign" })).status).toBe(200);

    const rightProject = await createProject(app);
    renderRevision = rightProject.version;
    const right = await draftPublication(app, rightProject.id, account.id);
    expect((await confirm(app, right)).status).toBe(502);
    const blocked = await reconcile(app, right, { videoId: "vid-reasign" });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_VIDEO_ALREADY_LINKED",
    );

    // A workspace editor can see the row but cannot release the owner's link.
    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: USER_B.email, role: "editor" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } })
      .member;
    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(accepted.status).toBe(200);
    const denied = await apiRequest(
      app.url,
      `/api/studio/publications/${wrong.id}/release-video`,
      { method: "POST" },
      USER_B.token,
    );
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_OWNER_RELEASE_REQUIRED",
    );

    // The owner releases it; the wrong publication becomes ambiguous, not a draft.
    const released = await apiRequest(
      app.url,
      `/api/studio/publications/${wrong.id}/release-video`,
      { method: "POST" },
    );
    expect(released.status).toBe(200);
    const releasedPublication = ((await released.json()) as { publication: Publication })
      .publication;
    expect(releasedPublication).toMatchObject({
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: null,
      // The upload is still in the channel, so automatic checks stay off until
      // the owner acts; otherwise the sweep would re-link the same video.
      reconcilePausedAt: expect.any(String),
    });

    // The right publication can now claim the same video.
    const claimed = await reconcile(app, right, { videoId: "vid-reasign" });
    expect(claimed.status).toBe(200);
    expect(((await claimed.json()) as { publication: Publication }).publication).toMatchObject({
      status: "published",
      providerPostId: "vid-reasign",
      providerUrl: "https://www.youtube.com/watch?v=vid-reasign",
    });

    const listed = await apiRequest(app.url, "/api/studio/publications");
    const { publications } = (await listed.json()) as { publications: Publication[] };
    expect(publications.find((item) => item.id === wrong.id)).toMatchObject({
      status: "ambiguous",
      providerPostId: null,
      reconcilePausedAt: expect.any(String),
    });
    expect(publications.find((item) => item.id === right.id)?.status).toBe("published");
  });

  it("keeps one video linked when two attaches race", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    await liveApp({
      captured,
      failures: [
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
      ],
      reconcile: async () => ({ status: "not-found" }),
      recentUploads: async () => [
        {
          postId: "vid-race001",
          title: "A raced upload",
          description: captured[0]!.description,
          publishedAt: "2026-12-05T12:01:00.000Z",
          url: "https://www.youtube.com/watch?v=vid-race001",
        },
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const account = await connectAccount(app);
    const firstProject = await createProject(app);
    renderRevision = firstProject.version;
    const first = await draftPublication(app, firstProject.id, account.id);
    expect((await confirm(app, first)).status).toBe(502);

    const secondProject = await createProject(app);
    renderRevision = secondProject.version;
    const second = await draftPublication(app, secondProject.id, account.id);
    expect((await confirm(app, second)).status).toBe(502);

    const responses = await Promise.all([
      reconcile(app, first, { videoId: "vid-race001" }),
      reconcile(app, second, { videoId: "vid-race001" }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const conflict = responses.find((response) => response.status === 409)!;
    expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_VIDEO_ALREADY_LINKED",
    );

    const listed = await apiRequest(app.url, "/api/studio/publications");
    const { publications } = (await listed.json()) as { publications: Publication[] };
    expect(
      publications.filter(
        (item) => item.status === "published" && item.providerPostId === "vid-race001",
      ),
    ).toHaveLength(1);
  });

  it("waits out the grace period, then resolves a matching upload", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({
        status: "published",
        postId: "yt_reconciled",
        url: "https://www.youtube.com/watch?v=yt_reconciled",
      }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    const pending = await reconcile(app, publication);
    expect(pending.status).toBe(409);
    expect(((await pending.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_RECONCILIATION_PENDING",
    );
    expect(calls.reconciled).toHaveLength(0);

    clock += 61_000;
    const resolved = await reconcile(app, publication);
    expect(resolved.status).toBe(200);
    const result = (await resolved.json()) as {
      publication: Publication;
      reconciled: "published";
    };
    expect(result.reconciled).toBe("published");
    expect(result.publication.status).toBe("published");
    expect(result.publication.demo).toBe(false);
    expect(result.publication.providerPostId).toBe("yt_reconciled");
    expect(result.publication.providerUrl).toBe("https://www.youtube.com/watch?v=yt_reconciled");
    expect(calls.reconciled).toEqual([
      {
        accessToken: "channel-token",
        title: "A live publication",
        description: "Uploaded through the adapter.",
        attemptedAt: "2026-12-05T12:00:00.000Z",
        correlationToken: expect.any(String),
      },
    ]);
    expect(captured).toHaveLength(1);
  });

  it("leaves the publication ambiguous when no matching upload exists", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    clock += 61_000;
    const unresolved = await reconcile(app, publication);
    expect(unresolved.status).toBe(409);
    expect(((await unresolved.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );
    const listed = await apiRequest(app.url, "/api/studio/publications");
    const rows = ((await listed.json()) as { publications: Publication[] }).publications;
    expect(rows.find((row) => row.id === publication.id)?.status).toBe("ambiguous");

    const retried = await confirm(app, publication);
    expect(retried.status).toBe(409);
    expect(((await retried.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );
    expect(captured).toHaveLength(1);
    expect(calls.reconciled).toHaveLength(1);
  });

  it("reopens only when the owner confirms the upload was not created", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    clock += 61_000;
    const unresolved = await reconcile(app, publication);
    expect(unresolved.status).toBe(409);
    expect(((await unresolved.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );

    const confirmed = await reconcile(app, publication, { confirmedNotUploaded: true });
    expect(confirmed.status).toBe(200);
    const result = (await confirmed.json()) as {
      publication: Publication;
      reconciled: "published" | "not-uploaded";
    };
    expect(result.reconciled).toBe("not-uploaded");
    expect(result.publication.status).toBe("draft");

    const retried = await confirm(app, publication);
    expect(retried.status).toBe(200);
    expect(captured).toHaveLength(2);
    expect(calls.reconciled).toHaveLength(2);
  });

  it("refuses an editor's owner confirmation and leaves the publication ambiguous", async () => {
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;

    // The owner invites the second account as an editor of this workspace.
    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: USER_B.email, role: "editor" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } })
      .member;
    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(accepted.status).toBe(200);

    // The editor drafts and confirms against the owner's shared project, then
    // the provider outcome is unknown.
    const accounts = await apiRequest(
      app.url,
      "/api/studio/publishing/accounts",
      { method: "POST", body: JSON.stringify({ displayName: "Editor channel" }) },
      USER_B.token,
    );
    expect(accounts.status).toBe(201);
    const account = ((await accounts.json()) as { account: PublishingAccount }).account;
    const drafted = await apiRequest(
      app.url,
      "/api/studio/publications",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          accountId: account.id,
          title: "An editor's publication",
          description: "Drafted by a workspace editor.",
          visibility: "private",
          scheduledAt: "2027-01-01T12:00:00.000Z",
          timezone: "UTC",
        }),
      },
      USER_B.token,
    );
    expect(drafted.status).toBe(201);
    const publication = ((await drafted.json()) as { publication: Publication }).publication;
    const confirmed = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({
          confirmed: true,
          expectedFingerprint: publication.renderFingerprint,
        }),
      },
      USER_B.token,
    );
    expect(confirmed.status).toBe(502);
    expect(((await confirmed.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );

    const reopened = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/reconcile`,
      { method: "POST", body: JSON.stringify({ confirmedNotUploaded: true }) },
      USER_B.token,
    );
    expect(reopened.status).toBe(403);
    expect(((await reopened.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_OWNER_CONFIRMATION_REQUIRED",
    );
    // The refusal happens before the channel lookup, so nothing was reconciled.
    expect(calls.reconciled).toHaveLength(0);

    const listed = await apiRequest(app.url, "/api/studio/publications", {}, USER_B.token);
    const rows = ((await listed.json()) as { publications: Publication[] }).publications;
    expect(rows.find((row) => row.id === publication.id)?.status).toBe("ambiguous");
    expect(captured).toHaveLength(1);
  });

  it("stores an editor's publication under the workspace owner so the owner can reopen it", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "not-found" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;

    const invite = await apiRequest(app.url, "/api/studio/team/invitations", {
      method: "POST",
      body: JSON.stringify({ email: USER_B.email, role: "editor" }),
    });
    expect(invite.status).toBe(201);
    const invitation = ((await invite.json()) as { member: TeamMember & { inviteToken: string } })
      .member;
    const accepted = await apiRequest(
      app.url,
      "/api/studio/team/accept",
      { method: "POST", body: JSON.stringify({ token: invitation.inviteToken }) },
      USER_B.token,
    );
    expect(accepted.status).toBe(200);

    const accounts = await apiRequest(
      app.url,
      "/api/studio/publishing/accounts",
      { method: "POST", body: JSON.stringify({ displayName: "Editor channel" }) },
      USER_B.token,
    );
    expect(accounts.status).toBe(201);
    const account = ((await accounts.json()) as { account: PublishingAccount }).account;
    const drafted = await apiRequest(
      app.url,
      "/api/studio/publications",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          accountId: account.id,
          title: "A shared publication",
          description: "Drafted by a workspace editor.",
          visibility: "private",
          scheduledAt: "2027-01-01T12:00:00.000Z",
          timezone: "UTC",
        }),
      },
      USER_B.token,
    );
    expect(drafted.status).toBe(201);
    const publication = ((await drafted.json()) as { publication: Publication }).publication;
    const confirmed = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({
          confirmed: true,
          expectedFingerprint: publication.renderFingerprint,
        }),
      },
      USER_B.token,
    );
    expect(confirmed.status).toBe(502);
    expect(((await confirmed.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_AMBIGUOUS",
    );

    // The workspace owns the row, so both sides read the same publication.
    const stored = app.supabase.studioRecords.find(
      (record) => record.kind === "publication" && record.id === publication.id,
    );
    expect(stored?.owner_id).toBe(USER_A.id);

    for (const token of [USER_A.token, USER_B.token]) {
      const listed = await apiRequest(app.url, "/api/studio/publications", {}, token);
      const rows = ((await listed.json()) as { publications: Publication[] }).publications;
      expect(rows.find((row) => row.id === publication.id)?.status).toBe("ambiguous");
    }

    // The owner can confirm no upload exists, which reopens the draft.
    clock += 61_000;
    const reopened = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/reconcile`,
      { method: "POST", body: JSON.stringify({ confirmedNotUploaded: true }) },
      USER_A.token,
    );
    expect(reopened.status).toBe(200);
    const reopenedBody = (await reopened.json()) as {
      publication: Publication;
      reconciled: "published" | "not-uploaded";
    };
    expect(reopenedBody.reconciled).toBe("not-uploaded");
    expect(reopenedBody.publication.status).toBe("draft");

    // The owner can publish the reopened draft with the editor's account.
    const retried = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({
          confirmed: true,
          expectedFingerprint: publication.renderFingerprint,
        }),
      },
      USER_A.token,
    );
    expect(retried.status).toBe(200);
    expect(((await retried.json()) as { publication: Publication }).publication.status).toBe(
      "published",
    );
    expect(captured).toHaveLength(2);
    expect(calls.reconciled).toHaveLength(1);

    const editorView = await apiRequest(app.url, "/api/studio/publications", {}, USER_B.token);
    const editorRows = ((await editorView.json()) as { publications: Publication[] }).publications;
    expect(editorRows.find((row) => row.id === publication.id)?.status).toBe("published");
  });

  it("leaves the publication ambiguous when several uploads match", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      failures: [new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload.")],
      reconcile: async () => ({ status: "multiple" }),
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    clock += 61_000;
    const unresolved = await reconcile(app, publication);
    expect(unresolved.status).toBe(409);
    expect(((await unresolved.json()) as { error: { code: string } }).error.code).toBe(
      "PUBLICATION_MULTIPLE_MATCHES",
    );
    const listed = await apiRequest(app.url, "/api/studio/publications");
    const rows = ((await listed.json()) as { publications: Publication[] }).publications;
    expect(rows.find((row) => row.id === publication.id)?.status).toBe("ambiguous");
    expect(rows.find((row) => row.id === publication.id)).toMatchObject({
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: null,
    });
    expect(captured).toHaveLength(1);
    expect(calls.reconciled).toHaveLength(1);
  });

  it("refuses to reconcile after the owner reconnects a different channel", async () => {
    let clock = Date.parse("2026-12-05T12:00:00.000Z");
    let renderRevision = 1;
    let channelId = "channel-a";
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      now: () => clock,
      channel: async () => ({ id: channelId, title: channelId }),
      recentUploads: async () => [],
      reconcile: async () => ({ status: "not-found" }),
      failures: [
        new ApiError(502, "PUBLICATION_AMBIGUOUS", "YouTube did not confirm the upload."),
      ],
      records: (projectId) => [
        render(projectId, "render-ready", renderRevision, "ready", "2026-12-01T12:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
    renderRevision = project.version;
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);
    expect((await confirm(app, publication)).status).toBe(502);

    // The owner reconnected a different channel before the outcome was known.
    channelId = "channel-b";
    clock += 61_000;

    const refused = await reconcile(app, publication);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "YOUTUBE_CHANNEL_CHANGED",
    );

    const listed = await apiRequest(
      app.url,
      `/api/studio/publications/${publication.id}/candidates`,
    );
    expect(listed.status).toBe(409);
    expect(((await listed.json()) as { error: { code: string } }).error.code).toBe(
      "YOUTUBE_CHANNEL_CHANGED",
    );

    // Neither lookup queried the new channel, so it cannot report a false miss.
    expect(calls.reconciled).toEqual([]);
    expect(captured).toHaveLength(1);
  });

  it("returns a stopped reconciliation's reason without a notice email", async () => {
    const project = await createProject(app);
    const account = await connectAccount(app);
    const publication = await draftPublication(app, project.id, account.id);

    // The sweep stores this reason and parks the row when no notifier is
    // configured; the Studio read must return it so the owner still sees the
    // required action.
    const stored = app.supabase.studioRecords.find(
      (record) => record.kind === "publication" && record.id === publication.id,
    );
    expect(stored).toBeTruthy();
    Object.assign(stored!.data as Record<string, unknown>, {
      status: "ambiguous",
      demo: false,
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: null,
      reconcileTerminalReason: "reauth",
    });

    const listed = await apiRequest(app.url, "/api/studio/publications");
    expect(listed.status).toBe(200);
    const { publications } = (await listed.json()) as { publications: Publication[] };
    const row = publications.find((item) => item.id === publication.id);
    expect(row).toMatchObject({
      status: "ambiguous",
      reconcileTerminalReason: "reauth",
      reconcileNotifiedAt: null,
    });
  });
});
