// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FootageSource } from "../shared/footage-contract";
import type { ProjectRecord } from "../shared/project-contract";
import type { FootageClipProposal } from "../shared/clip-proposal-contract";
import type { FootageTranscript } from "../shared/transcript-contract";
import { FootagePanel } from "../src/workspace/FootagePanel";
import { FootageReviewPlayer, parseFootageTime } from "../src/workspace/FootageReviewPlayer";
import { ProjectEditor } from "../src/workspace/ProjectEditor";
import { documentFixture } from "./project-fixture";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FOOTAGE_ID = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-11-28T12:00:00.000Z";

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => payload,
  } as unknown as Response;
}

function sourceFixture(overrides: Partial<FootageSource> = {}): FootageSource {
  return {
    id: FOOTAGE_ID,
    projectId: PROJECT_ID,
    filename: "take-01.mp4",
    contentType: "video/mp4",
    byteSize: 245_760,
    sha256: "a".repeat(64),
    durationSeconds: 8,
    width: 1280,
    height: 720,
    frameRate: 25,
    videoCodec: "avc1",
    audioChannels: 2,
    rangeVerifiedAt: NOW,
    rangeCheckOffset: 4096,
    rangeCheckBytes: 65_536,
    createdAt: NOW,
    ...overrides,
  };
}

function transcriptFixture(): FootageTranscript {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    projectId: PROJECT_ID,
    footageId: FOOTAGE_ID,
    sourceSha256: "a".repeat(64),
    currentRevision: 1,
    currentSha256: "b".repeat(64),
    createdAt: NOW,
    updatedAt: NOW,
    current: {
      id: "88888888-8888-4888-8888-888888888888",
      transcriptId: "77777777-7777-4777-8777-777777777777",
      revision: 1,
      origin: "original",
      parentRevision: null,
      contentSha256: "b".repeat(64),
      createdAt: NOW,
      body: {
        schemaVersion: 1,
        language: "en",
        durationSeconds: 8,
        channels: 2,
        cues: [
          {
            id: "cue-1",
            startSeconds: 1.25,
            endSeconds: 2,
            text: "The first sentence.",
            speaker: "Speaker 1",
            confidence: 0.95,
          },
        ],
        words: [],
      },
    },
  };
}

function clipFixture(): FootageClipProposal {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    projectId: PROJECT_ID,
    footageId: FOOTAGE_ID,
    transcriptId: "77777777-7777-4777-8777-777777777777",
    transcriptRevision: 1,
    transcriptSha256: "b".repeat(64),
    startCueId: "cue-1",
    endCueId: "cue-1",
    startSeconds: 1.25,
    endSeconds: 2,
    quote: "The first sentence.",
    heading: "The first sentence",
    rationale: "The selected cue is a complete thought.",
    warnings: [
      {
        code: "STARTS_MID_SENTENCE",
        severity: "warning",
        message: "The clip starts in the middle of a thought.",
      },
    ],
    modelId: "gemma",
    createdAt: NOW,
  };
}

function installBackend(
  sources: FootageSource[] = [sourceFixture()],
  transcript: FootageTranscript | null = null,
  clipProposal: FootageClipProposal | null = null,
  clipStale = false,
) {
  const requests: { method: string; path: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      requests.push({ method, path });

      if (path === `/api/projects/${PROJECT_ID}/footage` && method === "GET") {
        return jsonResponse({ ok: true, footage: sources });
      }
      if (
        path === `/api/projects/${PROJECT_ID}/media/${FOOTAGE_ID}/url` &&
        method === "GET"
      ) {
        return jsonResponse({
          ok: true,
          url: "https://r2.test/play/take-01.mp4?signature=test",
          expiresAt: "2026-11-28T12:15:00.000Z",
          contentType: "video/mp4",
          byteSize: sources[0]?.byteSize ?? 0,
        });
      }
      if (path === `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/transcript` && method === "GET") {
        return transcript === null
          ? jsonResponse({ ok: false, error: { code: "TRANSCRIPT_NOT_FOUND", message: "no transcript" } }, 404)
          : jsonResponse({ ok: true, transcript });
      }
      if (path === `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/clip-proposals`) {
        if (transcript === null) {
          return jsonResponse({ ok: false, error: { code: "TRANSCRIPT_NOT_FOUND", message: "no transcript" } }, 404);
        }
        const proposals = clipProposal === null ? [] : [clipProposal];
        return jsonResponse({
          ok: true,
          transcriptId: transcript.id,
          transcriptRevision: transcript.currentRevision,
          transcriptSha256: transcript.currentSha256,
          stale: clipStale,
          repairAttempted: false,
          proposals,
        });
      }
      return jsonResponse({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }, 404);
    }),
  );
  return { requests };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("parseFootageTime", () => {
  it("accepts seconds and clock forms but rejects malformed values", () => {
    expect(parseFootageTime("12.5")).toBe(12.5);
    expect(parseFootageTime("1:02.5")).toBe(62.5);
    expect(parseFootageTime("1:02:03.25")).toBe(3723.25);
    expect(parseFootageTime("1:75")).toBeNull();
    expect(parseFootageTime("not a time")).toBeNull();
    expect(parseFootageTime("")).toBeNull();
  });
});

describe("FootagePanel", () => {
  it("lists measured sources and loads a presigned playback URL", async () => {
    const backend = installBackend();

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByRole("button", { name: "Review take-01.mp4" })).toBeTruthy();
    const video = await screen.findByLabelText("Footage review playback");
    expect(video).toHaveAttribute("src", "https://r2.test/play/take-01.mp4?signature=test");
    expect(screen.getByText(/No transcript cues yet/)).toBeTruthy();
    expect(backend.requests).toContainEqual({
      method: "GET",
      path: `/api/projects/${PROJECT_ID}/footage`,
    });
    expect(backend.requests).toContainEqual({
      method: "GET",
      path: `/api/projects/${PROJECT_ID}/media/${FOOTAGE_ID}/url`,
    });
  });

  it("loads the current transcript revision and seeks from its cue", async () => {
    const transcript = transcriptFixture();
    installBackend([sourceFixture()], transcript);

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByText("Immutable original")).toBeTruthy();
    const video = await screen.findByLabelText("Footage review playback") as HTMLVideoElement;
    fireEvent.click(screen.getByRole("button", { name: "0:01.250" }));
    expect(video.currentTime).toBeCloseTo(1.25, 6);
    expect(screen.getByText(/Revision 1/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit transcript" })).toBeTruthy();
  });

  it("shows exact clip proposals and their context warnings for review", async () => {
    const backend = installBackend([sourceFixture()], transcriptFixture(), clipFixture());

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByText("Clip proposals")).toBeTruthy();
    expect(await screen.findByText("The first sentence", { selector: "h5" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Propose clips" }));

    expect(await screen.findByText(/Proposed 1 clip/)).toBeTruthy();
    expect(screen.getByText("The first sentence.", { selector: "blockquote" })).toBeTruthy();
    expect(screen.getByText("STARTS_MID_SENTENCE")).toBeTruthy();
    expect(screen.getAllByText(/0:01\.250/).length).toBeGreaterThan(0);
    expect(backend.requests).toContainEqual({
      method: "POST",
      path: `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/clip-proposals`,
    });
  });

  it("surfaces a server-marked stale proposal set for review", async () => {
    installBackend([sourceFixture()], transcriptFixture(), clipFixture(), true);

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByText(/A transcript correction changed the current revision/)).toBeTruthy();
    expect(screen.getByText("The first sentence.", { selector: "blockquote" })).toBeTruthy();
  });

  it("disables transcription and explains the re-ingest path for an unmeasured source", async () => {
    installBackend([sourceFixture({ audioChannels: 0 })]);

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByText(/no measured audio-channel count/i)).toBeTruthy();
    expect(screen.getByText(/channels unmeasured/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Transcribe footage" })).toBeDisabled();
  });

  it("shows an honest empty state when no measured source exists", async () => {
    installBackend([]);

    render(<FootagePanel projectId={PROJECT_ID} getAccessToken={async () => "token"} />);

    expect(await screen.findByText(/No footage sources are stored/)).toBeTruthy();
    expect(screen.queryByLabelText("Footage review playback")).toBeNull();
  });
});

describe("Footage tab integration", () => {
  it("mounts the Footage tab, loads a presigned source, and seeks from a cue", async () => {
    const backend = installBackend([sourceFixture()], transcriptFixture());
    const project: ProjectRecord = {
      id: PROJECT_ID,
      projectType: "repurpose",
      title: "Footage review",
      schemaVersion: 2,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      document: documentFixture(),
    };

    render(
      <ProjectEditor
        project={project}
        getAccessToken={async () => "token"}
        onBack={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    expect(backend.requests.some((request) => request.path.endsWith("/footage"))).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "Footage" }));

    expect(await screen.findByRole("button", { name: "Review take-01.mp4" })).toBeInTheDocument();
    const video = (await screen.findByLabelText("Footage review playback")) as HTMLVideoElement;
    expect(video).toHaveAttribute("src", "https://r2.test/play/take-01.mp4?signature=test");
    expect(await screen.findByText("Immutable original")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "0:01.250" }));
    expect(video.currentTime).toBeCloseTo(1.25, 6);
    expect(backend.requests).toEqual(
      expect.arrayContaining([
        { method: "GET", path: `/api/projects/${PROJECT_ID}/footage` },
        { method: "GET", path: `/api/projects/${PROJECT_ID}/media/${FOOTAGE_ID}/url` },
        { method: "GET", path: `/api/projects/${PROJECT_ID}/footage/${FOOTAGE_ID}/transcript` },
      ]),
    );
  });
});

describe("FootageReviewPlayer", () => {
  it("steps frames, jumps to a time, and records local in/out marks", async () => {
    const source = sourceFixture();

    render(
      <FootageReviewPlayer
        source={source}
        playbackUrl="https://r2.test/play/take-01.mp4"
      />,
    );

    const video = screen.getByLabelText("Footage review playback") as HTMLVideoElement;
    fireEvent.click(screen.getByRole("button", { name: "Next frame" }));
    expect(video.currentTime).toBeCloseTo(0.04, 6);

    fireEvent.change(screen.getByLabelText("Jump to time"), { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Jump" }));
    expect(video.currentTime).toBeCloseTo(2.5, 6);

    fireEvent.click(screen.getByRole("button", { name: "Mark in" }));
    expect(screen.getByText("In 0:02.500")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Jump to time"), { target: { value: "4.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Jump" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark out" }));

    expect(screen.getByText("Out 0:04.250")).toBeTruthy();
    expect(screen.getByText("Range 0:01.750")).toBeTruthy();
  });

  it("seeks from a timestamped transcript cue", async () => {
    const source = sourceFixture();
    const cue = {
      id: "cue-1",
      startSeconds: 1.25,
      endSeconds: 2,
      text: "The first sentence.",
      speaker: "Narrator",
    };

    render(
      <FootageReviewPlayer
        source={source}
        playbackUrl="https://r2.test/play/take-01.mp4"
        transcriptCues={[cue]}
      />,
    );

    const video = screen.getByLabelText("Footage review playback") as HTMLVideoElement;
    fireEvent.click(screen.getByRole("button", { name: "0:01.250" }));
    expect(video.currentTime).toBeCloseTo(1.25, 6);
  });

  it("refuses an out mark that is not after the in mark", async () => {
    render(
      <FootageReviewPlayer
        source={sourceFixture()}
        playbackUrl="https://r2.test/play/take-01.mp4"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Mark out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Mark an in point first.");
  });
});
