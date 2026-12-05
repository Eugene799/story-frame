import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import type { Publication, PublishingAccount } from "../shared/studio-contract";
import type { VideoExportRecord, VideoExportStatus, VideoUsageSummary } from "../shared/video-contract";
import { ApiError } from "../server/api-error";
import {
  createFakeStudioProviders,
  type StudioProviders,
  type StudioPublishInput,
} from "../server/fake-studio";
import type { StudioPublicationDeps } from "../server/studio";
import { USER_A } from "./fake-supabase";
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
  status: VideoExportStatus,
  createdAt: string,
): VideoExportRecord {
  return {
    id,
    projectId,
    projectRevision: 1,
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
    captured: StudioPublishInput[];
  }): Promise<{ tokenOwnerIds: string[]; listed: string[]; played: string[] }> {
    const tokenOwnerIds: string[] = [];
    const listed: string[] = [];
    const played: string[] = [];
    const base = createFakeStudioProviders();
    const providers: StudioProviders = {
      ...base,
      publishMode: "youtube",
      async publish(input) {
        options.captured.push(input);
        return {
          postId: "yt_video_1",
          url: "https://www.youtube.com/watch?v=yt_video_1",
        };
      },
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
    };

    await app.close();
    app = await startTestServer({ studioProviders: providers, publicationDeps: publication });
    return { tokenOwnerIds, listed, played };
  }

  it("uploads the newest finished render with the authorized channel token", async () => {
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-older", "ready", "2026-12-01T10:00:00.000Z"),
        render(projectId, "render-newer", "ready", "2026-12-01T11:00:00.000Z"),
        render(projectId, "render-failed", "failed", "2026-12-01T12:00:00.000Z"),
        render(projectId, "render-pending", "pending", "2026-12-01T13:00:00.000Z"),
      ],
    });

    const project = await createProject(app);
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
      description: "Uploaded through the adapter.",
      visibility: "private",
      scheduledAt: "2027-01-01T12:00:00.000Z",
      videoUrl: "https://media.example.invalid/render-newer.mp4?sig=test",
      accessToken: "channel-token",
    });
  });

  it("refuses to publish when no finished render exists", async () => {
    const captured: StudioPublishInput[] = [];
    const calls = await liveApp({
      captured,
      records: (projectId) => [
        render(projectId, "render-pending", "pending", "2026-12-01T12:00:00.000Z"),
        render(projectId, "render-failed", "failed", "2026-12-01T13:00:00.000Z"),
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
        render(projectId, "render-ready", "ready", "2026-12-01T12:00:00.000Z"),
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
});
