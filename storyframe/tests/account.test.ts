import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/account-contract";
import type { ProjectRecord } from "../shared/project-contract";
import { YOUTUBE_OAUTH_SCOPES } from "../server/youtube-oauth";
import { USER_A, USER_B } from "./fake-supabase";
import { documentFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Supabase Auth, PostgREST, and R2 are local fakes served over HTTP.

async function createProject(appUrl: string, title: string, token: string): Promise<ProjectRecord> {
  const response = await apiRequest(
    appUrl,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title, document: documentFixture() }),
    },
    token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

const APP_ORIGIN = "https://storyframe.test";

const YOUTUBE_ENV = {
  APP_ORIGIN,
  YOUTUBE_DATA_CLIENT_ID: "account-test.apps.googleusercontent.com",
  YOUTUBE_DATA_CLIENT_SECRET: "account-test-secret",
  YOUTUBE_OAUTH_FLOW: "secret",
  YOUTUBE_OAUTH_REDIRECT_URI: `${APP_ORIGIN}/api/oauth/google/callback`,
  YOUTUBE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};

interface GoogleState {
  revokeCalls: number;
  revokeStatus?: number;
}

function googleJson(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function googleFetch(state: GoogleState): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      return googleJson({
        access_token: "account-access-token",
        refresh_token: "account-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: YOUTUBE_OAUTH_SCOPES.join(" "),
      });
    }
    if (url.includes("www.googleapis.com/youtube/v3/channels")) {
      return googleJson({ items: [{ id: "account-channel", snippet: { title: "Account Channel" } }] });
    }
    if (url.includes("oauth2.googleapis.com/revoke")) {
      state.revokeCalls += 1;
      return new Response(null, { status: state.revokeStatus ?? 200 });
    }
    // The same fetch is used for R2, so anything that is not Google must reach
    // the local fake bucket instead of being treated as an unexpected upstream.
    return fetch(input, init);
  }) as typeof fetch;
}

async function connectYouTube(app: TestApp): Promise<void> {
  const start = await apiRequest(app.url, "/api/youtube/oauth/start", {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  expect(start.status).toBe(200);
  const { authorizationUrl } = (await start.json()) as { authorizationUrl: string };
  const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
  const callback = await fetch(
    `${app.url}/api/oauth/google/callback?code=account-code&state=${encodeURIComponent(state)}`,
    { headers: { Cookie: cookie }, redirect: "manual" },
  );
  expect(callback.status).toBe(302);
}

describe("account data export", () => {
  it("requires a verified session", async () => {
    const app = await startTestServer();
    try {
      const response = await apiRequest(app.url, "/api/account/export", {}, null);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
    } finally {
      await app.close();
    }
  });

  it("exports only the caller's records and omits credential material", async () => {
    const app = await startTestServer();
    try {
      await apiRequest(app.url, "/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          displayName: "Ada",
          workspaceName: "Ada's studio",
          settings: { theme: "dark" },
        }),
      });
      const mine = await createProject(app.url, "Mine", USER_A.token);
      await createProject(app.url, "Theirs", USER_B.token);

      app.supabase.studioRecords.push(
        {
          id: randomUUID(),
          owner_id: USER_A.id,
          kind: "preference",
          record_key: "discovery",
          data: { niche: "documentary" },
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
        {
          id: randomUUID(),
          owner_id: USER_A.id,
          kind: "api_key",
          record_key: "hashed-token",
          data: { label: "CI", webhookSecret: "whsec_secret" },
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
        {
          id: randomUUID(),
          owner_id: USER_A.id,
          kind: "youtube_oauth",
          record_key: "default",
          data: { accessToken: "ciphertext", refreshToken: "ciphertext" },
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
        {
          id: randomUUID(),
          owner_id: USER_A.id,
          kind: "public_job",
          record_key: "job-1",
          data: {
            projectId: mine.id,
            webhook: {
              url: "https://hooks.example.test/job",
              signature: "sha256=secret-signature",
              body: "{\"event\":\"job.succeeded\"}",
              status: "queued",
            },
          },
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
      );
      app.supabase.products.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        name: "Ada's product",
        created_at: "2026-11-01T00:00:00.000Z",
      });
      app.supabase.campaigns.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        offer: "Launch offer",
        created_at: "2026-11-01T00:00:00.000Z",
      });
      app.supabase.productAdConcepts.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        status: "proposed",
        created_at: "2026-11-01T00:00:00.000Z",
      });
      app.supabase.media.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        project_id: mine.id,
        kind: "image",
        status: "ready",
        object_key: `media/${USER_A.id}/private-object`,
        byte_size: 10,
      });

      const response = await apiRequest(app.url, "/api/account/export");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("content-disposition")).toContain("storyframe-account-");
      const body = (await response.json()) as {
        schemaVersion: number;
        account: { id: string; email: string | null };
        notice: string;
        excludedStudioKinds: string[];
        data: {
          profile: { owner_id: string }[];
          projects: { id: string; title: string }[];
          products: { name: string }[];
          campaigns: { offer: string }[];
          productAdConcepts: { status: string }[];
          studioRecords: { kind: string; data: Record<string, unknown> }[];
          media: Record<string, unknown>[];
        };
      };

      expect(body.schemaVersion).toBe(1);
      expect(body.account).toEqual({ id: USER_A.id, email: USER_A.email });
      expect(body.notice).toContain("Media file bytes are not included");
      expect(body.excludedStudioKinds).toContain("api_key");
      expect(body.data.profile).toHaveLength(1);
      expect(body.data.projects.map((project) => project.title)).toEqual(["Mine"]);
      expect(body.data.products.map((product) => product.name)).toEqual(["Ada's product"]);
      expect(body.data.campaigns.map((campaign) => campaign.offer)).toEqual(["Launch offer"]);
      expect(body.data.productAdConcepts.map((concept) => concept.status)).toEqual(["proposed"]);
      expect(body.data.studioRecords.map((record) => record.kind)).toEqual(["preference", "public_job"]);
      expect(body.data.studioRecords.find((record) => record.kind === "public_job")?.data.webhook).toEqual({
        url: "https://hooks.example.test/job",
        status: "queued",
      });
      expect(JSON.stringify(body)).not.toContain("whsec_secret");
      expect(JSON.stringify(body)).not.toContain("ciphertext");
      expect(JSON.stringify(body)).not.toContain("secret-signature");
      expect(body.data.media[0]).not.toHaveProperty("object_key");
      expect(JSON.stringify(body)).not.toContain("Theirs");
    } finally {
      await app.close();
    }
  });
});

describe("account deletion", () => {
  it("refuses a missing or inexact confirmation without changing data", async () => {
    const app = await startTestServer();
    try {
      await createProject(app.url, "Keep me", USER_A.token);

      const missing = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: "delete my account" }),
      });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({
        ok: false,
        error: { code: "ACCOUNT_DELETE_CONFIRMATION_REQUIRED" },
      });
      expect(app.supabase.projects).toHaveLength(1);

      const extra = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION, force: true }),
      });
      expect(extra.status).toBe(400);
      expect(await extra.json()).toMatchObject({ ok: false, error: { code: "UNEXPECTED_FIELD" } });
      expect(app.supabase.projects).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("deletes the caller's account, rows, and private objects but nobody else's", async () => {
    const app = await startTestServer();
    try {
      const mine = await createProject(app.url, "Mine", USER_A.token);
      const theirs = await createProject(app.url, "Theirs", USER_B.token);
      app.supabase.studioRecords.push({
        id: randomUUID(),
        owner_id: USER_B.id,
        kind: "workspace_member",
        record_key: USER_A.id,
        data: { workspaceOwnerId: USER_A.id, role: "editor", memberId: "member-b" },
        version: 1,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-01T00:00:00.000Z",
      });
      app.supabase.media.push(
        {
          id: randomUUID(),
          owner_id: USER_A.id,
          project_id: mine.id,
          kind: "image",
          status: "ready",
          object_key: `media/${USER_A.id}/a-object`,
          byte_size: 1,
        },
        {
          id: randomUUID(),
          owner_id: USER_B.id,
          project_id: theirs.id,
          kind: "image",
          status: "ready",
          object_key: `media/${USER_B.id}/b-object`,
          byte_size: 1,
        },
      );
      app.r2.objects.set(`media/${USER_A.id}/a-object`, {
        body: Buffer.from("a"),
        contentType: "image/png",
      });
      app.r2.objects.set(`footage/${USER_A.id}/source`, {
        body: Buffer.from("f"),
        contentType: "video/mp4",
      });
      app.r2.objects.set(`media/${USER_B.id}/b-object`, {
        body: Buffer.from("b"),
        contentType: "image/png",
      });

      const deleted = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toEqual({ ok: true, deleted: true });

      expect(app.supabase.projects.some((project) => project.owner_id === USER_A.id)).toBe(false);
      expect(app.supabase.projects.some((project) => project.owner_id === USER_B.id)).toBe(true);
      expect(
        app.supabase.studioRecords.some(
          (record) =>
            record.owner_id === USER_B.id &&
            record.kind === "workspace_member" &&
            (record.data as { workspaceOwnerId?: string }).workspaceOwnerId === USER_A.id,
        ),
      ).toBe(false);
      expect(app.r2.objects.has(`media/${USER_A.id}/a-object`)).toBe(false);
      expect(app.r2.objects.has(`footage/${USER_A.id}/source`)).toBe(false);
      expect(app.r2.objects.has(`media/${USER_B.id}/b-object`)).toBe(true);

      const after = await apiRequest(app.url, "/api/projects", {}, USER_A.token);
      expect(after.status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("removes a member-side workspace link found beyond the first cleanup page", async () => {
    const app = await startTestServer();
    try {
      const ownerProject = await createProject(app.url, "Owner project", USER_A.token);
      const targetId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
      app.supabase.studioRecords.push({
        id: targetId,
        owner_id: USER_A.id,
        kind: "team_member",
        record_key: `member-${USER_B.id}`,
        data: { userId: USER_B.id, email: USER_B.email, status: "active", role: "editor" },
        version: 1,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-01T00:00:00.000Z",
      });
      // More than one page of stable-ordered rows before the member link.
      for (let index = 0; index < 205; index += 1) {
        app.supabase.studioRecords.push({
          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          owner_id: USER_A.id,
          kind: "team_member",
          record_key: `member-decoy-${index}`,
          data: {
            userId: USER_A.id,
            email: `decoy-${index}@example.test`,
            status: "active",
            role: "editor",
          },
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        });
      }

      const deleted = await apiRequest(
        app.url,
        "/api/account/delete",
        {
          method: "POST",
          body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
        },
        USER_B.token,
      );
      expect(await deleted.json()).toEqual({ ok: true, deleted: true });
      expect(app.supabase.studioRecords.some((row) => row.id === targetId)).toBe(false);
      expect(
        app.supabase.studioRecords.filter((row) => row.kind === "team_member"),
      ).toHaveLength(205);
      expect(app.supabase.projects.some((row) => row.id === ownerProject.id)).toBe(true);
      expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("keeps the account when a private object cannot be deleted", async () => {
    const lockedKey = `media/${USER_A.id}/locked`;
    const app = await startTestServer({ r2: { failDeleteKeys: [lockedKey] } });
    try {
      const project = await createProject(app.url, "Retry me", USER_A.token);
      app.supabase.media.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        project_id: project.id,
        kind: "image",
        status: "ready",
        object_key: lockedKey,
        byte_size: 1,
      });
      app.r2.objects.set(lockedKey, { body: Buffer.from("x"), contentType: "image/png" });

      const response = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "ACCOUNT_MEDIA_UNAVAILABLE" },
      });

      const after = await apiRequest(app.url, "/api/projects", {}, USER_A.token);
      expect(after.status).toBe(200);
      expect(app.r2.objects.has(lockedKey)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("fails closed when private media storage is not configured", async () => {
    const app = await startTestServer({ env: { R2_ENDPOINT: "" } });
    try {
      await createProject(app.url, "Keep without storage", USER_A.token);

      const response = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "ACCOUNT_MEDIA_UNAVAILABLE" },
      });
      expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("cancels an active subscription before the auth user is deleted", async () => {
    const lockedKey = `media/${USER_A.id}/locked-billing`;
    const app = await startTestServer({ r2: { failDeleteKeys: [lockedKey] } });
    try {
      const checkoutResponse = await apiRequest(app.url, "/api/billing/checkout", {
        method: "POST",
        headers: { "Idempotency-Key": "account-delete-billing-1" },
        body: JSON.stringify({ planId: "creator", term: "month", seats: 1 }),
      });
      expect(checkoutResponse.status).toBe(201);
      const checkout = (await checkoutResponse.json()) as { checkout: { id: string } };
      const completed = await apiRequest(
        app.url,
        `/api/billing/fake-checkout/${checkout.checkout.id}/complete`,
        { method: "POST" },
      );
      expect(completed.status).toBe(200);

      const project = await createProject(app.url, "Cancel billing on delete", USER_A.token);
      app.supabase.media.push({
        id: randomUUID(),
        owner_id: USER_A.id,
        project_id: project.id,
        kind: "image",
        status: "ready",
        object_key: lockedKey,
        byte_size: 1,
      });
      app.r2.objects.set(lockedKey, { body: Buffer.from("x"), contentType: "image/png" });

      // The locked object fails the delete after billing has been canceled,
      // so the account survives long enough to inspect the subscription row.
      const response = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(response.status).toBe(503);

      expect(app.supabase.billingSubscriptions).toHaveLength(1);
      expect(app.supabase.billingSubscriptions[0]).toMatchObject({
        status: "active",
        cancel_at_period_end: true,
      });
      expect(app.supabase.projects.some((row) => row.id === project.id)).toBe(true);
      expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("revokes the YouTube connection before deleting the account", async () => {
    const google: GoogleState = { revokeCalls: 0 };
    const app = await startTestServer({ env: YOUTUBE_ENV, fetchImpl: googleFetch(google) });
    try {
      await createProject(app.url, "Revoke on delete", USER_A.token);
      await connectYouTube(app);
      expect(
        app.supabase.studioRecords.some(
          (record) => record.owner_id === USER_A.id && record.kind === "youtube_oauth",
        ),
      ).toBe(true);

      const response = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        headers: { Origin: APP_ORIGIN },
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(await response.json()).toEqual({ ok: true, deleted: true });
      expect(google.revokeCalls).toBe(1);
      expect(
        app.supabase.studioRecords.some(
          (record) => record.owner_id === USER_A.id && record.kind === "youtube_oauth",
        ),
      ).toBe(false);
      expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("keeps the account when Google rejects the YouTube revocation", async () => {
    const google: GoogleState = { revokeCalls: 0, revokeStatus: 500 };
    const app = await startTestServer({ env: YOUTUBE_ENV, fetchImpl: googleFetch(google) });
    try {
      await createProject(app.url, "Retry the revoke", USER_A.token);
      await connectYouTube(app);

      const response = await apiRequest(app.url, "/api/account/delete", {
        method: "POST",
        headers: { Origin: APP_ORIGIN },
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "YOUTUBE_REVOKE_FAILED" },
      });
      expect(google.revokeCalls).toBe(1);
      expect((await apiRequest(app.url, "/api/projects", {}, USER_A.token)).status).toBe(200);

      const token = app.supabase.studioRecords.find(
        (record) => record.owner_id === USER_A.id && record.kind === "youtube_oauth",
      );
      expect((token?.data as { revocationPending?: boolean } | undefined)?.revocationPending).toBe(true);
    } finally {
      await app.close();
    }
  });
});
