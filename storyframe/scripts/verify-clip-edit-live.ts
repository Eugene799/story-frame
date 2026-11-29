import { randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ClipExportDetailResponse, ClipExportResponse } from "../shared/clip-export-contract";
import type { ClipProposalListResponse } from "../shared/clip-proposal-contract";
import type {
  EditCommand,
  EditPlanApplyResponse,
  EditPlanResponse,
} from "../shared/edit-plan-contract";
import type { FootageSource } from "../shared/footage-contract";
import type { FootageTranscriptResponse } from "../shared/transcript-contract";
import type {
  ProjectRecord,
  ProjectResponse,
  ProjectRevisionListResponse,
} from "../shared/project-contract";
import { buildEditPlan } from "../server/edit-plans";
import { planClipExport } from "../server/clip-export";

/**
 * Opt-in live acceptance check for Phase 12D/12E clip export and Phase 13 edit
 * plans. It talks only to an already-deployed StoryFrame server and hosted
 * Supabase. The default is a read-only preflight made entirely of GET requests:
 * it verifies the Phase 12–14 schema, the supplied project/footage/proposal, the
 * exact JSON2Video call and its credit estimate, and the edit-plan document it
 * would save. It never calls a provider, writes a row, or prints the access
 * token or a signed URL. Only `--approve` reaches the POST/apply code below.
 *
 * `--approve` is required to make the write. The approved run submits exactly
 * one JSON2Video movie (the provider call printed by preflight), polls it to a
 * terminal state, then creates and applies one narration-only edit plan and
 * proves the project version and revision advanced together.
 *
 * Required environment:
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   read-only schema readiness
 *   STORYFRAME_LIVE_URL                       deployed server origin
 *   STORYFRAME_LIVE_TOKEN                     Supabase access token for the owner
 *   STORYFRAME_LIVE_PROJECT_ID
 *   STORYFRAME_LIVE_FOOTAGE_ID
 *   STORYFRAME_LIVE_PROPOSAL_ID
 * Optional:
 *   STORYFRAME_LIVE_MAX_CREDITS               refuse an estimate above this
 *   STORYFRAME_LIVE_TIMEOUT_MS                clip poll timeout (default 15 min)
 *
 * The target server must have JSON2VIDEO_API_KEY and R2 configured. The script
 * itself needs no provider key.
 */

export interface AcceptanceOptions {
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  /** Injected by the dry-run guard test to observe every request. */
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

class AcceptanceFailure extends Error {}

function fail(message: string): never {
  throw new AcceptanceFailure(message);
}

function requireValue(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) fail(`${name} is required.`);
  return value;
}

function firstScene(document: ProjectRecord["document"]): { id: string; body: string } | null {
  const scene = document.scenes[0];
  return scene ? { id: scene.id, body: scene.body } : null;
}

type NarrationCommand = Extract<EditCommand, { type: "rewrite_scene_narration" }>;

function acceptanceCommand(project: ProjectRecord): NarrationCommand {
  const scene = firstScene(project.document);
  if (!scene) fail("the project document has no scene to edit.");
  return {
    type: "rewrite_scene_narration",
    sceneId: scene.id,
    narration: `${scene.body} [live acceptance ${new Date().toISOString()}]`.slice(0, 4_000),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runAcceptance(options: AcceptanceOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const approve = argv.includes("--approve");

  const target = requireValue(env, "STORYFRAME_LIVE_URL").replace(/\/+$/, "");
  const accessToken = requireValue(env, "STORYFRAME_LIVE_TOKEN");
  const liveProjectId = requireValue(env, "STORYFRAME_LIVE_PROJECT_ID");
  const liveFootageId = requireValue(env, "STORYFRAME_LIVE_FOOTAGE_ID");
  const liveProposalId = requireValue(env, "STORYFRAME_LIVE_PROPOSAL_ID");
  const supabase = requireValue(env, "SUPABASE_URL").replace(/\/+$/, "");
  const serviceRole = requireValue(env, "SUPABASE_SERVICE_ROLE_KEY");
  const maxCredits = Number(env.STORYFRAME_LIVE_MAX_CREDITS ?? "0");
  const timeoutMs = Number(env.STORYFRAME_LIVE_TIMEOUT_MS ?? String(15 * 60 * 1000));

  if (!/^https:\/\//.test(target) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(target)) {
    fail("STORYFRAME_LIVE_URL must be https, or a localhost/127.0.0.1 origin for local checks.");
  }
  if (!Number.isFinite(maxCredits) || maxCredits < 0) {
    fail("STORYFRAME_LIVE_MAX_CREDITS must be a non-negative number.");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000) {
    fail("STORYFRAME_LIVE_TIMEOUT_MS must be at least 1000.");
  }

  const appHeaders = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  async function appJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${target}${path}`, {
        ...init,
        headers: { ...appHeaders, ...(init.headers ?? {}) },
      });
    } catch {
      fail(`the live server is unreachable at ${target}.`);
    }
    const body = (await response.json().catch(() => null)) as unknown;
    if (!response.ok) {
      const detail =
        body && typeof body === "object" && "error" in body
          ? JSON.stringify((body as { error: unknown }).error)
          : `HTTP ${response.status}`;
      fail(`${init.method ?? "GET"} ${path} failed (${response.status}): ${detail}`);
    }
    return body as T;
  }

  /** Preflight reads cannot carry a method, so they cannot write. */
  function readJson<T>(path: string): Promise<T> {
    return appJson<T>(path, { method: "GET" });
  }

  async function schemaProblem(): Promise<string | null> {
    const checks = [
      ["footage_sources", "id,audio_channels"],
      ["footage_transcripts", "id,current_revision"],
      ["footage_clip_proposals", "id,transcript_revision"],
      ["render_snapshots", "kind,credits_estimate,captions_srt"],
      ["edit_plans", "id,status,base_version,base_fingerprint"],
      ["account_credit_ledger", "id,kind,amount"],
    ] as const;
    for (const [table, columns] of checks) {
      let response: Response;
      try {
        response = await fetchImpl(`${supabase}/rest/v1/${table}?select=${columns}&limit=1`, {
          headers: { apikey: serviceRole, Authorization: `Bearer ${serviceRole}` },
        });
      } catch {
        return `the ${table} schema read is unreachable`;
      }
      if (response.ok) continue;
      const detail = (await response.json().catch(() => null)) as { code?: unknown } | null;
      if (response.status === 404) {
        return `the ${table} table is missing; apply migrations 29–34 to the hosted database`;
      }
      if (response.status === 400 && detail?.code === "42703") {
        return `the ${table} columns are missing; apply migrations 29–34 to the hosted database`;
      }
      return `the ${table} schema read failed (HTTP ${response.status})`;
    }

    // The apply function is created by the same migration as edit_plans. It is
    // exercised only in the approved branch; the dry run must not POST to it.
    return null;
  }

  async function pollClip(exportId: string): Promise<ClipExportDetailResponse> {
    const deadline = Date.now() + timeoutMs;
    let lastStatus = "unknown";
    while (Date.now() < deadline) {
      const detail = await appJson<ClipExportDetailResponse>(
        `/api/projects/${liveProjectId}/footage/${liveFootageId}/clip-exports/${exportId}`,
      );
      lastStatus = detail.export.status;
      if (detail.export.status === "ready" || detail.export.status === "failed") return detail;
      log(
        `WAIT  clip ${exportId} status=${detail.export.status} provider=${detail.export.providerStatus ?? "unknown"}`,
      );
      await sleep(5_000);
    }
    fail(`clip ${exportId} did not reach ready/failed within ${timeoutMs} ms (last=${lastStatus})`);
  }

  log(`StoryFrame clip/edit acceptance ${approve ? "APPROVED WRITE" : "DRY RUN (read-only)"}`);
  log(`Target: ${target}`);

  const problem = await schemaProblem();
  if (problem) fail(problem);
  log("PASS  Phase 12–14 schema (clip proposals, clip exports, edit plans, credits) is present");

  const projectResponse = await readJson<ProjectResponse>(`/api/projects/${liveProjectId}`);
  const project = projectResponse.project;
  if (project.id !== liveProjectId) fail("the server returned a different project.");
  log(`PASS  project ${project.id} version ${project.version} is readable by the supplied token`);

  const footageResponse = await readJson<{ ok: true; footage: FootageSource[] }>(
    `/api/projects/${liveProjectId}/footage`,
  );
  const source = footageResponse.footage.find((item) => item.id === liveFootageId);
  if (!source) fail(`footage ${liveFootageId} is not in project ${liveProjectId}.`);
  if (source.durationSeconds <= 0) fail("the footage source has no verified duration.");
  log(
    `PASS  footage ${source.id} is ${source.durationSeconds.toFixed(2)}s, ${source.width}x${source.height}, ${source.videoCodec}`,
  );

  const transcriptResponse = await readJson<FootageTranscriptResponse>(
    `/api/projects/${liveProjectId}/footage/${liveFootageId}/transcript`,
  );
  const transcript = transcriptResponse.transcript;
  if (transcript.footageId !== liveFootageId) fail("the transcript belongs to a different footage source.");
  log(`PASS  transcript revision ${transcript.currentRevision} (${transcript.current.body.cues.length} cues)`);

  const proposalsResponse = await readJson<ClipProposalListResponse>(
    `/api/projects/${liveProjectId}/footage/${liveFootageId}/clip-proposals`,
  );
  const proposal = proposalsResponse.proposals.find((item) => item.id === liveProposalId);
  if (!proposal) fail(`proposal ${liveProposalId} is not listed for this footage.`);
  if (proposalsResponse.stale) fail("the proposal list is stale against the transcript head.");
  log(
    `PASS  proposal ${proposal.id} pins revision ${proposal.transcriptRevision}, ${proposal.startSeconds.toFixed(2)}–${proposal.endSeconds.toFixed(2)}s`,
  );

  const clipPlan = planClipExport({
    projectRevision: project.version,
    source,
    proposal,
    transcript,
    request: {
      proposalId: proposal.id,
      baseTranscriptRevision: transcript.currentRevision,
      framing: "source",
      captions: true,
    },
  });
  const clipBody = {
    proposalId: proposal.id,
    baseTranscriptRevision: transcript.currentRevision,
    framing: "source",
    captions: true,
  };
  if (maxCredits > 0 && clipPlan.manifest.provider.estimatedCredits > maxCredits) {
    fail(
      `the clip estimate is ${clipPlan.manifest.provider.estimatedCredits} credits, above STORYFRAME_LIVE_MAX_CREDITS=${maxCredits}.`,
    );
  }
  log(
    `PASS  clip plan ${clipPlan.durationSeconds.toFixed(2)}s ${clipPlan.resolution}, captions=${clipPlan.captionsSrt ? "srt" : "off"}`,
  );
  log(
    `PLAN  provider call: JSON2Video POST /v2/movies for one ${clipPlan.durationSeconds.toFixed(2)}s movie; estimated ${clipPlan.manifest.provider.estimatedCredits} credits (${clipPlan.manifest.provider.rateVersion})`,
  );
  log(
    `PLAN  route call: POST /api/projects/${liveProjectId}/footage/${liveFootageId}/clip-exports\n      body ${JSON.stringify(clipBody)}`,
  );

  const command = acceptanceCommand(project);
  const editBuild = buildEditPlan({
    projectId: project.id,
    project,
    commands: [command],
    readyImageIds: new Set(),
  });
  if (!editBuild.plan.canApply) {
    fail(`the edit plan is blocked: ${editBuild.plan.blockedReasons.join(" ")}`);
  }
  log(
    `PASS  edit plan can apply: ${command.type} on scene ${command.sceneId}, project version ${project.version} -> ${project.version + 1}`,
  );
  log(
    `PLAN  edit-plan calls: POST /api/projects/${liveProjectId}/edit-plans, then POST …/edit-plans/{id}/apply; no provider call`,
  );

  if (!approve) {
    log("\nDRY RUN complete. Nothing was written and no provider was called.");
    log("Re-run the exact command with --approve to submit the one clip and apply the edit plan.");
    return;
  }

  log("\nAPPROVED  applying the edit plan first (no provider call)…");
  const revisionsBefore = await readJson<ProjectRevisionListResponse>(
    `/api/projects/${liveProjectId}/revisions`,
  );
  const proposed = await appJson<EditPlanResponse>(`/api/projects/${liveProjectId}/edit-plans`, {
    method: "POST",
    body: JSON.stringify({ version: project.version, commands: [command] }),
  });
  const plan = proposed.plan;
  if (!plan.canApply) fail(`the server rejected the plan: ${plan.blockedReasons.join(" ")}`);
  const applied = await appJson<EditPlanApplyResponse>(
    `/api/projects/${liveProjectId}/edit-plans/${plan.id}/apply`,
    {
      method: "POST",
      body: JSON.stringify({ version: plan.baseVersion, fingerprint: plan.baseFingerprint }),
    },
  );
  const saved = applied.project as ProjectRecord;
  if (saved.version !== project.version + 1) {
    fail(`project version is ${saved.version}; expected ${project.version + 1}.`);
  }
  if (saved.document.scenes[0]?.body !== command.narration) {
    fail("the applied project document does not contain the planned narration.");
  }
  const revisionsAfter = await readJson<ProjectRevisionListResponse>(
    `/api/projects/${liveProjectId}/revisions`,
  );
  if (revisionsAfter.revisions.length !== revisionsBefore.revisions.length + 1) {
    fail("the edit plan did not append exactly one project revision.");
  }
  log(`PASS  edit plan ${plan.id} applied atomically at project version ${saved.version}`);

  const replay = await fetchImpl(
    `${target}/api/projects/${liveProjectId}/edit-plans/${plan.id}/apply`,
    {
      method: "POST",
      headers: appHeaders,
      body: JSON.stringify({ version: plan.baseVersion, fingerprint: plan.baseFingerprint }),
    },
  );
  if (replay.status !== 409) fail(`a replayed edit-plan apply returned ${replay.status}; expected 409.`);
  log("PASS  the same edit plan cannot be applied twice");

  log("\nAPPROVED  submitting exactly one clip to JSON2Video…");
  const created = await appJson<ClipExportResponse>(
    `/api/projects/${liveProjectId}/footage/${liveFootageId}/clip-exports`,
    {
      method: "POST",
      headers: { "Idempotency-Key": `acceptance-${randomUUID()}` },
      body: JSON.stringify(clipBody),
    },
  );
  log(
    `PASS  clip submitted: id=${created.export.id} status=${created.export.status} estimated=${created.export.creditsEstimate} credits`,
  );

  const detail = await pollClip(created.export.id);
  if (detail.export.status !== "ready") {
    fail(
      `clip ${detail.export.id} ended ${detail.export.status}: ${detail.export.failureCode ?? "unknown"} ${detail.export.failureMessage ?? ""}`,
    );
  }
  if (!detail.manifest) fail("the ready clip has no manifest.");
  if (detail.manifest.proposalId !== proposal.id) fail("the clip manifest points at another proposal.");
  if (!detail.manifest.captions.enabled) fail("the clip manifest says captions were disabled.");
  if (!detail.captionsSrt) fail("the ready clip has no SRT.");
  log(
    `PASS  clip ready id=${detail.export.id} media=${detail.export.mediaId ?? "missing"} bytes=${detail.export.byteSize ?? "unknown"}`,
  );
  log(
    `PASS  clip manifest ${detail.manifest.framing} ${detail.manifest.resolution} captions=${detail.manifest.captions.cueCount}`,
  );
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(entry).href === import.meta.url;
}

if (invokedDirectly()) {
  try {
    loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
  } catch {
    // .env is optional when the variables already exist in the environment.
  }
  runAcceptance().catch((error: unknown) => {
    console.error(`FAIL  ${error instanceof Error ? error.message : "acceptance failed"}`);
    process.exitCode = 1;
  });
}
