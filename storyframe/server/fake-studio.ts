import { createHash } from "node:crypto";
import type {
  DiscoveryAccountView,
  DiscoveryEvidence,
  DiscoveryFormat,
  DiscoveryPreferences,
  DiscoveryQuotaView,
  AnalyticsObservation,
} from "../shared/studio-contract";
import type {
  YouTubeReconcileInput,
  YouTubeReconcileOutcome,
  YouTubeUpload,
} from "./youtube-reconcile";

export interface IdeaDraft {
  title: string;
  hook: string;
  angle: string;
  audienceFit: string;
  durationSeconds: number;
  contentGoal: string;
  prompt: string;
  outline: string[];
  evidenceIds: string[];
  evidenceClass: "demo" | "none";
  /** True for this deterministic fake provider; a live model provider sets false. */
  demo: boolean;
  limitations: string[];
}

export type StudioEvidenceMode = "demo" | "youtube";
export type StudioPublishMode = "demo" | "youtube";
export type StudioAnalyticsMode = "demo" | "youtube";

export interface StudioPublishInput {
  accountRef: string;
  title: string;
  description: string;
  visibility: "private" | "unlisted" | "public";
  scheduledAt: string;
  timezone: string;
  fingerprint: string;
  /** Signed MP4 playback URL for a finished render, when publishing live. */
  videoUrl: string | null;
  /** The owner's authorized YouTube access token, when publishing live. */
  accessToken: string | null;
}

export interface StudioProviders {
  readonly name: "fake";
  readonly translator: "fake";
  /** Which evidence source this bundle can safely refresh from. */
  readonly evidenceMode: StudioEvidenceMode;
  /** Which idea source wrote the cards this bundle returns. */
  readonly ideaMode: "demo" | "ollama";
  /** Which publisher confirms a publication: the local fake or YouTube. */
  readonly publishMode: StudioPublishMode;
  /** Which source answers analytics: demo measurements or YouTube Analytics. */
  readonly analyticsMode: StudioAnalyticsMode;
  /**
   * Present only when live publishing is selected. A published live row calls
   * this with the owner's channel token; a demo publication never does.
   */
  liveAnalytics?(input: {
    accessToken: string;
    postId: string;
    now: number;
  }): Promise<AnalyticsObservation[]>;
  /** Looks up an ambiguous live upload; absent on the fake publisher. */
  reconcile?(input: YouTubeReconcileInput): Promise<YouTubeReconcileOutcome>;
  /** Recent channel uploads for candidate selection and manual attachment. */
  recentUploads?(input: { accessToken: string }): Promise<YouTubeUpload[]>;
  evidence(ownerId: string, preferences: DiscoveryPreferences, now: number): Promise<DiscoveryEvidence[]>;
  refreshEvidence(
    ownerId: string,
    ids: string[],
    preferences: DiscoveryPreferences,
    now: number,
  ): Promise<DiscoveryEvidence[]>;
  discoveryQuota(now: number): Promise<DiscoveryQuotaView>;
  discoveryAccount(ownerId: string, now: number): Promise<DiscoveryAccountView | null>;
  ideas(input: {
    preferences: DiscoveryPreferences;
    evidence: DiscoveryEvidence[];
    format: DiscoveryFormat;
    count: number;
    avoid: string[];
    /** Angles shown recently; the model is told not to reword them. */
    avoidAngles: string[];
  }): Promise<IdeaDraft[]>;
  translate(input: {
    text: string;
    language: string;
    glossary: string[];
  }): Promise<{
    text: string;
    glossary: string[];
    timingSeconds: number;
    translator: "fake";
  }>;
  publish(input: StudioPublishInput): Promise<{ postId: string; url: string }>;
  analytics(postId: string, now: number): Promise<AnalyticsObservation[]>;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function minutes(value: number): number {
  return Math.max(30, Math.round(value));
}

const LANGUAGE_LABELS: Record<string, string> = {
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
  ja: "日本語",
};

function fakeEvidence(preferences: DiscoveryPreferences, now: number): DiscoveryEvidence[] {
  const stamp = new Date(now).toISOString();
  const expires = new Date(now + 6 * 60 * 60 * 1000).toISOString();
  const topics = [
    ["A practical question", "Why does this topic matter now?"],
    ["A common mistake", "The mistake almost everyone repeats"],
    ["A small experiment", "What happens when you try it this way"],
    ["A beginner walkthrough", "A clear first step for a newcomer"],
    ["A surprising comparison", "Two approaches, one measurable difference"],
    ["A field note", "What practitioners actually do"],
  ];
  return topics.map(([title, angle], index) => ({
    id: `evidence-demo-${hash(`${preferences.niche}:${index}`)}`,
    provider: "fake-demo",
    sourceUrl: `https://example.invalid/demo/${encodeURIComponent(preferences.niche)}/${index + 1}`,
    sourceId: `demo-${index + 1}`,
    title: `${title}: ${preferences.niche}`,
    publishedAt: null,
    retrievedAt: stamp,
    region: preferences.region,
    language: preferences.language,
    metrics: {},
    metricObservedAt: null,
    expiresAt: expires,
    demo: true,
  }));
}

/**
 * Deterministic local stand-in for trend, idea, translation, publishing, and
 * analytics providers. It never fetches a URL or posts to an account. Every
 * returned evidence/idea is labeled demo so no trend claim can be mistaken for
 * a live provider observation.
 */
export function createFakeStudioProviders(): StudioProviders {
  return {
    name: "fake",
    translator: "fake",
    evidenceMode: "demo",
    ideaMode: "demo",
    publishMode: "demo",
    analyticsMode: "demo",

    async evidence(_ownerId, preferences, now) {
      return fakeEvidence(preferences, now);
    },

    async refreshEvidence(_ownerId, ids, preferences, now) {
      const wanted = new Set(ids);
      // The fake provider is deterministic, so its fresh demo rows carry the
      // same ids as the saved batch. This exercises the saved-id path without
      // pretending a live provider was called.
      return fakeEvidence(preferences, now).filter((item) => wanted.has(item.id));
    },

    async discoveryAccount() {
      return null;
    },

    async discoveryQuota() {
      return {
        status: "demo",
        day: null,
        buckets: [],
        batchCost: { search: 1, units: 1 },
        refreshCost: { search: 0, units: 1 },
        canRefresh: true,
        canRefreshSaved: true,
        reason: "demo",
      };
    },

    // The fake provider is deterministic and already distinct per slot; the
    // server's near-duplicate filter is the enforcement point for repeats.
    async ideas({ preferences, evidence, format, count, avoid }) {
      const duration =
        format === "short"
          ? minutes(preferences.shortFormDurationSeconds)
          : Math.max(180, minutes(preferences.longFormDurationSeconds));
      const avoidSet = new Set(avoid.map((value) => value.toLowerCase()));
      const angles = [
        ["The one decision that changes the outcome", "Start with the decision, not the tool."],
        ["What most people get wrong first", "Name the common failure and repair it."],
        ["A 10-minute field test", "Show one bounded experiment and its result."],
        ["The trade-off nobody mentions", "Compare two valid choices honestly."],
        ["A checklist for the first attempt", "Turn the topic into a repeatable first pass."],
        ["The question to ask before spending", "Put cost and evidence before action."],
      ];
      return Array.from({ length: count }, (_, index) => {
        const angle = angles[index % angles.length];
        const topic = `${angle[0]} — ${preferences.niche}`;
        if (avoidSet.has(topic.toLowerCase())) {
          // A distinct alternative per slot: repeating one fallback title
          // for every avoided topic would make the six cards identical and
          // the duplicate filter would drop five of them.
          const alternative = [
            "An evergreen reset",
            "The five-minute audit",
            "A smaller first version",
            "What the boring option costs",
            "One number to watch",
            "The question behind the question",
          ][index % 6];
          return {
            title: `${alternative} — ${preferences.niche}`,
            hook: `A broader, useful angle when the specific topic is off-limits.`,
            angle: `${alternative}. Offered because the specific topic was recently shown.`,
            audienceFit: `For ${preferences.audience || "a new viewer"} who needs the basics.`,
            durationSeconds: duration,
            contentGoal: preferences.contentGoal,
            prompt: `Make a ${format === "short" ? "short" : "long-form"} video about ${preferences.niche} for ${preferences.audience}. Keep the tone ${preferences.tone}. Use only demo evidence and do not invent metrics.`,
            outline:
              format === "short"
                ? ["Open with the reset question.", "Give one concrete first step.", "Close with a simple next action."]
                : [
                    "Open with the reset question.",
                    "Explain the trade-off.",
                    "Walk through a first attempt.",
                    "List the research gaps.",
                    "Close with a next action.",
                  ],
            evidenceIds: evidence.slice(0, 2).map((item) => item.id),
            evidenceClass: "demo" as const,
            demo: true,
            limitations: [
              "Demo content: no live trend provider was queried.",
              "Popularity is not a factual claim about the video script.",
            ],
          };
        }
        const evidenceIds = evidence.slice(index, index + 2).map((item) => item.id);
        return {
          title: topic,
          hook: `A direct opening: ${angle[1]}`,
          angle: `${angle[1]} This angle is original to this demo batch and is not copied from a provider title.`,
          audienceFit: `For ${preferences.audience || "a curious viewer"} in ${preferences.region}.`,
          durationSeconds: duration,
          contentGoal: preferences.contentGoal,
          prompt: `Make a ${format === "short" ? "short" : "long-form"} video about "${topic}" for ${preferences.audience}. Tone: ${preferences.tone}. Use the supplied demo evidence only as topic inspiration, not as fact-checking.`,
          outline:
            format === "short"
              ? [
                  `Hook: ${angle[1]}`,
                  `One concrete example about ${preferences.niche}.`,
                  "A clear takeaway the viewer can use today.",
                ]
              : [
                  `Central question: ${angle[0]}?`,
                  `Viewer takeaway: ${angle[1]}`,
                  "Chapter 1: the setup and the common mistake.",
                  "Chapter 2: a bounded test or comparison.",
                  "Chapter 3: what the evidence does and does not show.",
                  "Research gaps and visual opportunities.",
                  "A related short-form concept.",
                ],
          evidenceIds,
          evidenceClass: "demo" as const,
          demo: true,
          limitations: [
            "Demo content: no live trends, metrics, or provider quota were used.",
            "A source about topic popularity is not evidence that script claims are true.",
          ],
        };
      });
    },

    async translate({ text, language, glossary }) {
      const label = LANGUAGE_LABELS[language] ?? language;
      const words = text.trim().split(/\s+/).filter(Boolean).length;
      return {
        text: `[${label} · demo] ${text}`,
        glossary: glossary.filter((term) => text.toLowerCase().includes(term.toLowerCase())),
        timingSeconds: Math.max(1, Math.round((words / 2.5) * 10) / 10),
        translator: "fake",
      };
    },

    async publish(input) {
      const id = `fake_post_${hash(
        `${input.accountRef}:${input.fingerprint}:${input.scheduledAt}:${input.title}`,
      )}`;
      return {
        postId: id,
        url: `https://example.invalid/fake-publish/${id}`,
      };
    },

    async analytics(_postId, now) {
      const observedAt = new Date(now).toISOString();
      const windowStart = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
      const definition = "Demo only: no real account was queried; this is not public performance evidence.";
      const observations: AnalyticsObservation[] = [
        {
          metric: "views",
          value: 0,
          definition,
          windowStart,
          windowEnd: observedAt,
          observedAt,
          demo: true,
        },
        {
          metric: "likes",
          value: 0,
          definition,
          windowStart,
          windowEnd: observedAt,
          observedAt,
          demo: true,
        },
        {
          metric: "comments",
          value: 0,
          definition,
          windowStart,
          windowEnd: observedAt,
          observedAt,
          demo: true,
        },
      ];
      return observations;
    },
  };
}
