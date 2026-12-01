import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// These tests run the real CLI against a local origin. The origin lives in this
// process, so the child is spawned asynchronously: spawnSync would block the
// event loop that has to answer the child's requests.

const CWD = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "integration-token-value";

interface SeenRequest {
  method: string;
  url: string;
  authorization: string | null;
}

interface LocalOrigin {
  baseUrl: string;
  seen: SeenRequest[];
  close: () => Promise<void>;
}

async function startOrigin(
  respond: (index: number, response: ServerResponse) => void,
): Promise<LocalOrigin> {
  const seen: SeenRequest[] = [];
  const server = createServer((request, response) => {
    seen.push({
      method: request.method ?? "",
      url: request.url ?? "",
      authorization: request.headers.authorization ?? null,
    });
    respond(seen.length - 1, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    seen,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function runCli(
  args: string[],
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/verify-load.ts", ...args], {
    cwd: CWD,
    env: {
      ...process.env,
      LOAD_TEST_ACCESS_TOKEN: TOKEN,
      LOAD_TEST_BASE_URL: "",
      LOAD_TEST_PROJECT_ID: "",
      LOAD_TEST_EMAIL: "",
      LOAD_TEST_PASSWORD: "",
      SUPABASE_URL: "",
      SUPABASE_PUBLISHABLE_KEY: "",
      SUPABASE_ANON_KEY: "",
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [status] = (await once(child, "close")) as [number | null];
  return { status, stdout, stderr };
}

function ok(response: ServerResponse, status = 200): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end('{"project":{}}');
}

describe("verify-load CLI", () => {
  it("sends one preflight, the warmup, then exactly the planned reads after --approve", async () => {
    const origin = await startOrigin((_index, response) => ok(response));
    const reportDir = await mkdtemp(join(tmpdir(), "storyframe-load-"));
    const reportPath = join(reportDir, "nested", "load.json");
    try {
      const result = await runCli([
        "--approve",
        "--base-url",
        origin.baseUrl,
        "--project-id",
        "project-1",
        "--requests",
        "6",
        "--concurrency",
        "3",
        "--warmup",
        "2",
        "--json",
        "--report",
        reportPath,
      ]);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const body = JSON.parse(result.stdout);
      expect(body).toMatchObject({
        ok: true,
        projectId: "project-1",
        requests: 6,
        concurrency: 3,
        warmup: 2,
        failures: [],
      });
      expect(body.summary).toMatchObject({
        total: 6,
        ok: 6,
        failed: 0,
        errorRate: 0,
        statuses: { "200": 6 },
      });

      // 1 preflight + 2 warmup + 6 measured, all the same read.
      expect(origin.seen).toHaveLength(9);
      expect(new Set(origin.seen.map((entry) => entry.method))).toEqual(new Set(["GET"]));
      expect(new Set(origin.seen.map((entry) => entry.url))).toEqual(
        new Set(["/api/projects/project-1"]),
      );
      expect(origin.seen.every((entry) => entry.authorization === `Bearer ${TOKEN}`)).toBe(true);

      const reportText = await readFile(reportPath, "utf8");
      expect(JSON.parse(reportText).summary.total).toBe(6);
      expect(result.stdout).not.toContain(TOKEN);
      expect(result.stderr).not.toContain(TOKEN);
      expect(reportText).not.toContain(TOKEN);
    } finally {
      await origin.close();
    }
  });

  it("sends nothing and exits 2 without --approve", async () => {
    const origin = await startOrigin((_index, response) => ok(response));
    try {
      const result = await runCli([
        "--base-url",
        origin.baseUrl,
        "--project-id",
        "project-1",
        "--requests",
        "3",
      ]);

      expect(result.status).toBe(2);
      expect(result.stdout).toContain("No requests were sent");
      expect(origin.seen).toHaveLength(0);
    } finally {
      await origin.close();
    }
  });

  it("stops after a failed preflight instead of sending load", async () => {
    const origin = await startOrigin((_index, response) => ok(response, 503));
    try {
      const result = await runCli([
        "--approve",
        "--base-url",
        origin.baseUrl,
        "--project-id",
        "project-1",
        "--requests",
        "4",
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Preflight");
      expect(origin.seen).toHaveLength(1);
      expect(origin.seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
      await origin.close();
    }
  });
});
