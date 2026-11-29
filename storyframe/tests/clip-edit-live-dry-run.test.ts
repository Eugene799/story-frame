import { describe, expect, it } from "vitest";
import type { FootageSource } from "../shared/footage-contract";
import type { ProjectRecord } from "../shared/project-contract";
import type { FootageTranscript } from "../shared/transcript-contract";
import type { FootageClipProposal } from "../shared/clip-proposal-contract";
import { runAcceptance } from "../scripts/verify-clip-edit-live";
import { documentFixture } from "./project-fixture";

// The harness is normally a CLI. This test injects fetch so every request the
// dry-run makes is observable, and rejects anything that is not a GET.

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FOOTAGE_ID = "22222222-2222-4222-8222-222222222222";
const TRANSCRIPT_ID = "33333333-3333-4333-8333-333333333333";
const PROPOSAL_ID = "44444444-4444-4444-8444-444444444444";
const HASH = "a".repeat(64);
const NOW = "2026-11-28T12:00:00.000Z";

interface RequestCall {
  url: string;
  method: string;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function projectFixture(): ProjectRecord {
  return {
    id: PROJECT_ID,
    projectType: "repurpose",
    title: "Dry-run fixture",
    schemaVersion: 2,
    version: 3,
    createdAt: NOW,
    updatedAt: NOW,
    document: documentFixture(),
  };
}

function sourceFixture(): FootageSource {
  return {
    id: FOOTAGE_ID,
    projectId: PROJECT_ID,
    filename: "take-01.mp4",
    contentType: "video/mp4",
    byteSize: 1_000,
    sha256: HASH,
    durationSeconds: 12,
    width: 1280,
    height: 720,
    frameRate: 25,
    videoCodec: "avc1",
    audioChannels: 2,
    rangeVerifiedAt: NOW,
    rangeCheckOffset: 0,
    rangeCheckBytes: 1_000,
    createdAt: NOW,
  };
}

function transcriptFixture(): FootageTranscript {
  return {
    id: TRANSCRIPT_ID,
    projectId: PROJECT_ID,
    footageId: FOOTAGE_ID,
    sourceSha256: HASH,
    currentRevision: 1,
    currentSha256: HASH,
    current: {
      id: "55555555-5555-4555-8555-555555555555",
      transcriptId: TRANSCRIPT_ID,
      revision: 1,
      origin: "original",
      parentRevision: null,
      body: {
        schemaVersion: 1,
        language: "en",
        durationSeconds: 12,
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
            startSeconds: 2.5,
            endSeconds: 5,
            text: "This is the part worth keeping.",
            speaker: "Speaker 1",
            confidence: 0.94,
          },
        ],
        words: [],
      },
      contentSha256: HASH,
      createdAt: NOW,
    },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function proposalFixture(): FootageClipProposal {
  return {
    id: PROPOSAL_ID,
    projectId: PROJECT_ID,
    footageId: FOOTAGE_ID,
    transcriptId: TRANSCRIPT_ID,
    transcriptRevision: 1,
    transcriptSha256: HASH,
    startCueId: "cue-a",
    endCueId: "cue-b",
    startSeconds: 0,
    endSeconds: 5,
    quote: "Hello there. This is the part worth keeping.",
    heading: "The useful thought",
    rationale: "The two cues make one complete clip.",
    warnings: [],
    modelId: "gemma",
    createdAt: NOW,
  };
}

function dryRunFetch(calls: RequestCall[]): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = String(init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });

    if (method !== "GET") throw new Error(`dry run attempted ${method} ${url}`);
    if (/json2video|deepgram|api\.openai/i.test(url)) {
      throw new Error(`dry run attempted a provider call: ${url}`);
    }

    const path = new URL(url).pathname;
    if (path.startsWith("/rest/v1/")) return jsonResponse([]);
    if (path === `/api/projects/${PROJECT_ID}`) {
      return jsonResponse({ ok: true, project: projectFixture() });
    }
    if (path === `/api/projects/${PROJECT_ID}/footage`) {
      return jsonResponse({ ok: true, footage: [sourceFixture()] });
    }
    if (path === `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/transcript`) {
      return jsonResponse({ ok: true, transcript: transcriptFixture() });
    }
    if (path === `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/clip-proposals`) {
      return jsonResponse({
        ok: true,
        transcriptId: TRANSCRIPT_ID,
        transcriptRevision: 1,
        transcriptSha256: HASH,
        stale: false,
        proposals: [proposalFixture()],
      });
    }
    throw new Error(`unexpected dry-run request: ${method} ${url}`);
  };
}

describe("clip/edit live harness dry run", () => {
  it("makes only GET requests and never reaches a write or provider route", async () => {
    const calls: RequestCall[] = [];
    const lines: string[] = [];
    const originalFetch = globalThis.fetch;
    // The harness receives its own fetch implementation; any accidental use of
    // the process-global client (including a provider SDK path) fails the test.
    globalThis.fetch = (() => {
      throw new Error("unexpected global fetch");
    }) as typeof fetch;
    try {
      await runAcceptance({
        env: {
          STORYFRAME_LIVE_URL: "https://storyframe.test",
          STORYFRAME_LIVE_TOKEN: "TEST_ONLY_FAKE_ACCESS_TOKEN",
          STORYFRAME_LIVE_PROJECT_ID: PROJECT_ID,
          STORYFRAME_LIVE_FOOTAGE_ID: FOOTAGE_ID,
          STORYFRAME_LIVE_PROPOSAL_ID: PROPOSAL_ID,
          SUPABASE_URL: "https://supabase.test",
          SUPABASE_SERVICE_ROLE_KEY: "TEST_ONLY_FAKE_SERVICE_ROLE_KEY",
        },
        argv: ["node", "scripts/verify-clip-edit-live.ts"],
        fetchImpl: dryRunFetch(calls),
        log: (line) => lines.push(line),
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    const methods = new Set(calls.map((call) => call.method));
    expect(methods).toEqual(new Set(["GET"]));
    expect(calls.some((call) => call.url.includes("/rest/v1/rpc/"))).toBe(false);
    expect(calls.some((call) => /json2video|deepgram|api\.openai/i.test(call.url))).toBe(false);
    expect(calls.some((call) => call.url.includes("/clip-exports"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/edit-plans"))).toBe(false);

    // The guard must not pass vacuously: the expected read preflight ran.
    const paths = calls.map((call) => new URL(call.url).pathname);
    expect(paths).toContain(`/api/projects/${PROJECT_ID}`);
    expect(paths).toContain(`/api/projects/${PROJECT_ID}/footage`);
    expect(paths).toContain(`/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/transcript`);
    expect(paths).toContain(`/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/clip-proposals`);
    expect(paths.filter((path) => path.startsWith("/rest/v1/"))).toHaveLength(6);
    expect(lines.some((line) => line.includes("DRY RUN complete"))).toBe(true);
  });
});
