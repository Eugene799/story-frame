import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FOOTAGE_RANGE_CHECK_BYTES, type FootageSource } from "../shared/footage-contract";
import { DEEPGRAM_STT_RATE_VERSION } from "../shared/transcript-contract";
import type { MediaRecord } from "../shared/media-contract";
import { DEEPGRAM_STT_MIP_OPT_OUT, DEEPGRAM_STT_OPTION_FINGERPRINT } from "../server/deepgram-stt";
import { transcriptionRequestSha256 } from "../server/footage-transcript";
import { probeMp4 } from "../server/mp4-probe";
import { USER_A, USER_B } from "./fake-supabase";
import { documentFixture } from "./project-fixture";
import { apiRequest, startTestServer, type TestApp } from "./server-helpers";

// MOCKED: Supabase and the S3 endpoint are local fakes. The MP4 fixtures are
// real container bytes assembled here, so the probe walks boxes and reads the
// same tables a camera export would. Real R2 range behaviour is checked live by
// `npm run verify:r2-live`; this suite proves the server's use of it.

const DOCUMENT = documentFixture();

interface FixtureOptions {
  durationSeconds?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  paddingBytes?: number;
  /** Default true: the layout most likely to break a first-box duration reader. */
  moovAtEnd?: boolean;
  fragmented?: boolean;
  audioOnly?: boolean;
  missingAudio?: boolean;
  /** A soun trak with no samples: not usable audio for transcription. */
  emptyAudio?: boolean;
  /** A soun trak with samples but no sample description. */
  audioNoStsd?: boolean;
  /** A soun trak with samples whose duration is zero. */
  audioZeroTiming?: boolean;
  vfr?: boolean;
  /** A video timing table with a zero-duration sample group. */
  zeroDelta?: boolean;
  tkhdVersion?: 0 | 1;
  colorType?: "nclx" | "nclc";
  rotationDegrees?: 0 | 90 | 180 | 270;
  codec?: string;
  hdr?: boolean;
  /** HDR signalled only in the H.264 SPS VUI, with no colr box. */
  hdrSps?: boolean;
  /** AudioSampleEntry channelcount; defaults to stereo. */
  audioChannels?: number;
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const payload = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, payload]);
}

function fullBox(type: string, ...parts: Buffer[]): Buffer {
  return box(type, Buffer.alloc(4), ...parts);
}

/** version 0 mvhd; rate, volume, matrix and track id are not measured. */
function movieHeader(timescale: number, durationTicks: number): Buffer {
  const body = Buffer.alloc(96);
  body.writeUInt32BE(timescale, 8);
  body.writeUInt32BE(durationTicks, 12);
  body.writeUInt32BE(0x00010000, 16);
  body.writeUInt16BE(0x0100, 20);
  body.writeUInt32BE(2, 92);
  return fullBox("mvhd", body);
}

function rotationMatrix(degrees: 0 | 90 | 180 | 270): Buffer {
  const matrix = Buffer.alloc(36);
  const set = (index: number, value: number) => {
    matrix.writeInt32BE(Math.round(value * 65536), index * 4);
  };
  if (degrees === 0) {
    set(0, 1);
    set(4, 1);
  } else if (degrees === 90) {
    set(1, 1);
    set(3, -1);
  } else if (degrees === 180) {
    set(0, -1);
    set(4, -1);
  } else {
    set(1, -1);
    set(3, 1);
  }
  set(8, 1);
  return matrix;
}

function trackHeader(
  width: number,
  height: number,
  rotationDegrees: 0 | 90 | 180 | 270 = 0,
  version: 0 | 1 = 0,
): Buffer {
  const body = Buffer.alloc(version === 1 ? 92 : 80);
  const trackIdOffset = version === 1 ? 16 : 8;
  const matrixOffset = version === 1 ? 48 : 36;
  const widthOffset = version === 1 ? 84 : 72;
  body.writeUInt32BE(1, trackIdOffset);
  rotationMatrix(rotationDegrees).copy(body, matrixOffset);
  body.writeUInt32BE(Math.round(width * 65536), widthOffset);
  body.writeUInt32BE(Math.round(height * 65536), widthOffset + 4);
  const versionFlags = Buffer.alloc(4);
  versionFlags.writeUInt8(version, 0);
  return box("tkhd", versionFlags, body);
}

function mediaHeader(timescale: number, durationTicks: number): Buffer {
  const body = Buffer.alloc(20);
  body.writeUInt32BE(timescale, 8);
  body.writeUInt32BE(durationTicks, 12);
  return fullBox("mdhd", body);
}

function handler(type: "vide" | "soun"): Buffer {
  const body = Buffer.alloc(20);
  body.write(type, 4, "latin1");
  return fullBox("hdlr", body);
}

function colorBox(
  transferCharacteristics: number,
  colourType: "nclx" | "nclc" = "nclx",
): Buffer {
  const body = Buffer.alloc(colourType === "nclx" ? 11 : 10);
  body.write(colourType, 0, "latin1");
  body.writeUInt16BE(1, 4); // BT.709 primaries
  body.writeUInt16BE(transferCharacteristics, 6);
  body.writeUInt16BE(1, 8); // BT.709 matrix
  if (colourType === "nclx") body.writeUInt8(1, 10); // full range
  return box("colr", body);
}

// avcC from a real ffmpeg/libx264 HDR-tagged encode: its SPS VUI carries
// PQ transfer 16 while the muxer wrote colr with transfer "unspecified".
const HDR_SPS_AVCC =
  "0164000dffe1001b6764000dacd94141fb016a122012800000030080000019078a14cb" +
  "01000668ebe3cb22c0fdf8f800";

function videoSampleDescription(
  codec: string,
  hdr: boolean,
  hdrSps: boolean,
  colourType: "nclx" | "nclc" = "nclx",
): Buffer {
  // VisualSampleEntry fixed fields, then optional avcC and colr boxes.
  const fixed = Buffer.alloc(78);
  const config = hdrSps ? box("avcC", Buffer.from(HDR_SPS_AVCC, "hex")) : Buffer.alloc(0);
  const color = hdr ? colorBox(18, colourType) : Buffer.alloc(0);
  const entry = Buffer.concat([
    Buffer.alloc(4),
    Buffer.from(codec, "latin1"),
    fixed,
    config,
    color,
  ]);
  entry.writeUInt32BE(entry.length, 0);
  const body = Buffer.alloc(4);
  body.writeUInt32BE(1, 0);
  return fullBox("stsd", body, entry);
}

function audioSampleDescription(channels = 2): Buffer {
  const entry = Buffer.concat([Buffer.alloc(4), Buffer.from("mp4a"), Buffer.alloc(28)]);
  entry.writeUInt32BE(entry.length, 0);
  entry.writeUInt16BE(channels, 24);
  const body = Buffer.alloc(4);
  body.writeUInt32BE(1, 0);
  return fullBox("stsd", body, entry);
}

function timeToSample(entries: { count: number; delta: number }[]): Buffer {
  const body = Buffer.alloc(8 + entries.length * 8);
  body.writeUInt32BE(entries.length, 0);
  entries.forEach((entry, index) => {
    body.writeUInt32BE(entry.count, 4 + index * 8);
    body.writeUInt32BE(entry.delta, 8 + index * 8);
  });
  return fullBox("stts", body);
}

function mp4Fixture(options: FixtureOptions = {}): Buffer {
  const durationSeconds = options.durationSeconds ?? 12;
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const frameRate = options.frameRate ?? 25;
  const timescale = 1000;
  const durationTicks = Math.round(durationSeconds * timescale);
  const sampleDelta = Math.round(timescale / frameRate);
  const sampleCount = Math.round(durationSeconds * frameRate);
  const videoHandler = options.audioOnly ? "soun" : "vide";
  const zeroCount = Math.min(1, sampleCount);
  const timing = options.zeroDelta
    ? [
        { count: sampleCount - zeroCount, delta: sampleDelta },
        { count: zeroCount, delta: 0 },
      ]
    : options.vfr
      ? [
          { count: Math.floor(sampleCount / 2), delta: Math.max(1, Math.round(sampleDelta / 2)) },
          { count: Math.ceil(sampleCount / 2), delta: Math.round(sampleDelta * 1.5) },
        ]
      : [{ count: sampleCount, delta: sampleDelta }];

  const ftyp = box("ftyp", Buffer.from("isom"), Buffer.alloc(4), Buffer.from("isom"));
  const mdat = box("mdat", Buffer.alloc(options.paddingBytes ?? 70_000, 7));
  const videoTrack = box(
    "trak",
    trackHeader(
      options.audioOnly ? 0 : width,
      options.audioOnly ? 0 : height,
      options.rotationDegrees ?? 0,
      options.tkhdVersion ?? 0,
    ),
    box(
      "mdia",
      mediaHeader(timescale, durationTicks),
      handler(videoHandler),
      box(
        "minf",
        box(
          "stbl",
          videoSampleDescription(
            options.audioOnly ? "mp4a" : (options.codec ?? "avc1"),
            options.hdr ?? false,
            options.hdrSps ?? false,
            options.colorType,
          ),
          timeToSample(timing),
        ),
      ),
    ),
  );
  const audioTrack =
    options.audioOnly || options.missingAudio
      ? null
      : box(
          "trak",
          trackHeader(0, 0, 0, options.tkhdVersion ?? 0),
          box(
            "mdia",
            mediaHeader(timescale, durationTicks),
            handler("soun"),
            box(
              "minf",
              box(
                "stbl",
                ...(options.audioNoStsd ? [] : [audioSampleDescription(options.audioChannels)]),
                timeToSample(
                  options.emptyAudio
                    ? []
                    : options.audioZeroTiming
                      ? [{ count: sampleCount, delta: 0 }]
                      : [{ count: sampleCount, delta: sampleDelta }],
                ),
              ),
            ),
          ),
        );
  const moov = box(
    "moov",
    movieHeader(timescale, durationTicks),
    ...(options.fragmented ? [box("mvex")] : []),
    videoTrack,
    ...(audioTrack === null ? [] : [audioTrack]),
  );

  const layout = options.moovAtEnd === false ? [ftyp, moov, mdat] : [ftyp, mdat, moov];
  return Buffer.concat(layout);
}

interface InitiateBody {
  ok: true;
  footageId: string;
  media: MediaRecord;
  upload: { url: string; method: "PUT"; headers: Record<string, string>; expiresAt: string };
  limits: { maxSeconds: number; maxBytes: number; contentTypes: string[] };
}

async function createProject(appUrl: string, token: string = USER_A.token): Promise<string> {
  const response = await apiRequest(
    appUrl,
    "/api/projects",
    {
      method: "POST",
      body: JSON.stringify({ projectType: "story", title: "The Late Letter", document: DOCUMENT }),
    },
    token,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: { id: string } }).project.id;
}

async function initiate(
  appUrl: string,
  projectId: string,
  body: Record<string, unknown>,
  token: string = USER_A.token,
): Promise<InitiateBody> {
  const response = await apiRequest(
    appUrl,
    `/api/projects/${projectId}/footage`,
    { method: "POST", body: JSON.stringify(body) },
    token,
  );
  expect(response.status).toBe(201);
  return (await response.json()) as InitiateBody;
}

async function put(ticket: InitiateBody, bytes: Buffer): Promise<void> {
  const response = await fetch(ticket.upload.url, {
    method: "PUT",
    headers: ticket.upload.headers,
    body: new Uint8Array(bytes),
  });
  expect(response.status).toBe(200);
}

function complete(
  appUrl: string,
  projectId: string,
  footageId: string,
  filename = "take-01.mp4",
  token: string = USER_A.token,
) {
  return apiRequest(
    appUrl,
    `/api/projects/${projectId}/footage/${footageId}/complete`,
    { method: "POST", body: JSON.stringify({ filename }) },
    token,
  );
}

function stagingKey(ownerId: string, footageId: string): string {
  return `media/${ownerId}/${footageId}`;
}

function finalKey(ownerId: string, footageId: string): string {
  return `footage/${ownerId}/${footageId}/source`;
}

async function probeBytes(bytes: Buffer) {
  return probeMp4({
    byteSize: bytes.length,
    read: async (offset, length) =>
      offset + length <= bytes.length ? bytes.subarray(offset, offset + length) : null,
  });
}

async function uploadFixture(
  app: TestApp,
  projectId: string,
  bytes: Buffer,
  filename = "take-01.mp4",
) {
  const ticket = await initiate(app.url, projectId, {
    contentType: "video/mp4",
    byteSize: bytes.length,
  });
  await put(ticket, bytes);
  const response = await complete(app.url, projectId, ticket.footageId, filename);
  return { ticket, response };
}

describe("Phase 12B transcription", () => {
  it("reserves once, normalizes cues, and appends a correction revision", async () => {
    let sttCalls = 0;
    let sourceUrl: URL | null = null;
    let sttUrl: URL | null = null;
    const sttFetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sttCalls += 1;
      const inputUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      sttUrl = new URL(inputUrl);
      const requestBody = JSON.parse(String(init?.body)) as { url?: string };
      sourceUrl = requestBody.url ? new URL(requestBody.url) : null;
      return new Response(
        JSON.stringify({
          metadata: {
            request_id: "dg-test-request",
            duration: 12,
            channels: 2,
            language: "en",
          },
          results: {
            channels: [
              {
                alternatives: [
                  {
                    transcript: "Hello there. The letter waits.",
                    confidence: 0.94,
                    words: [
                      { word: "hello", punctuated_word: "Hello", start: 0, end: 0.4, speaker: 0, confidence: 0.98 },
                      { word: "there", punctuated_word: "there.", start: 0.4, end: 0.8, speaker: 0, confidence: 0.96 },
                    ],
                  },
                ],
              },
            ],
            utterances: [
              {
                start: 0,
                end: 2,
                transcript: "Hello there.",
                confidence: 0.95,
                speaker: 0,
                words: [
                  { word: "hello", punctuated_word: "Hello", start: 0, end: 0.4, speaker: 0, confidence: 0.98 },
                  { word: "there", punctuated_word: "there.", start: 0.4, end: 0.8, speaker: 0, confidence: 0.96 },
                ],
              },
              {
                start: 2,
                end: 6,
                transcript: "The letter waits.",
                confidence: 0.93,
                speaker: 1,
                words: [
                  { word: "the", start: 2, end: 2.2, speaker: 1, confidence: 0.9 },
                  { word: "letter", start: 2.2, end: 2.8, speaker: 1, confidence: 0.92 },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const app = await startTestServer({
      env: { DEEPGRAM_API_KEY: "test-deepgram-key" },
      sttFetchImpl,
    });
    try {
      const projectId = await createProject(app.url);
      const { ticket, response: uploadResponse } = await uploadFixture(app, projectId, mp4Fixture());
      const uploaded = (await uploadResponse.json()) as { footage: FootageSource };

      const response = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/transcribe`,
        {
          method: "POST",
          body: JSON.stringify({}),
          headers: { "Idempotency-Key": "transcribe-key-1" },
        },
      );
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        transcript: { currentRevision: number; current: { body: { cues: { id: string; text: string; speaker: string | null }[]; words: unknown[]; channels: number } } };
        reused: boolean;
        billingSettled: boolean;
      };
      expect(body.reused).toBe(false);
      expect(body.billingSettled).toBe(true);
      expect(body.transcript.currentRevision).toBe(1);
      expect(body.transcript.current.body.channels).toBe(2);
      expect(body.transcript.current.body.cues).toHaveLength(2);
      expect(body.transcript.current.body.cues[0]).toMatchObject({ id: "cue-1", text: "Hello there.", speaker: "Speaker 1" });
      expect(body.transcript.current.body.words).toHaveLength(4);
      expect(sttCalls).toBe(1);
      expect(sourceUrl).not.toBeNull();
      // The default provider timeout is 300 s; the source URL gets a 60 s margin.
      expect(sourceUrl!.searchParams.get("X-Amz-Expires")).toBe("360");
      expect(sttUrl).not.toBeNull();
      expect(sttUrl!.searchParams.get("mip_opt_out")).toBe(DEEPGRAM_STT_MIP_OPT_OUT);
      expect(sttUrl!.searchParams.get("diarize_model")).toBe("latest");
      expect(DEEPGRAM_STT_OPTION_FINGERPRINT).toContain(`mip_opt_out=${DEEPGRAM_STT_MIP_OPT_OUT}`);
      expect(app.supabase.footageTranscriptionUsage).toHaveLength(1);
      expect(app.supabase.footageTranscriptionUsage[0].request_sha256).toBe(
        transcriptionRequestSha256([
          ticket.footageId,
          DEEPGRAM_STT_RATE_VERSION,
          uploaded.footage.sha256,
          String(uploaded.footage.durationSeconds),
          String(uploaded.footage.audioChannels),
          DEEPGRAM_STT_OPTION_FINGERPRINT,
        ]),
      );
      expect(app.supabase.footageTranscriptionUsage[0]).toMatchObject({
        status: "succeeded",
        actual_seconds: 12,
        actual_channels: 2,
        actual_cost_usd: 0.00172,
        provider_request_id: "dg-test-request",
      });

      const replay = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/transcribe`,
        {
          method: "POST",
          body: JSON.stringify({}),
          headers: { "Idempotency-Key": "transcribe-key-1" },
        },
      );
      expect(replay.status).toBe(200);
      expect(((await replay.json()) as { reused: boolean }).reused).toBe(true);
      expect(sttCalls).toBe(1);
      expect(app.supabase.footageTranscriptionUsage).toHaveLength(1);

      const correction = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/corrections`,
        {
          method: "POST",
          body: JSON.stringify({
            baseRevision: 1,
            cues: [
              { id: "cue-1", text: "Hello, corrected.", speaker: "Narrator" },
              { id: "cue-2", text: "The letter waits.", speaker: "Speaker 2" },
            ],
          }),
          headers: { "Idempotency-Key": "correction-key-1" },
        },
      );
      expect(correction.status).toBe(200);
      const corrected = (await correction.json()) as {
        transcript: { currentRevision: number; current: { body: { cues: { text: string; speaker: string | null }[]; words: unknown[] } } };
      };
      expect(corrected.transcript.currentRevision).toBe(2);
      expect(corrected.transcript.current.body.cues[0]).toMatchObject({
        id: "cue-1",
        text: "Hello, corrected.",
        speaker: "Narrator",
      });
      expect(corrected.transcript.current.body.words).toEqual([]);
      expect(app.supabase.footageTranscriptRevisions).toHaveLength(2);

      // A lost response is retried with the same key and base revision. The
      // route must not reject it before the append RPC can return the stored
      // revision, and the replay must not append a third row.
      const correctionReplay = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/corrections`,
        {
          method: "POST",
          body: JSON.stringify({
            baseRevision: 1,
            cues: [
              { id: "cue-1", text: "Hello, corrected.", speaker: "Narrator" },
              { id: "cue-2", text: "The letter waits.", speaker: "Speaker 2" },
            ],
          }),
          headers: { "Idempotency-Key": "correction-key-1" },
        },
      );
      expect(correctionReplay.status).toBe(200);
      expect((await correctionReplay.json()) as { transcript: { currentRevision: number } }).toMatchObject({
        transcript: { currentRevision: 2 },
      });
      expect(app.supabase.footageTranscriptRevisions).toHaveLength(2);

      const reusedCorrectionKey = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/corrections`,
        {
          method: "POST",
          body: JSON.stringify({
            baseRevision: 1,
            cues: [
              { id: "cue-1", text: "A different edit.", speaker: "Narrator" },
              { id: "cue-2", text: "The letter waits.", speaker: "Speaker 2" },
            ],
          }),
          headers: { "Idempotency-Key": "correction-key-1" },
        },
      );
      expect(reusedCorrectionKey.status).toBe(409);
      expect(((await reusedCorrectionKey.json()) as { error: { code: string } }).error.code).toBe(
        "IDEMPOTENCY_KEY_REUSED",
      );
      expect(app.supabase.footageTranscriptRevisions).toHaveLength(2);

      const reordered = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/corrections`,
        {
          method: "POST",
          body: JSON.stringify({
            baseRevision: 2,
            cues: [
              { id: "cue-2", text: "The letter waits!", speaker: "Speaker 2" },
              { id: "cue-1", text: "Hello, corrected.", speaker: "Narrator" },
            ],
          }),
          headers: { "Idempotency-Key": "correction-key-reordered" },
        },
      );
      expect(reordered.status).toBe(200);
      const reorderedBody = (await reordered.json()) as {
        transcript: { currentRevision: number; current: { body: { cues: { id: string }[] } } };
      };
      expect(reorderedBody.transcript.currentRevision).toBe(3);
      expect(reorderedBody.transcript.current.body.cues.map((cue) => cue.id)).toEqual(["cue-1", "cue-2"]);
      expect(app.supabase.footageTranscriptRevisions).toHaveLength(3);

      const stale = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/corrections`,
        {
          method: "POST",
          body: JSON.stringify({
            baseRevision: 1,
            cues: [
              { id: "cue-1", text: "Stale edit", speaker: null },
              { id: "cue-2", text: "The letter waits.", speaker: null },
            ],
          }),
          headers: { "Idempotency-Key": "correction-key-2" },
        },
      );
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("TRANSCRIPT_REVISION_CONFLICT");
    } finally {
      await app.close();
    }
  });

  it("does not start a second paid transcription while the same source is pending", async () => {
    let sttCalls = 0;
    const app = await startTestServer({
      env: { DEEPGRAM_API_KEY: "test-deepgram-key" },
      sttFetchImpl: (async () => {
        sttCalls += 1;
        throw new Error("the provider should not be called");
      }) as typeof fetch,
    });
    try {
      const projectId = await createProject(app.url);
      const { ticket } = await uploadFixture(app, projectId, mp4Fixture());
      app.supabase.footageTranscriptionUsage.push({
        id: "99999999-9999-4999-8999-999999999999",
        owner_id: USER_A.id,
        project_id: projectId,
        footage_id: ticket.footageId,
        idempotency_key: "transcribe-key-pending",
        request_sha256: "9".repeat(64),
        status: "pending",
        estimated_seconds: 12,
        channels: 2,
        estimated_cost_usd: 0.00172,
        actual_seconds: null,
        actual_channels: null,
        actual_cost_usd: null,
        rate_version: "deepgram-nova-3-prerecorded-2026-11-28",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const response = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage/${ticket.footageId}/transcribe`,
        {
          method: "POST",
          body: JSON.stringify({}),
          headers: { "Idempotency-Key": "transcribe-key-second" },
        },
      );
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "TRANSCRIPTION_ATTEMPT_EXISTS",
      );
      expect(sttCalls).toBe(0);
      expect(app.supabase.footageTranscriptionUsage).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

describe("footage ingest", () => {
  it("measures an MP4 whose moov box is at the end and preserves the original bytes", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      const bytes = mp4Fixture();
      const { ticket, response } = await uploadFixture(app, projectId, bytes);

      expect(response.status).toBe(201);
      const body = (await response.json()) as { footage: FootageSource; reused: boolean };
      expect(body.reused).toBe(false);
      expect(body.footage).toMatchObject({
        id: ticket.footageId,
        projectId,
        filename: "take-01.mp4",
        contentType: "video/mp4",
        byteSize: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        durationSeconds: 12,
        width: 1280,
        height: 720,
        frameRate: 25,
        videoCodec: "avc1",
        audioChannels: 2,
        rangeCheckBytes: FOOTAGE_RANGE_CHECK_BYTES,
      });
      // A nonzero offset is what makes the check a seek rather than a prefix.
      expect(body.footage.rangeCheckOffset).toBeGreaterThan(0);

      expect(app.supabase.footageSources).toHaveLength(1);
      const mediaRow = app.supabase.media.find((row) => row.id === ticket.footageId);
      expect(mediaRow).toMatchObject({ status: "ready", content_type: "video/mp4" });

      expect(app.r2.objects.has(finalKey(USER_A.id, ticket.footageId))).toBe(true);
      expect(app.r2.objects.has(stagingKey(USER_A.id, ticket.footageId))).toBe(false);
      expect(app.r2.rangeGets).toBeGreaterThanOrEqual(3);

      // The upload URL is still live for a few minutes. Replaying it replaces
      // staging bytes only; the source row and playback use the fixed copy.
      const replay = await fetch(ticket.upload.url, {
        method: "PUT",
        headers: ticket.upload.headers,
        body: new Uint8Array(Buffer.alloc(bytes.length, 9)),
      });
      expect(replay.status).toBe(200);
      const playback = await apiRequest(
        app.url,
        `/api/projects/${projectId}/media/${ticket.footageId}/url`,
      );
      expect(playback.status).toBe(200);
      const playbackBody = (await playback.json()) as { url: string; byteSize: number };
      expect(playbackBody.byteSize).toBe(bytes.length);
      const downloaded = Buffer.from(await (await fetch(playbackBody.url)).arrayBuffer());
      expect(downloaded.equals(bytes)).toBe(true);

      // Retrying completion returns the measured row instead of writing another.
      const retry = await complete(app.url, projectId, ticket.footageId);
      expect(retry.status).toBe(200);
      const retryBody = (await retry.json()) as { footage: FootageSource; reused: boolean };
      expect(retryBody.reused).toBe(true);
      expect(retryBody.footage.sha256).toBe(body.footage.sha256);
      expect(app.supabase.footageSources).toHaveLength(1);

      const list = await apiRequest(app.url, `/api/projects/${projectId}/footage`);
      expect(list.status).toBe(200);
      expect(((await list.json()) as { footage: FootageSource[] }).footage).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("reads version 1 tkhd rotation and dimensions at the version 1 offsets", async () => {
    const upright = await probeBytes(mp4Fixture({ tkhdVersion: 1 }));
    expect(upright).toMatchObject({ width: 1280, height: 720, rotationDegrees: 0 });

    const rotated = await probeBytes(mp4Fixture({ tkhdVersion: 1, rotationDegrees: 90 }));
    expect(rotated).toMatchObject({ width: 1280, height: 720, rotationDegrees: 90 });
  });

  it("reads HDR transfer from both nclx and nclc colr boxes", async () => {
    expect((await probeBytes(mp4Fixture({ hdr: true }))).hdr).toBe(true);
    expect((await probeBytes(mp4Fixture({ hdr: true, colorType: "nclc" }))).hdr).toBe(true);
  });

  it("rejects a video timing table containing a zero-duration sample", async () => {
    const probe = await probeBytes(mp4Fixture({ zeroDelta: true }));
    expect(probe.variableFrameRate).toBe(true);
  });

  it("gates real-footage incompatibilities before hashing or copying", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      const hdrSps = mp4Fixture({ hdrSps: true });
      expect(hdrSps.includes(Buffer.from("avcC"))).toBe(true);
      expect(hdrSps.includes(Buffer.from("colr"))).toBe(false);
      const cases = [
        { label: "HEVC", bytes: mp4Fixture({ codec: "hvc1" }), message: /HEVC\/H\.265/ },
        { label: "VFR", bytes: mp4Fixture({ vfr: true }), message: /variable frame rate/ },
        { label: "rotation", bytes: mp4Fixture({ rotationDegrees: 90 }), message: /90° rotation/ },
        { label: "HDR colr", bytes: mp4Fixture({ hdr: true }), message: /HDR color/ },
        { label: "HDR SPS", bytes: hdrSps, message: /HDR color/ },
        { label: "missing audio", bytes: mp4Fixture({ missingAudio: true }), message: /no audio track/ },
      ];

      for (const candidate of cases) {
        const ticket = await initiate(app.url, projectId, {
          contentType: "video/mp4",
          byteSize: candidate.bytes.length,
        });
        await put(ticket, candidate.bytes);
        const response = await complete(app.url, projectId, ticket.footageId);
        expect(response.status, candidate.label).toBe(422);
        const body = (await response.json()) as { error: { code: string; message: string } };
        expect(body.error.code, candidate.label).toBe("FOOTAGE_INCOMPATIBLE");
        expect(body.error.message, candidate.label).toMatch(candidate.message);
        expect(app.supabase.footageSources, candidate.label).toHaveLength(0);
        expect(app.r2.objects.has(stagingKey(USER_A.id, ticket.footageId)), candidate.label).toBe(false);
        // The gate runs before the full-object read that computes the hash.
        expect(app.r2.gets, candidate.label).toBe(0);
      }
    } finally {
      await app.close();
    }
  });

  it("requires audio samples, not just a declared soun track", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      const withAudio = await probeBytes(mp4Fixture());
      expect(withAudio.hasAudio).toBe(true);

      const noDescriptionBytes = mp4Fixture({ audioNoStsd: true });
      expect(noDescriptionBytes.includes(Buffer.from("soun"))).toBe(true);
      expect((await probeBytes(noDescriptionBytes)).hasAudio).toBe(false);

      const zeroTimingBytes = mp4Fixture({ audioZeroTiming: true });
      expect(zeroTimingBytes.includes(Buffer.from("soun"))).toBe(true);
      expect((await probeBytes(zeroTimingBytes)).hasAudio).toBe(false);

      const bytes = mp4Fixture({ emptyAudio: true });
      // The handler is present; only the sample table is empty. A handler-only
      // gate would accept this file and hand 12B a track with no audio.
      expect(bytes.includes(Buffer.from("soun"))).toBe(true);
      const probe = await probeBytes(bytes);
      expect(probe).toMatchObject({ videoCodec: "avc1", hasAudio: false });

      const ticket = await initiate(app.url, projectId, {
        contentType: "video/mp4",
        byteSize: bytes.length,
      });
      await put(ticket, bytes);
      const response = await complete(app.url, projectId, ticket.footageId);
      expect(response.status).toBe(422);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("FOOTAGE_INCOMPATIBLE");
      expect(body.error.message).toMatch(/no audio track/);
      expect(app.supabase.footageSources).toHaveLength(0);
      expect(app.r2.objects.has(stagingKey(USER_A.id, ticket.footageId))).toBe(false);
      // The gate rejects before the full read that computes the fingerprint.
      expect(app.r2.gets).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("rejects a source over the duration cap and discards the upload", async () => {
    const app = await startTestServer({ env: { FOOTAGE_MAX_SECONDS: "5" } });
    try {
      const projectId = await createProject(app.url);
      const bytes = mp4Fixture({ durationSeconds: 12 });
      const ticket = await initiate(app.url, projectId, {
        contentType: "video/mp4",
        byteSize: bytes.length,
      });
      await put(ticket, bytes);

      const response = await complete(app.url, projectId, ticket.footageId);
      expect(response.status).toBe(422);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe("FOOTAGE_TOO_LONG");
      expect(app.supabase.footageSources).toHaveLength(0);
      expect(app.r2.objects.has(stagingKey(USER_A.id, ticket.footageId))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("rejects a declared size smaller than the stored object", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      const bytes = mp4Fixture();
      const ticket = await initiate(app.url, projectId, {
        contentType: "video/mp4",
        byteSize: bytes.length - 1024,
      });
      await put(ticket, bytes);

      const response = await complete(app.url, projectId, ticket.footageId);
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "MEDIA_SIZE_MISMATCH",
      );
      expect(app.supabase.footageSources).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("rejects fragmented or audio-only containers", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      for (const candidate of [
        { label: "fragmented", bytes: mp4Fixture({ fragmented: true }) },
        { label: "audio-only", bytes: mp4Fixture({ audioOnly: true }) },
      ]) {
        const ticket = await initiate(app.url, projectId, {
          contentType: "video/mp4",
          byteSize: candidate.bytes.length,
        });
        await put(ticket, candidate.bytes);
        const response = await complete(app.url, projectId, ticket.footageId);
        expect(response.status, candidate.label).toBe(422);
        expect(
          ((await response.json()) as { error: { code: string } }).error.code,
          candidate.label,
        ).toBe("FOOTAGE_UNREADABLE");
      }
      expect(app.supabase.footageSources).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("refuses to finalize when a byte-range read disagrees with the full read", async () => {
    const app = await startTestServer({ r2: { corruptRanges: true } });
    try {
      const projectId = await createProject(app.url);
      const bytes = mp4Fixture();
      const ticket = await initiate(app.url, projectId, {
        contentType: "video/mp4",
        byteSize: bytes.length,
      });
      await put(ticket, bytes);

      const response = await complete(app.url, projectId, ticket.footageId);
      expect(response.status).toBe(502);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "FOOTAGE_RANGE_CHECK_FAILED",
      );
      expect(app.supabase.footageSources).toHaveLength(0);
      // The bytes could be readable next time, so the pending row is left for
      // a retry rather than deleted on a transient read failure.
      const mediaRow = app.supabase.media.find((row) => row.id === ticket.footageId);
      expect(mediaRow?.status).toBe("pending");
    } finally {
      await app.close();
    }
  });

  it("reuses the first source for identical bytes in the same project", async () => {
    const app = await startTestServer();
    try {
      const projectId = await createProject(app.url);
      const bytes = mp4Fixture();
      const first = await uploadFixture(app, projectId, bytes);
      expect(first.response.status).toBe(201);

      const second = await uploadFixture(app, projectId, bytes, "take-02.mp4");
      expect(second.response.status).toBe(200);
      const body = (await second.response.json()) as { footage: FootageSource; reused: boolean };
      expect(body.reused).toBe(true);
      expect(body.footage.id).toBe(first.ticket.footageId);
      expect(app.supabase.footageSources).toHaveLength(1);
      expect(app.r2.objects.has(stagingKey(USER_A.id, second.ticket.footageId))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("enforces the declared type, the size cap, and project ownership", async () => {
    const app = await startTestServer({ env: { MEDIA_VIDEO_MAX_BYTES: "1024" } });
    try {
      const projectId = await createProject(app.url);
      const wrongType = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage`,
        { method: "POST", body: JSON.stringify({ contentType: "image/png", byteSize: 512 }) },
      );
      expect(wrongType.status).toBe(400);

      const tooLarge = await apiRequest(
        app.url,
        `/api/projects/${projectId}/footage`,
        { method: "POST", body: JSON.stringify({ contentType: "video/mp4", byteSize: 2048 }) },
      );
      expect(tooLarge.status).toBe(413);
      expect(((await tooLarge.json()) as { error: { code: string } }).error.code).toBe(
        "FOOTAGE_TOO_LARGE",
      );

      const ticket = await initiate(app.url, projectId, {
        contentType: "video/mp4",
        byteSize: 512,
      });
      // A foreign project answers exactly like a missing one, before any
      // footage row is read.
      const foreign = await complete(app.url, projectId, ticket.footageId, "take-01.mp4", USER_B.token);
      expect(foreign.status).toBe(404);
      expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe(
        "PROJECT_NOT_FOUND",
      );
    } finally {
      await app.close();
    }
  });
});
