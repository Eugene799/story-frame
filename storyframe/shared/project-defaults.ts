import {
  minimumBriefSeconds,
  type BriefFormat,
  type ProjectBrief,
  type ProjectDocumentV2,
  type ProjectType,
} from "./project-contract";

/** Starting brief values for a new project. Every field remains editable. */
export function defaultBriefFor(projectType: ProjectType, format: BriefFormat = "short"): ProjectBrief {
  const duration = (seconds: number) => Math.max(minimumBriefSeconds(format), seconds);

  if (projectType === "product-ad") {
    return {
      topic: "",
      audience: "",
      goal: "",
      mode: "factual",
      format,
      targetDurationSeconds: duration(30),
      tone: "Upbeat",
      preset: "Product spot",
      voicePreference: "energetic",
      planningBudgetUsd: 0,
    };
  }
  if (projectType === "repurpose") {
    return {
      topic: "",
      audience: "",
      goal: "",
      mode: "factual",
      format,
      targetDurationSeconds: duration(45),
      tone: "Neutral",
      preset: "Footage excerpt",
      voicePreference: "neutral",
      planningBudgetUsd: 0,
    };
  }
  return {
    topic: "",
    audience: "",
    goal: "",
    mode: "fiction",
    format,
    targetDurationSeconds: duration(60),
    tone: "Warm",
    preset: "Story short",
    voicePreference: "warm",
    planningBudgetUsd: 0,
  };
}

export function emptyDocument(projectType: ProjectType, format: BriefFormat = "short"): ProjectDocumentV2 {
  return {
    schemaVersion: 2,
    summary: "",
    brief: defaultBriefFor(projectType, format),
    scenes: [],
  };
}
