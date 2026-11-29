import { useEffect, useState } from "react";
import type { LongFormPlan } from "../../shared/longform-contract";
import type { ProjectRecord } from "../../shared/project-contract";
import {
  AiRequestError,
  approveLongFormOutline,
  assembleLongFormPlan,
  generateLongFormChapter,
  getLongFormPlan,
  planLongFormProject,
  reviewLongFormChapter,
} from "../api";

interface LongFormPanelProps {
  project: ProjectRecord;
  dirty: boolean;
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
}

function messageFor(cause: unknown): string {
  if (cause instanceof AiRequestError) return `${cause.code}: ${cause.message}`;
  return cause instanceof Error ? cause.message : "The request could not be completed.";
}

/** Phase 18 fake long-form chapter workflow. No model or render provider is called. */
export function LongFormPanel({ project, dirty, getAccessToken, onBusyChange }: LongFormPanelProps) {
  const [plan, setPlan] = useState<LongFormPlan | null>(null);
  const [chapterCount, setChapterCount] = useState(4);
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(240);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const loaded = await getLongFormPlan(await getAccessToken(), project.id);
        if (!cancelled) setPlan(loaded);
      } catch (cause) {
        if (!cancelled) setError(messageFor(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getAccessToken, project.id, project.version]);

  useEffect(() => {
    onBusyChange?.(working);
  }, [onBusyChange, working]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  async function run(action: () => Promise<LongFormPlan>, success: string): Promise<void> {
    if (working || dirty) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      setPlan(await action());
      setNotice(success);
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setWorking(false);
    }
  }

  function buildPlan(): void {
    void run(
      async () =>
        planLongFormProject(await getAccessToken(), project.id, {
          projectVersion: project.version,
          chapterCount,
          targetDurationSeconds,
        }),
      "Built a new fake chapter outline against the saved project version.",
    );
  }

  function approve(): void {
    if (!plan) return;
    void run(
      async () => approveLongFormOutline(await getAccessToken(), project.id, plan.version),
      "Outline approved. Chapters can now be generated one at a time.",
    );
  }

  function generate(chapterId: string): void {
    if (!plan) return;
    void run(
      async () => generateLongFormChapter(await getAccessToken(), project.id, chapterId, plan.version),
      "Generated the fake chapter script and scene drafts locally.",
    );
  }

  function review(chapterId: string): void {
    if (!plan) return;
    void run(
      async () => reviewLongFormChapter(await getAccessToken(), project.id, chapterId, plan.version),
      "Chapter reviewed. Assembly stays blocked until every chapter is reviewed.",
    );
  }

  function assemble(): void {
    if (!plan) return;
    void run(
      async () => assembleLongFormPlan(await getAccessToken(), project.id, plan.version),
      "Assembled the fake manifest. No video was rendered.",
    );
  }

  const allReviewed = Boolean(
    plan &&
      plan.chapters.length > 0 &&
      plan.chapters.every((chapter) => chapter.status === "scripted" && chapter.reviewed),
  );

  return (
    <section className="panel" aria-labelledby="longform-heading">
      <div className="longform-heading">
        <div>
          <p className="eyebrow">Phase 18 · fake production</p>
          <h3 id="longform-heading">Long-form chapters</h3>
        </div>
        <span className="badge">Local fake</span>
      </div>
      <p className="hint">
        Build a 3–5 minute chapter outline, approve it, generate each chapter, and assemble a reproducible fake
        manifest. Nothing is sent to an AI or render provider, and no video file is produced.
      </p>

      {dirty && (
        <div className="alert" role="alert">
          <strong>UNSAVED_PROJECT</strong>
          <p>Save the project first so the plan is pinned to the version you are looking at.</p>
        </div>
      )}
      {error && (
        <div className="alert" role="alert">
          <strong>LONG_FORM_ERROR</strong>
          <p>{error}</p>
        </div>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <div className="longform-controls">
        <label>
          <span className="field-label">Chapters</span>
          <select
            value={chapterCount}
            onChange={(event) => setChapterCount(Number(event.target.value))}
            disabled={working}
          >
            {[3, 4, 5, 6, 7, 8].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="field-label">Total length</span>
          <select
            value={targetDurationSeconds}
            onChange={(event) => setTargetDurationSeconds(Number(event.target.value))}
            disabled={working}
          >
            <option value={180}>3 minutes</option>
            <option value={240}>4 minutes</option>
            <option value={300}>5 minutes</option>
          </select>
        </label>
        <button type="button" onClick={buildPlan} disabled={working || dirty}>
          {working ? "Working..." : plan ? "Rebuild fake outline" : "Build fake outline"}
        </button>
      </div>

      {loading && <p className="hint">Loading the saved long-form plan...</p>}

      {!loading && !plan && <p className="hint">No long-form plan exists for this project yet.</p>}

      {plan && (
        <div className="longform-plan">
          <div className="longform-summary">
            <span className="badge">{plan.status}</span>
            <span className="hint">
              Plan v{plan.version} · project v{plan.projectVersion} · {plan.totalDurationSeconds}s
            </span>
          </div>
          <p>{plan.outline}</p>
          <p className="hint">
            <strong>Continuity:</strong> {plan.continuityNotes}
          </p>

          {plan.stale && (
            <div className="alert" role="alert">
              <strong>LONG_FORM_STALE</strong>
              <p>The project changed after this plan was built. Rebuild the outline before approving or generating.</p>
            </div>
          )}

          {!plan.outlineApproved && (
            <button
              type="button"
              className="button-secondary"
              onClick={approve}
              disabled={working || dirty || plan.stale}
            >
              Approve outline
            </button>
          )}

          <ol className="longform-chapters">
            {plan.chapters.map((chapter) => (
              <li key={chapter.id} className="longform-chapter">
                <div className="longform-chapter-heading">
                  <strong>{chapter.title}</strong>
                  <span className="badge">{chapter.reviewed ? "reviewed" : chapter.status}</span>
                </div>
                <p className="hint">
                  {chapter.summary} · target {chapter.targetDurationSeconds}s
                </p>
                {chapter.status === "planned" ? (
                  <button
                    type="button"
                    className="button-secondary button-small"
                    onClick={() => generate(chapter.id)}
                    disabled={working || dirty || plan.stale || !plan.outlineApproved}
                  >
                    Generate fake chapter
                  </button>
                ) : (
                  <>
                    <details>
                      <summary>Fake script and {chapter.scenes.length} scene drafts</summary>
                      <pre className="longform-script">{chapter.script}</pre>
                      <ul>
                        {chapter.scenes.map((scene) => (
                          <li key={scene.heading}>
                            <strong>{scene.heading}</strong> · {scene.durationSeconds}s
                            <br />
                            <span className="hint">{scene.visualDirection}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                    {!chapter.reviewed && (
                      <button
                        type="button"
                        className="button-secondary button-small"
                        onClick={() => review(chapter.id)}
                        disabled={working || dirty || plan.stale}
                      >
                        Mark chapter reviewed
                      </button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ol>

          <div className="button-row">
            <button
              type="button"
              onClick={assemble}
              disabled={working || dirty || plan.stale || !allReviewed || plan.status === "assembled"}
            >
              {plan.status === "assembled" ? "Fake cut assembled" : "Assemble fake cut"}
            </button>
          </div>

          {plan.status === "assembled" && (
            <p className="notice" role="status">
              Fake assembly complete at {plan.assembledAt}. Manifest <code>{plan.manifestHash?.slice(0, 16)}…</code>.
              No video was rendered.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
