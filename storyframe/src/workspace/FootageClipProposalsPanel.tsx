import { useEffect, useRef, useState } from "react";
import type { FootageClipProposal } from "../../shared/clip-proposal-contract";
import type { ClipExportRecord } from "../../shared/clip-export-contract";
import type { FootageTranscript } from "../../shared/transcript-contract";
import {
  AiRequestError,
  exportFootageClip,
  exportFootageClipBatch,
  getFootageClipExportPlayback,
  listFootageClipExports,
  listFootageClipProposals,
  proposeFootageClips,
} from "../api";
import { formatFootageTime } from "./FootageReviewPlayer";

interface FootageClipProposalsPanelProps {
  projectId: string;
  footageId: string;
  transcript: FootageTranscript;
  getAccessToken: () => Promise<string>;
}

function messageFor(cause: unknown): string {
  return cause instanceof AiRequestError
    ? cause.message
    : "The clip-proposal request could not be completed.";
}

function shouldKeepProposalKey(error: AiRequestError): boolean {
  return error.code === "NETWORK_ERROR" || error.status === 0 || error.status >= 500;
}

export function FootageClipProposalsPanel({
  projectId,
  footageId,
  transcript,
  getAccessToken,
}: FootageClipProposalsPanelProps) {
  const [proposals, setProposals] = useState<FootageClipProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [serverStale, setServerStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [exports, setExports] = useState<ClipExportRecord[]>([]);
  const [exportsLoading, setExportsLoading] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [batchExporting, setBatchExporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const retryKey = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setServerStale(false);
    setError(null);
    setNotice(null);
    retryKey.current = null;
    (async () => {
      try {
        const next = await listFootageClipProposals(
          await getAccessToken(),
          projectId,
          footageId,
        );
        if (active) {
          setProposals(next.proposals);
          setServerStale(next.stale);
        }
      } catch (cause) {
        if (!active) return;
        const requestError = cause instanceof AiRequestError ? cause : null;
        if (requestError?.code === "TRANSCRIPT_NOT_FOUND") {
          setProposals([]);
        } else {
          setError(messageFor(cause));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // The access token is fetched per request, as elsewhere in this panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, footageId, transcript.id, transcript.currentRevision]);

  async function loadExports(): Promise<void> {
    setExportsLoading(true);
    try {
      const next = await listFootageClipExports(await getAccessToken(), projectId, footageId);
      setExports(next.exports);
    } catch (cause) {
      setExportError(messageFor(cause));
    } finally {
      setExportsLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    setExportsLoading(true);
    setExportError(null);
    (async () => {
      try {
        const next = await listFootageClipExports(await getAccessToken(), projectId, footageId);
        if (active) setExports(next.exports);
      } catch (cause) {
        if (active) setExportError(messageFor(cause));
      } finally {
        if (active) setExportsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // The access token is fetched per request, as elsewhere in this panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, footageId, transcript.currentRevision]);

  async function exportOne(proposal: FootageClipProposal): Promise<void> {
    if (exportingId !== null || batchExporting) return;
    setExportingId(proposal.id);
    setExportError(null);
    setExportNotice(null);
    try {
      const result = await exportFootageClip(
        await getAccessToken(),
        projectId,
        footageId,
        {
          proposalId: proposal.id,
          baseTranscriptRevision: transcript.currentRevision,
          framing: "source",
          captions: true,
        },
        `clip-export-${crypto.randomUUID()}`,
      );
      setExports((current) => [result.export, ...current.filter((item) => item.id !== result.export.id)]);
      setExportNotice(
        result.export.status === "ready"
          ? "Clip export is ready. Use Play to open the private playback URL."
          : "Clip export submitted. It will appear as ready after the render sweep finishes.",
      );
    } catch (cause) {
      setExportError(messageFor(cause));
    } finally {
      setExportingId(null);
    }
  }

  async function exportSelected(): Promise<void> {
    if (selected.size === 0 || batchExporting || exportingId !== null) return;
    setBatchExporting(true);
    setExportError(null);
    setExportNotice(null);
    try {
      const result = await exportFootageClipBatch(
        await getAccessToken(),
        projectId,
        footageId,
        {
          proposalIds: [...selected],
          baseTranscriptRevision: transcript.currentRevision,
          framing: "source",
          captions: true,
        },
        `clip-batch-${crypto.randomUUID()}`,
      );
      const created = result.results.flatMap((item) => (item.export ? [item.export] : []));
      setExports((current) => [...created, ...current.filter((item) => !created.some((next) => next.id === item.id))]);
      const failures = result.results.filter((item) => item.error !== undefined);
      setExportNotice(
        `${created.length} clip export${created.length === 1 ? "" : "s"} submitted` +
          (failures.length > 0 ? `; ${failures.length} failed.` : "."),
      );
      if (failures.length > 0) setExportError(failures.map((item) => item.error?.message).filter(Boolean).join(" "));
      setSelected(new Set());
    } catch (cause) {
      setExportError(messageFor(cause));
    } finally {
      setBatchExporting(false);
    }
  }

  async function playExport(record: ClipExportRecord): Promise<void> {
    setExportError(null);
    try {
      const playback = await getFootageClipExportPlayback(await getAccessToken(), projectId, footageId, record.id);
      window.open(playback.url, "_blank", "noopener,noreferrer");
    } catch (cause) {
      setExportError(messageFor(cause));
    }
  }

  async function downloadExportFile(
    record: ClipExportRecord,
    file: "captions.srt" | "manifest.json",
  ): Promise<void> {
    setExportError(null);
    try {
      const token = await getAccessToken();
      const response = await fetch(
        `/api/projects/${projectId}/footage/${footageId}/clip-exports/${record.id}/${file}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!response.ok) throw new Error(`The ${file} download failed (HTTP ${response.status}).`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `clip-${record.id}-${file}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setExportError(messageFor(cause));
    }
  }

  async function propose(): Promise<void> {
    if (generating) return;
    setGenerating(true);
    setError(null);
    setNotice(null);
    const key = retryKey.current ?? `footage-clips-${crypto.randomUUID()}`;
    retryKey.current = key;
    try {
      const result = await proposeFootageClips(
        await getAccessToken(),
        projectId,
        footageId,
        {
          baseRevision: transcript.currentRevision,
          instruction: instruction.trim(),
        },
        key,
      );
      retryKey.current = null;
      setProposals(result.proposals);
      setServerStale(result.stale);
      setNotice(
        result.repairAttempted
          ? `Proposed ${result.proposals.length} clip${result.proposals.length === 1 ? "" : "s"} after one validation repair. These are review suggestions, not edits.`
          : `Proposed ${result.proposals.length} clip${result.proposals.length === 1 ? "" : "s"}. These are review suggestions, not edits.`,
      );
    } catch (cause) {
      const requestError = cause instanceof AiRequestError ? cause : null;
      if (requestError && !shouldKeepProposalKey(requestError)) retryKey.current = null;
      setError(messageFor(cause));
    } finally {
      setGenerating(false);
    }
  }

  const stale =
    serverStale || proposals.some((proposal) => proposal.transcriptRevision !== transcript.currentRevision);

  return (
    <section className="footage-clip-panel" aria-labelledby="footage-clip-heading">
      <div className="footage-clip-heading">
        <div>
          <h4 id="footage-clip-heading">Clip proposals</h4>
          <p className="footage-source-meta">
            Transcript revision {transcript.currentRevision} · {transcript.current.body.cues.length} cues ·{" "}
            {transcript.current.body.durationSeconds.toFixed(1)}s
          </p>
        </div>
        <span className="status">
          {loading ? "Loading" : `${proposals.length} ${proposals.length === 1 ? "proposal" : "proposals"}`}
        </span>
      </div>

      <div className="callout" role="note">
        <strong>Review suggestions, not edits.</strong>
        <p>
          Each range is snapped to transcript cue boundaries and its quote is copied from those cues by the server. The
          warnings below describe cut context only; this is not a virality or performance prediction.
        </p>
      </div>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      {exportError && (
        <p className="alert" role="alert">
          {exportError}
        </p>
      )}
      {exportNotice && <p className="notice" role="status">{exportNotice}</p>}
      {stale && (
        <p className="alert" role="alert">
          A transcript correction changed the current revision after these proposals were made. They still cite their
          original revision; reload the transcript before generating a fresh set.
        </p>
      )}

      <label className="field" htmlFor={`footage-clip-instruction-${transcript.id}`}>
        <span className="field-label">Optional focus</span>
        <input
          id={`footage-clip-instruction-${transcript.id}`}
          value={instruction}
          maxLength={500}
          placeholder="e.g. find a self-contained turning point"
          onChange={(event) => {
            retryKey.current = null;
            setInstruction(event.target.value);
          }}
          disabled={generating}
        />
      </label>

      <div className="button-row">
        <button type="button" onClick={() => void propose()} disabled={generating || loading}>
          {generating ? "Proposing clips…" : "Propose clips"}
        </button>
        <p className="hint">
          Uses Ollama and only the selected transcript revision. It never invents spoken words.
        </p>
      </div>

      {loading && <p className="hint">Loading existing proposals…</p>}
      {!loading && proposals.length === 0 && !error && (
        <p className="empty-state">
          No clip proposals yet. Generate a small set from this transcript revision, then review every range and warning
          before deciding what to use.
        </p>
      )}

      {proposals.length > 0 && (
        <ol className="footage-clip-list">
          {proposals.map((proposal) => (
            <li key={proposal.id} className="footage-clip-card">
              <div className="footage-clip-card-heading">
                <div className="footage-clip-card-title">
                  <input
                    type="checkbox"
                    aria-label={`Select ${proposal.heading} for batch export`}
                    checked={selected.has(proposal.id)}
                    disabled={batchExporting || exportingId !== null || stale}
                    onChange={(event) => {
                      setSelected((current) => {
                        const next = new Set(current);
                        if (event.target.checked) {
                          if (next.size >= 3 && !next.has(proposal.id)) return current;
                          next.add(proposal.id);
                        } else {
                          next.delete(proposal.id);
                        }
                        return next;
                      });
                    }}
                  />
                  <h5>{proposal.heading}</h5>
                </div>
                <div>
                  <p className="footage-source-meta">
                    {formatFootageTime(proposal.startSeconds)} – {formatFootageTime(proposal.endSeconds)} · revision{" "}
                    {proposal.transcriptRevision} · {proposal.modelId}
                  </p>
                </div>
                <span className="status">
                  {proposal.warnings.length} warning{proposal.warnings.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="button-row">
                <button
                  type="button"
                  onClick={() => void exportOne(proposal)}
                  disabled={batchExporting || exportingId !== null || stale}
                >
                  {exportingId === proposal.id ? "Submitting clip…" : "Export reviewed clip"}
                </button>
                <p className="hint">
                  Uses the exact selected cue range, source audio, and burned-in captions. A provider render can take a
                  few minutes.
                </p>
              </div>
              <blockquote className="footage-clip-quote">{proposal.quote}</blockquote>
              <p className="footage-clip-rationale">{proposal.rationale}</p>
              {proposal.warnings.length > 0 && (
                <ul className="footage-clip-warnings" aria-label={`Context warnings for ${proposal.heading}`}>
                  {proposal.warnings.map((warning) => (
                    <li key={`${proposal.id}-${warning.code}`} className={`footage-clip-warning-${warning.severity}`}>
                      <strong>{warning.code}</strong> {warning.message}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}

      {proposals.length > 0 && (
        <div className="button-row footage-clip-batch-row">
          <button
            type="button"
            onClick={() => void exportSelected()}
            disabled={selected.size === 0 || batchExporting || exportingId !== null || stale}
          >
            {batchExporting ? "Submitting batch…" : `Export selected (${selected.size}/3)`}
          </button>
          <button type="button" onClick={() => void loadExports()} disabled={exportsLoading}>
            {exportsLoading ? "Refreshing…" : "Refresh exports"}
          </button>
          <p className="hint">A batch is capped at three proposals and submits them one at a time.</p>
        </div>
      )}

      {(exports.length > 0 || exportsLoading) && (
        <section className="footage-clip-export-panel" aria-labelledby="footage-clip-export-heading">
          <div className="footage-clip-heading">
            <div>
              <h4 id="footage-clip-export-heading">Exported clips</h4>
              <p className="footage-source-meta">
                Rendered clips stay private; playback requests a fresh presigned URL. Pending renders are advanced by the
                server sweep.
              </p>
            </div>
            <span className="status">{exportsLoading ? "Loading" : `${exports.length} exports`}</span>
          </div>
          <ul className="footage-clip-export-list">
            {exports.map((record) => (
              <li key={record.id} className="footage-clip-export-card">
                <div>
                  <strong>Reviewed clip</strong>
                  <p className="footage-source-meta">
                    {formatFootageTime(record.startSeconds)} – {formatFootageTime(record.endSeconds)} ·{" "}
                    {record.framing} · {record.captionsEnabled ? "captions" : "no captions"} · {record.status}
                  </p>
                  {record.failureMessage && <p className="alert">{record.failureMessage}</p>}
                </div>
                {record.status === "ready" && (
                  <div className="button-row">
                    <button type="button" onClick={() => void playExport(record)}>
                      Play clip
                    </button>
                    {record.captionsEnabled && (
                      <button type="button" className="button-secondary button-small" onClick={() => void downloadExportFile(record, "captions.srt")}>
                        SRT
                      </button>
                    )}
                    <button type="button" className="button-secondary button-small" onClick={() => void downloadExportFile(record, "manifest.json")}>
                      Manifest
                    </button>
                  </div>
                )}
                {record.status === "pending" && <span className="status">Rendering</span>}
              </li>
            ))}
          </ul>
          {!exportsLoading && exports.length === 0 && <p className="hint">No clips exported from this transcript yet.</p>}
        </section>
      )}
    </section>
  );
}
