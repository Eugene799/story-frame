import { createHash } from "node:crypto";
import type { ProjectRecord } from "../shared/project-contract";
import type {
  LongFormChapter,
  LongFormNarration,
  LongFormPlanStatus,
  LongFormRender,
  LongFormSceneDraft,
} from "../shared/longform-contract";
import { ApiError } from "./api-error";
import { VIDEO_MAX_SCENES } from "../shared/video-contract";

/**
 * Phase 18 local long-form slice.
 *
 * This is intentionally provider-free: the outline, chapter scripts, and
 * assembly manifest are deterministic fakes. The plan is persisted, versioned,
 * and pinned to the project version so a project edit makes it stale instead of
 * silently assembling old chapters.
 */

export const LONG_FORM_LIMITS = {
  chapterCountMin: 3,
  chapterCountMax: 8,
  targetDurationMin: 180,
  targetDurationMax: 300,
  onScreenTextChars: 300,
} as const;

/** The stored plan total reader bound; imports clamp to it so every plan stays readable. */
export const LONG_FORM_TOTAL_MAX_SECONDS = 86_400;

/**
 * Hard spoken-pace budget used before a paid narration call. Aura-2's default
 * voices can run faster, but a scene timeline cannot safely hold more than 15
 * characters per second of narration. Unlike a word count, this budget is
 * independent of whitespace and token length.
 */
const LONG_FORM_NARRATION_CHARS_PER_SECOND = 15;

/** The request bounds, configurable when a provider plan caps a single movie. */
export type LongFormPlanLimits = {
  chapterCountMin: number;
  chapterCountMax: number;
  targetDurationMin: number;
  targetDurationMax: number;
};

export interface LongFormPlanData {
  projectId: string;
  projectVersion: number;
  outline: string;
  continuityNotes: string;
  chapters: LongFormChapter[];
  outlineApproved: boolean;
  status: LongFormPlanStatus;
  totalDurationSeconds: number;
  assembledAt: string | null;
  manifestHash: string | null;
  demo: boolean;
  narration: LongFormNarration | null;
  /** The durable video export row, when the real provider submitted one. */
  renderExportId: string | null;
}

export interface ParsedLongFormPlanInput {
  projectVersion: number;
  chapterCount: number;
  targetDurationSeconds: number;
}

export interface LongFormAssemblyResult {
  assembledAt: string;
  manifestHash: string;
  narration: LongFormNarration | null;
  renderExportId: string | null;
}

/**
 * Durability points between the paid assembly steps. The real provider calls
 * these before moving on, so a later failure cannot repeat a completed charge.
 */
export interface LongFormAssemblyCheckpoint {
  narration(narration: LongFormNarration): Promise<void>;
  render(exportId: string): Promise<void>;
}

/**
 * The production seam. The fake provider keeps the deterministic local slice
 * used by tests and offline development; the real provider calls the existing
 * Ollama planning, Deepgram narration, and JSON2Video export paths.
 */
export interface LongFormProduction {
  plan(ownerId: string, project: ProjectRecord, input: ParsedLongFormPlanInput): Promise<LongFormPlanData>;
  chapter(
    ownerId: string,
    project: ProjectRecord,
    data: LongFormPlanData,
    chapterId: string,
  ): Promise<LongFormChapter[]>;
  assemble(
    ownerId: string,
    project: ProjectRecord,
    data: LongFormPlanData,
    planId: string,
    voiceModel: string | undefined,
    checkpoint: LongFormAssemblyCheckpoint,
  ): Promise<LongFormAssemblyResult>;
  renderStatus(ownerId: string, projectId: string, exportId: string): Promise<LongFormRender | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(
      400,
      "INVALID_LONG_FORM_INPUT",
      `${field} must be an integer between ${min} and ${max}.`,
    );
  }
  return value;
}

function requireExactKeys(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new ApiError(400, "UNEXPECTED_FIELD", `${field} may not contain "${key}".`);
    }
  }
}

export function parseLongFormPlanInput(
  value: unknown,
  limits: LongFormPlanLimits = LONG_FORM_LIMITS,
): ParsedLongFormPlanInput {
  if (!isRecord(value)) {
    throw new ApiError(400, "INVALID_LONG_FORM_INPUT", "The long-form plan request must be a JSON object.");
  }
  requireExactKeys(value, ["projectVersion", "chapterCount", "targetDurationSeconds"], "long-form plan");
  return {
    projectVersion: integer(value.projectVersion, "projectVersion", 1, Number.MAX_SAFE_INTEGER),
    chapterCount:
      value.chapterCount === undefined
        ? 4
        : integer(value.chapterCount, "chapterCount", limits.chapterCountMin, limits.chapterCountMax),
    targetDurationSeconds:
      value.targetDurationSeconds === undefined
        ? 240
        : integer(
            value.targetDurationSeconds,
            "targetDurationSeconds",
            limits.targetDurationMin,
            limits.targetDurationMax,
          ),
  };
}

export function parseLongFormVersionInput(value: unknown): number {
  if (!isRecord(value)) {
    throw new ApiError(400, "INVALID_LONG_FORM_INPUT", "The long-form request must be a JSON object.");
  }
  requireExactKeys(value, ["planVersion"], "long-form request");
  return integer(value.planVersion, "planVersion", 1, Number.MAX_SAFE_INTEGER);
}

export function parseLongFormAssembleInput(value: unknown): { planVersion: number; voiceModel?: string } {
  if (!isRecord(value)) {
    throw new ApiError(400, "INVALID_LONG_FORM_INPUT", "The long-form request must be a JSON object.");
  }
  requireExactKeys(value, ["planVersion", "voiceModel"], "long-form assembly request");
  const planVersion = integer(value.planVersion, "planVersion", 1, Number.MAX_SAFE_INTEGER);
  if (value.voiceModel === undefined) return { planVersion };
  if (
    typeof value.voiceModel !== "string" ||
    value.voiceModel.trim().length === 0 ||
    value.voiceModel.length > 80
  ) {
    throw new ApiError(400, "INVALID_VOICE", "voiceModel must be one of the listed Deepgram Aura-2 voices.");
  }
  return { planVersion, voiceModel: value.voiceModel.trim() };
}

const CHAPTER_TITLES = [
  "Opening",
  "Context",
  "Rising action",
  "Turn",
  "Resolution",
  "Payoff",
  "Reflection",
  "Close",
] as const;

function fakeChapterSummaries(topic: string): string[] {
  return [
    `Introduce ${topic} and the promise of the long-form piece.`,
    `Give the context a new viewer needs to follow ${topic}.`,
    `Raise the stakes and show the first meaningful development.`,
    `Turn the story with the decision or discovery that changes the direction.`,
    `Resolve the central tension without inventing a new source.`,
    `Deliver the practical payoff and make the takeaway explicit.`,
    `Reflect on what changed and what the viewer should remember.`,
    `Close the loop and hand off to the next action.`,
  ];
}

function continuityFor(project: ProjectRecord, topic: string): string {
  const notes = project.document.storyNotes;
  const parts = [`Keep "${topic}" consistent across chapters.`];
  if (notes?.characters.trim()) parts.push(`Characters: ${notes.characters.trim()}`);
  if (notes?.setting.trim()) parts.push(`Setting: ${notes.setting.trim()}`);
  if (notes?.continuity.trim()) parts.push(`Continuity: ${notes.continuity.trim()}`);
  if (!notes?.continuity.trim() && project.document.summary.trim()) {
    parts.push(project.document.summary.trim());
  }
  return parts.join(" ").slice(0, 2000);
}

export function buildLongFormPlan(
  project: ProjectRecord,
  input: ParsedLongFormPlanInput,
  now: number,
): LongFormPlanData {
  const topic = project.document.brief.topic.trim() || project.title;
  const chapterDurations = Array.from({ length: input.chapterCount }, (_, index) => {
    const base = Math.floor(input.targetDurationSeconds / input.chapterCount);
    return base + (index < input.targetDurationSeconds % input.chapterCount ? 1 : 0);
  });
  const summaries = fakeChapterSummaries(topic);
  const chapters: LongFormChapter[] = CHAPTER_TITLES.slice(0, input.chapterCount).map((title, index) => ({
    id: `chapter-${index + 1}`,
    title: `${index + 1}. ${title}`,
    summary: summaries[index] ?? `A fake chapter about ${topic}.`,
    targetDurationSeconds: chapterDurations[index] ?? 0,
    status: "planned",
    reviewed: false,
    script: "",
    scenes: [],
    generatedAt: null,
  }));

  return {
    projectId: project.id,
    projectVersion: project.version,
    outline: `Fake ${input.chapterCount}-chapter outline for "${project.title}" (${input.targetDurationSeconds}s total). No planning provider was called.`,
    continuityNotes: continuityFor(project, topic),
    chapters,
    outlineApproved: false,
    status: "draft",
    totalDurationSeconds: input.targetDurationSeconds,
    assembledAt: null,
    manifestHash: null,
    demo: true,
    narration: null,
    renderExportId: null,
  };
}

function chapterSceneDrafts(chapter: LongFormChapter): LongFormSceneDraft[] {
  const firstSeconds = Math.max(1, Math.floor(chapter.targetDurationSeconds / 2));
  const secondSeconds = Math.max(1, chapter.targetDurationSeconds - firstSeconds);
  return [
    {
      heading: `${chapter.title}: setup`,
      narration: chapter.summary,
      visualDirection: `Fake long-form visual for "${chapter.title}".`,
      onScreenText: chapter.title.slice(0, LONG_FORM_LIMITS.onScreenTextChars),
      durationSeconds: firstSeconds,
    },
    {
      heading: `${chapter.title}: payoff`,
      narration: `The fake payoff for "${chapter.title}" keeps the chapter self-contained.`,
      visualDirection: "A second fake visual beat for the chapter.",
      onScreenText: "Fake chapter beat",
      durationSeconds: secondSeconds,
    },
  ];
}

/** Generates one chapter locally and leaves every other chapter byte-identical. */
export function generateLongFormChapter(
  data: LongFormPlanData,
  chapterId: string,
  now: number,
): LongFormChapter[] {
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

  const next: LongFormChapter = {
    ...current,
    status: "scripted",
    script: `Fake chapter script for "${current.title}".\n\n${current.summary}\n\nGenerated locally; no model or render provider was called.`,
    scenes: chapterSceneDrafts(current),
    generatedAt: new Date(now).toISOString(),
  };
  return data.chapters.map((chapter, chapterIndex) => (chapterIndex === index ? next : chapter));
}

/** Explicit chapter review. Re-reviewing a reviewed chapter is a no-op. */
export function reviewLongFormChapter(data: LongFormPlanData, chapterId: string): LongFormChapter[] {
  if (data.status === "assembled") {
    throw new ApiError(409, "LONG_FORM_ALREADY_ASSEMBLED", "An assembled long-form plan cannot be reviewed again.");
  }
  const index = data.chapters.findIndex((chapter) => chapter.id === chapterId);
  if (index === -1) {
    throw new ApiError(404, "LONG_FORM_CHAPTER_NOT_FOUND", "No chapter with that id belongs to this plan.");
  }
  const current = data.chapters[index]!;
  if (current.status !== "scripted") {
    throw new ApiError(409, "LONG_FORM_CHAPTER_NOT_GENERATED", "Generate the chapter before reviewing it.");
  }
  if (current.reviewed) return data.chapters;
  return data.chapters.map((chapter, chapterIndex) =>
    chapterIndex === index ? { ...chapter, reviewed: true } : chapter,
  );
}

/** The scene timeline the long-form renderer will build, in seconds. */
export function longFormTimelineSeconds(data: LongFormPlanData): number {
  return data.chapters.reduce(
    (total, chapter) =>
      total + chapter.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    0,
  );
}

/** The exact narration text sent to Deepgram, shared with the spend preflight. */
export function longFormNarrationText(data: LongFormPlanData): string {
  return data.chapters
    .flatMap((chapter) => chapter.scenes.map((scene) => scene.narration.trim()))
    .filter((line) => line.length > 0)
    .join("\n\n");
}

/**
 * The preflight can only estimate speech length. Once narration is measured,
 * refuse a track that would overflow the scene timeline before render spend.
 */
export function assertLongFormNarrationFitsTimeline(
  data: LongFormPlanData,
  narrationSeconds: number,
): void {
  const timeline = longFormTimelineSeconds(data);
  if (narrationSeconds > timeline) {
    throw new ApiError(
      409,
      "LONG_FORM_NARRATION_OVERFLOW",
      `The measured narration is ${narrationSeconds.toFixed(2)} seconds, but the scene timeline is ${timeline} seconds. ` +
        "Shorten the narration or lengthen the scenes before rendering.",
    );
  }
}

/**
 * A long-form movie is rendered from its scene durations, not from the plan's
 * declared total. Refuse a ready plan whose reviewed scenes are shorter than
 * the configured floor before any paid narration or render call.
 */
export function assertLongFormMinimumDuration(
  data: LongFormPlanData,
  minimumSeconds: number,
): void {
  const timeline = longFormTimelineSeconds(data);
  if (timeline < minimumSeconds) {
    throw new ApiError(
      409,
      "LONG_FORM_BELOW_MINIMUM",
      `The reviewed chapter scenes total ${timeline} seconds, below the ${minimumSeconds}-second long-form minimum.`,
    );
  }
}

/**
 * Check the exact scene document the renderer will receive before narration is
 * paid for. This catches malformed restored plans that still satisfy the
 * readiness and duration checks: an empty scripted chapter, a non-positive
 * scene duration, more scenes than the renderer accepts, or narration text
 * above the hard 15-character-per-second scene timeline budget.
 */
export function assertLongFormRenderable(data: LongFormPlanData): void {
  const emptyChapter = data.chapters.find(
    (chapter) => chapter.status === "scripted" && chapter.scenes.length === 0,
  );
  if (emptyChapter) {
    throw new ApiError(
      409,
      "LONG_FORM_NOT_RENDERABLE",
      `Chapter "${emptyChapter.title}" is scripted but has no scenes to render.`,
    );
  }
  const scenes = data.chapters.flatMap((chapter) => chapter.scenes);
  const invalid = scenes.find(
    (scene) => !Number.isFinite(scene.durationSeconds) || scene.durationSeconds <= 0,
  );
  if (invalid) {
    throw new ApiError(
      409,
      "LONG_FORM_NOT_RENDERABLE",
      `Scene "${invalid.heading}" needs a positive duration before assembly.`,
    );
  }
  if (scenes.length > VIDEO_MAX_SCENES) {
    throw new ApiError(
      409,
      "LONG_FORM_NOT_RENDERABLE",
      `The plan has ${scenes.length} scenes; a render accepts at most ${VIDEO_MAX_SCENES}.`,
    );
  }
  if (scenes.length === 0) {
    throw new ApiError(409, "LONG_FORM_NOT_RENDERABLE", "The plan has no scenes to render.");
  }
  const narration = longFormNarrationText(data);
  if (narration.length > 0) {
    const characters = Array.from(narration).length;
    const timeline = longFormTimelineSeconds(data);
    const budget = timeline * LONG_FORM_NARRATION_CHARS_PER_SECOND;
    if (characters > budget) {
      throw new ApiError(
        409,
        "LONG_FORM_NOT_RENDERABLE",
        `The narration has ${characters} characters, but the scene timeline is ${timeline} seconds ` +
          `and allows at most ${Math.floor(budget)} characters at ${LONG_FORM_NARRATION_CHARS_PER_SECOND} ` +
          "characters per second. Shorten the narration or lengthen the scenes before rebuilding the plan.",
      );
    }
  }
}

/** The paid assembly steps require an approved outline and every chapter reviewed. */
export function assertLongFormReady(data: LongFormPlanData): void {
  if (data.status === "assembled" && data.assembledAt && data.manifestHash) return;
  if (!data.outlineApproved) {
    throw new ApiError(409, "LONG_FORM_OUTLINE_NOT_APPROVED", "Approve the outline before assembly.");
  }
  if (
    data.chapters.length === 0 ||
    data.chapters.some((chapter) => chapter.status !== "scripted") ||
    data.chapters.some((chapter) => !chapter.reviewed)
  ) {
    throw new ApiError(409, "LONG_FORM_NOT_READY", "Generate and review every chapter before assembly.");
  }
}

export function assembleLongFormPlan(
  data: LongFormPlanData,
  now: number,
): { assembledAt: string; manifestHash: string } {
  if (data.status === "assembled" && data.assembledAt && data.manifestHash) {
    return { assembledAt: data.assembledAt, manifestHash: data.manifestHash };
  }
  assertLongFormReady(data);
  const manifestHash = createHash("sha256")
    .update(
      JSON.stringify({
        projectId: data.projectId,
        projectVersion: data.projectVersion,
        totalDurationSeconds: data.totalDurationSeconds,
        continuityNotes: data.continuityNotes,
        chapters: data.chapters.map((chapter) => ({
          id: chapter.id,
          title: chapter.title,
          reviewed: chapter.reviewed,
          targetDurationSeconds: chapter.targetDurationSeconds,
          scenes: chapter.scenes,
        })),
      }),
    )
    .digest("hex");
  return { assembledAt: new Date(now).toISOString(), manifestHash };
}

/**
 * Deterministic provider used by tests and offline development. It keeps every
 * previous fake behavior byte-for-byte: no provider is called, and assembly is
 * only a reproducible manifest hash.
 */
export function createFakeLongFormProduction(
  now: () => number = () => Date.now(),
): LongFormProduction {
  return {
    async plan(_ownerId, project, input) {
      return buildLongFormPlan(project, input, now());
    },
    async chapter(_ownerId, _project, data, chapterId) {
      return generateLongFormChapter(data, chapterId, now());
    },
    async assemble(_ownerId, _project, data) {
      const assembled = assembleLongFormPlan(data, now());
      return {
        assembledAt: assembled.assembledAt,
        manifestHash: assembled.manifestHash,
        narration: null,
        renderExportId: null,
      };
    },
    async renderStatus() {
      return null;
    },
  };
}
