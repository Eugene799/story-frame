import {
  FOOTAGE_MAX_MOOV_BYTES,
  FOOTAGE_MAX_PROBE_BOXES,
} from "../shared/footage-contract";
import { ApiError } from "./api-error";

/**
 * Measures an MP4 from a few byte ranges rather than loading the file.
 *
 * The top-level box list is walked by offset, so a `moov` box at the end (the
 * common camera/export layout) is found without reading `mdat`. Only `moov` is
 * read in full, and it is bounded. Fragmented files are refused: their sample
 * tables are empty, so a timestamp-to-byte mapping cannot be trusted yet.
 *
 * The probe also reports the properties clip export depends on: the video
 * codec, whether an audio track exists, display rotation, constant-frame-rate
 * timing, and HDR color. It records them; the caller decides the policy.
 */

export interface Mp4RangeReader {
  byteSize: number;
  /** Exactly `length` bytes, or null when the object is gone/short. */
  read(offset: number, length: number): Promise<Buffer | null>;
}

export interface Mp4Probe {
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number;
  videoCodec: string | null;
  hasAudio: boolean;
  /** Sum of usable audio-track channel counts; billing must not assume mono. */
  audioChannels: number;
  /** 0, 90, 180, 270, or -1 for a matrix that is not a pure rotation. */
  rotationDegrees: number;
  variableFrameRate: boolean;
  hdr: boolean;
}

interface BoxHeader {
  size: number;
  header: number;
  type: string;
}

interface ChildBox {
  type: string;
  /** Payload start, after the box header. */
  start: number;
  /** Payload end, exclusive. */
  end: number;
}

interface SampleTiming {
  samples: number;
  ticks: bigint;
  deltas: { count: number; delta: number }[];
  zeroDeltas: number;
}

const UNKNOWN_32 = 0xffffffff;
const UNKNOWN_64 = 0xffffffffffffffffn;
const MAX_MOOV_CHILDREN = 4096;
const MAX_STTS_ENTRIES = 100_000;
/** A frame duration this far from the average counts as irregular. */
const FRAME_DELTA_TOLERANCE = 0.1;
/** More than this share of irregular frames is treated as variable frame rate. */
const VFR_SAMPLE_SHARE = 0.05;
/** `tkhd` matrix and width/height offsets for version 0 and version 1 headers. */
const TKHD_MATRIX_OFFSET = 40;
const TKHD_MATRIX_OFFSET_V1 = 52;
const TKHD_WIDTH_OFFSET = 76;
const TKHD_WIDTH_OFFSET_V1 = 88;
/** VisualSampleEntry's fixed fields, after its 8-byte box header. */
const VISUAL_SAMPLE_ENTRY_FIELDS = 78;
const HDR_TRANSFERS = new Set([16, 18]); // PQ, HLG
const HIGH_PROFILE_IDS = new Set([44, 83, 86, 100, 110, 118, 122, 128, 134, 135, 138, 139, 144, 244]);

function unreadable(message: string): never {
  throw new ApiError(422, "FOOTAGE_UNREADABLE", message);
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

/** Reads one box header at `offset` inside `bytes`, bounded by `remaining`. */
function headerAt(bytes: Buffer, offset: number, remaining: number): BoxHeader | null {
  if (bytes.length < offset + 8) return null;
  const size32 = bytes.readUInt32BE(offset);
  const type = bytes.toString("latin1", offset + 4, offset + 8);
  if (size32 === 1) {
    if (bytes.length < offset + 16) return null;
    const large = bytes.readBigUInt64BE(offset + 8);
    if (large < 16n || large > BigInt(remaining)) return null;
    return { size: Number(large), header: 16, type };
  }
  // A zero size means "to the end of this buffer", which is only meaningful for
  // a buffer that already holds the whole box.
  if (size32 === 0) return { size: remaining, header: 8, type };
  if (size32 < 8 || size32 > remaining) return null;
  return { size: size32, header: 8, type };
}

function childBoxes(payload: Buffer): ChildBox[] {
  const boxes: ChildBox[] = [];
  let offset = 0;
  for (let index = 0; index < MAX_MOOV_CHILDREN && offset + 8 <= payload.length; index += 1) {
    const header = headerAt(payload, offset, payload.length - offset);
    if (header === null) break;
    boxes.push({ type: header.type, start: offset + header.header, end: offset + header.size });
    offset += header.size;
  }
  return boxes;
}

/** Reads the v0/v1 timescale and duration shared by `mvhd` and `mdhd`. */
function readTimeHeader(payload: Buffer): { timescale: number; durationSeconds: number | null } | null {
  if (payload.length < 4) return null;
  const version = payload.readUInt8(0);
  const timescaleOffset = 4 + (version === 1 ? 16 : 8);
  const durationOffset = timescaleOffset + 4;
  const durationBytes = version === 1 ? 8 : 4;
  if (payload.length < durationOffset + durationBytes) return null;

  const timescale = payload.readUInt32BE(timescaleOffset);
  const raw =
    version === 1
      ? payload.readBigUInt64BE(durationOffset)
      : BigInt(payload.readUInt32BE(durationOffset));
  const sentinel = version === 1 ? UNKNOWN_64 : BigInt(UNKNOWN_32);
  if (timescale === 0 || raw === 0n || raw === sentinel) {
    return { timescale, durationSeconds: null };
  }
  return { timescale, durationSeconds: Number(raw) / timescale };
}

function near(value: number, target: number): boolean {
  return Math.abs(value - target) < 0.01;
}

/** Reads the track's display matrix; -1 means it is not a pure rotation. */
function readRotationDegrees(payload: Buffer, offset: number): number {
  if (payload.length < offset + 36) return 0;
  const fixed = (at: number): number => payload.readInt32BE(at) / 65536;
  const a = fixed(offset);
  const b = fixed(offset + 4);
  const c = fixed(offset + 12);
  const d = fixed(offset + 16);
  if (near(a, 1) && near(b, 0) && near(c, 0) && near(d, 1)) return 0;
  if (near(a, 0) && near(b, 1) && near(c, -1) && near(d, 0)) return 90;
  if (near(a, -1) && near(b, 0) && near(c, 0) && near(d, -1)) return 180;
  if (near(a, 0) && near(b, -1) && near(c, 1) && near(d, 0)) return 270;
  return -1;
}

function readTrackHeader(payload: Buffer): {
  width: number;
  height: number;
  rotationDegrees: number;
} {
  if (payload.length < 4) return { width: 0, height: 0, rotationDegrees: 0 };
  const version = payload.readUInt8(0);
  // version/flags + creation/modification/track id/reserved/duration, then the
  // matrix, then width and height as 16.16 fixed point.
  const widthOffset = version === 1 ? TKHD_WIDTH_OFFSET_V1 : TKHD_WIDTH_OFFSET;
  const width = payload.length < widthOffset + 8 ? 0 : payload.readUInt32BE(widthOffset) / 65536;
  const height =
    payload.length < widthOffset + 8 ? 0 : payload.readUInt32BE(widthOffset + 4) / 65536;
  return {
    width,
    height,
    rotationDegrees: readRotationDegrees(
      payload,
      version === 1 ? TKHD_MATRIX_OFFSET_V1 : TKHD_MATRIX_OFFSET,
    ),
  };
}

function readHandler(payload: Buffer): string {
  return payload.length >= 12 ? payload.toString("latin1", 8, 12) : "";
}

class BitReader {
  private bit = 0;

  constructor(private readonly buffer: Buffer) {}

  readBit(): number {
    if (this.bit >= this.buffer.length * 8) throw new Error("SPS ended early");
    const value = (this.buffer[this.bit >> 3] >> (7 - (this.bit & 7))) & 1;
    this.bit += 1;
    return value;
  }

  readBits(count: number): number {
    let value = 0;
    for (let index = 0; index < count; index += 1) value = value * 2 + this.readBit();
    return value;
  }

  readUe(): number {
    let zeros = 0;
    while (this.readBit() === 0) {
      zeros += 1;
      if (zeros > 31) throw new Error("SPS value is too large");
    }
    return 2 ** zeros - 1 + this.readBits(zeros);
  }

  readSe(): number {
    const value = this.readUe();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  }
}

/** Removes H.264 emulation-prevention bytes before bit parsing. */
function rbsp(bytes: Buffer): Buffer {
  const output = Buffer.alloc(bytes.length);
  let length = 0;
  let zeros = 0;
  for (const byte of bytes) {
    if (zeros >= 2 && byte === 0x03) {
      zeros = 0;
      continue;
    }
    output[length] = byte;
    length += 1;
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return output.subarray(0, length);
}

function skipScalingList(reader: BitReader, size: number): void {
  let lastScale = 8;
  let nextScale = 8;
  for (let index = 0; index < size; index += 1) {
    if (nextScale !== 0) {
      nextScale = (lastScale + reader.readSe() + 256) % 256;
    }
    lastScale = nextScale === 0 ? lastScale : nextScale;
  }
}

/**
 * Reads transfer_characteristics from an H.264 SPS VUI. Some muxers leave
 * `colr` unspecified while carrying PQ/HLG only in the SPS, so container
 * colour metadata alone is not enough to decide whether a source is HDR.
 */
function h264SpsTransfer(nal: Buffer): number | null {
  try {
    if (nal.length < 2) return null;
    const reader = new BitReader(rbsp(nal.subarray(1)));
    const profile = reader.readBits(8);
    reader.readBits(8); // constraint flags and reserved bits
    reader.readBits(8); // level_idc
    reader.readUe(); // seq_parameter_set_id

    if (HIGH_PROFILE_IDS.has(profile)) {
      const chromaFormat = reader.readUe();
      if (chromaFormat === 3) reader.readBit();
      reader.readUe(); // bit_depth_luma_minus8
      reader.readUe(); // bit_depth_chroma_minus8
      reader.readBit(); // qpprime_y_zero_transform_bypass_flag
      if (reader.readBit() === 1) {
        const lists = chromaFormat === 3 ? 12 : 8;
        for (let index = 0; index < lists; index += 1) {
          if (reader.readBit() === 1) skipScalingList(reader, index < 6 ? 16 : 64);
        }
      }
    }

    reader.readUe(); // log2_max_frame_num_minus4
    const orderType = reader.readUe();
    if (orderType === 0) {
      reader.readUe(); // log2_max_pic_order_cnt_lsb_minus4
    } else if (orderType === 1) {
      reader.readBit(); // delta_pic_order_always_zero_flag
      reader.readSe(); // offset_for_non_ref_pic
      reader.readSe(); // offset_for_top_to_bottom_field
      const cycle = reader.readUe();
      for (let index = 0; index < cycle; index += 1) reader.readSe();
    }
    reader.readUe(); // max_num_ref_frames
    reader.readBit(); // gaps_in_frame_num_value_allowed_flag
    reader.readUe(); // pic_width_in_mbs_minus1
    reader.readUe(); // pic_height_in_map_units_minus1
    if (reader.readBit() === 0) reader.readBit(); // frame_mbs_only + mb_adaptive
    reader.readBit(); // direct_8x8_inference_flag
    if (reader.readBit() === 1) {
      reader.readUe();
      reader.readUe();
      reader.readUe();
      reader.readUe();
    }
    if (reader.readBit() === 0) return null; // vui_parameters_present_flag

    if (reader.readBit() === 1) {
      if (reader.readBits(8) === 255) reader.readBits(32); // aspect ratio
    }
    if (reader.readBit() === 1) reader.readBit(); // overscan
    if (reader.readBit() === 0) return null; // video_signal_type_present_flag
    reader.readBits(3); // video_format
    reader.readBit(); // video_full_range_flag
    if (reader.readBit() === 0) return null; // colour_description_present_flag
    reader.readBits(8); // colour_primaries
    return reader.readBits(8); // transfer_characteristics
  } catch {
    return null;
  }
}

function isHdrTransfer(transfer: number | null): boolean {
  return transfer !== null && HDR_TRANSFERS.has(transfer);
}

function avcTransfer(payload: Buffer): number | null {
  if (payload.length < 7 || payload[0] !== 1) return null;
  const count = payload[5] & 0x1f;
  let offset = 6;
  let fallback: number | null = null;
  for (let index = 0; index < count; index += 1) {
    if (offset + 2 > payload.length) return null;
    const length = payload.readUInt16BE(offset);
    offset += 2;
    if (length === 0 || offset + length > payload.length) return null;
    const transfer = h264SpsTransfer(payload.subarray(offset, offset + length));
    if (isHdrTransfer(transfer)) return transfer;
    fallback ??= transfer;
    offset += length;
  }
  return fallback;
}

/** First sample entry's codec and whether its color metadata is HDR. */
function readSampleEntry(payload: Buffer): { codec: string | null; hdr: boolean; channels: number } {
  const empty = { codec: null, hdr: false, channels: 0 };
  if (payload.length < 16) return empty;
  if (payload.readUInt32BE(4) === 0) return empty;

  const entrySize = payload.readUInt32BE(8);
  const entryEnd = 8 + entrySize;
  if (entrySize < 8 || entryEnd > payload.length) return empty;
  const codec = payload.toString("latin1", 12, 16).trim();
  // AudioSampleEntry carries channelcount at entry offset 24 (payload offset 32).
  // Video sample entries have unrelated bytes there, so only read it for audio.
  const channels =
    (codec === "mp4a" || codec === "enca") && entrySize >= 36 && payload.length >= 36
      ? payload.readUInt16BE(32)
      : 0;

  // Any HDR signal wins. A muxer can emit more than one colr box, or an
  // SPS whose colour description is more specific than the container's.
  let hdr = false;
  const childStart = 8 + 8 + VISUAL_SAMPLE_ENTRY_FIELDS;
  if (entryEnd > childStart) {
    const children = payload.subarray(childStart, entryEnd);
    for (const child of childBoxes(children)) {
      const bodyStart = child.start;
      if (child.type === "colr") {
        const colourType = children.toString("latin1", bodyStart, bodyStart + 4);
        if ((colourType === "nclx" || colourType === "nclc") && child.end - bodyStart >= 8) {
          hdr ||= isHdrTransfer(children.readUInt16BE(bodyStart + 6));
        }
        continue;
      }
      if (child.type === "avcC") {
        hdr ||= isHdrTransfer(avcTransfer(children.subarray(bodyStart, child.end)));
      }
    }
  }

  return { codec: codec.length > 0 ? codec : null, hdr, channels };
}

function readTimeToSample(payload: Buffer): SampleTiming {
  const empty: SampleTiming = { samples: 0, ticks: 0n, deltas: [], zeroDeltas: 0 };
  if (payload.length < 8) return empty;
  const entries = payload.readUInt32BE(4);
  const readable = Math.min(entries, MAX_STTS_ENTRIES, Math.floor((payload.length - 8) / 8));
  const deltas: { count: number; delta: number }[] = [];
  let samples = 0;
  let ticks = 0n;
  let zeroDeltas = 0;
  for (let index = 0; index < readable; index += 1) {
    const count = payload.readUInt32BE(8 + index * 8);
    const delta = payload.readUInt32BE(12 + index * 8);
    samples += count;
    ticks += BigInt(count) * BigInt(delta);
    if (count > 0) {
      deltas.push({ count, delta });
      if (delta === 0) zeroDeltas += count;
    }
    if (samples > 100_000_000) break;
  }
  return { samples, ticks, deltas, zeroDeltas };
}

function variableTiming(timing: SampleTiming): boolean {
  if (timing.samples <= 0 || timing.ticks <= 0n) return false;
  // A video sample with no duration cannot be part of a constant-rate stream.
  if (timing.zeroDeltas > 0) return true;
  const average = Number(timing.ticks) / timing.samples;
  if (!Number.isFinite(average) || average <= 0) return false;
  let irregular = 0;
  for (const entry of timing.deltas) {
    if (Math.abs(entry.delta - average) / average > FRAME_DELTA_TOLERANCE) {
      irregular += entry.count;
    }
  }
  return irregular / timing.samples > VFR_SAMPLE_SHARE;
}

interface TrackInfo {
  handler: string;
  width: number;
  height: number;
  rotationDegrees: number;
  durationSeconds: number | null;
  frameRate: number | null;
  variableFrameRate: boolean;
  codec: string | null;
  hdr: boolean;
  audioChannels: number;
  samples: number;
  /** Duration from the sample table only; unlike durationSeconds, no mdhd fallback. */
  sampleSeconds: number | null;
}

function readTrack(payload: Buffer): TrackInfo {
  const track: TrackInfo = {
    handler: "",
    width: 0,
    height: 0,
    rotationDegrees: 0,
    durationSeconds: null,
    frameRate: null,
    variableFrameRate: false,
    codec: null,
    hdr: false,
    audioChannels: 0,
    samples: 0,
    sampleSeconds: null,
  };

  for (const box of childBoxes(payload)) {
    const body = payload.subarray(box.start, box.end);
    if (box.type === "tkhd") {
      const header = readTrackHeader(body);
      track.width = header.width;
      track.height = header.height;
      track.rotationDegrees = header.rotationDegrees;
      continue;
    }
    if (box.type !== "mdia") continue;

    let timescale = 0;
    let declaredDuration: number | null = null;
    let timing: SampleTiming = { samples: 0, ticks: 0n, deltas: [], zeroDeltas: 0 };

    for (const media of childBoxes(body)) {
      const mediaBody = body.subarray(media.start, media.end);
      if (media.type === "hdlr") {
        track.handler = readHandler(mediaBody);
        continue;
      }
      if (media.type === "mdhd") {
        const header = readTimeHeader(mediaBody);
        if (header !== null) {
          timescale = header.timescale;
          declaredDuration = header.durationSeconds;
        }
        continue;
      }
      if (media.type !== "minf") continue;

      for (const info of childBoxes(mediaBody)) {
        if (info.type !== "stbl") continue;
        const sampleTable = mediaBody.subarray(info.start, info.end);
        for (const entry of childBoxes(sampleTable)) {
          const entryBody = sampleTable.subarray(entry.start, entry.end);
          if (entry.type === "stsd") {
            const sample = readSampleEntry(entryBody);
            track.codec = sample.codec;
            if (sample.hdr) track.hdr = true;
            track.audioChannels = sample.channels;
          }
          if (entry.type === "stts") timing = readTimeToSample(entryBody);
        }
      }
    }

    track.samples = timing.samples;
    if (timescale > 0 && timing.ticks > 0n) {
      const seconds = Number(timing.ticks) / timescale;
      track.durationSeconds = seconds;
      track.sampleSeconds = seconds;
      if (timing.samples > 0) {
        track.frameRate = timing.samples / seconds;
        track.variableFrameRate = variableTiming(timing);
      }
    } else if (declaredDuration !== null) {
      track.durationSeconds = declaredDuration;
    }
  }

  return track;
}

function parseMovie(payload: Buffer): Mp4Probe {
  let movie: { timescale: number; durationSeconds: number | null } | null = null;
  let fragmented = false;
  const tracks: TrackInfo[] = [];

  for (const box of childBoxes(payload)) {
    const body = payload.subarray(box.start, box.end);
    if (box.type === "mvhd") movie = readTimeHeader(body);
    if (box.type === "mvex") fragmented = true;
    if (box.type === "trak") tracks.push(readTrack(body));
  }

  if (fragmented) {
    unreadable("Fragmented MP4 sources are not supported: their sample tables do not map timestamps to bytes.");
  }
  if (movie === null || movie.durationSeconds === null) {
    unreadable("The MP4 does not declare a measurable duration.");
  }
  const video = tracks.find((track) => track.handler === "vide" && track.width > 0 && track.height > 0);
  if (video === undefined) {
    unreadable("The MP4 has no video track with measured dimensions.");
  }
  if (video.frameRate === null || !Number.isFinite(video.frameRate) || video.frameRate <= 0 || video.frameRate > 240) {
    unreadable("The MP4 video track has no usable frame rate.");
  }
  const duration = movie.durationSeconds;
  if (!Number.isFinite(duration) || duration <= 0) {
    unreadable("The MP4 does not declare a measurable duration.");
  }

  // A declared handler is not enough: require a sample description, samples,
  // and real sample-table duration, or there is nothing to transcribe.
  const audioTracks = tracks.filter(
    (track) =>
      track.handler === "soun" &&
      track.codec !== null &&
      track.samples > 0 &&
      track.sampleSeconds !== null &&
      track.sampleSeconds > 0,
  );
  const hasAudioSamples = audioTracks.length > 0;
  const audioChannels = audioTracks.reduce(
    (total, track) => total + (track.audioChannels > 0 ? track.audioChannels : 0),
    0,
  );

  return {
    durationSeconds: round3(duration),
    width: Math.round(video.width),
    height: Math.round(video.height),
    frameRate: round3(video.frameRate),
    videoCodec: video.codec,
    hasAudio: hasAudioSamples,
    audioChannels,
    rotationDegrees: video.rotationDegrees,
    variableFrameRate: video.variableFrameRate,
    hdr: video.hdr,
  };
}

export async function probeMp4(reader: Mp4RangeReader): Promise<Mp4Probe> {
  let offset = 0;

  for (
    let index = 0;
    index < FOOTAGE_MAX_PROBE_BOXES && offset + 8 <= reader.byteSize;
    index += 1
  ) {
    const headerBytes = await reader.read(offset, Math.min(16, reader.byteSize - offset));
    if (headerBytes === null) unreadable("The stored MP4 could not be read.");
    const header = headerAt(headerBytes, 0, reader.byteSize - offset);
    if (header === null) unreadable("The stored MP4 has a malformed box header.");

    if (header.type === "moov") {
      const payloadBytes = header.size - header.header;
      if (payloadBytes <= 0 || payloadBytes > FOOTAGE_MAX_MOOV_BYTES) {
        unreadable("The MP4 movie header is too large to measure.");
      }
      const payload = await reader.read(offset + header.header, payloadBytes);
      if (payload === null || payload.length !== payloadBytes) {
        unreadable("The stored MP4 movie header could not be read in full.");
      }
      return parseMovie(payload);
    }

    offset += header.size;
  }

  unreadable("The stored MP4 has no readable movie header (moov) box.");
}
