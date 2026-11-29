import { useRef, useState, type FormEvent } from "react";
import type { FootageSource } from "../../shared/footage-contract";
import { formatBytes } from "./model";

/** A timestamped transcript cue supplied by Phase 12B; no cue is ever invented here. */
interface FootageTranscriptCue {
  id: string;
  startSeconds: number;
  endSeconds?: number | null;
  text: string;
  speaker?: string | null;
}

interface FootageReviewPlayerProps {
  source: FootageSource;
  playbackUrl: string;
  playbackExpiresAt?: string;
  transcriptCues?: readonly FootageTranscriptCue[];
  onRefreshPlayback?: () => void;
}

/** Parses plain seconds, `m:ss`, or `h:mm:ss` (fractional seconds allowed). */
export function parseFootageTime(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds : null;
  }

  const parts = trimmed.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((part) => /^\d+(?:\.\d+)?$/.test(part))) return null;

  const numbers = parts.map(Number);
  const seconds = numbers[numbers.length - 1];
  if (seconds >= 60) return null;

  if (numbers.length === 3) {
    const minutes = numbers[1];
    if (minutes >= 60) return null;
    return numbers[0] * 3600 + minutes * 60 + seconds;
  }
  return numbers[0] * 60 + seconds;
}

/** Formats review times as `m:ss.mmm` (or `h:mm:ss.mmm` past an hour). */
export function formatFootageTime(seconds: number, withMilliseconds = true): string {
  const totalMilliseconds = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const milliseconds = totalMilliseconds % 1000;
  const wholeSeconds = Math.floor(totalMilliseconds / 1000);
  const second = wholeSeconds % 60;
  const minute = Math.floor(wholeSeconds / 60) % 60;
  const hour = Math.floor(wholeSeconds / 3600);
  const clock =
    hour > 0
      ? `${hour}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`
      : `${minute}:${String(second).padStart(2, "0")}`;
  return withMilliseconds ? `${clock}.${String(milliseconds).padStart(3, "0")}` : clock;
}

export function FootageReviewPlayer({
  source,
  playbackUrl,
  playbackExpiresAt,
  transcriptCues = [],
  onRefreshPlayback,
}: FootageReviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [jumpInput, setJumpInput] = useState("");
  const [jumpError, setJumpError] = useState<string | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [marks, setMarks] = useState<{ inSeconds: number | null; outSeconds: number | null }>({
    inSeconds: null,
    outSeconds: null,
  });

  const duration = Math.max(0, source.durationSeconds);
  const frameRate = source.frameRate > 0 ? source.frameRate : null;
  const totalFrames = frameRate ? Math.max(1, Math.round(duration * frameRate)) : null;
  const currentFrame = frameRate
    ? Math.min(totalFrames ?? 1, Math.max(1, Math.floor(currentTime * frameRate) + 1))
    : null;

  function seekTo(target: number): void {
    const clamped = Math.max(0, Math.min(target, duration));
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // Pausing is a review convenience; a failed pause must not block seeking.
      }
      video.currentTime = clamped;
    }
    setCurrentTime(clamped);
    setJumpError(null);
  }

  function stepFrame(direction: -1 | 1): void {
    if (!frameRate) return;
    const base = videoRef.current?.currentTime ?? currentTime;
    const frameIndex = Math.floor(base * frameRate + 1e-6);
    seekTo((frameIndex + direction) / frameRate);
  }

  function handleJump(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const target = parseFootageTime(jumpInput);
    if (target === null) {
      setJumpError("Enter seconds, m:ss, or h:mm:ss.");
      return;
    }
    if (target > duration) {
      setJumpError(`This source ends at ${formatFootageTime(duration)}.`);
      return;
    }
    seekTo(target);
    setJumpInput(formatFootageTime(target));
  }

  function applyMarks(nextIn: number | null, nextOut: number | null): void {
    setMarks({ inSeconds: nextIn, outSeconds: nextOut });
  }

  function markIn(): void {
    const nextIn = currentTime;
    const nextOut = marks.outSeconds !== null && marks.outSeconds > nextIn ? marks.outSeconds : null;
    applyMarks(nextIn, nextOut);
    setMarkError(null);
  }

  function markOut(): void {
    if (marks.inSeconds === null) {
      setMarkError("Mark an in point first.");
      return;
    }
    if (currentTime <= marks.inSeconds) {
      setMarkError("The out point must be after the in point.");
      return;
    }
    applyMarks(marks.inSeconds, currentTime);
    setMarkError(null);
  }

  function clearMarks(): void {
    applyMarks(null, null);
    setMarkError(null);
  }

  return (
    <div className="footage-player">
      <div className="footage-player-heading">
        <div>
          <h3>{source.filename}</h3>
          <p className="footage-source-meta">
            {source.width}×{source.height} · {source.frameRate} fps · {source.videoCodec} ·{" "}
            {formatBytes(source.byteSize)}
          </p>
        </div>
        <span className="status">{formatFootageTime(duration)}</span>
      </div>

      <p className="hint">
        SHA-256 {source.sha256.slice(0, 12)}… · server range proof{" "}
        {new Date(source.rangeVerifiedAt).toLocaleString()}
      </p>

      <video
        ref={videoRef}
        className="footage-video"
        src={playbackUrl}
        controls
        playsInline
        preload="metadata"
        aria-label="Footage review playback"
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onSeeked={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onError={() =>
          setPlaybackError("The private playback link could not be loaded. Refresh it and try again.")
        }
      />

      <div className="footage-player-status">
        <span className="footage-time" aria-live="polite">
          {formatFootageTime(currentTime)}
          {currentFrame !== null && totalFrames !== null ? ` · frame ${currentFrame} / ${totalFrames}` : ""}
        </span>
        {playbackExpiresAt && (
          <span className="hint">
            Link expires {new Date(playbackExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
          </span>
        )}
      </div>

      {playbackError && (
        <p className="alert" role="alert">
          {playbackError}{" "}
          {onRefreshPlayback && (
            <button type="button" className="button-secondary button-small" onClick={onRefreshPlayback}>
              Refresh playback link
            </button>
          )}
        </p>
      )}

      <div className="footage-controls">
        <button
          type="button"
          className="button-secondary"
          onClick={() => stepFrame(-1)}
          disabled={!frameRate}
        >
          Previous frame
        </button>
        <button
          type="button"
          className="button-secondary"
          onClick={() => stepFrame(1)}
          disabled={!frameRate}
        >
          Next frame
        </button>
        <span className="hint">
          {frameRate ? `Frame stepping uses ${frameRate} fps.` : "Frame stepping needs a measured frame rate."}
        </span>
      </div>

      <form className="footage-jump" onSubmit={handleJump}>
        <label htmlFor={`footage-jump-${source.id}`}>Jump to time</label>
        <div className="footage-jump-row">
          <input
            id={`footage-jump-${source.id}`}
            value={jumpInput}
            onChange={(event) => {
              setJumpInput(event.target.value);
              setJumpError(null);
            }}
            placeholder="0:00.000 or seconds"
            inputMode="decimal"
          />
          <button type="submit">Jump</button>
        </div>
        <p className="hint">Accepts seconds, m:ss, or h:mm:ss. The jump pauses playback.</p>
        {jumpError && (
          <p className="alert" role="alert">
            {jumpError}
          </p>
        )}
      </form>

      <div className="footage-marks">
        <div className="footage-marks-heading">
          <h4>In / out marks</h4>
          <button type="button" className="button-secondary button-small" onClick={clearMarks}>
            Clear marks
          </button>
        </div>
        <div className="footage-marks-values">
          <span>In {marks.inSeconds === null ? "—" : formatFootageTime(marks.inSeconds)}</span>
          <span>Out {marks.outSeconds === null ? "—" : formatFootageTime(marks.outSeconds)}</span>
          <span>
            Range{" "}
            {marks.inSeconds === null
              ? "—"
              : marks.outSeconds === null
                ? "out not set"
                : formatFootageTime(marks.outSeconds - marks.inSeconds)}
          </span>
        </div>
        <div className="button-row">
          <button type="button" className="button-secondary" onClick={markIn}>
            Mark in
          </button>
          <button type="button" className="button-secondary" onClick={markOut}>
            Mark out
          </button>
        </div>
        <p className="hint">
          Marks are local review state for the later clip phase; they are not saved to this immutable source.
        </p>
        {markError && (
          <p className="alert" role="alert">
            {markError}
          </p>
        )}
      </div>

      <div className="footage-transcript">
        <div className="footage-transcript-heading">
          <h4>Transcript</h4>
          <span className="status">
            {transcriptCues.length} {transcriptCues.length === 1 ? "cue" : "cues"}
          </span>
        </div>
        {transcriptCues.length === 0 ? (
          <p className="hint">
            No transcript cues yet. Transcribe this source above; the current revision's cues will appear here, and
            clicking one seeks by its start time.
          </p>
        ) : (
          <ol className="footage-cue-list">
            {transcriptCues.map((cue) => (
              <li key={cue.id}>
                <button
                  type="button"
                  className="button-secondary button-small footage-cue"
                  onClick={() => seekTo(cue.startSeconds)}
                >
                  {formatFootageTime(cue.startSeconds)}
                </button>
                <span>
                  {cue.speaker ? <strong>{cue.speaker}: </strong> : null}
                  {cue.text}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {onRefreshPlayback && (
        <div className="button-row">
          <button type="button" className="button-secondary" onClick={onRefreshPlayback}>
            Refresh playback link
          </button>
        </div>
      )}
    </div>
  );
}
