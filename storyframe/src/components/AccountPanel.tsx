import { useState } from "react";
import { ACCOUNT_DELETE_CONFIRMATION } from "../../shared/account-contract";
import { AiRequestError, deleteAccount, downloadAccountExport } from "../api";

interface AccountPanelProps {
  getAccessToken: () => Promise<string>;
  onDeleted: () => void;
  onBusyChange?: (busy: boolean) => void;
}

function messageFor(cause: unknown, fallback: string): string {
  return cause instanceof AiRequestError ? cause.message : fallback;
}

export function AccountPanel({ getAccessToken, onDeleted, onBusyChange }: AccountPanelProps) {
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function exportData() {
    if (exporting || deleting) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      const { blob, filename } = await downloadAccountExport(await getAccessToken());
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNotice("Your account export is downloading. It contains account records and project content, not media bytes.");
    } catch (cause) {
      setError(messageFor(cause, "The account export could not be downloaded."));
    } finally {
      setExporting(false);
      onBusyChange?.(false);
    }
  }

  async function removeAccount() {
    if (deleting || exporting || confirmation !== ACCOUNT_DELETE_CONFIRMATION) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    onBusyChange?.(true);
    try {
      await deleteAccount(await getAccessToken(), confirmation);
      setConfirmation("");
      setConfirming(false);
      onDeleted();
    } catch (cause) {
      setError(messageFor(cause, "The account could not be deleted."));
    } finally {
      setDeleting(false);
      onBusyChange?.(false);
    }
  }

  return (
    <details className="panel account-panel">
      <summary>Account &amp; data</summary>
      <div className="account-panel-body">
        <p className="muted">
          Download a portable JSON copy of your account records and project content, or permanently delete the
          account and its private data.
        </p>

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}

        <div className="account-action">
          <div>
            <h3>Export account data</h3>
            <p className="hint">
              Includes projects, scripts, media metadata, reviews, usage, and team records. Media file bytes are
              omitted; use each project&apos;s backup export for those.
            </p>
          </div>
          <button type="button" className="button-secondary" onClick={() => void exportData()} disabled={exporting || deleting}>
            {exporting ? "Building export..." : "Download my data"}
          </button>
        </div>

        <div className="account-action account-danger">
          <div>
            <h3>Delete account</h3>
            <p className="hint">
              This permanently deletes your projects, media records, comments, API keys, billing subscription
              records, and YouTube connection. Active subscriptions are canceled first. This cannot be undone.
            </p>
            {!confirming ? (
              <button
                type="button"
                className="button-secondary button-danger"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setConfirming(true);
                }}
                disabled={exporting || deleting}
              >
                Delete my account
              </button>
            ) : (
              <div className="account-confirm">
                <label className="field">
                  <span className="field-label">
                    Type <code>{ACCOUNT_DELETE_CONFIRMATION}</code> to confirm
                  </span>
                  <input
                    type="text"
                    value={confirmation}
                    autoComplete="off"
                    onChange={(event) => setConfirmation(event.target.value)}
                    disabled={deleting}
                  />
                </label>
                <div className="button-row">
                  <button
                    type="button"
                    className="button-danger"
                    onClick={() => void removeAccount()}
                    disabled={deleting || confirmation !== ACCOUNT_DELETE_CONFIRMATION}
                  >
                    {deleting ? "Deleting..." : "Permanently delete account"}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => {
                      setConfirming(false);
                      setConfirmation("");
                    }}
                    disabled={deleting}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </details>
  );
}
