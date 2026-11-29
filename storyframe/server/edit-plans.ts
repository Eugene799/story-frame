import { createHash, randomUUID } from "node:crypto";
import {
  DEEPGRAM_AURA2_USD_PER_1K_CHARS,
  DEEPGRAM_RATE_VERSION,
} from "../shared/narration-contract";
import {
  EDIT_PLAN_MAX_COMMANDS,
  EDIT_PLAN_MAX_CTA,
  EDIT_PLAN_MAX_TEXT,
  EDIT_PLAN_TTL_MS,
  type EditCommand,
  type EditCommandType,
  type EditPlan,
  type EditPlanApplyRequest,
  type EditPlanCost,
  type EditPlanLockConflict,
  type EditPlanProviderJob,
  type EditPlanRequest,
  type EditPlanTimingChange,
} from "../shared/edit-plan-contract";
import type { ProjectDocumentV2, ProjectRecord, ProjectScene } from "../shared/project-contract";
import { JSON2VIDEO_RATE_VERSION, VIDEO_CREDITS_PER_SECOND } from "../shared/video-contract";
import { ApiError } from "./api-error";

const COMMAND_TYPES = new Set<EditCommandType>([
  "rewrite_scene_narration",
  "keep_visuals_change_narration",
  "rewrite_hook",
  "adjust_scene_duration",
  "replace_scene_image",
  "update_cta",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOnlyKeys(value: unknown, allowed: string[], label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new ApiError(422, "EDIT_PLAN_INVALID", `${label} must be an object.`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new ApiError(422, "EDIT_PLAN_INVALID", `${label} has an unknown field "${key}".`);
    }
  }
  return value;
}

function boundedText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw new ApiError(422, "EDIT_PLAN_INVALID", `${name} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new ApiError(422, "EDIT_PLAN_INVALID", `${name} cannot be empty.`);
  if (trimmed.length > max) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", `${name} must be at most ${max} characters.`);
  }
  return trimmed;
}

function sceneId(value: unknown): string {
  return boundedText(value, "sceneId", 64);
}

function mediaId(value: unknown): string {
  const id = boundedText(value, "mediaId", 64);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "mediaId must be a media record id.");
  }
  return id.toLowerCase();
}

function parseCommand(value: unknown): EditCommand {
  const row = readOnlyKeys(value, ["type", "sceneId", "narration", "durationSeconds", "mediaId", "cta"], "command");
  const type = row.type;
  if (typeof type !== "string" || !COMMAND_TYPES.has(type as EditCommandType)) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "Every command needs a supported type.");
  }
  switch (type as EditCommandType) {
    case "rewrite_scene_narration":
    case "keep_visuals_change_narration":
      return {
        type: type as "rewrite_scene_narration" | "keep_visuals_change_narration",
        sceneId: sceneId(row.sceneId),
        narration: boundedText(row.narration, "narration", EDIT_PLAN_MAX_TEXT),
      };
    case "rewrite_hook":
      return { type: "rewrite_hook", narration: boundedText(row.narration, "narration", EDIT_PLAN_MAX_TEXT) };
    case "adjust_scene_duration": {
      if (
        typeof row.durationSeconds !== "number" ||
        !Number.isInteger(row.durationSeconds) ||
        row.durationSeconds < 1 ||
        row.durationSeconds > 600
      ) {
        throw new ApiError(422, "EDIT_PLAN_INVALID", "durationSeconds must be an integer from 1 to 600.");
      }
      return { type: "adjust_scene_duration", sceneId: sceneId(row.sceneId), durationSeconds: row.durationSeconds };
    }
    case "replace_scene_image":
      return { type: "replace_scene_image", sceneId: sceneId(row.sceneId), mediaId: mediaId(row.mediaId) };
    case "update_cta":
      return { type: "update_cta", cta: boundedText(row.cta, "cta", EDIT_PLAN_MAX_CTA) };
  }
}

export function parseEditPlanInput(input: unknown): EditPlanRequest {
  const body = readOnlyKeys(input, ["version", "commands"], "edit plan request");
  if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 1) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "version must be the saved project version.");
  }
  if (!Array.isArray(body.commands) || body.commands.length < 1 || body.commands.length > EDIT_PLAN_MAX_COMMANDS) {
    throw new ApiError(
      422,
      "EDIT_PLAN_INVALID",
      `commands must contain between 1 and ${EDIT_PLAN_MAX_COMMANDS} entries.`,
    );
  }
  return { version: body.version, commands: body.commands.map(parseCommand) };
}

export function parseEditPlanApplyRequest(input: unknown): EditPlanApplyRequest {
  const body = readOnlyKeys(input, ["version", "fingerprint"], "edit plan apply request");
  if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 1) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "version must be the saved project version.");
  }
  if (typeof body.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(body.fingerprint)) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "fingerprint must be the plan's base fingerprint.");
  }
  return { version: body.version, fingerprint: body.fingerprint };
}

/** Stable JSON, so the same document always has the same fingerprint. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

export function projectFingerprint(document: ProjectDocumentV2): string {
  return createHash("sha256").update(stableStringify(document), "utf8").digest("hex");
}

function commandTarget(command: EditCommand, firstSceneId: string | null): string {
  switch (command.type) {
    case "rewrite_hook":
      return `scene:${firstSceneId ?? "missing"}:narration`;
    case "rewrite_scene_narration":
    case "keep_visuals_change_narration":
      return `scene:${command.sceneId}:narration`;
    case "adjust_scene_duration":
      return `scene:${command.sceneId}:duration`;
    case "replace_scene_image":
      return `scene:${command.sceneId}:assets`;
    case "update_cta":
      return "productAd:cta";
  }
}

function findScene(document: ProjectDocumentV2, id: string): ProjectScene {
  const scene = document.scenes.find((candidate) => candidate.id === id);
  if (!scene) throw new ApiError(422, "EDIT_SCENE_NOT_FOUND", "A command names a scene that this project does not have.");
  return scene;
}

function clearApproval(scene: ProjectScene): void {
  scene.approved = false;
  scene.approvedFingerprint = null;
}

function round6(value: number): number {
  return Number(value.toFixed(6));
}

export interface BuildEditPlanOptions {
  projectId: string;
  project: ProjectRecord;
  commands: EditCommand[];
  /** Ready image ids owned by this account and project. */
  readyImageIds: Set<string>;
  now?: number;
}

export interface BuiltEditPlan {
  plan: EditPlan;
  document: ProjectDocumentV2;
}

/**
 * Builds the one document an allowlisted command list may produce. This is a
 * pure function: the caller decides whether to persist and later apply it.
 */
export function buildEditPlan(options: BuildEditPlanOptions): BuiltEditPlan {
  const now = options.now ?? Date.now();
  if (options.commands.length === 0 || options.commands.length > EDIT_PLAN_MAX_COMMANDS) {
    throw new ApiError(422, "EDIT_PLAN_INVALID", "The plan has no usable commands.");
  }
  const before = options.project.document;
  const document = structuredClone(before);
  const affected = new Set<string>();
  const conflicts: EditPlanLockConflict[] = [];
  const timingChanges: EditPlanTimingChange[] = [];
  const targets = new Set<string>();
  let narrationChanged = false;
  let narrationCharacters = 0;
  let requiresRender = false;
  let changed = false;
  const firstSceneId = before.scenes[0]?.id ?? null;

  for (const command of options.commands) {
    const target = commandTarget(command, firstSceneId);
    if (targets.has(target)) {
      throw new ApiError(422, "EDIT_COMMAND_CONFLICT", "Two commands target the same component. Combine them.");
    }
    targets.add(target);

    if (command.type === "update_cta") {
      if (!document.productAd) {
        throw new ApiError(422, "EDIT_PLAN_INVALID", "Only an ad project with an applied manifest has a CTA.");
      }
      if (document.productAd.cta !== command.cta) {
        document.productAd.cta = command.cta;
        affected.add("productAd:cta");
        changed = true;
        requiresRender = true;
      }
      continue;
    }

    const scene = findScene(document, command.type === "rewrite_hook" ? (firstSceneId ?? "") : command.sceneId);
    if (command.type === "rewrite_hook" && document.scenes[0] !== scene) {
      throw new ApiError(422, "EDIT_SCENE_NOT_FOUND", "The hook scene does not exist.");
    }

    if (command.type === "rewrite_scene_narration" || command.type === "keep_visuals_change_narration" || command.type === "rewrite_hook") {
      if (scene.locks.narration) {
        conflicts.push({
          sceneId: scene.id,
          sceneHeading: scene.heading,
          component: "narration",
          message: `Unlock narration for "${scene.heading}" before applying this plan.`,
        });
        continue;
      }
      if (scene.body !== command.narration) {
        scene.body = command.narration;
        clearApproval(scene);
        affected.add(`scene:${scene.id}:narration`);
        narrationChanged = true;
        narrationCharacters += command.narration.length;
        requiresRender = true;
        changed = true;
      }
      continue;
    }

    if (command.type === "adjust_scene_duration") {
      if (scene.locks.duration) {
        conflicts.push({
          sceneId: scene.id,
          sceneHeading: scene.heading,
          component: "duration",
          message: `Unlock duration for "${scene.heading}" before applying this plan.`,
        });
        continue;
      }
      if (scene.durationSeconds !== command.durationSeconds) {
        const beforeSeconds = scene.durationSeconds;
        scene.durationSeconds = command.durationSeconds;
        clearApproval(scene);
        affected.add(`scene:${scene.id}:duration`);
        timingChanges.push({
          sceneId: scene.id,
          sceneHeading: scene.heading,
          beforeSeconds,
          afterSeconds: command.durationSeconds,
          deltaSeconds: round6(command.durationSeconds - beforeSeconds),
        });
        requiresRender = true;
        changed = true;
      }
      continue;
    }

    if (command.type === "replace_scene_image") {
      if (scene.locks.visualDirection) {
        conflicts.push({
          sceneId: scene.id,
          sceneHeading: scene.heading,
          component: "visualDirection",
          message: `Unlock visual direction for "${scene.heading}" before replacing its image.`,
        });
        continue;
      }
      if (!options.readyImageIds.has(command.mediaId)) {
        throw new ApiError(
          422,
          "MEDIA_ASSET_INVALID",
          "The replacement image is not a ready image in this project.",
        );
      }
      if (scene.assetIds.length !== 1 || scene.assetIds[0] !== command.mediaId) {
        scene.assetIds = [command.mediaId];
        clearApproval(scene);
        affected.add(`scene:${scene.id}:assets`);
        requiresRender = true;
        changed = true;
      }
    }
  }

  const beforeSeconds = before.scenes.reduce((total, scene) => total + scene.durationSeconds, 0);
  const afterSeconds = document.scenes.reduce((total, scene) => total + scene.durationSeconds, 0);
  const providerJobs: EditPlanProviderJob[] = [];
  if (narrationChanged) {
    providerJobs.push({
      kind: "narration",
      provider: "deepgram",
      reason: "Changed narration must be voiced again before the next render.",
      estimate: {
        currency: "USD",
        amount: round6((narrationCharacters / 1000) * DEEPGRAM_AURA2_USD_PER_1K_CHARS),
        rateVersion: DEEPGRAM_RATE_VERSION,
      },
    });
  }
  if (changed && requiresRender) {
    providerJobs.push({
      kind: "video-render",
      provider: "json2video",
      reason: "Changed project content requires a new render of the affected project.",
      estimate: {
        currency: "CREDITS",
        amount: Math.ceil(afterSeconds * VIDEO_CREDITS_PER_SECOND),
        rateVersion: JSON2VIDEO_RATE_VERSION,
      },
    });
  }
  const estimatedCosts: EditPlanCost[] = providerJobs.flatMap((job) => (job.estimate ? [job.estimate] : []));

  const preserved = new Set<string>(["brief", "summary"]);
  if (document.storyNotes) preserved.add("storyNotes");
  if (document.productAd) {
    if (affected.has("productAd:cta")) preserved.add("productAd:conceptId");
    else preserved.add("productAd");
  }
  for (const scene of document.scenes) {
    const fields = ["heading", "narration", "visualDirection", "onScreenText", "duration", "assets", "locks"] as const;
    for (const field of fields) {
      const key =
        field === "narration"
          ? `scene:${scene.id}:narration`
          : field === "visualDirection"
            ? `scene:${scene.id}:visualDirection`
            : field === "onScreenText"
              ? `scene:${scene.id}:onScreenText`
              : field === "duration"
                ? `scene:${scene.id}:duration`
                : field === "assets"
                  ? `scene:${scene.id}:assets`
                  : field === "locks"
                    ? `scene:${scene.id}:locks`
                    : `scene:${scene.id}:heading`;
      if (!affected.has(key)) preserved.add(key);
    }
  }

  const blockedReasons = conflicts.map((conflict) => conflict.message);
  const plan: EditPlan = {
    schemaVersion: 1,
    id: randomUUID(),
    projectId: options.projectId,
    baseVersion: options.project.version,
    baseFingerprint: projectFingerprint(before),
    status: "proposed",
    commands: options.commands,
    affectedComponents: [...affected],
    preservedComponents: [...preserved],
    lockConflicts: conflicts,
    timingChanges,
    providerJobs,
    estimatedCosts,
    blockedReasons,
    canApply: conflicts.length === 0,
    undoRevision: options.project.version,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + EDIT_PLAN_TTL_MS).toISOString(),
  };
  return { plan, document };
}

export interface EditPlanStore {
  create(ownerId: string, projectId: string, plan: EditPlan): Promise<EditPlan>;
  get(ownerId: string, projectId: string, planId: string): Promise<EditPlan>;
  /**
   * Applies the project document and marks the plan applied in one database
   * transaction. Returns the new project version.
   */
  apply(
    ownerId: string,
    projectId: string,
    planId: string,
    expectedVersion: number,
    expectedFingerprint: string,
    document: ProjectDocumentV2,
  ): Promise<number>;
  discard(ownerId: string, planId: string): Promise<boolean>;
}

interface SupabaseEditPlanStoreOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

const PLAN_COLUMNS =
  "id,owner_id,project_id,base_version,base_fingerprint,status,plan,created_at,expires_at,applied_at,applied_version";

function storedPlan(row: Record<string, unknown>): EditPlan {
  const value = row.plan;
  if (!isRecord(value)) {
    throw new ApiError(503, "EDIT_PLAN_STORE_CORRUPT", "The edit-plan store returned a malformed plan.");
  }
  const plan = value as unknown as EditPlan;
  const rowStatus = row.status;
  if (rowStatus === "applied" || rowStatus === "discarded" || rowStatus === "proposed") {
    plan.status = rowStatus;
  }
  if (
    plan.schemaVersion !== 1 ||
    typeof plan.id !== "string" ||
    typeof plan.projectId !== "string" ||
    typeof plan.baseVersion !== "number" ||
    typeof plan.baseFingerprint !== "string" ||
    !Array.isArray(plan.commands) ||
    !Array.isArray(plan.affectedComponents) ||
    !Array.isArray(plan.preservedComponents) ||
    !Array.isArray(plan.lockConflicts) ||
    !Array.isArray(plan.timingChanges) ||
    !Array.isArray(plan.providerJobs) ||
    !Array.isArray(plan.estimatedCosts) ||
    !Array.isArray(plan.blockedReasons)
  ) {
    throw new ApiError(503, "EDIT_PLAN_STORE_CORRUPT", "The edit-plan store returned a malformed plan.");
  }
  return plan;
}

export function createSupabaseEditPlanStore(options: SupabaseEditPlanStoreOptions): EditPlanStore {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1/edit_plans`;
  const auth = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  };

  async function request(target: string, init: RequestInit, action: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(target, { ...init, signal: AbortSignal.timeout(options.timeoutMs) });
    } catch {
      throw new ApiError(503, "EDIT_PLAN_STORE_UNAVAILABLE", "The edit-plan store is unreachable.");
    }
    if (!response.ok) {
      throw new ApiError(
        503,
        "EDIT_PLAN_STORE_UNAVAILABLE",
        `The edit-plan store rejected ${action} (HTTP ${response.status}).`,
      );
    }
    return response.json().catch(() => null);
  }

  function rows(payload: unknown): Record<string, unknown>[] {
    if (!Array.isArray(payload)) {
      throw new ApiError(503, "EDIT_PLAN_STORE_CORRUPT", "The edit-plan store returned an unreadable response.");
    }
    return payload.filter(isRecord);
  }

  return {
    async create(ownerId, projectId, plan) {
      const inserted = rows(
        await request(
          base,
          {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json", Accept: "application/json", Prefer: "return=representation" },
            body: JSON.stringify({
              id: plan.id,
              owner_id: ownerId,
              project_id: projectId,
              base_version: plan.baseVersion,
              base_fingerprint: plan.baseFingerprint,
              status: "proposed",
              plan,
              expires_at: plan.expiresAt,
            }),
          },
          "the create",
        ),
      );
      if (inserted.length === 0) {
        throw new ApiError(503, "EDIT_PLAN_STORE_UNAVAILABLE", "The edit-plan store did not confirm the plan.");
      }
      return storedPlan(inserted[0]);
    },

    async get(ownerId, projectId, planId) {
      const query = new URLSearchParams({
        select: PLAN_COLUMNS,
        id: `eq.${planId}`,
        project_id: `eq.${projectId}`,
        owner_id: `eq.${ownerId}`,
        limit: "1",
      });
      const found = rows(
        await request(`${base}?${query}`, { headers: { ...auth, Accept: "application/json" } }, "the read"),
      );
      if (found.length === 0) {
        throw new ApiError(404, "EDIT_PLAN_NOT_FOUND", "No such edit plan exists for this project.");
      }
      return storedPlan(found[0]);
    },

    async apply(ownerId, projectId, planId, expectedVersion, expectedFingerprint, document) {
      const target = `${options.url.replace(/\/+$/, "")}/rest/v1/rpc/apply_edit_plan`;
      let response: Response;
      try {
        response = await fetch(target, {
          method: "POST",
          headers: {
            ...auth,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            p_owner_id: ownerId,
            p_project_id: projectId,
            p_plan_id: planId,
            p_expected_version: expectedVersion,
            p_expected_fingerprint: expectedFingerprint,
            p_document: document,
          }),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        throw new ApiError(503, "EDIT_PLAN_STORE_UNAVAILABLE", "The edit-plan store is unreachable.");
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const record = isRecord(payload) ? payload : {};
        const code = typeof record.code === "string" ? record.code : "";
        const message =
          typeof record.message === "string" && record.message.length > 0
            ? record.message
            : "The edit plan could not be applied.";
        if (code === "P0002") throw new ApiError(404, "EDIT_PLAN_NOT_FOUND", message);
        if (code === "40001") throw new ApiError(409, "EDIT_PLAN_STALE", message);
        if (code === "55000") throw new ApiError(409, "EDIT_PLAN_NOT_APPLICABLE", message);
        if (code === "22023") throw new ApiError(422, "EDIT_PLAN_INVALID", message);
        throw new ApiError(
          503,
          "EDIT_PLAN_STORE_UNAVAILABLE",
          `The edit-plan store rejected the apply (HTTP ${response.status}).`,
        );
      }
      const value = Array.isArray(payload) && payload.length === 1 ? payload[0] : payload;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 2) {
        throw new ApiError(503, "EDIT_PLAN_STORE_CORRUPT", "The edit-plan store did not return the applied version.");
      }
      return value;
    },

    async discard(ownerId, planId) {
      const query = new URLSearchParams({ id: `eq.${planId}`, owner_id: `eq.${ownerId}`, status: "eq.proposed" });
      const updated = rows(
        await request(
          `${base}?${query}`,
          {
            method: "PATCH",
            headers: { ...auth, "Content-Type": "application/json", Accept: "application/json", Prefer: "return=representation" },
            body: JSON.stringify({ status: "discarded" }),
          },
          "the discard",
        ),
      );
      return updated.length > 0;
    },
  };
}
