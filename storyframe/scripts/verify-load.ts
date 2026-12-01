/**
 * Phase 22 read-only load harness.
 *
 * It signs in (or accepts a short-lived token), resolves one project the account
 * can read, warms up, then issues concurrent GETs against that project while
 * reporting p50/p95/p99 latency, status counts, and throughput. It never writes
 * a project, calls a provider, or prints a token.
 *
 * Safety: nothing is sent until --approve is present. The default is 100
 * requests with 10 in flight; use higher values only against a staging origin.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import {
  loadFailures,
  parseLoadArgs,
  summarizeLoad,
  type LoadOptions,
  type LoadSample,
  type LoadSummary,
} from "./load-harness";

try {
  loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // .env is optional when the values are already exported.
}

const HELP = `Usage: npm run verify:load -- --approve [options]

Required environment:
  LOAD_TEST_BASE_URL             Hosted origin to test (or pass --base-url)
  LOAD_TEST_PROJECT_ID           A project the test account can read
  LOAD_TEST_ACCESS_TOKEN         Short-lived access token, or use:
  SUPABASE_URL                   Supabase project URL for password sign-in
  SUPABASE_PUBLISHABLE_KEY       Publishable/anon key for sign-in
  LOAD_TEST_EMAIL                Disposable load-test account email
  LOAD_TEST_PASSWORD             That account's password

Options:
  --base-url <origin>            Override LOAD_TEST_BASE_URL
  --project-id <uuid>            Override LOAD_TEST_PROJECT_ID
  --requests <n>                 Total measured requests (default 100)
  --concurrency <n>              In-flight requests (default 10, max 100)
  --warmup <n>                   Warmup requests, not measured (default 5)
  --p95-ms <n>                   Fail above this p95 (default 1000)
  --max-error-rate <0..1>        Fail above this error fraction (default 0)
  --timeout-ms <n>               Per-request timeout (default 15000)
  --report <path>                Write the JSON result to this path
  --json                         Print JSON instead of a summary
  --approve                      Send the requests (required)
  --help                         Show this help

The only request sent is GET /api/projects/:id: one preflight, then the warmup
requests, then the measured requests. Use a staging deployment and a disposable
account; never point this at production without an approved window.
`;

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The load-test base URL is not a valid URL.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("The load-test base URL must be an origin with no path, query, or fragment.");
  }
  if (url.username || url.password) {
    throw new Error("The load-test base URL must not contain credentials.");
  }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("The load-test base URL must use HTTPS unless it is localhost.");
  }
  return url.origin;
}

function applyEnvironment(options: LoadOptions): LoadOptions {
  return {
    ...options,
    baseUrl: options.baseUrl ?? env("LOAD_TEST_BASE_URL"),
    projectId: options.projectId ?? env("LOAD_TEST_PROJECT_ID"),
  };
}

async function resolveToken(): Promise<string> {
  const direct = env("LOAD_TEST_ACCESS_TOKEN");
  if (direct) return direct;

  const supabaseUrl = env("SUPABASE_URL")?.replace(/\/+$/, "") ?? null;
  const publishableKey = env("SUPABASE_PUBLISHABLE_KEY") ?? env("SUPABASE_ANON_KEY");
  const email = env("LOAD_TEST_EMAIL");
  const password = env("LOAD_TEST_PASSWORD");
  if (!supabaseUrl || !publishableKey || !email || !password) {
    throw new Error(
      "Set LOAD_TEST_ACCESS_TOKEN, or SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY + LOAD_TEST_EMAIL + LOAD_TEST_PASSWORD.",
    );
  }

  const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: publishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => null)) as { access_token?: unknown } | null;
  if (!response.ok || typeof body?.access_token !== "string") {
    throw new Error(`Load-test sign-in failed with HTTP ${response.status}.`);
  }
  return body.access_token;
}

function targetFor(baseUrl: string, projectId: string): string {
  return `${baseUrl}/api/projects/${encodeURIComponent(projectId)}`;
}

async function request(
  target: string,
  token: string,
  timeoutMs: number,
): Promise<LoadSample> {
  const started = performance.now();
  try {
    const response = await fetch(target, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Consume the body so the latency covers the whole response, not just headers.
    await response.arrayBuffer();
    return { status: response.status, latencyMs: performance.now() - started };
  } catch {
    return { status: 0, latencyMs: performance.now() - started };
  }
}

function textSummary(
  options: LoadOptions,
  baseUrl: string,
  projectId: string,
  summary: LoadSummary,
): string {
  return [
    `Target: ${baseUrl}/api/projects/${projectId}`,
    `Requests: ${summary.total} measured, ${options.warmup} warmup; concurrency ${options.concurrency}`,
    `Latency: p50 ${summary.p50Ms.toFixed(0)}ms, p95 ${summary.p95Ms.toFixed(0)}ms, p99 ${summary.p99Ms.toFixed(0)}ms, max ${summary.maxMs.toFixed(0)}ms`,
    `Status: ${summary.ok} ok, ${summary.failed} failed; statuses ${JSON.stringify(summary.statuses)}`,
    `Throughput: ${summary.throughputPerSecond.toFixed(1)} req/s over ${(summary.elapsedMs / 1000).toFixed(2)}s`,
  ].join("\n");
}

async function main(): Promise<number> {
  const parsed = parseLoadArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (parsed.error) {
    process.stderr.write(`${parsed.error}\n\n${HELP}`);
    return 2;
  }

  const options = applyEnvironment(parsed.options);
  if (!options.baseUrl) {
    process.stderr.write("Set LOAD_TEST_BASE_URL or pass --base-url.\n");
    return 2;
  }
  if (!options.projectId) {
    process.stderr.write("Set LOAD_TEST_PROJECT_ID or pass --project-id.\n");
    return 2;
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(options.baseUrl);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Invalid base URL."}\n`);
    return 2;
  }
  const projectId = options.projectId;
  const target = targetFor(baseUrl, projectId);

  if (!options.approve) {
    process.stdout.write(
      [
        `Target: ${target}`,
        `Plan: ${options.requests} measured requests, concurrency ${options.concurrency}, ${options.warmup} warmup.`,
        "No requests were sent. Re-run with --approve when the staging window is approved.",
      ].join("\n") + "\n",
    );
    return 2;
  }

  let token: string;
  try {
    token = await resolveToken();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Could not authenticate."}\n`);
    return 2;
  }

  // One preflight makes a bad project id or expired token fail before load.
  const preflight = await request(target, token, options.timeoutMs);
  if (preflight.status < 200 || preflight.status >= 300) {
    process.stderr.write(
      `Preflight GET ${target} returned ${preflight.status === 0 ? "a network error" : `HTTP ${preflight.status}`}. ` +
        "Use a project the account owns and a fresh token.\n",
    );
    return 1;
  }
  for (let index = 0; index < options.warmup; index += 1) {
    const warmup = await request(target, token, options.timeoutMs);
    if (warmup.status < 200 || warmup.status >= 300) {
      process.stderr.write(`Warmup request ${index + 1} failed (${warmup.status || "network error"}).\n`);
      return 1;
    }
  }

  const samples: LoadSample[] = [];
  let next = 0;
  const started = performance.now();
  const workers = Array.from(
    { length: Math.min(options.concurrency, options.requests) },
    async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= options.requests) return;
        samples.push(await request(target, token, options.timeoutMs));
      }
    },
  );
  await Promise.all(workers);
  const summary = summarizeLoad(samples, performance.now() - started);
  const thresholds = { p95Ms: options.p95Ms, maxErrorRate: options.maxErrorRate };
  const failures = loadFailures(summary, thresholds);

  const result = {
    ok: failures.length === 0,
    baseUrl,
    projectId,
    requests: options.requests,
    concurrency: options.concurrency,
    warmup: options.warmup,
    thresholds,
    summary,
    failures,
  };

  if (options.reportPath) {
    const path = resolve(options.reportPath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${textSummary(options, baseUrl, projectId, summary)}\n`);
    if (failures.length === 0) {
      process.stdout.write(`PASS p95 ${summary.p95Ms.toFixed(0)}ms <= ${options.p95Ms}ms; error rate within ${(options.maxErrorRate * 100).toFixed(1)}%.\n`);
    } else {
      for (const failure of failures) process.stderr.write(`FAIL ${failure}\n`);
    }
  }
  return failures.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Load test failed."}\n`);
    process.exitCode = 1;
  });
