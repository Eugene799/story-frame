import { describe, expect, it } from "vitest";
import {
  CLIP_PROPOSAL_MAX_SECONDS,
  type ClipProposalResponse,
  type ClipProposalListResponse,
} from "../shared/clip-proposal-contract";
import type { TranscriptBody } from "../shared/transcript-contract";
import {
  buildClipProposalPrompt,
  contextWarningsForRange,
  validateClipProposalReply,
  withRevisionWarning,
} from "../server/clip-proposals";
import { USER_A, USER_B } from "./fake-supabase";
import { documentFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Ollama and Supabase are local stubs. The proposal validator is
// exercised directly as well as through the HTTP route.

const FOOTAGE_ID = "44444444-4444-4444-8444-444444444444";
const TRANSCRIPT_ID = "77777777-7777-4777-8777-777777777777";
const REVISION_ID = "88888888-8888-4888-8888-888888888888";
const SHA = "b".repeat(64);
const NOW = "2026-11-28T12:00:00.000Z";

function transcriptBody(overrides: Partial<TranscriptBody> = {}): TranscriptBody {
  return {
    schemaVersion: 1,
    language: "en",
    durationSeconds: 8,
    channels: 2,
    cues: [
      {
        id: "cue-a",
        startSeconds: 0,
        endSeconds: 2,
        text: "Hello there.",
        speaker: "Speaker 1",
        confidence: 0.95,
      },
      {
        id: "cue-b",
        startSeconds: 2,
        endSeconds: 4,
        text: "The letter waits.",
        speaker: "Speaker 1",
        confidence: 0.94,
      },
      {
        id: "cue-c",
        startSeconds: 4,
        endSeconds: 6,
        text: "A train horn sounds.",
        speaker: "Speaker 2",
        confidence: 0.93,
      },
      {
        id: "cue-d",
        startSeconds: 6,
        endSeconds: 8,
        text: "She opens it slowly.",
        speaker: "Speaker 2",
        confidence: 0.92,
      },
    ],
    words: [],
    ...overrides,
  };
}

function stubProvider(reply: string) {
  const calls: { model: string; prompt: string }[] = [];
  const impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      model?: string;
      messages?: { content?: string }[];
    };
    calls.push({ model: body.model ?? "", prompt: body.messages?.[0]?.content ?? "" });
    return new Response(
      JSON.stringify({ model: body.model ?? "gemma4:31b", message: { content: reply }, done: true }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  return { impl, calls };
}

async function createProject(appUrl: string): Promise<string> {
  const response = await apiRequest(
    appUrl,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({
        projectType: "repurpose",
        title: "Clip proposals",
        document: documentFixture(),
      }),
    },
    USER_A.token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: { id: string } }).project.id;
}

function seedTranscript(app: TestApp, projectId: string, body = transcriptBody()): void {
  app.supabase.footageSources.push({
    id: FOOTAGE_ID,
    owner_id: USER_A.id,
    project_id: projectId,
    filename: "take-01.mp4",
    content_type: "video/mp4",
    byte_size: 100,
    sha256: "a".repeat(64),
    duration_seconds: 8,
    width: 1280,
    height: 720,
    frame_rate: 25,
    video_codec: "avc1",
    audio_channels: 2,
    range_verified_at: NOW,
    created_at: NOW,
  });
  app.supabase.footageTranscripts.push({
    id: TRANSCRIPT_ID,
    owner_id: USER_A.id,
    project_id: projectId,
    footage_id: FOOTAGE_ID,
    source_sha256: "a".repeat(64),
    current_revision: 1,
    current_sha256: SHA,
    created_at: NOW,
    updated_at: NOW,
  });
  app.supabase.footageTranscriptRevisions.push({
    id: REVISION_ID,
    transcript_id: TRANSCRIPT_ID,
    owner_id: USER_A.id,
    revision: 1,
    origin: "original",
    parent_revision: null,
    body,
    content_sha256: SHA,
    request_sha256: null,
    idempotency_key: null,
    created_at: NOW,
  });
}

function proposalRequest(
  appUrl: string,
  projectId: string,
  body: unknown,
  token = USER_A.token,
  key = "clip-key-1",
): Promise<Response> {
  return apiRequest(
    appUrl,
    `/api/projects/${projectId}/footage/${FOOTAGE_ID}/clip-proposals`,
    {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify(body),
    },
    token,
  );
}

const VALID_REPLY = JSON.stringify({
  proposals: [
    {
      startCueId: "cue-a",
      endCueId: "cue-b",
      heading: "The letter arrives",
      rationale: "Two complete cues establish the object before the scene turns.",
    },
    {
      startCueId: "cue-c",
      endCueId: "cue-d",
      heading: "The room reacts",
      rationale: "The sound gives the second speaker a self-contained reaction.",
    },
  ],
});

describe("Phase 12C clip proposal validation", () => {
  it("derives exact cue boundaries and copies the spoken quote from the revision", () => {
    const proposals = validateClipProposalReply(
      {
        proposals: [
          {
            startCueId: "cue-a",
            endCueId: "cue-b",
            heading: "The letter arrives",
            rationale: "The first two cues establish the object.",
          },
        ],
      },
      transcriptBody(),
    );

    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      startCueId: "cue-a",
      endCueId: "cue-b",
      startSeconds: 0,
      endSeconds: 4,
      quote: "Hello there. The letter waits.",
    });
    expect(proposals[0].warnings.map((warning) => warning.code)).toContain("SPEAKER_CHANGE_AT_END");
    expect(proposals[0].warnings.map((warning) => warning.code)).not.toContain("STARTS_MID_SENTENCE");
  });

  it("rejects unknown cue ids and any attempt to make the model provide a quote", () => {
    expect(() =>
      validateClipProposalReply(
        {
          proposals: [
            {
              startCueId: "invented-cue",
              endCueId: "cue-b",
              heading: "A label",
              rationale: "A reason.",
            },
          ],
        },
        transcriptBody(),
      ),
    ).toThrow(/does not name a supplied cue/);

    expect(() =>
      validateClipProposalReply(
        {
          proposals: [
            {
              startCueId: "cue-a",
              endCueId: "cue-b",
              quote: "Words the speaker never said.",
              heading: "A label",
              rationale: "A reason.",
            },
          ],
        },
        transcriptBody(),
      ),
    ).toThrow(/unexpected field "quote"/);
  });

  it("rejects virality and performance promises instead of passing them to review", () => {
    expect(() =>
      validateClipProposalReply(
        {
          proposals: [
            {
              startCueId: "cue-a",
              endCueId: "cue-b",
              heading: "This will go viral",
              rationale: "The algorithm will reward it.",
            },
          ],
        },
        transcriptBody(),
      ),
    ).toThrow(/must not promise virality/);
  });

  it("computes cut-context warnings without scoring the clip", () => {
    const body = transcriptBody();
    const startWarnings = contextWarningsForRange(body, 2, 3);
    expect(startWarnings.map((warning) => warning.code)).toContain("SPEAKER_CHANGE_AT_START");
    const endWarnings = contextWarningsForRange(body, 0, 1);
    expect(endWarnings.map((warning) => warning.code)).toContain("SPEAKER_CHANGE_AT_END");
    const multipleSpeakerWarnings = contextWarningsForRange(body, 1, 2);
    expect(multipleSpeakerWarnings.map((warning) => warning.code)).toContain("MULTIPLE_SPEAKERS");
    expect([...startWarnings, ...endWarnings].every((warning) => warning.severity === "warning" || warning.severity === "info")).toBe(true);
  });

  it("builds a cue-id prompt that forbids invented words and virality claims", () => {
    const prompt = buildClipProposalPrompt({
      transcript: transcriptBody(),
      revision: 1,
      transcriptSha256: SHA,
      instruction: "Find a turning point",
      inputLimitChars: 16_000,
    });
    expect(prompt).toContain("[cue-a]");
    expect(prompt).toContain("Never invent, paraphrase, or extend spoken words.");
    expect(prompt).toContain("Do not promise or predict virality");
    expect(prompt).toContain("Do not include quote, startSeconds, endSeconds, warnings");
    expect(prompt).toContain("<<<TRANSCRIPT");
  });

  it("adds a revision-change warning when a later correction exists", () => {
    const original = contextWarningsForRange(transcriptBody(), 0, 1);
    const stale = withRevisionWarning(original, true);
    expect(stale.at(-1)?.code).toBe("TRANSCRIPT_REVISION_CHANGED");
    expect(stale.some((warning) => warning.code === "TRANSCRIPT_REVISION_CHANGED")).toBe(true);
    expect(withRevisionWarning(original, false)).toEqual(original);
  });

  it("keeps a long range reviewable with a warning rather than inventing a tighter cut", () => {
    const body = transcriptBody({
      durationSeconds: 100,
      cues: [
        { id: "long", startSeconds: 0, endSeconds: CLIP_PROPOSAL_MAX_SECONDS + 1, text: "A long thought.", speaker: null, confidence: null },
      ],
    });
    const proposals = validateClipProposalReply(
      {
        proposals: [
          {
            startCueId: "long",
            endCueId: "long",
            heading: "A long thought",
            rationale: "Review whether this needs a tighter cut.",
          },
        ],
      },
      body,
    );
    expect(proposals[0].warnings.map((warning) => warning.code)).toContain("LONG_CLIP");
    expect(proposals[0].endSeconds).toBe(CLIP_PROPOSAL_MAX_SECONDS + 1);
  });
});

describe("Phase 12C clip proposal route", () => {
  it("generates two exact proposals and replays the same key without another provider call", async () => {
    const provider = stubProvider(VALID_REPLY);
    const app = await startTestServer({ fetchImpl: provider.impl });
    try {
      const projectId = await createProject(app.url);
      seedTranscript(app, projectId);

      const response = await proposalRequest(app.url, projectId, { baseRevision: 1 });
      expect(response.status).toBe(201);
      const body = (await response.json()) as ClipProposalResponse;
      expect(body.stale).toBe(false);
      expect(body.proposals).toHaveLength(2);
      expect(body.proposals[0]).toMatchObject({
        startSeconds: 0,
        endSeconds: 4,
        quote: "Hello there. The letter waits.",
        transcriptRevision: 1,
      });
      expect(body.proposals[1]).toMatchObject({
        startSeconds: 4,
        endSeconds: 8,
        quote: "A train horn sounds. She opens it slowly.",
      });
      expect(body.proposals[0].warnings.map((warning) => warning.code)).toContain("SPEAKER_CHANGE_AT_END");
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0].prompt).toContain("[cue-a]");
      expect(provider.calls[0].prompt).toContain("Transcript revision 1");
      expect(app.supabase.footageClipProposals).toHaveLength(2);
      expect(app.supabase.footageClipProposals[0]).toMatchObject({
        owner_id: USER_A.id,
        project_id: projectId,
        footage_id: FOOTAGE_ID,
        quote: "Hello there. The letter waits.",
      });

      const replay = await proposalRequest(app.url, projectId, { baseRevision: 1 });
      expect(replay.status).toBe(201);
      expect(provider.calls).toHaveLength(1);
      expect((await replay.json()) as ClipProposalResponse).toEqual(body);

      const list = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${FOOTAGE_ID}/clip-proposals`,
      );
      expect(list.status).toBe(200);
      const listed = (await list.json()) as ClipProposalListResponse;
      expect(listed.proposals).toHaveLength(2);
      expect(listed.transcriptRevision).toBe(1);

      // A later correction must be visible as a stale review state without
      // rewriting the proposal's pinned quote or range.
      const correctedSha = "e".repeat(64);
      app.supabase.footageTranscriptRevisions.push({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        transcript_id: TRANSCRIPT_ID,
        owner_id: USER_A.id,
        revision: 2,
        origin: "correction",
        parent_revision: 1,
        body: transcriptBody(),
        content_sha256: correctedSha,
        request_sha256: "f".repeat(64),
        idempotency_key: "correction-key-1",
        created_at: NOW,
      });
      app.supabase.footageTranscripts[0].current_revision = 2;
      app.supabase.footageTranscripts[0].current_sha256 = correctedSha;

      const staleList = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${FOOTAGE_ID}/clip-proposals`,
      );
      const staleBody = (await staleList.json()) as ClipProposalListResponse;
      expect(staleBody.stale).toBe(true);
      expect(staleBody.proposals.every((proposal) =>
        proposal.warnings.some((warning) => warning.code === "TRANSCRIPT_REVISION_CHANGED"),
      )).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("refuses a stale base revision before calling Ollama", async () => {
    const provider = stubProvider(VALID_REPLY);
    const app = await startTestServer({ fetchImpl: provider.impl });
    try {
      const projectId = await createProject(app.url);
      seedTranscript(app, projectId);

      const response = await proposalRequest(app.url, projectId, { baseRevision: 2 });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "TRANSCRIPT_REVISION_CONFLICT" },
      });
      expect(provider.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("rejects invented cues after one repair and stores nothing", async () => {
    const provider = stubProvider(
      JSON.stringify({
        proposals: [
          {
            startCueId: "invented-cue",
            endCueId: "cue-b",
            heading: "Invented",
            rationale: "This should not pass.",
          },
        ],
      }),
    );
    const app = await startTestServer({ fetchImpl: provider.impl });
    try {
      const projectId = await createProject(app.url);
      seedTranscript(app, projectId);

      const response = await proposalRequest(app.url, projectId, { baseRevision: 1 });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "CLIP_PROPOSAL_INVALID" },
      });
      expect(provider.calls).toHaveLength(2);
      expect(app.supabase.footageClipProposals).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("keeps proposal data owner-scoped", async () => {
    const provider = stubProvider(VALID_REPLY);
    const app = await startTestServer({ fetchImpl: provider.impl });
    try {
      const projectId = await createProject(app.url);
      seedTranscript(app, projectId);

      const response = await proposalRequest(app.url, projectId, { baseRevision: 1 }, USER_B.token);
      expect(response.status).toBe(404);
      expect(provider.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
