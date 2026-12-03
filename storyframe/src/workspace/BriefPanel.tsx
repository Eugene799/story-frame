import {
  maximumBriefSeconds,
  minimumBriefSeconds,
  type BriefFormat,
  type BriefMode,
  type ProjectBrief,
  type ProjectStoryNotes,
  type VoicePreference,
} from "../../shared/project-contract";

interface BriefPanelProps {
  brief: ProjectBrief;
  storyNotes?: ProjectStoryNotes;
  onChange: (brief: ProjectBrief) => void;
  onStoryNotesChange: (notes: ProjectStoryNotes) => void;
}

const EMPTY_STORY_NOTES: ProjectStoryNotes = { characters: "", setting: "", continuity: "" };
const STORY_NOTE_MAX_CHARS = 8000;
const STORY_NOTE_FIELDS: {
  key: keyof ProjectStoryNotes;
  label: string;
  placeholder: string;
}[] = [
  {
    key: "characters",
    label: "Characters",
    placeholder: "Who they are, what they want, and what changes.",
  },
  {
    key: "setting",
    label: "Setting",
    placeholder: "Place, period, and visual rules that must stay consistent.",
  },
  {
    key: "continuity",
    label: "Continuity",
    placeholder: "Props, wardrobe, time of day, or events that cannot jump.",
  },
];

export function BriefPanel({ brief, storyNotes, onChange, onStoryNotesChange }: BriefPanelProps) {
  const notes = storyNotes ?? EMPTY_STORY_NOTES;
  const minimumSeconds = minimumBriefSeconds(brief.format);
  const maximumSeconds = maximumBriefSeconds(brief.format);
  function text(key: "topic" | "audience" | "goal" | "tone" | "preset", value: string) {
    onChange({ ...brief, [key]: value });
  }

  return (
    <section className="panel editor-panel" aria-labelledby="brief-heading">
      <div className="panel-heading">
        <h2 id="brief-heading">Brief</h2>
        <span className="status status-dev">One source of truth</span>
      </div>
      <p className="muted editor-intro">
        These answers shape the script and storyboard. Nothing here calls a model or spends the planning budget in
        Phase 4.
      </p>

      <div className="field-grid">
        <label className="field" htmlFor="brief-topic">
          <span className="field-label">Topic</span>
          <input
            id="brief-topic"
            value={brief.topic}
            maxLength={300}
            onChange={(event) => text("topic", event.target.value)}
            placeholder="What is this story about?"
          />
        </label>

        <label className="field" htmlFor="brief-audience">
          <span className="field-label">Audience</span>
          <input
            id="brief-audience"
            value={brief.audience}
            maxLength={300}
            onChange={(event) => text("audience", event.target.value)}
            placeholder="Who should understand or feel it?"
          />
        </label>

        <label className="field field-wide" htmlFor="brief-goal">
          <span className="field-label">Goal</span>
          <textarea
            id="brief-goal"
            rows={2}
            value={brief.goal}
            maxLength={500}
            onChange={(event) => text("goal", event.target.value)}
            placeholder="What should the viewer know, feel, or do?"
          />
        </label>

        <label className="field" htmlFor="brief-mode">
          <span className="field-label">Factual or fiction</span>
          <select
            id="brief-mode"
            value={brief.mode}
            onChange={(event) => onChange({ ...brief, mode: event.target.value as BriefMode })}
          >
            <option value="factual">Factual</option>
            <option value="fiction">Fiction</option>
          </select>
        </label>

        <label className="field" htmlFor="brief-format">
          <span className="field-label">Format</span>
          <select
            id="brief-format"
            value={brief.format}
            onChange={(event) => {
              const format = event.target.value as BriefFormat;
              onChange({
                ...brief,
                format,
                targetDurationSeconds: Math.min(
                  maximumBriefSeconds(format),
                  Math.max(minimumBriefSeconds(format), brief.targetDurationSeconds),
                ),
              });
            }}
          >
            <option value="short">Short form (60s)</option>
            <option value="long">Long form (120s minimum)</option>
          </select>
        </label>
        <p className="hint field-wide">
          Short-form briefs are capped at 60 seconds, the most one movie can render on this plan; long-form briefs
          cannot be saved below 120 seconds.
        </p>

        <label className="field" htmlFor="brief-duration">
          <span className="field-label">Target duration (seconds)</span>
          <input
            id="brief-duration"
            type="number"
            min={minimumSeconds}
            max={maximumSeconds}
            step={1}
            value={brief.targetDurationSeconds}
            onChange={(event) =>
              onChange({
                ...brief,
                targetDurationSeconds: Math.min(
                  maximumSeconds,
                  Math.max(minimumSeconds, Math.floor(event.target.valueAsNumber || minimumSeconds)),
                ),
              })
            }
          />
        </label>

        <label className="field" htmlFor="brief-tone">
          <span className="field-label">Tone</span>
          <input
            id="brief-tone"
            value={brief.tone}
            maxLength={80}
            onChange={(event) => text("tone", event.target.value)}
          />
        </label>

        <label className="field" htmlFor="brief-preset">
          <span className="field-label">Format preset</span>
          <input
            id="brief-preset"
            value={brief.preset}
            maxLength={80}
            onChange={(event) => text("preset", event.target.value)}
          />
        </label>

        <label className="field" htmlFor="brief-voice">
          <span className="field-label">Voice preference</span>
          <select
            id="brief-voice"
            value={brief.voicePreference}
            onChange={(event) =>
              onChange({ ...brief, voicePreference: event.target.value as VoicePreference })
            }
          >
            <option value="warm">Warm</option>
            <option value="energetic">Energetic</option>
            <option value="neutral">Neutral</option>
            <option value="none">No narration</option>
          </select>
        </label>

        {brief.mode === "fiction" && (
          <fieldset className="field-grid story-notes">
            <legend className="field-label">Fiction continuity notes</legend>
            <p className="hint field-wide">
              These notes stay with the document through script, storyboard, and history changes. They are not sent
              as a factual claim and are not an automatic fact-check.
            </p>
            {STORY_NOTE_FIELDS.map((field) => (
              <label className="field field-wide" htmlFor={`story-${field.key}`} key={field.key}>
                <span className="field-label">{field.label}</span>
                <textarea
                  id={`story-${field.key}`}
                  rows={3}
                  maxLength={STORY_NOTE_MAX_CHARS}
                  value={notes[field.key]}
                  onChange={(event) =>
                    onStoryNotesChange({ ...notes, [field.key]: event.target.value })
                  }
                  placeholder={field.placeholder}
                />
              </label>
            ))}
          </fieldset>
        )}

        <label className="field" htmlFor="brief-budget">
          <span className="field-label">Planning budget (USD)</span>
          <input
            id="brief-budget"
            type="number"
            min={0}
            max={10000}
            step={0.5}
            value={brief.planningBudgetUsd}
            onChange={(event) =>
              onChange({
                ...brief,
                planningBudgetUsd: Math.max(0, event.target.valueAsNumber || 0),
              })
            }
          />
          <span className="hint">Recorded with the brief. No planning request is made in Phase 4.</span>
        </label>
      </div>
    </section>
  );
}
