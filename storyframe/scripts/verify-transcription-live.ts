import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { createStoryframeServer } from "../server/app";
import { loadConfig, type AppConfig } from "../server/config";
import {
  DEEPGRAM_STT_OPTION_FINGERPRINT,
  DEEPGRAM_STT_URL,
  transcriptCostUsd,
} from "../server/deepgram-stt";
import { detectMediaType, mediaObjectKey } from "../server/media";
import { footageCompatibilityIssues, footageObjectKey, isFootageContentType } from "../server/footage";
import { probeMp4, type Mp4Probe } from "../server/mp4-probe";
import { PROJECT_LIMITS } from "../server/projects";
import { createR2Client } from "../server/r2";
import { transcriptionRequestSha256 } from "../server/footage-transcript";
import type { FootageSource } from "../shared/footage-contract";
import {
  DEEPGRAM_STT_MODEL,
  DEEPGRAM_STT_RATE_VERSION,
  type FootageTranscript,
} from "../shared/transcript-contract";

/**
 * Opt-in live acceptance harness for Phase 12B/Deepgram Nova-3 STT.
 *
 * There are two deliberately separate modes:
 *
 *   npm run verify:transcription-live -- --source /path/to/real.mp4
 *     Read-only preflight. Validates the real source locally, checks that the
 *     required Supabase/R2/Deepgram environment names are present, and checks
 *     the hosted migration 30 footprint. It creates no users/projects, uploads
 *     nothing, and makes no Deepgram request.
 *
 *   npm run verify:transcription-live -- --source /path/to/real.mp4 --approve
 *     The explicit paid run. It reuses the same preflight first, then creates
 *     one disposable user/project, uploads the source through the real footage
 *     route, makes exactly one Deepgram request, checks the persisted revision
 *     and ledger, verifies one correction, and cleans up.
 *
 * The paid mode is unreachable unless `--approve` is present and every
 * preflight check passes. In particular, a missing migration 30 footprint
 * stops before the server starts, so no provider call can be made.
 */

try {
  loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // .env is optional when the values already exist in the environment.
}

function value(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw && raw.length > 0 ? raw : null;
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  const raw = index === -1 ? undefined : process.argv[index + 1];
  return raw && !raw.startsWith("--") ? raw : null;
}

const sourcePath = argValue("source");
const approved = process.argv.includes("--approve");
const blockers: string[] = [];

function pass(label: string, detail = ""): void {
  console.log(`PASS ${label}${detail ? ` - ${detail}` : ""}`);
}

function block(label: string): void {
  blockers.push(label);
  console.error(`BLOCK ${label}`);
}

interface LiveEnvironment {
  base: string;
  publishableKey: string;
  serviceRoleKey: string;
  r2: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  };
}

function readEnvironment(): LiveEnvironment | null {
  const base = value("SUPABASE_URL")?.replace(/\/+$/, "") ?? null;
  const publishableKey = value("SUPABASE_PUBLISHABLE_KEY") ?? value("SUPABASE_ANON_KEY");
  const serviceRoleKey = value("SUPABASE_SERVICE_ROLE_KEY");
  const r2 = {
    endpoint: (value("R2_ENDPOINT") ?? value("CLOUDFLARE_S3_ENDPOINT_URL") ?? "").replace(/\/+$/, ""),
    bucket: value("R2_BUCKET_NAME") ?? value("CLOUDFLARE_R2_BUCKET_NAME") ?? "",
    accessKeyId: value("R2_ACCESS_KEY_ID") ?? value("CLOUDFLARE_ACCESS_ID") ?? "",
    secretAccessKey: value("R2_SECRET_ACCESS_KEY") ?? value("CLOUDFLARE_SECRET_ACCESS_KEY") ?? "",
  };

  if (!base) block("SUPABASE_URL is not configured");
  if (!publishableKey) block("SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY) is not configured");
  if (!serviceRoleKey) block("SUPABASE_SERVICE_ROLE_KEY is not configured");
  if (!r2.endpoint) block("R2_ENDPOINT (or CLOUDFLARE_S3_ENDPOINT_URL) is not configured");
  if (!r2.bucket) block("R2_BUCKET_NAME (or CLOUDFLARE_R2_BUCKET_NAME) is not configured");
  if (!r2.accessKeyId) block("R2_ACCESS_KEY_ID (or CLOUDFLARE_ACCESS_ID) is not configured");
  if (!r2.secretAccessKey) block("R2_SECRET_ACCESS_KEY (or CLOUDFLARE_SECRET_ACCESS_KEY) is not configured");
  if (!value("DEEPGRAM_API_KEY")) block("DEEPGRAM_API_KEY is not configured");

  return base && publishableKey && serviceRoleKey && Object.values(r2).every(Boolean)
    ? { base, publishableKey, serviceRoleKey, r2 }
    : null;
}

interface SourceCheck {
  bytes: Buffer;
  contentType: string;
  probe: Mp4Probe;
}

async function inspectSource(path: string, config: AppConfig): Promise<SourceCheck | null> {
  let size: number;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) {
      block(`--source is not a regular file: ${path}`);
      return null;
    }
    size = stats.size;
  } catch {
    block(`--source is not readable: ${path}`);
    return null;
  }

  if (size <= 0) {
    block("--source is empty");
    return null;
  }
  if (size > config.footage.maxBytes) {
    block(`--source is larger than the configured footage cap (${config.footage.maxBytes} bytes)`);
    return null;
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    block(`--source could not be read: ${path}`);
    return null;
  }

  const detected = detectMediaType(bytes.subarray(0, 32));
  if (!detected || detected.kind !== "video" || !isFootageContentType(detected.contentType)) {
    block("--source must be an MP4 or MOV with a recognizable video container");
    return null;
  }

  let probe: Mp4Probe;
  try {
    probe = await probeMp4({
      byteSize: bytes.length,
      read: async (offset, length) =>
        offset >= 0 && length >= 0 && offset + length <= bytes.length
          ? bytes.subarray(offset, offset + length)
          : null,
    });
  } catch (error) {
    block(`--source could not be measured: ${error instanceof Error ? error.message : "unknown probe error"}`);
    return null;
  }

  const issues = footageCompatibilityIssues(probe);
  if (issues.length > 0) {
    block(`--source is not accepted real footage: ${issues.join("; ")}`);
    return null;
  }
  if (probe.durationSeconds <= 0 || probe.durationSeconds > config.footage.maxSeconds) {
    block(`--source duration must be greater than 0 and at most ${config.footage.maxSeconds} seconds`);
    return null;
  }
  if (!Number.isInteger(probe.audioChannels) || probe.audioChannels < 1 || probe.audioChannels > 32) {
    block("--source must expose 1–32 measured audio channels");
    return null;
  }

  pass(
    "real source passes the footage gate",
    `${detected.contentType}, ${size} bytes, ${probe.durationSeconds}s, ${probe.audioChannels} channel(s), ${probe.videoCodec}`,
  );
  pass(
    "estimated one-call Deepgram charge",
    `${probe.durationSeconds}s × ${probe.audioChannels} = $${transcriptCostUsd(probe.durationSeconds, probe.audioChannels).toFixed(9)}`,
  );
  return { bytes, contentType: detected.contentType, probe };
}

async function checkSchema(env: LiveEnvironment): Promise<void> {
  const headers = {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
  };

  async function read(label: string, query: string): Promise<Record<string, unknown>[] | null> {
    try {
      const response = await fetch(`${env.base}/rest/v1/${query}`, { headers });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const code =
          payload && typeof payload === "object" && "code" in payload && typeof payload.code === "string"
            ? ` ${payload.code}`
            : "";
        block(`${label} (HTTP ${response.status}${code})`);
        return null;
      }
      if (!Array.isArray(payload)) {
        block(`${label} returned an unexpected response`);
        return null;
      }
      pass(label);
      return payload as Record<string, unknown>[];
    } catch {
      block(`${label} is unreachable`);
      return null;
    }
  }

  await read(
    "hosted migration 30: footage_sources.audio_channels",
    "footage_sources?select=audio_channels&limit=1",
  );
  await read(
    "hosted migration 30: footage_transcripts",
    "footage_transcripts?select=current_revision,current_sha256&limit=1",
  );
  await read(
    "hosted migration 30: footage_transcript_revisions",
    "footage_transcript_revisions?select=body,content_sha256&limit=1",
  );
  await read(
    "hosted migration 30: footage_transcription_usage",
    "footage_transcription_usage?select=idempotency_key,request_sha256&limit=1",
  );

  const rates = await read(
    "hosted migration 30: Nova-3 minute rate row",
    `provider_rate_card?select=rate_version,rate_usd,rate_status&provider=eq.deepgram&model_key=eq.nova-3&unit=eq.minute&rate_version=eq.${DEEPGRAM_STT_RATE_VERSION}&limit=1`,
  );
  const rate = rates?.[0];
  if (
    rates !== null &&
    (!rate ||
      rate.rate_version !== DEEPGRAM_STT_RATE_VERSION ||
      Number(rate.rate_usd) !== 0.0043 ||
      rate.rate_status !== "fixed")
  ) {
    block(`hosted rate card does not match ${DEEPGRAM_STT_RATE_VERSION} at $0.0043/minute`);
  }
}

async function serviceRows(env: LiveEnvironment, query: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(`${env.base}/rest/v1/${query}`, {
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
    },
  });
  if (!response.ok) return [];
  const payload = await response.json().catch(() => null);
  return Array.isArray(payload) ? (payload as Record<string, unknown>[]) : [];
}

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

async function runLive(env: LiveEnvironment, source: SourceCheck, path: string): Promise<number> {
  let user: { id: string; token: string } | null = null;
  let projectId: string | null = null;
  let footageId: string | null = null;
  const provider = { calls: 0, url: null as URL | null };

  const sttFetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl);
    const expected = new URL(DEEPGRAM_STT_URL);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname) {
      throw new Error("refused an unexpected Deepgram endpoint");
    }
    if (url.searchParams.get("mip_opt_out") !== "true") {
      throw new Error("refused a Deepgram request without mip_opt_out=true");
    }
    if (url.searchParams.get("model") !== DEEPGRAM_STT_MODEL) {
      throw new Error("refused a Deepgram request with an unexpected model");
    }
    provider.url = url;
    provider.calls += 1;
    return fetch(input, init);
  }) as typeof fetch;

  const server = createStoryframeServer({
    env: {
      ...process.env,
      MEDIA_SWEEP_INTERVAL_MS: "0",
    },
    sttFetchImpl,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("no loopback port assigned");
  }
  const appUrl = `http://127.0.0.1:${address.port}`;

  const adminHeaders = {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  async function api(
    token: string | null,
    method: string,
    requestPath: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${appUrl}${requestPath}`, {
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

  async function createUser(): Promise<{ id: string; token: string }> {
    const email = `storyframe-transcription-${Date.now()}-${randomUUID().slice(0, 8)}@example.com`;
    const password = `R${randomUUID()}a1!`;
    const created = await fetch(`${env.base}/auth/v1/admin/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    const createdBody = (await created.json().catch(() => ({}))) as { id?: string; user?: { id?: string } };
    const id = createdBody.id ?? createdBody.user?.id;
    if (!created.ok || typeof id !== "string") {
      throw new Error(`could not create a disposable user (HTTP ${created.status})`);
    }
    const login = await fetch(`${env.base}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: env.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const session = (await login.json().catch(() => ({}))) as { access_token?: string };
    if (!login.ok || typeof session.access_token !== "string") {
      await fetch(`${env.base}/auth/v1/admin/users/${id}`, {
        method: "DELETE",
        headers: adminHeaders,
      }).catch(() => undefined);
      throw new Error(`could not sign in the disposable user (HTTP ${login.status})`);
    }
    return { id, token: session.access_token };
  }

  const document = {
    schemaVersion: 2,
    summary: "A disposable project for the live Deepgram transcription check.",
    brief: {
      topic: "Live transcription acceptance",
      audience: "Internal",
      goal: "Prove the real Deepgram Nova-3 route",
      mode: "fiction",
      targetDurationSeconds: Math.min(
        PROJECT_LIMITS.targetDurationMax,
        Math.max(PROJECT_LIMITS.targetDurationMin, Math.ceil(source.probe.durationSeconds)),
      ),
      tone: "Neutral",
      preset: "Story short",
      voicePreference: "neutral",
      planningBudgetUsd: 0,
    },
    scenes: [],
  };

  const objects = createR2Client(env.r2);

  try {
    user = await createUser();
    const created = await api(user.token, "POST", "/api/projects", {
      projectType: "story",
      title: "Transcription live acceptance",
      document,
    });
    projectId = created.body?.project?.id ?? null;
    check("a disposable project is created", created.status === 201 && projectId !== null, `status=${created.status}`);
    if (!projectId) return 1;

    const initiated = await api(user.token, "POST", `/api/projects/${projectId}/footage`, {
      contentType: source.contentType,
      byteSize: source.bytes.length,
    });
    const ticket = initiated.body as {
      footageId?: string;
      upload?: { url?: string; headers?: Record<string, string> };
    };
    footageId = ticket.footageId ?? null;
    check("the real source upload is reserved", initiated.status === 201 && footageId !== null, `status=${initiated.status}`);
    if (!footageId || !ticket.upload?.url) return 1;

    const put = await fetch(ticket.upload.url, {
      method: "PUT",
      headers: ticket.upload.headers ?? {},
      body: new Uint8Array(source.bytes),
    });
    check("the real source uploads through private R2", put.ok, `status=${put.status}`);

    const completed = await api(
      user.token,
      "POST",
      `/api/projects/${projectId}/footage/${footageId}/complete`,
      { filename: basename(path) },
    );
    const footage = completed.body?.footage as FootageSource | undefined;
    check(
      "the source is measured and stored with audio channels",
      completed.status === 201 &&
        footage !== undefined &&
        footage.sha256.length === 64 &&
        footage.audioChannels === source.probe.audioChannels &&
        footage.durationSeconds > 0,
      `status=${completed.status} channels=${footage?.audioChannels}`,
    );
    if (!footage) return 1;

    // This is the only call that reaches Deepgram. Everything above is local
    // validation or the real footage upload path; the wrapper refuses any
    // request that is not the expected endpoint with mip_opt_out=true.
    const idempotencyKey = `transcription-live-${randomUUID()}`;
    const transcribed = await api(
      user.token,
      "POST",
      `/api/projects/${projectId}/footage/${footageId}/transcribe`,
      {},
      { "Idempotency-Key": idempotencyKey },
    );
    check(
      "one approved Deepgram request returns a persisted transcript",
      transcribed.status === 201 && provider.calls === 1,
      `status=${transcribed.status} providerCalls=${provider.calls}`,
    );
    check(
      "the live request carries mip_opt_out=true",
      provider.url?.searchParams.get("mip_opt_out") === "true",
      provider.url ? "query assertion" : "no provider URL captured",
    );

    const transcript = transcribed.body?.transcript as FootageTranscript | undefined;
    check(
      "the original revision has cues and a provider-measured duration",
      transcript?.currentRevision === 1 &&
        transcript.current.origin === "original" &&
        transcript.current.body.cues.length > 0 &&
        transcript.current.body.durationSeconds > 0,
      `revision=${transcript?.currentRevision} cues=${transcript?.current.body.cues.length ?? 0}`,
    );
    check(
      "the transcript is pinned to the uploaded source fingerprint",
      transcript?.sourceSha256 === footage.sha256,
    );

    const usageRows = await serviceRows(
      env,
      `footage_transcription_usage?select=status,actual_seconds,actual_channels,actual_cost_usd,rate_version,request_sha256&owner_id=eq.${user.id}&project_id=eq.${projectId}`,
    );
    const usage = usageRows[0];
    check(
      "the hosted ledger settles the provider-measured seconds and channels",
      usageRows.length === 1 &&
        usage?.status === "succeeded" &&
        Number(usage.actual_seconds) > 0 &&
        Number(usage.actual_channels) === transcript?.current.body.channels &&
        Number(usage.actual_cost_usd) > 0 &&
        usage.rate_version === DEEPGRAM_STT_RATE_VERSION,
      JSON.stringify(usageRows.map((row) => [row.status, row.actual_seconds, row.actual_channels])),
    );
    check(
      "the ledger request hash covers the MIP-opted-out request",
      usage?.request_sha256 ===
        transcriptionRequestSha256([
          footageId,
          DEEPGRAM_STT_RATE_VERSION,
          footage.sha256,
          String(footage.durationSeconds),
          String(footage.audioChannels),
          DEEPGRAM_STT_OPTION_FINGERPRINT,
        ]),
    );

    const replay = await api(
      user.token,
      "POST",
      `/api/projects/${projectId}/footage/${footageId}/transcribe`,
      {},
      { "Idempotency-Key": idempotencyKey },
    );
    check(
      "replaying the key returns the stored transcript without a second provider call",
      replay.status === 200 && replay.body?.reused === true && provider.calls === 1,
      `status=${replay.status} providerCalls=${provider.calls}`,
    );

    const firstCue = transcript?.current.body.cues[0];
    if (firstCue && transcript) {
      const correctedText = `${firstCue.text.slice(0, 1980)} (live review)`;
      const correction = await api(
        user.token,
        "POST",
        `/api/projects/${projectId}/footage/${footageId}/corrections`,
        {
          baseRevision: 1,
          cues: transcript.current.body.cues.map((cue) => ({
            id: cue.id,
            text: cue.id === firstCue.id ? correctedText : cue.text,
            speaker: cue.speaker,
          })),
        },
        { "Idempotency-Key": `transcription-correction-${randomUUID()}` },
      );
      check(
        "a correction appends revision 2 without another provider call",
        correction.status === 200 &&
          correction.body?.transcript?.currentRevision === 2 &&
          correction.body?.transcript?.current?.body?.words?.length === 0 &&
          provider.calls === 1,
        `status=${correction.status} providerCalls=${provider.calls}`,
      );
      const revisions = await serviceRows(
        env,
        `footage_transcript_revisions?select=revision,origin&transcript_id=eq.${transcript.id}&order=revision`,
      );
      check(
        "the hosted revision history has the provider original and the correction",
        revisions.length === 2 &&
          revisions[0]?.origin === "original" &&
          revisions[1]?.origin === "correction",
      );
    } else {
      check("a transcript cue is available for the correction check", false);
    }

    const removedProject = await api(user.token, "DELETE", `/api/projects/${projectId}`);
    if (removedProject.status === 200) projectId = null;
    const remainingSources = await serviceRows(
      env,
      `footage_sources?select=id&owner_id=eq.${user.id}`,
    );
    const remainingTranscripts = await serviceRows(
      env,
      `footage_transcripts?select=id&owner_id=eq.${user.id}`,
    );
    const preservedUsage = await serviceRows(
      env,
      `footage_transcription_usage?select=id,project_id&owner_id=eq.${user.id}`,
    );
    check(
      "project cleanup removes source/transcript rows and preserves the usage ledger",
      removedProject.status === 200 &&
        remainingSources.length === 0 &&
        remainingTranscripts.length === 0 &&
        preservedUsage.length === 1 &&
        preservedUsage[0]?.project_id === null,
      `project=${removedProject.status} sources=${remainingSources.length} transcripts=${remainingTranscripts.length}`,
    );

    if (footageId) {
      const [finalObject, stagingObject] = await Promise.all([
        objects.head(footageObjectKey(user.id, footageId)).catch(() => null),
        objects.head(mediaObjectKey(user.id, footageId)).catch(() => null),
      ]);
      check(
        "project cleanup removes the uploaded source objects",
        finalObject === null && stagingObject === null,
        `final=${finalObject === null ? "absent" : "present"} staging=${stagingObject === null ? "absent" : "present"}`,
      );
    }

    const removedUser = await fetch(`${env.base}/auth/v1/admin/users/${user.id}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    const userGone = await serviceRows(
      env,
      `footage_transcription_usage?select=id&owner_id=eq.${user.id}`,
    );
    check(
      "account cleanup removes the preserved transcription ledger",
      removedUser.ok && userGone.length === 0,
      `status=${removedUser.status} rows=${userGone.length}`,
    );
  } finally {
    if (projectId && user) {
      await api(user.token, "DELETE", `/api/projects/${projectId}`).catch(() => undefined);
    }
    if (user) {
      await fetch(`${env.base}/auth/v1/admin/users/${user.id}`, {
        method: "DELETE",
        headers: adminHeaders,
      }).catch(() => undefined);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\n${passed}/${passed + failed} checks passed`);
  return failed === 0 ? 0 : 1;
}

let config: AppConfig | null = null;
try {
  config = loadConfig(process.env);
} catch (error) {
  block(`configuration is invalid: ${error instanceof Error ? error.message : "unknown error"}`);
}

const env = readEnvironment();
if (!sourcePath) {
  block("provide --source /absolute/path/to/a/real.mp4 or .mov");
}

const source = config && sourcePath ? await inspectSource(sourcePath, config) : null;
if (env) {
  await checkSchema(env);
}

if (blockers.length > 0 || !config || !env || !source || !sourcePath) {
  console.error(`\nBLOCKED (${blockers.length}). No Deepgram request was made.`);
  console.error(
    "Fix the blockers above. Migrations 29 and 30 must be applied to the hosted project before --approve can run.",
  );
  process.exit(2);
}

if (!approved) {
  console.log("\nPREFLIGHT READY. No users, projects, uploads, or Deepgram requests were made.");
  console.log("Re-run with --approve to make exactly one approved Deepgram request.");
  process.exit(0);
}

console.log("\nAPPROVED LIVE RUN: one disposable project, one real source upload, one Deepgram request.");
process.exit(await runLive(env, source, sourcePath));
