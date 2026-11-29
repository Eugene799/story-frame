/**
 * Phase 12A: immutable footage sources.
 *
 * A source is the original upload kept byte-for-byte under a server-chosen key
 * that no presigned PUT can overwrite. Its record is written once, after the
 * stored object is measured, fingerprinted, and checked against a real
 * byte-range read.
 */

export const FOOTAGE_CONTENT_TYPES = ["video/mp4", "video/quicktime"] as const;
export type FootageContentType = (typeof FOOTAGE_CONTENT_TYPES)[number];

/** Hard ceiling; a deployment may lower it with FOOTAGE_MAX_SECONDS. */
export const FOOTAGE_MAX_SECONDS = 600;
/** Bytes compared between the full read and a range read at a nonzero offset. */
export const FOOTAGE_RANGE_CHECK_BYTES = 64 * 1024;
/** Bound on the moov box read into memory for measurement. */
export const FOOTAGE_MAX_MOOV_BYTES = 32 * 1024 * 1024;
/** Bound on top-level boxes walked while looking for moov. */
export const FOOTAGE_MAX_PROBE_BOXES = 256;
/**
 * Media reference that keeps the original object out of retention. The ref id
 * is `footage:<source id>`; `other` is the existing polymorphic ref kind, so no
 * media_references constraint changes are needed.
 */
export const FOOTAGE_REFERENCE_PREFIX = "footage:";

export interface FootageSource {
  /** Also the media id: playback and deletion use the normal media routes. */
  id: string;
  projectId: string;
  filename: string;
  contentType: FootageContentType;
  byteSize: number;
  sha256: string;
  /** Measured from the movie header, never estimated from file size. */
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number;
  /** Allowlisted by the compatibility gate; currently avc1 or avc3. */
  videoCodec: string;
  /**
   * Measured source channels. Deepgram billing multiplies duration by this.
   * Zero means a legacy row predates channel probing; it must be re-ingested
   * before transcription rather than assumed mono.
   */
  audioChannels: number;
  rangeVerifiedAt: string;
  rangeCheckOffset: number;
  rangeCheckBytes: number;
  createdAt: string;
}

export interface FootageLimitsView {
  maxSeconds: number;
  maxBytes: number;
  contentTypes: readonly FootageContentType[];
}
