import { describe, expect, it } from "vitest";
import type { DiscoveryEvidence, DiscoveryPreferences } from "../shared/studio-contract";
import {
  DISCOVERY_IDEA_LIMITS,
  DISCOVERY_IDEA_OUTPUT_TOKENS,
  IdeaGenerationError,
  buildIdeaPrompt,
  createOllamaIdeaGenerator,
  type IdeaGeneratorInput,
} from "../server/discovery-ideas";

const PREFS: DiscoveryPreferences = {
  niche: "film sound",
  subniches: ["dialogue", "foley"],
  audience: "indie filmmakers",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 45,
  longFormDurationSeconds: 600,
  avoidTopics: ["A topic already shown"],
};

const DEMO_ONE = "evidence-demo-1";
const DEMO_TWO = "evidence-demo-2";

function evidence(overrides: Partial<DiscoveryEvidence> = {}): DiscoveryEvidence {
  return {
    id: DEMO_ONE,
    provider: "fake-demo",
    sourceUrl: "https://example.invalid/demo/1",
    sourceId: "demo-1",
    title: "A practical question: film sound",
    publishedAt: null,
    retrievedAt: "2026-12-05T10:00:00.000Z",
    region: "US",
    language: "en",
    metrics: {},
    metricObservedAt: null,
    expiresAt: "2026-12-30T10:00:00.000Z",
    demo: true,
    ...overrides,
  };
}

function idea(evidenceIds: string[], index: number) {
  return {
    title: `Original angle ${index}`,
    hook: `A direct opening for card ${index}.`,
    angle: `Angle ${index} explains a trade-off without copying a supplied title.`,
    audienceFit: "Indie filmmakers who mix their own dialogue.",
    durationSeconds: 45,
    contentGoal: "educate",
    prompt: `Make a short video about angle ${index}.`,
    outline: ["Open with the question.", "Show one bounded test.", "Close with a next step."],
    evidenceIds,
    limitations: ["The cited source is about topic popularity."],
  };
}

function payload(count: number, evidenceIds: string[]) {
  return { ideas: Array.from({ length: count }, (_, index) => idea(evidenceIds, index + 1)) };
}

function ollamaReply(content: string | object, status = 200): Response {
  return new Response(
    JSON.stringify(
      status === 200
        ? {
            message: {
              content: typeof content === "string" ? content : JSON.stringify(content),
            },
            model: "gemma4:31b",
          }
        : { error: { message: "rate limited" } },
    ),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

interface RecordedCall {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

function generator(responses: Response[]) {
  const calls: RecordedCall[] = [];
  const impl = createOllamaIdeaGenerator({
    model: "gemma4:31b",
    apiKey: "test-ollama-key",
    timeoutMs: 5_000,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      const next = responses.shift();
      if (!next) throw new Error("unexpected provider call");
      return next;
    }) as typeof fetch,
  });
  return { calls, ideas: impl.ideas };
}

function promptOf(call: RecordedCall): string {
  const messages = call.body.messages as Array<{ role: string; content: string }>;
  return messages[0]?.content ?? "";
}

function input(evidenceRows: DiscoveryEvidence[], overrides: Partial<IdeaGeneratorInput> = {}): IdeaGeneratorInput {
  return {
    preferences: PREFS,
    evidence: evidenceRows,
    format: "short",
    count: 6,
    avoid: ["A topic already shown"],
    avoidAngles: ["An angle already shown"],
    ...overrides,
  };
}

describe("Ollama idea generator", () => {
  it("asks for six evidence-grounded cards in one bounded call", async () => {
    const evidenceRows = [evidence(), evidence({ id: DEMO_TWO })];
    const stub = generator([ollamaReply(payload(6, [DEMO_ONE, DEMO_TWO]))]);

    const ideas = await stub.ideas(input(evidenceRows));

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toBe("https://ollama.com/api/chat");
    expect(stub.calls[0].authorization).toBe("Bearer test-ollama-key");
    expect(stub.calls[0].body).toMatchObject({
      model: "gemma4:31b",
      stream: false,
      think: false,
      options: { num_predict: DISCOVERY_IDEA_OUTPUT_TOKENS },
    });

    const prompt = promptOf(stub.calls[0]);
    expect(prompt).toContain("film sound");
    expect(prompt).toContain("indie filmmakers");
    expect(prompt).toContain(`[evidence ${DEMO_ONE}]`);
    expect(prompt).toContain("A topic already shown");
    expect(prompt).toContain("exactly 6 objects");

    expect(ideas).toHaveLength(6);
    expect(ideas[0]).toMatchObject({
      title: "Original angle 1",
      evidenceIds: [DEMO_ONE, DEMO_TWO],
      evidenceClass: "demo",
      demo: true,
    });
    expect(ideas[0].limitations).toContain(
      "Demo evidence: no live trend provider was queried for this card.",
    );
    expect(ideas[0].limitations).toContain("The cited source is about topic popularity.");
  });

  it("lists recently shown angles so the model can avoid rewording them", async () => {
    const stub = generator([ollamaReply(payload(6, [DEMO_ONE]))]);

    await stub.ideas(
      input([evidence()], { avoidAngles: ["Start with the decision, not the tool."] }),
    );

    const prompt = promptOf(stub.calls[0]);
    expect(prompt).toContain("Angles shown recently; do not reuse or lightly reword any of them:");
    expect(prompt).toContain("Start with the decision, not the tool.");
    expect(prompt).toContain("never copy a supplied or recently shown title or angle");
  });

  it("marks cards from live evidence as non-demo", async () => {
    const live = evidence({ id: "youtube-live-1", provider: "youtube-data", demo: false, metrics: { views: 42 } });
    const stub = generator([ollamaReply(payload(6, ["youtube-live-1"]))]);

    const ideas = await stub.ideas(input([live]));

    expect(ideas[0]).toMatchObject({ evidenceClass: "none", demo: false });
    expect(ideas[0].limitations.join(" ")).not.toContain("Demo evidence");
    expect(promptOf(stub.calls[0])).toContain("42 views observed");
  });

  it("clips a long recently shown angle list instead of truncating the reply schema", () => {
    const longAngles = Array.from({ length: 40 }, (_, index) =>
      `Угол ${index + 1}: ${"одно ограниченное измерение и его результат ".repeat(30)}`.slice(
        0,
        DISCOVERY_IDEA_LIMITS.angleChars,
      ),
    );
    expect(longAngles.join("\n").length).toBeGreaterThan(DISCOVERY_IDEA_LIMITS.promptTotalChars);

    const prompt = buildIdeaPrompt({
      preferences: PREFS,
      evidence: [evidence()],
      format: "short",
      count: 6,
      avoid: ["A topic already shown"],
      avoidAngles: longAngles,
    });

    // The angle list is clipped to its own budget, so the reply schema and its
    // field limits still reach the model instead of being cut off the end.
    expect(prompt.length).toBeLessThanOrEqual(DISCOVERY_IDEA_LIMITS.promptTotalChars);
    expect(prompt).not.toContain("[prompt truncated to the model input limit]");
    expect(prompt).toContain('Return one JSON object with only the key "ideas"');
    expect(prompt).toContain("Keep JSON valid: double quotes, no trailing commas, no comments.");

    const angleSection = prompt.slice(
      prompt.indexOf("Angles shown recently"),
      prompt.indexOf("Supplied evidence"),
    );
    expect(angleSection).toContain("Угол 1:");
    expect(angleSection.length).toBeLessThanOrEqual(DISCOVERY_IDEA_LIMITS.avoidAngleChars + 120);
    expect(angleSection.length).toBeLessThan(longAngles.join("\n").length);
  });

  it("repairs one reply that cites an invented evidence id", async () => {
    const stub = generator([
      ollamaReply(payload(6, ["evidence-invented"])),
      ollamaReply(payload(6, [DEMO_ONE])),
    ]);

    const ideas = await stub.ideas(input([evidence()]));

    expect(stub.calls).toHaveLength(2);
    const repairPrompt = promptOf(stub.calls[1]);
    expect(repairPrompt).toContain("rejected by validation");
    expect(repairPrompt).toContain("was not supplied");
    expect(ideas[0].evidenceIds).toEqual([DEMO_ONE]);
  });

  it("refuses a reply that stays invalid after one repair", async () => {
    const stub = generator([
      ollamaReply(payload(5, [DEMO_ONE])),
      ollamaReply(payload(5, [DEMO_ONE])),
    ]);

    await expect(stub.ideas(input([evidence()]))).rejects.toBeInstanceOf(IdeaGenerationError);
    await expect(
      generator([ollamaReply(payload(5, [DEMO_ONE])), ollamaReply(payload(5, [DEMO_ONE]))]).ideas(
        input([evidence()]),
      ),
    ).rejects.toMatchObject({
      status: 502,
      code: "IDEA_GENERATION_FAILED",
    });
    expect(stub.calls).toHaveLength(2);
  });

  it("maps a provider rate limit to the public failure without retrying", async () => {
    const stub = generator([ollamaReply("", 429)]);

    await expect(stub.ideas(input([evidence()]))).rejects.toMatchObject({
      status: 429,
      code: "IDEA_GENERATION_FAILED",
    });
    expect(stub.calls).toHaveLength(1);
  });
});
