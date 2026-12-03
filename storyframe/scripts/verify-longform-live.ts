import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { createStoryframeServer } from "../server/app";
import { loadConfig } from "../server/config";
import { emptyDocument } from "../shared/project-defaults";
import type { LongFormPlan } from "../shared/longform-contract";
import type { ProjectRecord } from "../shared/project-contract";

/**
 * Opt-in Phase 18 acceptance check against the real long-form provider:
 * Ollama plans the outline and chapter scripts, Deepgram synthesizes the
 * narration, and JSON2Video renders the assembled video. A disposable user and
 * project are created and removed; the MP4 is saved before cleanup when
 * `--save <path>` is passed.
 *
 * The API's minimum is three chapters and 180 seconds, so the smallest run
 * costs about 180 JSON2Video credits and a few cents of Deepgram. The harness
 * refuses before narration when the plan caps one movie below the requested
 * duration. It never prints keys or signed URLs and is never run by CI.
 *
 * Requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, a publishable key,
 * OLLAMA_API_KEY, DEEPGRAM_API_KEY, JSON2VIDEO_API_KEY, and the R2
 * endpoint/bucket/credentials (or the CLOUDFLARE_* fallbacks).
 */
try {
  loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // .env is optional when the variables already exist in the environment.
}

const base = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;
const r2 = {
  endpoint: process.env.R2_ENDPOINT ?? process.env.CLOUDFLARE_S3_ENDPOINT_URL,
  bucket: process.env.R2_BUCKET_NAME ?? process.env.CLOUDFLARE_R2_BUCKET_NAME,
  accessKeyId: process.env.R2_ACCESS_KEY_ID ?? process.env.CLOUDFLARE_ACCESS_ID,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? process.env.CLOUDFLARE_SECRET_ACCESS_KEY,
};
const saveIndex = process.argv.indexOf("--save");
const savePath = saveIndex === -1 ? null : resolve(process.argv[saveIndex + 1] ?? "artifacts/live/long-form.mp4");
const durationIndex = process.argv.indexOf("--duration");
const targetDurationSeconds = durationIndex === -1 ? 180 : Number(process.argv[durationIndex + 1]);
const chaptersIndex = process.argv.indexOf("--chapters");
const chapterCount = chaptersIndex === -1 ? 3 : Number(process.argv[chaptersIndex + 1]);

if (!base || !serviceRoleKey || !publishableKey) {
  console.error(
    "verify:longform-live requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_PUBLISHABLE_KEY.",
  );
  process.exit(1);
}
for (const [name, value] of [
  ["OLLAMA_API_KEY", process.env.OLLAMA_API_KEY],
  ["DEEPGRAM_API_KEY", process.env.DEEPGRAM_API_KEY],
  ["JSON2VIDEO_API_KEY", process.env.JSON2VIDEO_API_KEY],
] as const) {
  if (!value?.trim()) {
    console.error(`verify:longform-live requires ${name}.`);
    process.exit(1);
  }
}
if (!r2.endpoint || !r2.bucket || !r2.accessKeyId || !r2.secretAccessKey) {
  console.error("verify:longform-live requires the R2 endpoint, bucket, access key, and secret.");
  process.exit(1);
}
if (!Number.isInteger(targetDurationSeconds) || targetDurationSeconds < 120 || targetDurationSeconds > 300) {
  console.error("--duration must be an integer between 120 and 300 seconds (the Phase 18 API bounds).");
  process.exit(1);
}
if (!Number.isInteger(chapterCount) || chapterCount < 3 || chapterCount > 8) {
  console.error("--chapters must be an integer between 3 and 8 (the Phase 18 API bounds).");
  process.exit(1);
}
// Refuse before narration is paid for: the render gate would reject the plan
// anyway when the current JSON2Video plan caps one movie below its duration.
const renderCeilingSeconds = loadConfig(process.env).video.maxSeconds;
if (targetDurationSeconds > renderCeilingSeconds) {
  console.error(
    `This JSON2Video plan renders at most ${renderCeilingSeconds} seconds per movie, so the ` +
      `${targetDurationSeconds}-second long-form plan cannot be rendered. Upgrade the plan; ` +
      "the 120-second long-form floor cannot be lowered further.",
  );
  process.exit(1);
}

const adminHeaders = {
  apikey: serviceRoleKey,
  Authorization: `Bearer ${serviceRoleKey}`,
  "Content-Type": "application/json",
};
const serviceHeaders = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function money(value: number): string {
  return `$${value.toFixed(6)}`;
}

async function createUser(): Promise<{ id: string; token: string }> {
  const email = `storyframe-longform-${Date.now()}-${randomUUID().slice(0, 8)}@example.com`;
  const password = `R${randomUUID()}a1!`;
  const created = await fetch(`${base}/auth/v1/admin/users`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const createdBody = (await created.json().catch(() => ({}))) as { id?: string; user?: { id?: string } };
  const id = createdBody.id ?? createdBody.user?.id;
  if (!created.ok || typeof id !== "string") {
    throw new Error(`could not create a disposable user (HTTP ${created.status})`);
  }
  const login = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: publishableKey!, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const session = (await login.json().catch(() => ({}))) as { access_token?: string };
  if (!login.ok || typeof session.access_token !== "string") {
    throw new Error(`could not sign in the disposable user (HTTP ${login.status})`);
  }
  return { id, token: session.access_token };
}

async function main(): Promise<number> {
  // A provider plan can cap one movie below the product's 180-second default.
  // Keep the harness self-contained when it is asked for a shorter proof.
  const configuredMin = Number(process.env.LONG_FORM_MIN_SECONDS ?? "180");
  const harnessMin = Number.isFinite(configuredMin)
    ? Math.max(120, Math.min(configuredMin, targetDurationSeconds))
    : Math.max(120, targetDurationSeconds);
  const server = createStoryframeServer({
    env: {
      ...process.env,
      LONG_FORM_PROVIDER: "real",
      LONG_FORM_MIN_SECONDS: String(harnessMin),
      VIDEO_SWEEP_INTERVAL_MS: process.env.VIDEO_SWEEP_INTERVAL_MS ?? "3000",
    },
    logger: { error: (message) => console.error(`[server] ${message}`) },
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no loopback port assigned");
  const appUrl = `http://127.0.0.1:${address.port}`;

  async function api(
    token: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${appUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  async function serviceRows(query: string): Promise<any[]> {
    const response = await fetch(`${base}/rest/v1/${query}`, { headers: serviceHeaders });
    if (!response.ok) return [];
    const payload = await response.json().catch(() => null);
    return Array.isArray(payload) ? payload : [];
  }

  async function planFor(project: ProjectRecord): Promise<LongFormPlan> {
    const response = await api(processUser!.token, "POST", `/api/studio/projects/${project.id}/long-form/plan`, {
      projectVersion: project.version,
      chapterCount,
      targetDurationSeconds,
    });
    check(
      `Ollama builds a ${chapterCount}-chapter outline`,
      response.status === 201 &&
        response.body?.plan?.chapters?.length === chapterCount &&
        response.body.plan.demo === false,
      `status=${response.status} code=${response.body?.error?.code ?? "none"}`,
    );
    if (!response.body?.plan) throw new Error("the outline is required for the rest of the run");
    return response.body.plan as LongFormPlan;
  }

  async function approve(project: ProjectRecord, plan: LongFormPlan): Promise<LongFormPlan> {
    const response = await api(processUser!.token, "POST", `/api/studio/projects/${project.id}/long-form/approve`, {
      planVersion: plan.version,
    });
    check(
      "the outline approval is persisted",
      response.status === 200 &&
        response.body?.plan?.outlineApproved === true &&
        response.body?.plan?.status === "approved",
      `status=${response.status} code=${response.body?.error?.code ?? "none"}`,
    );
    return (response.body?.plan ?? plan) as LongFormPlan;
  }

  async function generate(
    project: ProjectRecord,
    plan: LongFormPlan,
    chapterId: string,
  ): Promise<LongFormPlan> {
    const response = await api(
      processUser!.token,
      "POST",
      `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/generate`,
      { planVersion: plan.version },
    );
    const chapter = response.body?.plan?.chapters?.find((entry: any) => entry.id === chapterId);
    check(
      `Ollama writes chapter ${chapterId} as a reviewed scene draft`,
      response.status === 200 &&
        chapter?.status === "scripted" &&
        chapter.scenes.length > 0 &&
        chapter.script.length > 0,
      `status=${response.status} code=${response.body?.error?.code ?? "none"}`,
    );
    return (response.body?.plan ?? plan) as LongFormPlan;
  }

  async function review(
    project: ProjectRecord,
    plan: LongFormPlan,
    chapterId: string,
  ): Promise<LongFormPlan> {
    const response = await api(
      processUser!.token,
      "POST",
      `/api/studio/projects/${project.id}/long-form/chapters/${chapterId}/review`,
      { planVersion: plan.version },
    );
    const chapter = response.body?.plan?.chapters?.find((entry: any) => entry.id === chapterId);
    check(
      `chapter ${chapterId} is marked reviewed`,
      response.status === 200 && chapter?.reviewed === true,
      `status=${response.status} code=${response.body?.error?.code ?? "none"}`,
    );
    return (response.body?.plan ?? plan) as LongFormPlan;
  }

  async function waitForRender(
    project: ProjectRecord,
    exportId: string,
    timeoutMs = 12 * 60 * 1000,
  ): Promise<LongFormPlan["render"]> {
    const deadline = Date.now() + timeoutMs;
    let last: LongFormPlan["render"] = null;
    while (Date.now() < deadline) {
      const current = await api(processUser!.token, "GET", `/api/studio/projects/${project.id}/long-form`);
      last = current.body?.plan?.render ?? last;
      if (last?.status === "ready" || last?.status === "failed") return last;
      await sleep(3000);
    }
    return last;
  }

  let processUser: { id: string; token: string } | null = null;
  let projectId: string | null = null;

  try {
    processUser = await createUser();

    const document = emptyDocument("story");
    document.brief.topic = "How a night train delivered the mail in 1912";
    document.brief.audience = "History viewers";
    document.brief.goal = "Explain the overnight mail run in three short chapters";
    document.brief.targetDurationSeconds = targetDurationSeconds;
    const created = await api(processUser.token, "POST", "/api/projects", {
      projectType: "story",
      title: "Long-form live check — The Night Mail",
      document,
    });
    projectId = created.body?.project?.id ?? null;
    const project = created.body?.project as ProjectRecord | undefined;
    check("a disposable long-form project is created", created.status === 201 && projectId !== null);
    if (!projectId || !project) throw new Error("the project is required for the rest of the run");

    let plan = await planFor(project);
    plan = await approve(project, plan);
    for (const chapter of plan.chapters) {
      plan = await generate(project, plan, chapter.id);
    }
    for (const chapter of plan.chapters) {
      plan = await review(project, plan, chapter.id);
    }

    const assembled = await api(
      processUser.token,
      "POST",
      `/api/studio/projects/${project.id}/long-form/assemble`,
      { planVersion: plan.version, voiceModel: "aura-2-thalia-en" },
    );
    const exportId = assembled.body?.plan?.render?.exportId ?? assembled.body?.plan?.renderExportId ?? null;
    check(
      "Deepgram narration and the JSON2Video submit complete",
      assembled.status === 200 &&
        assembled.body?.plan?.status === "assembled" &&
        typeof exportId === "string" &&
        assembled.body?.plan?.narration?.costUsd > 0,
      `status=${assembled.status} code=${assembled.body?.error?.code ?? "none"}`,
    );
    if (!exportId) throw new Error("the assembled render id is required to fetch the video");

    const finished = await waitForRender(project, exportId);
    check(
      "the long-form JSON2Video render reaches ready",
      finished?.status === "ready" && (finished?.mediaId ?? "").length > 0,
      `status=${finished?.status} code=${finished?.failureCode ?? "none"} ${finished?.failureMessage ?? ""}`,
    );

    const playback = await api(
      processUser.token,
      "GET",
      `/api/projects/${project.id}/exports/video/${exportId}/url`,
    );
    const bytes = playback.body?.url
      ? Buffer.from(await (await fetch(playback.body.url)).arrayBuffer())
      : Buffer.alloc(0);
    check(
      "the long-form MP4 downloads from private storage",
      playback.status === 200 && bytes.length > 0 && bytes.subarray(4, 8).toString() === "ftyp",
      `status=${playback.status} bytes=${bytes.length}`,
    );
    if (savePath && bytes.length > 0) {
      mkdirSync(dirname(savePath), { recursive: true });
      writeFileSync(savePath, bytes);
      console.log(`Saved MP4: ${savePath}`);
    }

    const usage = await serviceRows(
      `video_usage?select=status,credits_estimate,credits_counted,duration_seconds,rate_version&render_id=eq.${exportId}`,
    );
    const narrationUsage = await serviceRows(
      `narration_usage?select=status,characters,cost_usd,rate_version&project_id=eq.${projectId}`,
    );
    const video = usage[0];
    const narration = assembled.body?.plan?.narration;
    const narrationUsd = narrationUsage.reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0);
    check(
      "the video ledger settles the real credits and duration",
      usage.length === 1 &&
        video.status === "succeeded" &&
        Number(video.credits_counted) > 0 &&
        Number(video.duration_seconds) > 0 &&
        video.rate_version === "json2video-2026-11-25",
      JSON.stringify(usage.map((row) => [row.status, row.credits_counted, row.duration_seconds])),
    );

    console.log("\nLong-form cost summary");
    console.log(`  Chapters: ${plan.chapters.length}`);
    console.log(`  Requested duration: ${targetDurationSeconds}s`);
    console.log(`  Narration: ${narration?.characters ?? 0} characters, ${money(narrationUsd)} (${narration?.rateVersion ?? "n/a"})`);
    console.log(
      `  JSON2Video: ${video?.credits_counted ?? "n/a"} credits for ${video?.duration_seconds ?? "n/a"}s ` +
        `(estimate ${video?.credits_estimate ?? "n/a"} credits; provider publishes no USD per-credit rate)`,
    );
    console.log(`  Deepgram USD + JSON2Video credits are the complete billed totals for this run.`);

    const removedProject = await api(processUser.token, "DELETE", `/api/projects/${projectId}`);
    const afterDelete = await api(processUser.token, "GET", `/api/projects/${projectId}`);
    check(
      "cleanup removes the project while the ledger keeps the spend",
      removedProject.status === 200 && afterDelete.status === 404,
      `delete=${removedProject.status} read=${afterDelete.status}`,
    );
    projectId = null;
  } finally {
    if (projectId && processUser) {
      await api(processUser.token, "DELETE", `/api/projects/${projectId}`).catch(() => undefined);
    }
    if (processUser) {
      await fetch(`${base}/auth/v1/admin/users/${processUser.id}`, {
        method: "DELETE",
        headers: adminHeaders,
      }).catch(() => undefined);
    }
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  console.log(`\n${passed}/${passed + failed} checks passed`);
  return failed === 0 ? 0 : 1;
}

process.exit(await main());
