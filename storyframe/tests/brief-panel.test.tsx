// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BriefPanel } from "../src/workspace/BriefPanel";
import { briefFixture } from "./project-fixture";

describe("BriefPanel fiction notes", () => {
  afterEach(cleanup);

  it("edits character, setting, and continuity notes without touching the brief", () => {
    const brief = briefFixture({ mode: "fiction" });
    const onChange = vi.fn();
    const onStoryNotesChange = vi.fn();
    const notes = { characters: "Mara", setting: "Night train", continuity: "Sealed envelope" };

    render(
      <BriefPanel
        brief={brief}
        storyNotes={notes}
        onChange={onChange}
        onStoryNotesChange={onStoryNotesChange}
      />,
    );

    expect(screen.getByLabelText("Characters")).toHaveValue("Mara");
    expect(screen.getByLabelText("Setting")).toHaveValue("Night train");
    expect(screen.getByLabelText("Continuity")).toHaveValue("Sealed envelope");

    fireEvent.change(screen.getByLabelText("Continuity"), {
      target: { value: "The envelope opens in scene three." },
    });
    expect(onStoryNotesChange).toHaveBeenCalledWith({
      ...notes,
      continuity: "The envelope opens in scene three.",
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("clamps short-form briefs to the 60-second cap and long-form briefs to their floor", () => {
    const short = briefFixture({ format: "short", targetDurationSeconds: 60 });
    const onChange = vi.fn();
    const first = render(
      <BriefPanel brief={short} onChange={onChange} onStoryNotesChange={vi.fn()} />,
    );

    expect(screen.getByLabelText("Target duration (seconds)")).toHaveAttribute("min", "60");
    expect(screen.getByLabelText("Target duration (seconds)")).toHaveAttribute("max", "60");
    fireEvent.change(screen.getByLabelText("Target duration (seconds)"), {
      target: { value: "45" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ ...short, targetDurationSeconds: 60 });

    // A short-form brief cannot target a movie the plan cannot render.
    fireEvent.change(screen.getByLabelText("Target duration (seconds)"), {
      target: { value: "120" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ ...short, targetDurationSeconds: 60 });

    fireEvent.change(screen.getByLabelText("Format"), { target: { value: "long" } });
    expect(onChange).toHaveBeenLastCalledWith({
      ...short,
      format: "long",
      targetDurationSeconds: 120,
    });
    first.unmount();

    const long = briefFixture({ format: "long", targetDurationSeconds: 120 });
    const onLongChange = vi.fn();
    render(<BriefPanel brief={long} onChange={onLongChange} onStoryNotesChange={vi.fn()} />);

    expect(screen.getByLabelText("Target duration (seconds)")).toHaveAttribute("min", "120");
    expect(screen.getByLabelText("Target duration (seconds)")).toHaveAttribute("max", "3600");
    fireEvent.change(screen.getByLabelText("Target duration (seconds)"), {
      target: { value: "30" },
    });
    expect(onLongChange).toHaveBeenLastCalledWith({ ...long, targetDurationSeconds: 120 });

    // Switching a 120-second long brief to short form must respect the cap.
    fireEvent.change(screen.getByLabelText("Format"), { target: { value: "short" } });
    expect(onLongChange).toHaveBeenLastCalledWith({
      ...long,
      format: "short",
      targetDurationSeconds: 60,
    });
  });

  it("keeps the fiction-only notes out of a factual brief", () => {
    render(
      <BriefPanel
        brief={briefFixture({ mode: "factual" })}
        onChange={vi.fn()}
        onStoryNotesChange={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("Characters")).toBeNull();
    expect(screen.queryByLabelText("Continuity")).toBeNull();
  });
});
