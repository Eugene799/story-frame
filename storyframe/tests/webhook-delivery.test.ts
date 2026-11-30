import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectRecord } from "../shared/project-contract";
import type { ApiKeyCreated, PublicJob } from "../shared/studio-contract";
import type { StudioRow, StudioStore } from "../server/studio-store";
import {
  createHttpWebhookTransport,
  createPinnedLookup,
  createWebhookDispatcher,
  type WebhookRequestInput,
  type WebhookTransport,
} from "../server/webhook-delivery";
import { apiRequest, startTestServer } from "./server-helpers";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const BODY = JSON.stringify({
  event: "job.succeeded",
  jobId: "job-1",
  createdAt: "2026-11-29T11:59:00.000Z",
});

function row(overrides: Record<string, unknown> = {}, version = 1, id = "job-1"): StudioRow {
  return {
    id,
    ownerId: "owner-1",
    kind: "public_job",
    recordKey: "idempotency-1",
    data: {
      projectId: "project-1",
      kind: "render",
      status: "succeeded",
      demo: true,
      result: { demo: true, message: "Fake job completed locally." },
      webhook: {
        url: "https://hooks.example.test/job",
        signature: "sha256=abc",
        body: BODY,
        status: "queued",
        attempts: 0,
        nextAttemptAt: new Date(NOW - 1000).toISOString(),
        deliveredAt: null,
        lastStatusCode: null,
        lastError: null,
        ...overrides,
      },
    },
    version,
    createdAt: "2026-11-29T11:59:00.000Z",
    updatedAt: "2026-11-29T11:59:00.000Z",
  };
}

function memoryStore(initial: StudioRow[]): {
  store: StudioStore;
  rows: StudioRow[];
} {
  const rows = initial;
  const store = {
    async listAll(_kind: string, options: { limit?: number; afterId?: string } = {}) {
      const limit = Math.max(1, Math.min(200, options.limit ?? 500));
      return rows
        .filter((entry) => !options.afterId || entry.id > options.afterId)
        .slice()
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, limit)
        .map((entry) => ({ ...entry, data: structuredClone(entry.data) }));
    },
    async update(_ownerId: string, _kind: string, id: string, data: Record<string, unknown>, version: number) {
      const entry = rows.find((candidate) => candidate.id === id);
      if (!entry) throw new Error("missing row");
      if (entry.version !== version) throw new Error("stale row");
      entry.data = structuredClone(data);
      entry.version += 1;
      entry.updatedAt = new Date(NOW).toISOString();
      return { ...entry, data: structuredClone(entry.data) };
    },
  } as unknown as StudioStore;
  return { store, rows };
}

function webhookOf(entry: StudioRow): Record<string, unknown> {
  return entry.data.webhook as Record<string, unknown>;
}

function deliverWith(
  transport: WebhookTransport,
  url = "https://hooks.example.test/job",
): Promise<{ ok: boolean; statusCode: number | null; error: string | null }> {
  return transport.deliver({ url, body: BODY, signature: "sha256=abc", idempotencyKey: "job:job-1" });
}

describe("durable webhook delivery", () => {
  it("delivers the exact signed payload with a stable idempotency key", async () => {
    const calls: Parameters<WebhookTransport["deliver"]>[0][] = [];
    const transport: WebhookTransport = {
      async deliver(input) {
        calls.push(input);
        return { ok: true, statusCode: 204, error: null };
      },
    };
    const { store, rows } = memoryStore([row()]);
    const dispatcher = createWebhookDispatcher({
      store,
      transport,
      now: () => NOW,
    });

    await expect(dispatcher.sweep()).resolves.toMatchObject({ delivered: 1, failed: 0 });
    expect(calls).toEqual([
      {
        url: "https://hooks.example.test/job",
        body: BODY,
        signature: "sha256=abc",
        idempotencyKey: "job:job-1",
      },
    ]);
    expect(webhookOf(rows[0])).toMatchObject({
      status: "delivered",
      attempts: 1,
      nextAttemptAt: null,
      lastStatusCode: 204,
      lastError: null,
    });
    expect(webhookOf(rows[0]).deliveredAt).toBe(new Date(NOW).toISOString());
  });

  it("persists a retry and succeeds after a restart at the next due time", async () => {
    const calls: Parameters<WebhookTransport["deliver"]>[0][] = [];
    let succeeds = false;
    const transport: WebhookTransport = {
      async deliver(input) {
        calls.push(input);
        return succeeds
          ? { ok: true, statusCode: 200, error: null }
          : { ok: false, statusCode: 503, error: "HTTP 503" };
      },
    };
    const { store, rows } = memoryStore([row()]);
    const first = createWebhookDispatcher({
      store,
      transport,
      now: () => NOW,
      baseDelayMs: 1000,
      maxDelayMs: 10_000,
    });

    await expect(first.sweep()).resolves.toMatchObject({ delivered: 0, failed: 1 });
    expect(webhookOf(rows[0])).toMatchObject({
      status: "retrying",
      attempts: 1,
      nextAttemptAt: new Date(NOW + 1000).toISOString(),
      lastStatusCode: 503,
      lastError: "HTTP 503",
    });

    // A new dispatcher has no in-memory state; only the persisted row survives.
    succeeds = true;
    const second = createWebhookDispatcher({
      store,
      transport,
      now: () => NOW + 1001,
      baseDelayMs: 1000,
      maxDelayMs: 10_000,
    });
    await expect(second.sweep()).resolves.toMatchObject({ delivered: 1, failed: 0 });
    expect(webhookOf(rows[0])).toMatchObject({
      status: "delivered",
      attempts: 2,
      nextAttemptAt: null,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
  });

  it("records exhausted delivery as failed and does not retry it", async () => {
    const transport: WebhookTransport = {
      async deliver() {
        return { ok: false, statusCode: 500, error: "HTTP 500" };
      },
    };
    const { store, rows } = memoryStore([row()]);
    const first = createWebhookDispatcher({
      store,
      transport,
      now: () => NOW,
      maxAttempts: 2,
      baseDelayMs: 1000,
    });
    await first.sweep();
    expect(webhookOf(rows[0])).toMatchObject({ status: "retrying", attempts: 1 });

    const second = createWebhookDispatcher({
      store,
      transport,
      now: () => NOW + 1000,
      maxAttempts: 2,
      baseDelayMs: 1000,
    });
    await second.sweep();
    expect(webhookOf(rows[0])).toMatchObject({
      status: "failed",
      attempts: 2,
      nextAttemptAt: null,
      lastError: "HTTP 500",
    });

    const third = createWebhookDispatcher({ store, transport, now: () => NOW + 100_000 });
    await expect(third.sweep()).resolves.toMatchObject({ delivered: 0, failed: 0, skipped: 1 });
  });

  it("does not deliver a row before its persisted next attempt", async () => {
    const deliver = vi.fn(async () => ({ ok: true, statusCode: 200, error: null }));
    const { store } = memoryStore([
      row({ nextAttemptAt: new Date(NOW + 60_000).toISOString() }),
    ]);
    const dispatcher = createWebhookDispatcher({
      store,
      transport: { deliver },
      now: () => NOW,
    });
    await expect(dispatcher.sweep()).resolves.toMatchObject({ delivered: 0, skipped: 1 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("pages past a not-yet-due backlog instead of starving a later delivery", async () => {
    const future = new Date(NOW + 60_000).toISOString();
    const backlog = Array.from({ length: 650 }, (_, index) =>
      row({ nextAttemptAt: future }, 1, `job-${String(index + 1).padStart(4, "0")}`),
    );
    const due = row({}, 1, "job-9999");
    const { store, rows } = memoryStore([...backlog, due]);
    const deliver = vi.fn(async () => ({ ok: true, statusCode: 204, error: null }));
    const dispatcher = createWebhookDispatcher({
      store,
      transport: { deliver },
      now: () => NOW,
    });

    await expect(dispatcher.sweep()).resolves.toMatchObject({
      delivered: 1,
      failed: 0,
      skipped: 650,
    });
    expect(webhookOf(rows[rows.length - 1])).toMatchObject({ status: "delivered", attempts: 1 });
  });

  it("refuses non-public and unsafe webhook destinations before making a request", async () => {
    const request = vi.fn(async () => 204);
    const transport = createHttpWebhookTransport({
      request,
      hostLookup: publicLookup,
      timeoutMs: 1000,
    });
    const deliver = (url: string) => deliverWith(transport, url);

    await expect(deliver("http://hooks.example.test/job")).resolves.toMatchObject({
      error: "INVALID_URL",
    });
    await expect(deliver("https://user:pass@hooks.example.test/job")).resolves.toMatchObject({
      error: "INVALID_URL",
    });
    await expect(deliver("https://hooks.example.test:8443/job")).resolves.toMatchObject({
      error: "INVALID_URL",
    });

    for (const url of [
      "https://127.0.0.1/job",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/job",
      "https://[::ffff:7f00:1]/job",
      "https://localhost/job",
      "https://metadata.google.internal/computeMetadata/v1",
    ]) {
      await expect(deliver(url)).resolves.toMatchObject({ error: "BLOCKED_DESTINATION" });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects hostnames that resolve to private addresses or fail DNS", async () => {
    const request = vi.fn(async () => 204);
    const privateTransport = createHttpWebhookTransport({
      request,
      hostLookup: async () => [{ address: "10.0.0.7", family: 4 }],
      timeoutMs: 1000,
    });
    const mixedTransport = createHttpWebhookTransport({
      request,
      hostLookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "192.168.1.10", family: 4 },
      ],
      timeoutMs: 1000,
    });
    const failedTransport = createHttpWebhookTransport({
      request,
      hostLookup: async () => {
        throw new Error("ENOTFOUND");
      },
      timeoutMs: 1000,
    });

    await expect(deliverWith(privateTransport)).resolves.toMatchObject({
      error: "BLOCKED_DESTINATION",
    });
    await expect(deliverWith(mixedTransport)).resolves.toMatchObject({
      error: "BLOCKED_DESTINATION",
    });
    await expect(deliverWith(failedTransport)).resolves.toMatchObject({ error: "DNS_FAILED" });
    expect(request).not.toHaveBeenCalled();
  });

  it("maps non-2xx responses, including redirects, to safe failure records", async () => {
    let status = 502;
    const request = vi.fn(async () => status);
    const transport = createHttpWebhookTransport({
      request,
      timeoutMs: 1000,
      hostLookup: publicLookup,
    });

    await expect(deliverWith(transport)).resolves.toEqual({
      ok: false,
      statusCode: 502,
      error: "HTTP 502",
    });
    // A redirect is a failure, never a followed hop to another destination.
    status = 302;
    await expect(deliverWith(transport)).resolves.toEqual({
      ok: false,
      statusCode: 302,
      error: "HTTP 302",
    });
    expect(request).toHaveBeenCalledWith({
      url: new URL("https://hooks.example.test/job"),
      address: "93.184.216.34",
      family: 4,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "StoryFrame-Webhook/1.0",
        "X-StoryFrame-Signature": "sha256=abc",
        "X-StoryFrame-Event": "job.succeeded",
        "Idempotency-Key": "job:job-1",
      },
      body: BODY,
      timeoutMs: 1000,
    });
  });

  it("pins the validated address so a changed DNS answer cannot move the connection", async () => {
    const answers = [
      [{ address: "93.184.216.34", family: 4 }],
      [{ address: "127.0.0.1", family: 4 }],
    ];
    let lookups = 0;
    const seen: WebhookRequestInput[] = [];
    const transport = createHttpWebhookTransport({
      // The second answer models a rebinding resolver: the check sees a public
      // address, and every later lookup would return a loopback one.
      hostLookup: async () => answers[Math.min(lookups++, answers.length - 1)],
      request: async (input) => {
        seen.push(input);
        return 204;
      },
      timeoutMs: 1000,
    });

    await expect(deliverWith(transport)).resolves.toEqual({
      ok: true,
      statusCode: 204,
      error: null,
    });
    // One resolution for the check, and that answer is what the socket is told
    // to connect to; the request layer never resolves the hostname again.
    expect(lookups).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ address: "93.184.216.34", family: 4 });
  });

  it("answers every pinned connection lookup with the validated address", async () => {
    const lookup = createPinnedLookup("93.184.216.34", 4);
    const one = await new Promise<unknown>((resolve, reject) =>
      lookup("hooks.example.test", {}, (error, address) =>
        error ? reject(error) : resolve(address),
      ),
    );
    const all = await new Promise<unknown>((resolve, reject) =>
      lookup("hooks.example.test", { all: true }, (error, address) =>
        error ? reject(error) : resolve(address),
      ),
    );
    expect(one).toBe("93.184.216.34");
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("maps pinned-request timeouts and network failures to safe codes", async () => {
    const timeout = createHttpWebhookTransport({
      hostLookup: publicLookup,
      request: async () => {
        throw Object.assign(new Error("late"), { code: "TIMEOUT" });
      },
    });
    const network = createHttpWebhookTransport({
      hostLookup: publicLookup,
      request: async () => {
        throw new Error("ECONNRESET");
      },
    });

    await expect(deliverWith(timeout)).resolves.toEqual({
      ok: false,
      statusCode: null,
      error: "TIMEOUT",
    });
    await expect(deliverWith(network)).resolves.toEqual({
      ok: false,
      statusCode: null,
      error: "NETWORK",
    });
  });

  it("queues a public job and reports the delivered status through the API", async () => {
    const calls: WebhookRequestInput[] = [];
    const app = await startTestServer({
      hostLookup: publicLookup,
      env: {
        WEBHOOK_SWEEP_INTERVAL_MS: "15",
        WEBHOOK_RETRY_BASE_MS: "1000",
      },
      webhookRequest: async (input) => {
        calls.push(input);
        return 204;
      },
    });
    try {
      const createdProject = await apiRequest(app.url, "/api/projects", {
        method: "POST",
        body: JSON.stringify({
          projectType: "story",
          title: "Webhook fixture",
          document: emptyDocument("story"),
        }),
      });
      expect(createdProject.status).toBe(201);
      const project = ((await createdProject.json()) as { project: ProjectRecord }).project;

      const keyResponse = await apiRequest(app.url, "/api/studio/api-keys", {
        method: "POST",
        body: JSON.stringify({
          label: "Webhook client",
          webhookUrl: "https://hooks.example.test/job",
        }),
      });
      expect(keyResponse.status).toBe(201);
      const key = ((await keyResponse.json()) as { key: ApiKeyCreated }).key;

      const unsafeKey = await apiRequest(app.url, "/api/studio/api-keys", {
        method: "POST",
        body: JSON.stringify({
          label: "Unsafe webhook client",
          webhookUrl: "https://127.0.0.1/hook",
        }),
      });
      expect(unsafeKey.status).toBe(400);

      const jobResponse = await fetch(`${app.url}/api/public/jobs`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          kind: "render",
          idempotencyKey: "webhook-job-1",
        }),
      });
      expect(jobResponse.status).toBe(201);
      const createdJob = ((await jobResponse.json()) as { job: PublicJob }).job;
      expect(createdJob.webhook).toMatchObject({ status: "queued", attempts: 0 });

      const readJob = async (): Promise<PublicJob> => {
        const read = await fetch(`${app.url}/api/public/jobs/${createdJob.id}`, {
          headers: { Authorization: `Bearer ${key.token}` },
        });
        expect(read.status).toBe(200);
        return ((await read.json()) as { job: PublicJob }).job;
      };

      const deadline = Date.now() + 2_000;
      let delivered: PublicJob | null = null;
      while (Date.now() < deadline) {
        const current = await readJob();
        if (current.webhook?.status === "delivered") {
          delivered = current;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(delivered?.webhook).toMatchObject({
        status: "delivered",
        attempts: 1,
        nextAttemptAt: null,
        lastError: null,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ address: "93.184.216.34", family: 4 });
      expect(calls[0].body).toContain(createdJob.id);
      const headers = calls[0].headers;
      expect(headers["Idempotency-Key"]).toBe(`job:${createdJob.id}`);
      expect(headers["X-StoryFrame-Signature"]).toBe(
        `sha256=${createHmac("sha256", key.webhookSecret!)
          .update(String(calls[0].body))
          .digest("hex")}`,
      );
    } finally {
      await app.close();
    }
  });
});
