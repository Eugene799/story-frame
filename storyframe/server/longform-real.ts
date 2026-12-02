import { createHash, randomUUID } from "node:crypto";
import type { LongFormChapter, LongFormNarration, LongFormRender, LongFormSceneDraft } from "../shared/longform-contract";
import type { ProjectDocumentV2, ProjectRecord } from "../shared/project-contract";
import { ApiError } from "./api-error";
import {
  buildLongFormPlan,
  assembleLongFormPlan,
  assertLongFormNarrationFitsTimeline,
  longFormNarrationText,
  type LongFormProduction,
  type ParsedLongFormPlanInput,
} from "./longform";
import { ProviderError } from "./ollama";
import {
  buildPlanningPrompt,
  findPlanningRoute,
  generatePlanningPayload,
  PlanningInvalidError,
  type PlanningGeneration,
  type ResolvedPlanningRoute,
} from "./planning";
import type { ReservationResult, UsageLedger } from "./usage-ledger";

/**
 * The real Phase 18 provider. It deliberately reuses the existing planning
 * route, narration ledger, and video export service rather than introducing a
 * second provider stack:
 * - outline and chapter scripts are validated `script`-route planning payloads;
 * - every planning call is reserved and settled in `ai_usage`;
 * - narration is synthesized and metered by the injected callback;
 * - assembly submits the existing video export service, which meters credits.
 *
 * The deterministic provider remains available for tests and offline use.
 */

export interface LongFormPlanningDeps {
  routes: readonly ResolvedPlanningRoute[];
  apiKey: string | null;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  ledger: UsageLedger;
  recordModelOutcome?: (
    modelId: string,
    state: "success" | "failure",
    errorCode?: string,
  ) => Promise<void>;
}

export interface LongFormNarrationRequest {
  ownerId: string;
  projectId: string;
  planId: string;
  text: string;
  voiceModel: string;
}

export interface LongFormRenderRequest {
  ownerId: string;
  projectId: string;
  projectVersion: number;
  planId: string;
  title: string;
  chapters: LongFormChapter[];
  totalDurationSeconds: number;
  narration: LongFormNarration;
}

export interface RealLongFormDeps {
  planning: LongFormPlanningDeps;
  narrate: (request: LongFormNarrationRequest) => Promise<LongFormNarration>;
  submitRender: (request: LongFormRenderRequest) => Promise<{ exportId: string }>;
  renderStatus: (ownerId: string, projectId: string, exportId: string) => Promise<LongFormRender | null>;
  now?: () => number;
  logger?: { error(message: string): void };
}

const DEFAULT_VOICE_MODEL = "aura-2-thalia-en";

function planningDocument(
  project: ProjectRecord,
  topic: string,
  targetDurationSeconds: number,
): ProjectDocumentV2 {
  return {
    ...project.document,
    summary: "",
    scenes: [],
    brief: {
      ...project.document.brief,
      topic,
      targetDurationSeconds,
    },
  };
}

/** Scales model-chosen chapter lengths to the requested total, never zero. */
function scaledDurations(values: readonly number[], target: number): number[] {
  if (values.length === 0) return [];
  const total = values.reduce((sum, value) => sum + Math.max(1, value), 0);
  let remaining = target;
  return values.map((value, index) => {
    if (index === values.length - 1) return Math.max(1, remaining);
    // Reserve one second for every later chapter so rounding can never spend
    // past the requested total or leave a chapter at zero.
    const ceiling = remaining - (values.length - index - 1);
    const seconds = Math.min(
      Math.max(1, ceiling),
      Math.max(1, Math.round((Math.max(1, value) / total) * target)),
    );
    remaining -= seconds;
    return seconds;
  });
}

function chapterScenes(payload: PlanningGeneration["payload"], target: number): LongFormSceneDraft[] {
  const durations = scaledDurations(
    payload.scenes.map((scene) => scene.durationSeconds),
    target,
  );
  return payload.scenes.map((scene, index) => ({
    heading: scene.heading,
    narration: scene.narration,
    visualDirection: scene.visualDirection,
    onScreenText: scene.onScreenText,
    durationSeconds: durations[index] ?? 1,
  }));
}

export function createRealLongFormProduction(deps: RealLongFormDeps): LongFormProduction {
  const now = deps.now ?? (() => Date.now());
  const log = deps.logger ?? console;

  function route(): ResolvedPlanningRoute {
    const found = findPlanningRoute(deps.planning.routes, "script");
    if (!found || !found.available || !found.requestId) {
      throw new ApiError(
        503,
        "LONG_FORM_ROUTE_UNAVAILABLE",
        found?.reason ?? "No model is configured for the script planning route.",
      );
    }
    if (!deps.planning.apiKey) {
      throw new ApiError(
        503,
        "LONG_FORM_PROVIDER_DISABLED",
        "OLLAMA_API_KEY is not configured on the server. Add it to the server environment and restart.",
      );
    }
    return found;
  }

  /**
   * Reserves a project-scoped planning attempt before the provider call and
   * settles it on the same row. Long-form work therefore appears in the same
   * usage ledger as the rest of planning, including repairs and failures.
   */
  async function meteredPlanning(
    ownerId: string,
    project: ProjectRecord,
    document: ProjectDocumentV2,
    prompt: string,
    choice: ResolvedPlanningRoute,
  ): Promise<PlanningGeneration> {
    let reservation: ReservationResult;
    try {
      reservation = await deps.planning.ledger.reserve({
        userId: ownerId,
        idempotencyKey: `long-form-${randomUUID()}`,
        requestHash: createHash("sha256").update(prompt).digest("hex"),
        modelId: choice.modelId ?? "unknown",
        configuredModel: choice.requestId ?? "unknown",
        projectId: project.id,
      });
    } catch (error) {
      // Preserve an actionable ledger refusal (budget, concurrency) rather
      // than reporting every refusal as an outage.
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        503,
        "LONG_FORM_USAGE_UNAVAILABLE",
        "The usage ledger is not available, so the long-form provider call was not made.",
      );
    }
    if (reservation.state !== "reserved") {
      throw new ApiError(
        409,
        "LONG_FORM_BUSY",
        "Another planning attempt is already in flight for this project. Wait for it to finish.",
      );
    }

    const startedAt = now();
    try {
      const generation = await generatePlanningPayload({
        route: "script",
        requestId: choice.requestId ?? "unknown",
        apiKey: deps.planning.apiKey ?? "",
        prompt,
        timeoutMs: deps.planning.timeoutMs,
        maxOutputTokens: choice.outputTokenLimit,
        fetchImpl: deps.planning.fetchImpl,
        context: {
          route: "script",
          projectType: project.projectType,
          document,
          sources: [],
        },
      });
      await deps.planning.ledger
        .complete(ownerId, reservation.id, {
          status: "success",
          returnedModel: generation.returnedModel,
          promptEvalCount: generation.usage.promptEvalCount,
          evalCount: generation.usage.evalCount,
          latencyMs: generation.latencyMs,
          responseStatus: 200,
          responseBody: { outline: generation.payload.summary, scenes: generation.payload.scenes.length },
        })
        .catch(() => log.error("[long-form] LONG_FORM_USAGE_SETTLE_FAILED"));
      await deps.planning.recordModelOutcome?.(choice.modelId ?? "unknown", "success");
      return generation;
    } catch (error) {
      const providerError = error instanceof ProviderError ? error : null;
      const invalidError = error instanceof PlanningInvalidError ? error : null;
      const code = providerError?.code ?? (error instanceof ApiError ? error.code : "LONG_FORM_PROVIDER_FAILED");
      await deps.planning.ledger
        .complete(ownerId, reservation.id, {
          status: "error",
          returnedModel: invalidError?.returnedModel ?? null,
          promptEvalCount: invalidError?.usage?.promptEvalCount ?? null,
          evalCount: invalidError?.usage?.evalCount ?? null,
          latencyMs: invalidError?.latencyMs ?? Math.max(0, now() - startedAt),
          errorCode: code,
          upstreamStatus: providerError?.upstreamStatus ?? null,
          responseStatus: providerError?.status ?? (error instanceof ApiError ? error.status : 500),
          responseBody: { error: { code } },
        })
        .catch(() => log.error("[long-form] LONG_FORM_USAGE_SETTLE_FAILED"));
      await deps.planning.recordModelOutcome?.(choice.modelId ?? "unknown", "failure", code);
      throw error;
    }
  }

  return {
    async plan(ownerId, project, input: ParsedLongFormPlanInput) {
      const choice = route();
      const topic = project.document.brief.topic.trim() || project.title;
      const document = planningDocument(project, topic, input.targetDurationSeconds);
      const instruction = [
        `Create a ${input.chapterCount}-chapter outline for a ${input.targetDurationSeconds}-second long-form video about "${topic}".`,
        `Return exactly ${input.chapterCount} scenes. Each scene is one chapter:`,
        "heading is the chapter title, narration is a one- or two-sentence summary, and durationSeconds is that chapter's target length.",
        "Set visualDirection and onScreenText to empty strings. Durations must add up to the requested total.",
        "Do not return claims, clips, angles, media ids, or provider details.",
      ].join(" ");
      const prompt = buildPlanningPrompt({
        route: "script",
        instruction,
        projectType: project.projectType,
        document,
        sources: [],
        inputLimitChars: choice.inputLimitChars,
      });
      const generation = await meteredPlanning(ownerId, project, document, prompt, choice);
      if (generation.payload.scenes.length !== input.chapterCount) {
        throw new ApiError(
          422,
          "LONG_FORM_OUTLINE_INVALID",
          `The planning reply returned ${generation.payload.scenes.length} chapters; ${input.chapterCount} were requested.`,
        );
      }

      const base = buildLongFormPlan(project, input, now());
      const durations = scaledDurations(
        generation.payload.scenes.map((scene) => scene.durationSeconds),
        input.targetDurationSeconds,
      );
      const chapters: LongFormChapter[] = generation.payload.scenes.map((scene, index) => ({
        id: `chapter-${index + 1}`,
        title: `${index + 1}. ${scene.heading}`,
        summary: scene.narration,
        targetDurationSeconds: durations[index] ?? 1,
        status: "planned",
        reviewed: false,
        script: "",
        scenes: [],
        generatedAt: null,
      }));

      return {
        ...base,
        outline: generation.payload.summary,
        chapters,
        totalDurationSeconds: input.targetDurationSeconds,
        demo: false,
        narration: null,
        renderExportId: null,
      };
    },

    async chapter(ownerId, project, data, chapterId) {
      if (data.status === "assembled") {
        throw new ApiError(409, "LONG_FORM_ALREADY_ASSEMBLED", "An assembled long-form plan cannot be regenerated.");
      }
      if (!data.outlineApproved) {
        throw new ApiError(409, "LONG_FORM_OUTLINE_NOT_APPROVED", "Approve the outline before generating chapters.");
      }
      const index = data.chapters.findIndex((chapter) => chapter.id === chapterId);
      if (index === -1) {
        throw new ApiError(404, "LONG_FORM_CHAPTER_NOT_FOUND", "No chapter with that id belongs to this plan.");
      }
      const current = data.chapters[index]!;
      if (current.status === "scripted") return data.chapters;

      const choice = route();
      const topic = `${current.title}: ${current.summary}`;
      const document = planningDocument(project, topic, current.targetDurationSeconds);
      const instruction = [
        `Write the full narration script for chapter "${current.title}" of the long-form project "${project.title}".`,
        `Chapter summary: ${current.summary}`,
        `Return 1-6 scenes whose narration tells this chapter only, with a target total of ${current.targetDurationSeconds} seconds.`,
        "Set heading, narration, visualDirection, onScreenText, and durationSeconds; keep visualDirection and onScreenText concise.",
        "Do not return claims, clips, angles, media ids, or provider details.",
      ].join(" ");
      const prompt = buildPlanningPrompt({
        route: "script",
        instruction,
        projectType: project.projectType,
        document,
        sources: [],
        inputLimitChars: choice.inputLimitChars,
      });
      const generation = await meteredPlanning(ownerId, project, document, prompt, choice);
      const scenes = chapterScenes(generation.payload, current.targetDurationSeconds);
      const next: LongFormChapter = {
        ...current,
        status: "scripted",
        reviewed: false,
        script: scenes.map((scene) => scene.narration).join("\n\n"),
        scenes,
        generatedAt: new Date(now()).toISOString(),
      };
      return data.chapters.map((chapter, chapterIndex) => (chapterIndex === index ? next : chapter));
    },

    async assemble(ownerId, project, data, planId, voiceModel, checkpoint) {
      const assembled = assembleLongFormPlan(data, now());
      const text = longFormNarrationText(data);
      if (text.length === 0) {
        throw new ApiError(422, "LONG_FORM_EMPTY_SCRIPT", "The reviewed chapters have no narration to synthesize.");
      }

      let narration = data.narration;
      if (!narration) {
        narration = await deps.narrate({
          ownerId,
          projectId: project.id,
          planId,
          text,
          voiceModel: voiceModel ?? DEFAULT_VOICE_MODEL,
        });
        // Persist before the render call. A failed submit or final plan write
        // must not make the next attempt pay Deepgram again.
        await checkpoint.narration(narration);
      }

      let renderExportId = data.renderExportId;
      if (!renderExportId) {
        // The character preflight is only an estimate. The measured track is
        // durable now, so refuse an overflow without submitting a paid render.
        assertLongFormNarrationFitsTimeline(data, narration.durationSeconds);
        renderExportId = (
          await deps.submitRender({
            ownerId,
            projectId: project.id,
            projectVersion: project.version,
            planId,
            title: project.title,
            chapters: data.chapters,
            totalDurationSeconds: data.totalDurationSeconds,
            narration,
          })
        ).exportId;
        // Persist immediately after submission: a later final write failure
        // must reuse this export instead of submitting a second render.
        await checkpoint.render(renderExportId);
      }

      return {
        assembledAt: assembled.assembledAt,
        manifestHash: assembled.manifestHash,
        narration,
        renderExportId,
      };
    },

    async renderStatus(ownerId, projectId, exportId) {
      return deps.renderStatus(ownerId, projectId, exportId);
    },
  };
}
