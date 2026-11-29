import { useEffect, useMemo, useState } from "react";
import type { ProjectRecord, ProjectSummary } from "../../shared/project-contract";
import type {
  BackupBundle,
  BrandRecipe,
  DiscoveryFormat,
  DiscoveryIdea,
  DiscoveryPreferences,
  DiscoveryStateResponse,
  FormatPlan,
  LanguageVariant,
  Publication,
  PublishingAccount,
  StudioTemplate,
} from "../../shared/studio-contract";
import {
  AiRequestError,
  applyStudioTemplate,
  confirmPublication,
  connectFakePublishingAccount,
  createBrandRecipe,
  createLanguageVariant,
  createProjectFromDiscoveryIdea,
  createStudioTemplate,
  draftPublication,
  exportProjectBackup,
  feedbackDiscoveryIdea,
  getDiscovery,
  getSavedIdeas,
  importProjectBackup,
  listBrandRecipes,
  listProjects,
  listPublishingAccounts,
  listStudioTemplates,
  planProjectFormat,
  putDiscoveryPreferences,
  refreshDiscovery,
  replaceDiscoveryIdea,
} from "../api";

interface StudioPanelProps {
  getAccessToken: () => Promise<string>;
  onBusyChange?: (busy: boolean) => void;
  onProjectCreated?: (project: ProjectRecord) => void;
}

type Tab = "discover" | "brands" | "project" | "publishing" | "templates";

const EMPTY_PREFERENCES: DiscoveryPreferences = {
  niche: "",
  subniches: [],
  audience: "",
  region: "US",
  language: "en",
  platforms: ["youtube"],
  contentGoal: "educate",
  tone: "clear",
  shortFormDurationSeconds: 45,
  longFormDurationSeconds: 600,
  avoidTopics: [],
};

function toError(cause: unknown): AiRequestError {
  if (cause instanceof AiRequestError) return cause;
  return new AiRequestError(
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : "The studio request could not be completed.",
    0,
  );
}

function seconds(idea: DiscoveryIdea): string {
  if (idea.format === "short") return `${idea.durationSeconds}s`;
  return `${Math.round(idea.durationSeconds / 60)} min`;
}

export function StudioPanel({ getAccessToken, onBusyChange, onProjectCreated }: StudioPanelProps) {
  const [tab, setTab] = useState<Tab>("discover");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [error, setError] = useState<AiRequestError | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [discovery, setDiscovery] = useState<DiscoveryStateResponse | null>(null);
  const [savedIdeas, setSavedIdeas] = useState<DiscoveryIdea[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  const [format, setFormat] = useState<DiscoveryFormat>("short");
  const [editingPreferences, setEditingPreferences] = useState(false);
  const [preferences, setPreferences] = useState<DiscoveryPreferences>(EMPTY_PREFERENCES);

  const [brands, setBrands] = useState<BrandRecipe[]>([]);
  const [brandName, setBrandName] = useState("House style");
  const [brandAccent, setBrandAccent] = useState("#ff9900");

  const [formatPlan, setFormatPlan] = useState<FormatPlan | null>(null);
  const [languageVariant, setLanguageVariant] = useState<LanguageVariant | null>(null);
  const [language, setLanguage] = useState("es");
  const [backup, setBackup] = useState<BackupBundle | null>(null);
  const [backupText, setBackupText] = useState("");

  const [accounts, setAccounts] = useState<PublishingAccount[]>([]);
  const [accountName, setAccountName] = useState("Fake channel");
  const [publication, setPublication] = useState<Publication | null>(null);
  const [publishTitle, setPublishTitle] = useState("New video");
  const [visibility, setVisibility] = useState<"private" | "unlisted" | "public">("private");
  const [scheduledAt, setScheduledAt] = useState("2027-01-01T12:00:00.000Z");

  const [templates, setTemplates] = useState<StudioTemplate[]>([]);
  const [templateName, setTemplateName] = useState("Reusable opening");

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  async function withBusy(work: () => Promise<void>) {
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

  async function loadDiscovery(nextFormat = format) {
    const token = await getAccessToken();
    const state = await getDiscovery(token, nextFormat);
    setDiscovery(state);
    if (state.preferences) setPreferences(state.preferences);
    if (!state.preferences) setEditingPreferences(true);
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = await getAccessToken();
        const [list, state] = await Promise.all([listProjects(token), getDiscovery(token, "short")]);
        if (!active) return;
        setProjects(list);
        setSelectedProjectId((current) => current || list[0]?.id || "");
        setDiscovery(state);
        if (state.preferences) setPreferences(state.preferences);
        else setEditingPreferences(true);
      } catch (cause) {
        if (active) setError(toError(cause));
      }
    })();
    return () => {
      active = false;
    };
    // The panel loads once; later refreshes follow explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function switchFormat(next: DiscoveryFormat) {
    setFormat(next);
    await withBusy(async () => loadDiscovery(next));
  }

  async function savePreferences() {
    await withBusy(async () => {
      const token = await getAccessToken();
      await putDiscoveryPreferences(token, preferences);
      await loadDiscovery();
      setEditingPreferences(false);
      setNotice("Preferences saved. Pending cards from the previous niche are invalidated; saved ideas remain.");
    });
  }

  async function loadSaved() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setSavedIdeas(await getSavedIdeas(token));
      setShowSaved(true);
    });
  }

  async function refreshCards() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const state = await refreshDiscovery(token, format);
      setDiscovery(state);
      setNotice("New ideas generated from the same demo evidence. Saved ideas remain in your account.");
    });
  }

  async function handleFeedback(idea: DiscoveryIdea, action: "save" | "not_relevant") {
    await withBusy(async () => {
      const token = await getAccessToken();
      await feedbackDiscoveryIdea(token, idea.id, { action });
      await loadDiscovery();
    });
  }

  async function handleReplace(idea: DiscoveryIdea) {
    await withBusy(async () => {
      const token = await getAccessToken();
      await replaceDiscoveryIdea(token, idea.id);
      await loadDiscovery();
    });
  }

  async function handleCreateProject(idea: DiscoveryIdea) {
    await withBusy(async () => {
      const token = await getAccessToken();
      const created = await createProjectFromDiscoveryIdea(token, idea.id);
      setNotice(`Created "${created.project.title}". No image, narration, or render job was started.`);
      onProjectCreated?.(created.project);
    });
  }

  async function createBrand() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const brand = await createBrandRecipe(token, {
        name: brandName,
        colors: { background: "#111111", foreground: "#ffffff", accent: brandAccent },
        fonts: { heading: "Inter", body: "Inter" },
      });
      setBrands((current) => [brand, ...current]);
      setNotice(`Saved brand recipe "${brand.name}".`);
    });
  }

  async function loadBrands() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setBrands(await listBrandRecipes(token));
    });
  }

  async function planFormat(next: "vertical" | "square" | "horizontal") {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      setFormatPlan(await planProjectFormat(token, selectedProjectId, next));
    });
  }

  async function createLanguage() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      setLanguageVariant(await createLanguageVariant(token, selectedProjectId, language));
    });
  }

  async function exportBackup() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const bundle = await exportProjectBackup(token, selectedProjectId);
      setBackup(bundle);
      setBackupText(JSON.stringify(bundle, null, 2));
      setNotice(
        bundle.mediaBytesIncluded
          ? "Backup prepared with every referenced media file's bytes."
          : "Backup prepared, but some referenced media was excluded because it was unavailable or too large.",
      );
    });
  }

  async function importBackup() {
    await withBusy(async () => {
      const parsed = JSON.parse(backupText) as BackupBundle;
      const token = await getAccessToken();
      const result = await importProjectBackup(token, parsed);
      setProjects((current) => [result.project, ...current]);
      setSelectedProjectId(result.project.id);
      setNotice(
        result.warnings.length > 0
          ? `Imported "${result.project.title}" with ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}: ${result.warnings.join(" ")}`
          : `Imported "${result.project.title}" as a new project.`,
      );
    });
  }

  async function loadPublishing() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setAccounts(await listPublishingAccounts(token));
    });
  }

  async function connectAccount() {
    await withBusy(async () => {
      const token = await getAccessToken();
      const account = await connectFakePublishingAccount(token, accountName);
      setAccounts((current) => [account, ...current]);
      setNotice("Fake publishing account connected. No real OAuth flow or account was contacted.");
    });
  }

  async function createDraft() {
    if (!selectedProjectId || !accounts[0]) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const draft = await draftPublication(token, {
        projectId: selectedProjectId,
        accountId: accounts[0].id,
        title: publishTitle,
        description: "Created in the local fake publishing slice.",
        visibility,
        scheduledAt,
        timezone: "UTC",
      });
      setPublication(draft);
      setNotice("Draft created. Review the exact account, project version, metadata, visibility, and time before confirming.");
    });
  }

  async function confirmDraft() {
    if (!publication) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      setPublication(await confirmPublication(token, publication.id, publication.renderFingerprint));
      setNotice("Fake publication confirmed server-side. No real account was posted to.");
    });
  }

  async function loadTemplates() {
    await withBusy(async () => {
      const token = await getAccessToken();
      setTemplates(await listStudioTemplates(token));
    });
  }

  async function createTemplate() {
    if (!selectedProjectId) return;
    await withBusy(async () => {
      const token = await getAccessToken();
      const template = await createStudioTemplate(token, selectedProjectId, templateName);
      setTemplates((current) => [template, ...current]);
      setNotice("Template saved with private asset ids removed.");
    });
  }

  async function applyTemplate(template: StudioTemplate) {
    await withBusy(async () => {
      const token = await getAccessToken();
      const project = await applyStudioTemplate(token, template.id);
      setProjects((current) => [project, ...current]);
      setSelectedProjectId(project.id);
      setNotice(`Created "${project.title}" from a sanitized template.`);
    });
  }

  return (
    <section className="studio-panel" aria-labelledby="studio-heading">
      <div className="panel-heading">
        <h3 id="studio-heading">Studio</h3>
        <span className="status status-warn">Fake integrations · demo content</span>
      </div>
      <p className="muted">
        Discovery, collaboration, backup, format, language, publishing, and template tools run against local
        fake providers. No external trend, translation, publishing, or analytics account is contacted.
      </p>

      <div className="studio-tabs" role="tablist" aria-label="Studio sections">
        {(
          [
            ["discover", "Discover ideas"],
            ["brands", "Brands"],
            ["project", "Project tools"],
            ["publishing", "Publishing"],
            ["templates", "Templates"],
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "button-small" : "button-secondary button-small"}
            onClick={() => {
              setTab(value);
              if (value === "brands" && brands.length === 0) void loadBrands();
              if (value === "publishing" && accounts.length === 0) void loadPublishing();
              if (value === "templates" && templates.length === 0) void loadTemplates();
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="alert" role="alert">
          <strong>{error.code}</strong>
          <p>{error.message}</p>
        </div>
      )}
      {notice && (
        <div className="studio-notice" role="status">
          {notice}
        </div>
      )}

      {tab === "discover" && (
        <div className="studio-section">
          <div className="button-row">
            <button
              type="button"
              className={format === "short" ? "button-small" : "button-secondary button-small"}
              onClick={() => void switchFormat("short")}
            >
              Short-form
            </button>
            <button
              type="button"
              className={format === "long" ? "button-small" : "button-secondary button-small"}
              onClick={() => void switchFormat("long")}
            >
              Long-form
            </button>
            <button type="button" className="button-secondary button-small" onClick={() => setEditingPreferences((value) => !value)}>
              {editingPreferences ? "Hide preferences" : "Edit preferences"}
            </button>
            {discovery?.preferences && !editingPreferences && (
              <button type="button" className="button-secondary button-small" onClick={() => void refreshCards()} disabled={busy}>
                Generate new ideas
              </button>
            )}
            <button type="button" className="button-secondary button-small" onClick={() => void loadSaved()} disabled={busy}>
              Saved ideas
            </button>
          </div>

          {editingPreferences && (
            <form
              className="studio-form"
              onSubmit={(event) => {
                event.preventDefault();
                void savePreferences();
              }}
            >
              <label className="field">
                <span className="field-label">Primary niche</span>
                <input
                  value={preferences.niche}
                  onChange={(event) => setPreferences({ ...preferences, niche: event.target.value })}
                  maxLength={80}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Audience</span>
                <input
                  value={preferences.audience}
                  onChange={(event) => setPreferences({ ...preferences, audience: event.target.value })}
                  maxLength={160}
                />
              </label>
              <label className="field">
                <span className="field-label">Region</span>
                <input
                  value={preferences.region}
                  onChange={(event) => setPreferences({ ...preferences, region: event.target.value })}
                  maxLength={32}
                />
              </label>
              <label className="field">
                <span className="field-label">Language</span>
                <input
                  value={preferences.language}
                  onChange={(event) => setPreferences({ ...preferences, language: event.target.value })}
                  maxLength={16}
                />
              </label>
              <label className="field">
                <span className="field-label">Content goal</span>
                <input
                  value={preferences.contentGoal}
                  onChange={(event) => setPreferences({ ...preferences, contentGoal: event.target.value })}
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span className="field-label">Tone</span>
                <input
                  value={preferences.tone}
                  onChange={(event) => setPreferences({ ...preferences, tone: event.target.value })}
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span className="field-label">Short-form seconds</span>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={preferences.shortFormDurationSeconds}
                  onChange={(event) =>
                    setPreferences({ ...preferences, shortFormDurationSeconds: Number(event.target.value) })
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">Long-form seconds</span>
                <input
                  type="number"
                  min={120}
                  max={3600}
                  value={preferences.longFormDurationSeconds}
                  onChange={(event) =>
                    setPreferences({ ...preferences, longFormDurationSeconds: Number(event.target.value) })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Subniches (comma separated, up to five)</span>
                <input
                  value={preferences.subniches.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      subniches: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean)
                        .slice(0, 5),
                    })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Preferred platforms (comma separated)</span>
                <input
                  value={preferences.platforms.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      platforms: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean)
                        .slice(0, 5),
                    })
                  }
                />
              </label>
              <label className="field studio-form-wide">
                <span className="field-label">Topics to avoid (comma separated)</span>
                <input
                  value={preferences.avoidTopics.join(", ")}
                  onChange={(event) =>
                    setPreferences({
                      ...preferences,
                      avoidTopics: event.target.value
                        .split(",")
                        .map((value) => value.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
              <button type="submit" disabled={busy}>
                {busy ? "Saving..." : "Save preferences"}
              </button>
            </form>
          )}

          {discovery?.needsPreferences && (
            <p className="empty-state">Set a niche and audience to see clearly labeled demo idea cards.</p>
          )}

          {!discovery?.needsPreferences && discovery?.ideas.length === 0 && (
            <p className="empty-state">No cards in this batch. Generate new ideas or change preferences.</p>
          )}

          {showSaved && (
            <div className="studio-list">
              <h4>Saved ideas</h4>
              {savedIdeas.map((idea) => (
                <article className="source-card" key={idea.id}>
                  <strong>{idea.title}</strong>
                  <p className="hint">{idea.hook}</p>
                  <button type="button" className="button-small" onClick={() => void handleCreateProject(idea)} disabled={busy}>
                    Create project
                  </button>
                </article>
              ))}
              {savedIdeas.length === 0 && <p className="empty-state">No saved ideas yet.</p>}
            </div>
          )}

          <div className="studio-idea-grid">
            {!showSaved && discovery?.ideas.map((idea) => (
              <article className="studio-idea-card" key={idea.id}>
                <div className="studio-idea-heading">
                  <span className="status">Demo idea</span>
                  <span className="hint">{seconds(idea)}</span>
                </div>
                <h4>{idea.title}</h4>
                <p>{idea.hook}</p>
                <p className="hint">{idea.angle}</p>
                <ul>
                  {idea.outline.slice(0, 3).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <p className="hint">
                  {idea.evidenceIds.length} demo evidence link{idea.evidenceIds.length === 1 ? "" : "s"} · state:{" "}
                  {idea.state}
                </p>
                <div className="button-row">
                  <button type="button" className="button-small" onClick={() => void handleCreateProject(idea)} disabled={busy}>
                    Create project
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleFeedback(idea, "save")} disabled={busy}>
                    Save
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleReplace(idea)} disabled={busy}>
                    Replace
                  </button>
                  <button type="button" className="button-secondary button-small" onClick={() => void handleFeedback(idea, "not_relevant")} disabled={busy}>
                    Not relevant
                  </button>
                </div>
              </article>
            ))}
          </div>
          {discovery?.ideas.length ? (
            <p className="hint">
              Evidence is fake demo data. A topic-popularity signal is not proof of script accuracy; use the existing
              source review before factual narration.
            </p>
          ) : null}
        </div>
      )}

      {tab === "brands" && (
        <div className="studio-section">
          <form
            className="studio-form"
            onSubmit={(event) => {
              event.preventDefault();
              void createBrand();
            }}
          >
            <label className="field">
              <span className="field-label">Brand name</span>
              <input value={brandName} onChange={(event) => setBrandName(event.target.value)} maxLength={100} />
            </label>
            <label className="field">
              <span className="field-label">Accent color</span>
              <input value={brandAccent} onChange={(event) => setBrandAccent(event.target.value)} maxLength={40} />
            </label>
            <button type="submit" disabled={busy}>
              Save brand recipe
            </button>
          </form>
          <div className="studio-list">
            {brands.map((brand) => (
              <article key={brand.id} className="source-card">
                <strong>{brand.name}</strong>
                <p className="hint">
                  Accent {brand.colors.accent || "none"} · {brand.pacing} pacing · voice {brand.narrationVoice || "unset"}
                </p>
              </article>
            ))}
            {brands.length === 0 && <p className="empty-state">No brand recipes yet.</p>}
          </div>
        </div>
      )}

      {tab === "project" && (
        <div className="studio-section">
          <label className="field">
            <span className="field-label">Project</span>
            <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
          {!selectedProject && <p className="empty-state">Create a project first.</p>}
          {selectedProject && (
            <>
              <div className="button-row">
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("vertical")} disabled={busy}>
                  Plan vertical
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("square")} disabled={busy}>
                  Plan square
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void planFormat("horizontal")} disabled={busy}>
                  Plan horizontal
                </button>
                <button type="button" className="button-secondary button-small" onClick={() => void exportBackup()} disabled={busy}>
                  Back up project
                </button>
              </div>
              {formatPlan && (
                <p className="hint">
                  {formatPlan.format} · {formatPlan.aspectRatio} · {formatPlan.width}×{formatPlan.height} ·{" "}
                  {formatPlan.warnings.length} warning{formatPlan.warnings.length === 1 ? "" : "s"}
                </p>
              )}
              <div className="button-row">
                <label className="field">
                  <span className="field-label">Language</span>
                  <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                    <option value="es">Spanish</option>
                    <option value="fr">French</option>
                    <option value="de">German</option>
                    <option value="pt">Portuguese</option>
                    <option value="ja">Japanese</option>
                  </select>
                </label>
                <button type="button" onClick={() => void createLanguage()} disabled={busy}>
                  Create fake language variant
                </button>
              </div>
              {languageVariant && (
                <p className="hint">
                  {languageVariant.language} · {languageVariant.scenes.length} scenes · original preserved
                </p>
              )}
              {backupText && (
                <label className="field">
                  <span className="field-label">
                    {backup?.mediaBytesIncluded
                      ? `Backup bundle (${backup.media.length} media file${backup.media.length === 1 ? "" : "s"} with bytes)`
                      : "Backup bundle (some media was excluded)"}
                  </span>
                  <textarea rows={8} value={backupText} onChange={(event) => setBackupText(event.target.value)} />
                </label>
              )}
              {backup && (
                <button type="button" className="button-secondary button-small" onClick={() => void importBackup()} disabled={busy}>
                  Import as a new project
                </button>
              )}
            </>
          )}
        </div>
      )}

      {tab === "publishing" && (
        <div className="studio-section">
          <div className="button-row">
            <label className="field">
              <span className="field-label">Fake account name</span>
              <input value={accountName} onChange={(event) => setAccountName(event.target.value)} />
            </label>
            <button type="button" onClick={() => void connectAccount()} disabled={busy}>
              Connect fake account
            </button>
          </div>
          <p className="hint">{accounts.length} fake account(s) connected. No OAuth or real provider call is made.</p>
          <label className="field">
            <span className="field-label">Project</span>
            <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Title</span>
            <input value={publishTitle} onChange={(event) => setPublishTitle(event.target.value)} />
          </label>
          <div className="button-row">
            <label className="field">
              <span className="field-label">Visibility</span>
              <select value={visibility} onChange={(event) => setVisibility(event.target.value as typeof visibility)}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Scheduled at (ISO)</span>
              <input value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} />
            </label>
            <button type="button" onClick={() => void createDraft()} disabled={busy || !accounts[0]}>
              Create draft
            </button>
          </div>
          {publication && (
            <div className="studio-notice">
              <p>
                <strong>{publication.title}</strong> · {publication.visibility} · {publication.scheduledAt} ·{" "}
                {publication.timezone}
              </p>
              <p className="hint">Project version {publication.projectVersion} · fingerprint {publication.renderFingerprint.slice(0, 12)}…</p>
              <p className="hint">Status: {publication.status}</p>
              {publication.status === "draft" && (
                <button type="button" onClick={() => void confirmDraft()} disabled={busy}>
                  Confirm exact fake publication
                </button>
              )}
              {publication.status === "published" && (
                <p className="hint">Fake post {publication.providerPostId}. Analytics remain demo-only.</p>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "templates" && (
        <div className="studio-section">
          <div className="button-row">
            <label className="field">
              <span className="field-label">Project to sanitize</span>
              <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Template name</span>
              <input value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
            </label>
            <button type="button" onClick={() => void createTemplate()} disabled={busy || !selectedProjectId}>
              Save sanitized template
            </button>
          </div>
          <div className="studio-list">
            {templates.map((template) => (
              <article key={template.id} className="source-card">
                <strong>{template.name}</strong>
                <p className="hint">
                  {template.projectType} · {template.sceneCount} scene{template.sceneCount === 1 ? "" : "s"}
                </p>
                <button type="button" className="button-secondary button-small" onClick={() => void applyTemplate(template)} disabled={busy}>
                  Create project from template
                </button>
              </article>
            ))}
            {templates.length === 0 && <p className="empty-state">No templates yet.</p>}
          </div>
        </div>
      )}
    </section>
  );
}
