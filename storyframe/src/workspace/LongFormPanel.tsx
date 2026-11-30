import { useEffect, useState } from "react";
import type {
  LongFormEntitlement,
  LongFormEntitlementResponse,
  LongFormPlan,
} from "../../shared/longform-contract";
import type { ProjectRecord } from "../../shared/project-contract";
import {
  AiRequestError,
  approveLongFormOutline,
  assembleLongFormPlan,
  generateLongFormChapter,
  getLongFormEntitlement,
  getLongFormPlan,
  planLongFormProject,
  reviewLongFormChapter,
} from "../api";

interface LongFormPanelProps {
  project: ProjectRecord;
  dirty: boolean;
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
  onOpenBilling?: () => void;
}

function messageFor(cause: unknown): string {
  if (cause instanceof AiRequestError) return `${cause.code}: ${cause.message}`;
  return cause instanceof Error ? cause.message : "The request could not be completed.";
}

interface BillingNotice {
  title: string;
  detail: string;
  memberHint: string;
}

function billingNoticeFor(
  entitlement: LongFormEntitlement | null,
  callerOwnsProject: boolean,
): BillingNotice | null {
  if (!entitlement || entitlement.allowed) return null;
  if (entitlement.reason === "creator") {
    return {
      title: "Pro or Studio required",
      detail: callerOwnsProject
        ? "Long-form production is available on Pro and Studio. Your Creator plan cannot build, generate, or assemble long-form chapters, even when render credits remain."
        : "This project is covered by the owner's Creator plan, which does not include long-form production. A member's own plan does not change this project's entitlement.",
      memberHint: "Ask the project owner to upgrade to Pro or Studio.",
    };
  }
  if (entitlement.reason === "past_due") {
    return {
      title: "Payment required",
      detail: "The project owner's subscription has a failed payment, so long-form production is paused.",
      memberHint: "Ask the project owner to resolve the workspace billing.",
    };
  }
  if (entitlement.reason === "inactive") {
    return {
      title: "Subscription inactive",
      detail: "The project owner's subscription is not active, so long-form production is paused.",
      memberHint: "Ask the project owner to choose an active plan.",
    };
  }
  return null;
}

/** Phase 18 long-form chapter workflow. Fake plans are labeled from plan.demo. */
export function LongFormPanel({
  project,
  dirty,
  getAccessToken,
  onBusyChange,
  onOpenBilling,
}: LongFormPanelProps) {
  const [plan, setPlan] = useState<LongFormPlan | null>(null);
  const [chapterCount, setChapterCount] = useState(4);
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(240);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [entitlementView, setEntitlementView] = useState<LongFormEntitlementResponse | null>(null);
  const [entitlementLoading, setEntitlementLoading] = useState(true);
  const [entitlementError, setEntitlementError] = useState<string | null>(null);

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
    let cancelled = false;
    setEntitlementLoading(true);
    void (async () => {
      try {
        const loaded = await getLongFormEntitlement(await getAccessToken(), project.id);
        if (!cancelled) {
          setEntitlementView(loaded);
          setEntitlementError(null);
        }
      } catch (cause) {
        if (!cancelled) setEntitlementError(messageFor(cause));
      } finally {
        if (!cancelled) setEntitlementLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getAccessToken, project.id]);

  useEffect(() => {
    onBusyChange?.(working);
  }, [onBusyChange, working]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  async function run(
    action: () => Promise<LongFormPlan>,
    success: (next: LongFormPlan) => string,
  ): Promise<void> {
    if (working || dirty || actionsBlocked) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const next = await action();
      setPlan(next);
      setNotice(success(next));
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
      (next) =>
        next.demo
          ? "Built a new fake chapter outline against the saved project version."
          : "Built a new chapter outline with the configured planning model.",
    );
  }

  function approve(): void {
    if (!plan) return;
    void run(
      async () => approveLongFormOutline(await getAccessToken(), project.id, plan.version),
      () => "Outline approved. Chapters can now be generated one at a time.",
    );
  }

  function generate(chapterId: string): void {
    if (!plan) return;
    void run(
      async () => generateLongFormChapter(await getAccessToken(), project.id, chapterId, plan.version),
      (next) =>
        next.demo
          ? "Generated the fake chapter script and scene drafts locally."
          : "Generated the chapter script and scene drafts with the configured planning model.",
    );
  }

  function review(chapterId: string): void {
    if (!plan) return;
    void run(
      async () => reviewLongFormChapter(await getAccessToken(), project.id, chapterId, plan.version),
      () => "Chapter reviewed. Assembly stays blocked until every chapter is reviewed.",
    );
  }

  function assemble(): void {
    if (!plan) return;
    void run(
      async () => assembleLongFormPlan(await getAccessToken(), project.id, plan.version),
      (next) =>
        next.demo
          ? "Assembled the fake manifest. No video was rendered."
          : "Submitted narration and the render. Refresh the plan to follow render status.",
    );
  }

  // The server resolves the project owner's plan, not the caller's. Mirror
  // that projection so a member sees the workspace's entitlement, not their
  // own subscription.
  const entitlement = entitlementView?.entitlement ?? null;
  const callerOwnsProject = entitlementView?.callerOwnsProject === true;
  const actionsBlocked = entitlementLoading || entitlement?.allowed === false;
  const billingNotice = billingNoticeFor(entitlement, callerOwnsProject);

  const allReviewed = Boolean(
    plan &&
      plan.chapters.length > 0 &&
      plan.chapters.every((chapter) => chapter.status === "scripted" && chapter.reviewed),
  );

  return (
    <section className="panel" aria-labelledby="longform-heading">
      <div className="longform-heading">
        <div>
          <p className="eyebrow">Phase 18 · long-form production</p>
          <h3 id="longform-heading">Long-form chapters</h3>
        </div>
        {plan && <span className="badge">{plan.demo ? "Local fake" : "Real provider"}</span>}
      </div>
      <p className="hint">
        {plan?.demo
          ? "This saved plan is deterministic fake content: no model, narration, or render provider was called."
          : "Build a 3–5 minute chapter outline, approve it, generate each chapter, and assemble the narrated render. The server's configured planning, narration, and render providers are used; tests run the deterministic fake."}
      </p>

      {entitlementLoading && <p className="hint">Checking the project owner's plan...</p>}
      {entitlementError && (
        <p className="hint">
          Could not check the project owner's plan ({entitlementError}). The server will still enforce its
          billing rules.
        </p>
      )}
      {billingNotice && (
        <div className="alert" role="alert">
          <strong>{billingNotice.title}</strong>
          <p>{billingNotice.detail}</p>
          {callerOwnsProject ? (
            onOpenBilling && (
              <div className="button-row">
                <button type="button" className="button-small" onClick={onOpenBilling} disabled={dirty}>
                  View plans &amp; billing
                </button>
                {dirty && <span className="hint">Save the project first.</span>}
              </div>
            )
          ) : (
            <p className="hint">{billingNotice.memberHint}</p>
          )}
        </div>
      )}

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
            disabled={working || actionsBlocked}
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
            disabled={working || actionsBlocked}
          >
            <option value={180}>3 minutes</option>
            <option value={240}>4 minutes</option>
            <option value={300}>5 minutes</option>
          </select>
        </label>
        <button type="button" onClick={buildPlan} disabled={working || dirty || actionsBlocked}>
          {working ? "Working..." : plan ? "Rebuild outline" : "Build outline"}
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
              disabled={working || dirty || plan.stale || actionsBlocked}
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
                    disabled={working || dirty || plan.stale || !plan.outlineApproved || actionsBlocked}
                  >
                    Generate chapter
                  </button>
                ) : (
                  <>
                    <details>
                      <summary>
                        {plan.demo ? "Fake" : "Chapter"} script and {chapter.scenes.length} scene drafts
                      </summary>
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
                        disabled={working || dirty || plan.stale || actionsBlocked}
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
              disabled={
                working || dirty || plan.stale || !allReviewed || plan.status === "assembled" || actionsBlocked
              }
            >
              {plan.status === "assembled"
                ? plan.demo
                  ? "Fake cut assembled"
                  : "Cut assembled"
                : "Assemble cut"}
            </button>
          </div>

          {plan.status === "assembled" && (
            <p className="notice" role="status">
              {plan.demo ? "Fake assembly" : "Assembly"} complete at {plan.assembledAt}. Manifest{" "}
              <code>{plan.manifestHash?.slice(0, 16)}…</code>.{" "}
              {plan.demo
                ? "No video was rendered."
                : plan.narration
                  ? "Narration and a render export were requested."
                  : "No narration or render is attached yet."}
            </p>
          )}

          {plan.narration && (
            <p className="hint">
              <strong>Narration:</strong> {plan.narration.durationSeconds.toFixed(1)}s ·{" "}
              {plan.narration.voiceModel} · {plan.narration.characters} characters · $
              {plan.narration.costUsd.toFixed(4)}
            </p>
          )}
          {plan.render && (
            <p className="hint">
              <strong>Render:</strong> {plan.render.status}
              {plan.render.failureCode ? ` (${plan.render.failureCode})` : ""}
              {plan.render.failureMessage ? ` — ${plan.render.failureMessage}` : ""}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
