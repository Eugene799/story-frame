import { useEffect, useRef, useState } from "react";
import type { FootageSource } from "../../shared/footage-contract";
import type { MediaPlayback } from "../../shared/media-contract";
import type { FootageTranscript } from "../../shared/transcript-contract";
import {
  AiRequestError,
  getFootageTranscript,
  getMediaPlaybackUrl,
  listProjectFootage,
  transcribeFootage,
} from "../api";
import { formatBytes } from "./model";
import { FootageReviewPlayer, formatFootageTime } from "./FootageReviewPlayer";
import { FootageClipProposalsPanel } from "./FootageClipProposalsPanel";
import { FootageTranscriptPanel } from "./FootageTranscriptPanel";

interface FootagePanelProps {
  projectId: string;
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
}

function toRequestError(cause: unknown): AiRequestError {
  if (cause instanceof AiRequestError) return cause;
  return new AiRequestError(
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : "The request could not be completed.",
    0,
  );
}

/** A settled failed attempt needs a new key; a transport error keeps it for replay. */
function shouldRenewTranscriptionKey(error: AiRequestError): boolean {
  return (
    error.code === "TRANSCRIPTION_ATTEMPT_EXISTS" ||
    error.code === "TRANSCRIPTION_PROVIDER_FAILED" ||
    error.code === "TRANSCRIPTION_RESPONSE_INVALID" ||
    error.code === "IDEMPOTENCY_KEY_REUSED"
  );
}

export function FootagePanel({ projectId, getAccessToken, onBusyChange }: FootagePanelProps) {
  const [footage, setFootage] = useState<FootageSource[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [playback, setPlayback] = useState<MediaPlayback | null>(null);
  const [playbackFor, setPlaybackFor] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AiRequestError | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [transcript, setTranscript] = useState<FootageTranscript | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptReloadKey, setTranscriptReloadKey] = useState(0);
  const transcriptionKey = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    (async () => {
      try {
        const next = await listProjectFootage(await getAccessToken(), projectId);
        if (!active) return;
        setFootage(next);
        setSelectedId((current) =>
          next.some((source) => source.id === current) ? current : (next[0]?.id ?? ""),
        );
      } catch (cause) {
        if (active) setError(toRequestError(cause));
      }
    })();
    return () => {
      active = false;
    };
    // The access token is deliberately fetched per request, as in the other workspace panels.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    onBusyChange?.(loading || transcribing);
    return () => onBusyChange?.(false);
  }, [loading, transcribing, onBusyChange]);

  useEffect(() => {
    if (!selectedId) {
      setTranscript(null);
      setTranscriptError(null);
      return;
    }
    let active = true;
    setTranscriptLoading(true);
    setTranscriptError(null);
    (async () => {
      try {
        const next = await getFootageTranscript(await getAccessToken(), projectId, selectedId);
        if (active) setTranscript(next);
      } catch (cause) {
        if (active) setTranscriptError(toRequestError(cause).message);
      } finally {
        if (active) setTranscriptLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // The access token is fetched per request, as elsewhere in this panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, selectedId, transcriptReloadKey]);

  useEffect(() => {
    if (!selectedId) {
      setPlayback(null);
      setPlaybackFor("");
      return;
    }
    let active = true;
    setLoading(true);
    setPlaybackError(null);
    (async () => {
      try {
        const next = await getMediaPlaybackUrl(await getAccessToken(), projectId, selectedId);
        if (active) {
          setPlayback(next);
          setPlaybackFor(selectedId);
        }
      } catch (cause) {
        if (active) setPlaybackError(toRequestError(cause).message);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, selectedId, reloadKey]);

  function selectSource(source: FootageSource): void {
    setSelectedId(source.id);
    setPlayback(null);
    setPlaybackFor("");
    setPlaybackError(null);
    setTranscript(null);
    setTranscriptError(null);
    transcriptionKey.current = null;
  }

  async function startTranscription(): Promise<void> {
    if (!selected || transcribing || selected.audioChannels < 1) return;
    setTranscribing(true);
    setTranscriptError(null);
    const key = transcriptionKey.current ?? `footage-transcribe-${crypto.randomUUID()}`;
    transcriptionKey.current = key;
    try {
      const result = await transcribeFootage(await getAccessToken(), projectId, selected.id, key);
      transcriptionKey.current = null;
      setTranscript(result.transcript);
    } catch (cause) {
      const error = toRequestError(cause);
      if (shouldRenewTranscriptionKey(error)) transcriptionKey.current = null;
      setTranscriptError(error.message);
    } finally {
      setTranscribing(false);
    }
  }

  const selected = footage?.find((source) => source.id === selectedId) ?? null;
  const activePlayback = playbackFor === selectedId ? playback : null;

  return (
    <section className="panel editor-panel" aria-labelledby="footage-heading">
      <div className="panel-heading">
        <h2 id="footage-heading">Footage review</h2>
        <span className="status">
          {footage === null ? "Loading" : `${footage.length} ${footage.length === 1 ? "source" : "sources"}`}
        </span>
      </div>

      <div className="callout" role="note">
        <strong>Immutable sources, fresh private playback.</strong>
        <p>
          Each source was measured and range-checked at ingest. Playback requests a short-lived presigned URL; the
          browser never receives the R2 credentials. Review marks stay local until the clip phase defines how they are
          persisted.
        </p>
      </div>

      {error && (
        <p className="alert" role="alert">
          {error.message}
        </p>
      )}

      {footage === null && !error && <p className="hint">Loading measured footage…</p>}

      {footage !== null && footage.length === 0 && (
        <p className="empty-state">
          No footage sources are stored for this project yet. Ingest a source first; this player only reviews measured,
          immutable sources and never turns an arbitrary URL into footage.
        </p>
      )}

      {footage !== null && footage.length > 0 && (
        <ul className="footage-list" aria-label="Footage sources">
          {footage.map((source) => (
            <li key={source.id}>
              <button
                type="button"
                className={`footage-source${source.id === selectedId ? " footage-source-active" : ""}`}
                aria-label={`Review ${source.filename}`}
                aria-pressed={source.id === selectedId}
                onClick={() => selectSource(source)}
              >
                <span className="footage-source-title">{source.filename}</span>
                <span className="footage-source-meta">
                  {formatFootageTime(source.durationSeconds)} · {source.width}×{source.height} ·{" "}
                  {source.frameRate} fps ·{" "}
                  {source.audioChannels > 0 ? `${source.audioChannels} ch` : "channels unmeasured"} ·{" "}
                  {formatBytes(source.byteSize)}
                </span>
                <span className="footage-source-meta">
                  {source.videoCodec} · range proof {new Date(source.rangeVerifiedAt).toLocaleDateString()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selected && (
        <FootageTranscriptPanel
          projectId={projectId}
          footageId={selected.id}
          audioChannels={selected.audioChannels}
          transcript={transcript}
          loading={transcriptLoading}
          transcribing={transcribing}
          error={transcriptError}
          onTranscribe={() => void startTranscription()}
          onReload={() => setTranscriptReloadKey((key) => key + 1)}
          onSaved={setTranscript}
          getAccessToken={getAccessToken}
        />
      )}

      {selected && transcript && (
        <FootageClipProposalsPanel
          projectId={projectId}
          footageId={selected.id}
          transcript={transcript}
          getAccessToken={getAccessToken}
        />
      )}

      {selected && loading && <p className="hint">Requesting a fresh playback link…</p>}

      {selected && playbackError && (
        <div className="alert" role="alert">
          <p>{playbackError}</p>
          <button
            type="button"
            className="button-secondary button-small"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            Refresh playback link
          </button>
        </div>
      )}

      {selected && activePlayback && (
        <FootageReviewPlayer
          key={selected.id}
          source={selected}
          playbackUrl={activePlayback.url}
          playbackExpiresAt={activePlayback.expiresAt}
          transcriptCues={transcript?.current.body.cues ?? []}
          onRefreshPlayback={() => setReloadKey((key) => key + 1)}
        />
      )}
    </section>
  );
}
