import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectRecord } from "../shared/project-contract";
import type { BackupBundle, DiscoveryStateResponse } from "../shared/studio-contract";
import { SERVICE_ROLE_KEY } from "./fake-supabase";
import { FAKE_KEY, apiRequest, startTestServer, type TestApp } from "./server-helpers";

/**
 * Phase 17, 22, and D6 are verification gates, not product features. These
 * checks exercise their local fake-backed equivalents and are deliberately
 * named "local": they do not claim hosted load, isolated infrastructure, or
 * real-provider launch readiness.
 */

const PREFERENCES = {
  niche: "home coffee",
  subniches: ["budget setups"],
  audience: "first-time espresso buyers",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 60,
  longFormDurationSeconds: 600,
  avoidTopics: ["medical claims"],
};

function projectDocument() {
  const document = emptyDocument("story");
  document.summary = "A local gate fixture for backup and restore.";
  return document;
}

async function createProject(app: TestApp, title = "Local gate fixture"): Promise<ProjectRecord> {
  const response = await apiRequest(app.url, "/api/projects", {
    method: "POST",
    body: JSON.stringify({ projectType: "story", title, document: projectDocument() }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectRecord }).project;
}

describe("local Phase 17 launch audit", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("keeps health cheap and free of provider or service credentials", async () => {
    const response = await fetch(`${app.url}/api/health`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ok: true,
      ready: { auth: true, ledger: true, storage: true },
      providers: {
        ollama: "present",
        deepgram: "missing",
        json2video: "missing",
        leonardo: "missing",
        cloudflare: "missing",
        elevenlabs: "missing",
        resend: "missing",
        everypixel: "missing",
        pexels: "missing",
        pixabay: "missing",
      },
    });
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain(SERVICE_ROLE_KEY);
    expect(text).not.toContain("test-secret-access-key");
  });

  it("rejects missing sessions and foreign browser origins before project work", async () => {
    const unauthenticated = await apiRequest(app.url, "/api/projects", {}, null);
    expect(unauthenticated.status).toBe(401);
    expect(((await unauthenticated.json()) as { error: { code: string } }).error.code).toBe(
      "UNAUTHORIZED",
    );

    const foreignOrigin = await apiRequest(app.url, "/api/projects", {
      headers: { Origin: "https://attacker.example" },
    });
    expect(foreignOrigin.status).toBe(403);
    expect(((await foreignOrigin.json()) as { error: { code: string } }).error.code).toBe(
      "ORIGIN_NOT_ALLOWED",
    );

    const publicJob = await apiRequest(
      app.url,
      "/api/public/jobs",
      { method: "POST", body: JSON.stringify({}) },
      null,
    );
    expect(publicJob.status).toBe(401);
  });

  it("stores only API-key digests and never returns the token in a key list", async () => {
    const created = await apiRequest(app.url, "/api/studio/api-keys", {
      method: "POST",
      body: JSON.stringify({ label: "launch audit client" }),
    });
    expect(created.status).toBe(201);
    const key = ((await created.json()) as { key: { id: string; token: string } }).key;
    expect(key.token.startsWith("sf_")).toBe(true);

    const list = await apiRequest(app.url, "/api/studio/api-keys");
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(key.token);
    expect(text).toContain(key.id);
  });
});

describe("local Phase 22 load and restore gate", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("serves concurrent authenticated reads without failures", async () => {
    const project = await createProject(app);
    const latencies = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const started = performance.now();
        const response = await apiRequest(app.url, `/api/projects/${project.id}`);
        const elapsed = performance.now() - started;
        expect(response.status).toBe(200);
        return elapsed;
      }),
    );
    const sorted = [...latencies].sort((left, right) => left - right);
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    // This is a local smoke bound, not a hosted capacity SLA.
    expect(p95).toBeLessThan(2_000);
  });

  it("restores a backup into an isolated fresh instance with a new project id", async () => {
    const source = await createProject(app, "Restore source");
    const exported = await apiRequest(app.url, `/api/studio/projects/${source.id}/backup`);
    expect(exported.status).toBe(200);
    const bundle = ((await exported.json()) as { bundle: BackupBundle }).bundle;
    expect(bundle.project.title).toBe("Restore source");

    const restoredApp = await startTestServer();
    try {
      const imported = await apiRequest(restoredApp.url, "/api/studio/backups/import", {
        method: "POST",
        body: JSON.stringify(bundle),
      });
      expect(imported.status).toBe(201);
      const result = (await imported.json()) as { project: ProjectRecord; warnings: string[] };
      expect(result.project.id).not.toBe(source.id);
      expect(result.project.title).toBe("Restore source");
      expect(result.project.document.summary).toBe(projectDocument().summary);

      const readBack = await apiRequest(restoredApp.url, `/api/projects/${result.project.id}`);
      expect(readBack.status).toBe(200);
      expect(((await readBack.json()) as { project: ProjectRecord }).project.id).toBe(
        result.project.id,
      );
    } finally {
      await restoredApp.close();
    }
  });
});

describe("local D6 discovery provenance audit", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("labels every idea and evidence item as demo and preserves conversion provenance", async () => {
    const preferences = await apiRequest(app.url, "/api/studio/preferences", {
      method: "PUT",
      body: JSON.stringify(PREFERENCES),
    });
    expect(preferences.status).toBe(200);

    const refreshed = await apiRequest(app.url, "/api/studio/discover/refresh?format=short", {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    const state = (await refreshed.json()) as DiscoveryStateResponse;
    expect(state.demo).toBe(true);
    expect(state.ideas.length).toBeGreaterThan(0);
    expect(state.evidence.length).toBeGreaterThan(0);
    expect(state.evidence.every((item) => item.demo)).toBe(true);

    const evidenceIds = new Set(state.evidence.map((item) => item.id));
    for (const idea of state.ideas) {
      expect(idea.demo).toBe(true);
      expect(idea.evidenceClass).toBe("demo");
      expect(idea.evidenceIds.length).toBeGreaterThan(0);
      expect(idea.evidenceIds.every((id) => evidenceIds.has(id))).toBe(true);
      expect(idea.limitations.length).toBeGreaterThan(0);
    }

    const converted = await apiRequest(app.url, `/api/studio/ideas/${state.ideas[0].id}/project`, {
      method: "POST",
    });
    expect(converted.status).toBe(201);
    const result = (await converted.json()) as {
      project: ProjectRecord;
      idea: { projectId: string | null; demo: boolean };
    };
    expect(result.idea.demo).toBe(true);
    expect(result.idea.projectId).toBe(result.project.id);
    expect(result.project.id).toBeTruthy();
  });
});
