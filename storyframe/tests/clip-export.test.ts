import { createHash } from "node:crypto";
import type { FootageClipProposal } from "../shared/clip-proposal-contract";
import type { FootageSource } from "../shared/footage-contract";
import type { FootageTranscript } from "../shared/transcript-contract";
import {
  buildClipCaptions,
  buildClipMovie,
  parseClipExportBatchInput,
  parseClipExportInput,
  planClipExport,
  resolutionForFraming,
} from "../server/clip-export";

const SOURCE: FootageSource = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  filename: "interview.mp4",
  contentType: "video/mp4",
  byteSize: 1_000_000,
  sha256: "a".repeat(64),
  durationSeconds: 90,
  width: 1920,
  height: 1080,
  frameRate: 25,
  videoCodec: "avc1",
  audioChannels: 2,
  rangeVerifiedAt: "2026-11-28T00:00:00.000Z",
  rangeCheckOffset: 10,
  rangeCheckBytes: 64,
  createdAt: "2026-11-28T00:00:00.000Z",
};

const TRANSCRIPT: FootageTranscript = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  projectId: SOURCE.projectId,
  footageId: SOURCE.id,
  sourceSha256: SOURCE.sha256,
  currentRevision: 2,
  currentSha256: "b".repeat(64),
  current: {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    transcriptId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    revision: 2,
    origin: "correction",
    parentRevision: 1,
    contentSha256: "b".repeat(64),
    createdAt: "2026-11-28T00:00:00.000Z",
    body: {
      schemaVersion: 1,
      language: "en",
      durationSeconds: 90,
      channels: 2,
      words: [],
      cues: [
        {
          id: "cue-0",
          startSeconds: 8,
          endSeconds: 10,
          text: "Before the setup.",
          speaker: "Host",
          confidence: 0.9,
        },
        {
          id: "cue-1",
          startSeconds: 10,
          endSeconds: 12,
          text: "The turning point is here.",
          speaker: "Host",
          confidence: 0.9,
        },
        {
          id: "cue-2",
          startSeconds: 12.5,
          endSeconds: 14.5,
          text: "It changes how the story lands.",
          speaker: "Host",
          confidence: 0.9,
        },
        {
          id: "cue-3",
          startSeconds: 15,
          endSeconds: 17,
          text: "After the selection.",
          speaker: "Host",
          confidence: 0.9,
        },
      ],
    },
  },
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
};

const PROPOSAL: FootageClipProposal = {
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  projectId: SOURCE.projectId,
  footageId: SOURCE.id,
  transcriptId: TRANSCRIPT.id,
  transcriptRevision: 2,
  transcriptSha256: TRANSCRIPT.currentSha256,
  startCueId: "cue-1",
  endCueId: "cue-2",
  startSeconds: 10,
  endSeconds: 14.5,
  quote: "The turning point is here. It changes how the story lands.",
  heading: "Turning point",
  rationale: "A complete thought.",
  warnings: [],
  modelId: "gemma4:31b",
  createdAt: "2026-11-28T00:00:00.000Z",
};

function plan(overrides: Partial<Parameters<typeof planClipExport>[0]["request"]> = {}) {
  return planClipExport({
    projectRevision: 3,
    source: SOURCE,
    proposal: PROPOSAL,
    transcript: TRANSCRIPT,
    request: {
      proposalId: PROPOSAL.id,
      baseTranscriptRevision: 2,
      ...overrides,
    },
    generatedAt: Date.parse("2026-11-28T12:00:00.000Z"),
  });
}

describe("Phase 12D clip planning", () => {
  it("derives a contiguous cue range, quote, and clip-relative SRT", () => {
    const result = plan();
    expect(result.startSeconds).toBe(10);
    expect(result.endSeconds).toBe(14.5);
    expect(result.durationSeconds).toBe(4.5);
    expect(result.quote).toBe("The turning point is here. It changes how the story lands.");
    expect(result.captionsSrt).toBe(
      [
        "1",
        "00:00:00,000 --> 00:00:02,000",
        "Host: The turning point is here.",
        "",
        "2",
        "00:00:02,500 --> 00:00:04,500",
        "Host: It changes how the story lands.",
      ].join("\n"),
    );
    expect(result.manifest.captions.cueCount).toBe(2);
    expect(result.manifest.captions.sha256).toBe(
      createHash("sha256").update(result.captionsSrt!, "utf8").digest("hex"),
    );
    expect(result.cueIds).toEqual(["cue-1", "cue-2"]);
  });

  it("allows trimming only to cues inside the reviewed proposal", () => {
    const trimmed = plan({ startCueId: "cue-2", endCueId: "cue-2" });
    expect(trimmed.startSeconds).toBe(12.5);
    expect(trimmed.durationSeconds).toBe(2);
    expect(trimmed.quote).toBe("It changes how the story lands.");

    expect(() => plan({ startCueId: "cue-0", endCueId: "cue-2" })).toThrow(
      /inside the proposal's cue range/,
    );
    expect(() =>
      parseClipExportInput({ proposalId: PROPOSAL.id, baseTranscriptRevision: 2, startCueId: "cue-1" }),
    ).toThrow(/provided together/);
  });

  it("rejects stale proposals and transcript revisions before a provider call", () => {
    const stale = { ...TRANSCRIPT, currentRevision: 3 };
    expect(() =>
      planClipExport({
        projectRevision: 3,
        source: SOURCE,
        proposal: PROPOSAL,
        transcript: stale,
        request: { proposalId: PROPOSAL.id, baseTranscriptRevision: 3 },
      }),
    ).toThrow(/older transcript revision/);
    expect(() => plan({ baseTranscriptRevision: 1 })).toThrow(/transcript changed/);
  });

  it("builds a trimmed source movie with movie-level captions and no muted audio", () => {
    const result = plan();
    const built = buildClipMovie({
      plan: result,
      sourceUrl: "https://example.com/source.mp4",
      renderId: "1234567890abcdef",
      projectRevision: 3,
    });
    expect(built.movie.resolution).toBe("full-hd");
    expect(built.movie.scenes).toHaveLength(1);
    expect(built.movie.scenes[0]?.elements[0]).toMatchObject({
      type: "video",
      seek: 10,
      duration: 4.5,
      resize: "cover",
      position: "center-center",
    });
    expect(built.movie.scenes[0]?.elements[0]).not.toHaveProperty("muted");
    expect(built.movie.elements?.[0]).toMatchObject({
      type: "subtitles",
      captions: result.captionsSrt,
      language: "en",
    });
  });

  it("maps framing without stretching the source", () => {
    expect(resolutionForFraming("vertical", 1920, 1080)).toBe("instagram-story");
    expect(resolutionForFraming("square", 1920, 1080)).toBe("squared");
    expect(resolutionForFraming("horizontal", 1080, 1920)).toBe("full-hd");
    expect(resolutionForFraming("source", 1080, 1920)).toBe("instagram-story");
    expect(resolutionForFraming("source", 1000, 1000)).toBe("squared");
  });

  it("bounds batch requests and rejects duplicate proposal ids", () => {
    expect(parseClipExportBatchInput({ proposalIds: ["a", "b"], baseTranscriptRevision: 2 })).toMatchObject({
      proposalIds: ["a", "b"],
      framing: "source",
      captions: true,
    });
    expect(() =>
      parseClipExportBatchInput({ proposalIds: ["a", "b", "c", "d"], baseTranscriptRevision: 2 }),
    ).toThrow(/between 1 and 3/);
    expect(() =>
      parseClipExportBatchInput({ proposalIds: ["a", "a"], baseTranscriptRevision: 2 }),
    ).toThrow(/duplicates/);
    expect(() =>
      parseClipExportInput({ proposalId: "p", baseTranscriptRevision: 2, startCueId: "x" }),
    ).toThrow(/provided together/);
  });

  it("keeps caption text and timings inside the selected clip", () => {
    expect(
      buildClipCaptions(
        [
          { id: "a", startSeconds: 4, endSeconds: 6, text: "One", speaker: null, confidence: null },
          { id: "b", startSeconds: 6.5, endSeconds: 9, text: "Two", speaker: null, confidence: null },
        ],
        5,
        8,
      ),
    ).toBe(
      ["1", "00:00:00,000 --> 00:00:01,000", "One", "", "2", "00:00:01,500 --> 00:00:03,000", "Two"].join(
        "\n",
      ),
    );
  });
});
