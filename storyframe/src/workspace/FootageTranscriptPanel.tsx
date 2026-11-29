import { useEffect, useState, type FormEvent } from "react";
import type { FootageTranscript } from "../../shared/transcript-contract";
import { AiRequestError, correctFootageTranscript } from "../api";

interface FootageTranscriptPanelProps {
  projectId: string;
  footageId: string;
  audioChannels: number;
  transcript: FootageTranscript | null;
  loading: boolean;
  transcribing: boolean;
  error: string | null;
  onTranscribe: () => void;
  onReload: () => void;
  onSaved: (transcript: FootageTranscript) => void;
  getAccessToken: () => Promise<string>;
}

interface CueDraft {
  id: string;
  text: string;
  speaker: string;
}

function messageFor(cause: unknown): string {
  return cause instanceof AiRequestError ? cause.message : "The transcript request could not be completed.";
}

function correctionKey(): string {
  return `footage-correction-${crypto.randomUUID()}`;
}

function draftsFor(transcript: FootageTranscript): CueDraft[] {
  return transcript.current.body.cues.map((cue) => ({
    id: cue.id,
    text: cue.text,
    speaker: cue.speaker ?? "",
  }));
}

export function FootageTranscriptPanel({
  projectId,
  footageId,
  audioChannels,
  transcript,
  loading,
  transcribing,
  error,
  onTranscribe,
  onReload,
  onSaved,
  getAccessToken,
}: FootageTranscriptPanelProps) {
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<CueDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState<string | null>(null);

  useEffect(() => {
    setRetryKey(null);
    if (transcript === null) {
      setDrafts([]);
      setEditing(false);
      return;
    }
    setDrafts(draftsFor(transcript));
    setEditing(false);
  }, [transcript]);

  function beginEdit(): void {
    if (transcript === null) return;
    setRetryKey(null);
    setDrafts(draftsFor(transcript));
    setSaveError(null);
    setNotice(null);
    setEditing(true);
  }

  function updateDraft(id: string, changes: Partial<CueDraft>): void {
    setRetryKey(null);
    setDrafts((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }

  function reloadTranscript(): void {
    setRetryKey(null);
    setSaveError(null);
    onReload();
  }

  const hasChanges =
    transcript !== null &&
    drafts.some((draft, index) => {
      const cue = transcript.current.body.cues[index];
      return (
        cue === undefined ||
        draft.text.trim() !== cue.text ||
        (draft.speaker.trim() || null) !== (cue.speaker ?? null)
      );
    });

  async function saveCorrection(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (transcript === null || saving || !hasChanges) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    const key = retryKey ?? correctionKey();
    setRetryKey(key);
    try {
      const updated = await correctFootageTranscript(
        await getAccessToken(),
        projectId,
        footageId,
        {
          baseRevision: transcript.currentRevision,
          cues: drafts.map((draft) => ({
            id: draft.id,
            text: draft.text,
            speaker: draft.speaker.trim() || null,
          })),
        },
        key,
      );
      setRetryKey(null);
      setEditing(false);
      setNotice("Correction saved. Cue timing was preserved; word alignment was not carried forward.");
      onSaved(updated);
    } catch (cause) {
      setSaveError(messageFor(cause));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <section className="footage-transcript-panel" aria-label="Transcript status">
        <p className="hint">Loading transcript…</p>
      </section>
    );
  }

  if (transcript === null) {
    return (
      <section className="footage-transcript-panel" aria-label="Transcript status">
        <div className="footage-transcript-heading">
          <h4>Transcript</h4>
          <span className="status">Not transcribed</span>
        </div>
        <p className="hint">
          Transcribe the preserved source with Deepgram Nova-3. The server reserves the billable minute before calling
          the provider and stores the original revision once.
        </p>
        {audioChannels < 1 && (
          <p className="alert" role="alert">
            This source has no measured audio-channel count. It cannot be transcribed without guessing a channel count,
            so it must be re-ingested before transcription.
          </p>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="button-row">
          <button type="button" onClick={onTranscribe} disabled={transcribing || audioChannels < 1}>
            {transcribing ? "Transcribing…" : "Transcribe footage"}
          </button>
          <button type="button" className="button-secondary" onClick={reloadTranscript} disabled={transcribing}>
            Refresh transcript status
          </button>
        </div>
        <p className="hint">The source URL is short-lived and stays server-side. No browser provider key is used.</p>
      </section>
    );
  }

  return (
    <section className="footage-transcript-panel" aria-label="Transcript status">
      <div className="footage-transcript-heading">
        <div>
          <h4>Transcript</h4>
          <p className="footage-source-meta">
            Revision {transcript.currentRevision} · {transcript.current.body.cues.length} cues ·{" "}
            {transcript.current.body.channels} {transcript.current.body.channels === 1 ? "channel" : "channels"} ·{" "}
            {transcript.current.body.language} · {transcript.current.origin}
          </p>
        </div>
        <span className="status">{transcript.current.origin === "original" ? "Immutable original" : "Corrected"}</span>
      </div>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="notice">{notice}</p>}
      {saveError && (
        <div className="alert" role="alert">
          <p>{saveError}</p>
          <button
            type="button"
            className="button-secondary button-small"
            onClick={reloadTranscript}
          >
            Reload transcript
          </button>
        </div>
      )}

      <div className="button-row">
        <button type="button" className="button-secondary" onClick={beginEdit} disabled={saving}>
          Edit transcript
        </button>
        <button type="button" className="button-secondary" onClick={reloadTranscript} disabled={saving}>
          Reload transcript
        </button>
      </div>

      {editing && (
        <form className="footage-correction-form" onSubmit={saveCorrection}>
          <p className="hint">
            Edit cue text and speaker labels. Cue ids and timings are locked; corrections append a full revision and do
            not claim word-level alignment.
          </p>
          <ol className="footage-correction-list">
            {drafts.map((draft, index) => {
              const cue = transcript.current.body.cues[index];
              return (
                <li key={draft.id}>
                  <div className="footage-correction-time">
                    {cue ? `${cue.startSeconds.toFixed(3)}s – ${cue.endSeconds.toFixed(3)}s` : draft.id}
                  </div>
                  <label htmlFor={`speaker-${transcript.id}-${draft.id}`}>Speaker</label>
                  <input
                    id={`speaker-${transcript.id}-${draft.id}`}
                    value={draft.speaker}
                    maxLength={80}
                    onChange={(event) => updateDraft(draft.id, { speaker: event.target.value })}
                    placeholder="Speaker label"
                  />
                  <label htmlFor={`cue-${transcript.id}-${draft.id}`}>Cue text</label>
                  <textarea
                    id={`cue-${transcript.id}-${draft.id}`}
                    value={draft.text}
                    rows={2}
                    maxLength={2000}
                    onChange={(event) => updateDraft(draft.id, { text: event.target.value })}
                  />
                </li>
              );
            })}
          </ol>
          <div className="button-row">
            <button type="submit" disabled={saving || !hasChanges}>
              {saving ? "Saving correction…" : "Save correction"}
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setSaveError(null);
                setRetryKey(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
