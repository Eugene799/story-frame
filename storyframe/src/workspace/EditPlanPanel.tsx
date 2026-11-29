import { useState } from "react";
import type { EditCommand, EditPlan } from "../../shared/edit-plan-contract";
import type { ProjectRecord } from "../../shared/project-contract";
import { AiRequestError, applyEditPlan, discardEditPlan, proposeEditPlan } from "../api";

interface EditPlanPanelProps {
  project: ProjectRecord;
  dirty: boolean;
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
  onApplied: (project: ProjectRecord, undoRevision: number) => void;
}

type DraftKind = EditCommand["type"];

const COMMANDS: { value: DraftKind; label: string }[] = [
  { value: "rewrite_hook", label: "Rewrite only the hook" },
  { value: "keep_visuals_change_narration", label: "Change narration, keep visuals" },
  { value: "rewrite_scene_narration", label: "Rewrite one scene's narration" },
  { value: "adjust_scene_duration", label: "Adjust one scene's duration" },
  { value: "replace_scene_image", label: "Replace one scene's image" },
  { value: "update_cta", label: "Adjust the ad CTA" },
];

function messageFor(cause: unknown): string {
  if (cause instanceof AiRequestError) return `${cause.code}: ${cause.message}`;
  return cause instanceof Error ? cause.message : "The request could not be completed.";
}

export function EditPlanPanel({ project, dirty, getAccessToken, onBusyChange, onApplied }: EditPlanPanelProps) {
  const [kind, setKind] = useState<DraftKind>("rewrite_hook");
  const [sceneId, setSceneId] = useState(project.document.scenes[0]?.id ?? "");
  const [text, setText] = useState("");
  const [duration, setDuration] = useState(8);
  const [mediaId, setMediaId] = useState("");
  const [commands, setCommands] = useState<EditCommand[]>([]);
  const [plan, setPlan] = useState<EditPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const scene = project.document.scenes.find((item) => item.id === sceneId);
  const needsScene = kind !== "rewrite_hook" && kind !== "update_cta";

  function setWorking(next: boolean): void {
    setBusy(next);
    onBusyChange?.(next);
  }

  function addCommand(): void {
    setError(null);
    setNotice(null);
    setPlan(null);
    if (needsScene && !scene) {
      setError("Choose a scene for this command.");
      return;
    }
    try {
      let command: EditCommand;
      if (kind === "rewrite_hook") {
        command = { type: "rewrite_hook", narration: text.trim() };
      } else if (kind === "keep_visuals_change_narration") {
        command = { type: "keep_visuals_change_narration", sceneId, narration: text.trim() };
      } else if (kind === "rewrite_scene_narration") {
        command = { type: "rewrite_scene_narration", sceneId, narration: text.trim() };
      } else if (kind === "adjust_scene_duration") {
        command = { type: "adjust_scene_duration", sceneId, durationSeconds: duration };
      } else if (kind === "replace_scene_image") {
        command = { type: "replace_scene_image", sceneId, mediaId: mediaId.trim() };
      } else {
        command = { type: "update_cta", cta: text.trim() };
      }
      if (command.type !== "adjust_scene_duration" && command.type !== "replace_scene_image" && !text.trim()) {
        setError("Enter the replacement text before adding this command.");
        return;
      }
      if (commands.length >= 12) {
        setError("A plan can hold at most 12 commands.");
        return;
      }
      setCommands([...commands, command]);
      setText("");
      setMediaId("");
    } catch {
      setError("The command could not be built.");
    }
  }

  async function preview(): Promise<void> {
    if (commands.length === 0 || busy) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      setPlan(await proposeEditPlan(await getAccessToken(), project.id, { version: project.version, commands }));
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setWorking(false);
    }
  }

  async function apply(): Promise<void> {
    if (!plan || busy) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const result = await applyEditPlan(await getAccessToken(), project.id, plan.id, {
        version: plan.baseVersion,
        fingerprint: plan.baseFingerprint,
      });
      const applied = result.project as ProjectRecord;
      setNotice(`Applied plan. Undo by restoring revision ${result.undoRevision}.`);
      setPlan(null);
      setCommands([]);
      onApplied(applied, result.undoRevision);
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setWorking(false);
    }
  }

  async function discard(): Promise<void> {
    if (!plan || busy) return;
    setWorking(true);
    try {
      await discardEditPlan(await getAccessToken(), project.id, plan.id);
      setPlan(null);
      setNotice("Plan discarded; the project was not changed.");
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="panel editor-panel" aria-labelledby="edit-plan-heading">
      <div className="panel-heading">
        <div>
          <h2 id="edit-plan-heading">Scoped edit</h2>
          <p className="hint">
            Build a validated plan first. The server derives the affected components, locks, timing, provider work,
            cost, and a one-revision undo point before any save.
          </p>
        </div>
        <span className="status">Phase 13</span>
      </div>

      {error && <p className="alert" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {dirty && (
        <p className="alert" role="alert">
          Save or discard the current draft before planning a scoped edit. A plan always targets the saved version so
          unsaved changes cannot be overwritten silently.
        </p>
      )}

      <div className="edit-plan-builder">
        <label className="field">
          <span className="field-label">Command</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as DraftKind)} disabled={busy}>
            {COMMANDS.map((item) => (
              <option key={item.value} value={item.value} disabled={item.value === "update_cta" && !project.document.productAd}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        {needsScene && (
          <label className="field">
            <span className="field-label">Scene</span>
            <select value={sceneId} onChange={(event) => setSceneId(event.target.value)} disabled={busy}>
              {project.document.scenes.map((item) => (
                <option key={item.id} value={item.id}>{item.heading}</option>
              ))}
            </select>
          </label>
        )}

        {kind === "adjust_scene_duration" ? (
          <label className="field">
            <span className="field-label">Duration in seconds</span>
            <input
              type="number"
              min={1}
              max={600}
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
              disabled={busy}
            />
          </label>
        ) : kind === "replace_scene_image" ? (
          <label className="field">
            <span className="field-label">Ready image media id</span>
            <input value={mediaId} onChange={(event) => setMediaId(event.target.value)} disabled={busy} />
          </label>
        ) : (
          <label className="field">
            <span className="field-label">{kind === "update_cta" ? "CTA" : "Replacement narration"}</span>
            {kind === "update_cta" ? (
              <input
                value={text}
                maxLength={120}
                onChange={(event) => setText(event.target.value)}
                disabled={busy}
              />
            ) : (
              <textarea
                value={text}
                maxLength={4_000}
                rows={3}
                onChange={(event) => setText(event.target.value)}
                disabled={busy}
              />
            )}
          </label>
        )}

        <div className="button-row">
          <button type="button" onClick={addCommand} disabled={busy || dirty}>Add to plan</button>
          <p className="hint">Only allowlisted commands are accepted; model output never writes directly.</p>
        </div>
      </div>

      {commands.length > 0 && (
        <div className="edit-plan-commands">
          <h3>Pending commands ({commands.length}/12)</h3>
          <ol>
            {commands.map((command, index) => (
              <li key={`${command.type}-${index}`}>
                <code>{command.type}</code>
                <span>
                  {command.type === "rewrite_hook" || command.type === "update_cta"
                    ? ""
                    : command.type === "adjust_scene_duration"
                      ? ` · ${command.sceneId.slice(0, 8)} · ${command.durationSeconds}s`
                      : command.type === "replace_scene_image"
                        ? ` · ${command.sceneId.slice(0, 8)} · ${command.mediaId.slice(0, 8)}`
                        : ` · ${command.sceneId.slice(0, 8)} · ${command.narration.slice(0, 60)}`}
                </span>
                <button
                  type="button"
                  className="button-secondary button-small"
                  onClick={() => {
                    setCommands(commands.filter((_, item) => item !== index));
                    setPlan(null);
                  }}
                  disabled={busy}
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => void preview()} disabled={busy || dirty}>
            {busy && !plan ? "Checking plan…" : "Preview validated plan"}
          </button>
        </div>
      )}

      {plan && (
        <div className="edit-plan-preview">
          <div className="panel-heading">
            <h3>Plan for version {plan.baseVersion}</h3>
            <span className={plan.canApply ? "status" : "status status-warning"}>
              {plan.canApply ? "Ready to apply" : `${plan.lockConflicts.length} lock conflict(s)`}
            </span>
          </div>
          <p className="hint">
            Expires {new Date(plan.expiresAt).toLocaleTimeString()}. Undo point: revision {plan.undoRevision}.
          </p>
          {plan.lockConflicts.length > 0 && (
            <ul className="footage-clip-warnings" aria-label="Lock conflicts">
              {plan.lockConflicts.map((conflict) => (
                <li key={`${conflict.sceneId}-${conflict.component}`} className="footage-clip-warning-warning">
                  <strong>{conflict.component}</strong> {conflict.message}
                </li>
              ))}
            </ul>
          )}
          <dl className="edit-plan-facts">
            <dt>Affected</dt>
            <dd>{plan.affectedComponents.join(", ") || "None"}</dd>
            <dt>Preserved</dt>
            <dd>{plan.preservedComponents.slice(0, 8).join(", ")}{plan.preservedComponents.length > 8 ? ` +${plan.preservedComponents.length - 8} more` : ""}</dd>
            <dt>Timing</dt>
            <dd>
              {plan.timingChanges.length === 0
                ? "No duration changes"
                : plan.timingChanges.map((change) => `${change.sceneHeading}: ${change.deltaSeconds > 0 ? "+" : ""}${change.deltaSeconds}s`).join("; ")}
            </dd>
            <dt>Provider work</dt>
            <dd>
              {plan.providerJobs.length === 0
                ? "No provider job is required"
                : plan.providerJobs.map((job) => `${job.kind} (${job.provider})`).join(", ")}
            </dd>
            <dt>Estimated cost</dt>
            <dd>
              {plan.estimatedCosts.length === 0
                ? "No priced work"
                : plan.estimatedCosts.map((cost) => `${cost.amount} ${cost.currency}`).join(", ")}
            </dd>
          </dl>
          <div className="button-row">
            <button type="button" onClick={() => void apply()} disabled={!plan.canApply || busy || dirty}>
              {busy ? "Applying…" : "Apply this plan"}
            </button>
            <button type="button" className="button-secondary" onClick={() => void discard()} disabled={busy}>
              Discard plan
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
