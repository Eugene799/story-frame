import { useEffect, useState } from "react";
import type { ProjectApproval, ProjectApprovalState, ProjectComment } from "../../shared/studio-contract";
import type { ProjectRecord } from "../../shared/project-contract";
import {
  AiRequestError,
  addProjectComment,
  approveProject,
  getProjectApprovalState,
  listProjectComments,
} from "../api";

interface ReviewPanelProps {
  project: ProjectRecord;
  dirty: boolean;
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
}

function toError(cause: unknown): AiRequestError {
  if (cause instanceof AiRequestError) return cause;
  return new AiRequestError(
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : "The review request could not be completed.",
    0,
  );
}

export function ReviewPanel({ project, dirty, getAccessToken, onBusyChange }: ReviewPanelProps) {
  const [comments, setComments] = useState<ProjectComment[]>([]);
  const [approval, setApproval] = useState<ProjectApprovalState | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AiRequestError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      await work();
    } catch (cause) {
      setError(toError(cause));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  async function load() {
    await run(async () => {
      const token = await getAccessToken();
      const [nextComments, nextApproval] = await Promise.all([
        listProjectComments(token, project.id),
        getProjectApprovalState(token, project.id),
      ]);
      setComments(nextComments);
      setApproval(nextApproval);
    });
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = await getAccessToken();
        const [nextComments, nextApproval] = await Promise.all([
          listProjectComments(token, project.id),
          getProjectApprovalState(token, project.id),
        ]);
        if (!active) return;
        setComments(nextComments);
        setApproval(nextApproval);
      } catch (cause) {
        if (active) setError(toError(cause));
      }
    })();
    return () => {
      active = false;
    };
    // Reload only when the saved project changes; comments are explicit refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, project.version]);

  async function submitComment() {
    const trimmed = body.trim();
    if (!trimmed) return;
    await run(async () => {
      const created = await addProjectComment(await getAccessToken(), project.id, trimmed);
      setComments((current) => [...current, created]);
      setBody("");
      setNotice("Comment added to this project.");
    });
  }

  async function approveCurrent() {
    if (!approval || dirty) return;
    await run(async () => {
      const saved: ProjectApproval = await approveProject(
        await getAccessToken(),
        project.id,
        approval.currentFingerprint,
      );
      setApproval({ ...approval, approval: saved });
      setNotice("Approved this exact project version. Editing the project makes the approval stale.");
    });
  }

  const approvalCurrent =
    Boolean(approval?.approval) && approval?.approval?.fingerprint === approval?.currentFingerprint;

  return (
    <section className="panel" aria-labelledby="review-heading">
      <p className="eyebrow">Phase 16B · collaboration</p>
      <h3 id="review-heading">Team review</h3>
      <p className="hint">
        Comments and approvals are stored server-side in the local fake studio store. An approval is bound to the
        exact saved project fingerprint; changing the project makes it stale. Comments never edit the project.
      </p>

      {error && (
        <div className="alert" role="alert">
          <strong>{error.code}</strong>
          <p>{error.message}</p>
        </div>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <div className="review-approval">
        <h4>Approval</h4>
        {!approval && <p className="muted">Loading approval state...</p>}
        {approval && (
          <>
            <p className="hint">
              Current content fingerprint: <code>{approval.currentFingerprint.slice(0, 16)}…</code>
            </p>
            <p className="hint">
              {approval.approval
                ? approvalCurrent
                  ? `Approved ${new Date(approval.approval.approvedAt).toLocaleString()}.`
                  : `Approval is stale: it was recorded for ${approval.approval.fingerprint.slice(0, 16)}…`
                : "Not approved."}
            </p>
            {dirty && <p className="hint">Save the project first; the approval must match the saved version.</p>}
            <button
              type="button"
              className="button-small"
              onClick={() => void approveCurrent()}
              disabled={busy || dirty || approvalCurrent}
            >
              {approvalCurrent ? "Approved" : busy ? "Approving..." : "Approve current version"}
            </button>
          </>
        )}
      </div>

      <div className="review-comments">
        <div className="panel-heading">
          <h4>Comments</h4>
          <button type="button" className="button-secondary button-small" onClick={() => void load()} disabled={busy}>
            Refresh
          </button>
        </div>
        <label className="field">
          <span className="field-label">Add a review note</span>
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={4000}
            rows={4}
            placeholder="What should the editor change or check?"
          />
        </label>
        <button type="button" onClick={() => void submitComment()} disabled={busy || !body.trim()}>
          {busy ? "Working..." : "Add comment"}
        </button>

        <div className="studio-list">
          {comments.map((comment) => (
            <article className="source-card" key={comment.id}>
              <div className="panel-heading">
                <strong>{comment.authorRole}</strong>
                <span className="hint">{new Date(comment.createdAt).toLocaleString()}</span>
              </div>
              <p>{comment.body}</p>
              <p className="hint">
                Content {comment.fingerprint.slice(0, 12)}… · {comment.reviewStatus}
              </p>
            </article>
          ))}
          {comments.length === 0 && <p className="empty-state">No review comments yet.</p>}
        </div>
      </div>
    </section>
  );
}
