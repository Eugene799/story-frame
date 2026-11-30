// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyDocument } from "../shared/project-defaults";
import type {
  LongFormChapter,
  LongFormEntitlementResponse,
  LongFormPlan,
} from "../shared/longform-contract";
import type { ProjectRecord } from "../shared/project-contract";

const apiMocks = vi.hoisted(() => ({
  getLongFormEntitlement: vi.fn(),
  getLongFormPlan: vi.fn(),
  planLongFormProject: vi.fn(),
  approveLongFormOutline: vi.fn(),
  generateLongFormChapter: vi.fn(),
  reviewLongFormChapter: vi.fn(),
  assembleLongFormPlan: vi.fn(),
}));

vi.mock("../src/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api")>();
  return { ...actual, ...apiMocks };
});

import { LongFormPanel } from "../src/workspace/LongFormPanel";

const NOW = "2026-11-29T03:00:00.000Z";
const HASH = "a".repeat(64);

const PROJECT: ProjectRecord = {
  id: "project-1",
  projectType: "story",
  title: "The workshop story",
  schemaVersion: 2,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  document: emptyDocument("story"),
};

const PLANNED_CHAPTER: LongFormChapter = {
  id: "chapter-1",
  title: "1. Opening",
  summary: "Introduce the workshop.",
  targetDurationSeconds: 240,
  status: "planned",
  reviewed: false,
  script: "",
  scenes: [],
  generatedAt: null,
};

function plan(overrides: Partial<LongFormPlan> = {}): LongFormPlan {
  return {
    id: "plan-1",
    projectId: PROJECT.id,
    projectVersion: PROJECT.version,
    outline: "Fake one-chapter outline.",
    continuityNotes: "Keep the workshop consistent.",
    chapters: [PLANNED_CHAPTER],
    outlineApproved: false,
    status: "draft",
    totalDurationSeconds: 240,
    stale: false,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    assembledAt: null,
    manifestHash: null,
    demo: true,
    narration: null,
    render: null,
    ...overrides,
  };
}

const DRAFT = plan();
const APPROVED = plan({ outlineApproved: true, status: "approved", version: 2 });
const GENERATED = plan({
  outlineApproved: true,
  status: "approved",
  version: 3,
  chapters: [
    {
      ...PLANNED_CHAPTER,
      status: "scripted",
      script: "Fake chapter script.",
      scenes: [
        {
          heading: "Opening setup",
          narration: "A fake opening.",
          visualDirection: "A fake visual.",
          onScreenText: "Opening",
          durationSeconds: 240,
        },
      ],
      generatedAt: NOW,
    },
  ],
});
const REVIEWED = plan({ ...GENERATED, version: 4, chapters: [{ ...GENERATED.chapters[0]!, reviewed: true }] });
const ASSEMBLED = plan({
  ...REVIEWED,
  status: "assembled",
  version: 5,
  assembledAt: NOW,
  manifestHash: HASH,
});

function entitlement(
  overrides: Partial<LongFormEntitlementResponse["entitlement"]> = {},
  callerOwnsProject = true,
): LongFormEntitlementResponse {
  return {
    ok: true,
    entitlement: {
      allowed: true,
      planId: "pro",
      planName: "Pro",
      status: "active",
      reason: null,
      ...overrides,
    },
    callerOwnsProject,
  };
}

describe("LongFormPanel", () => {
  beforeEach(() => {
    apiMocks.getLongFormEntitlement.mockResolvedValue(entitlement());
    apiMocks.getLongFormPlan.mockResolvedValue(DRAFT);
    apiMocks.planLongFormProject.mockResolvedValue(DRAFT);
    apiMocks.approveLongFormOutline.mockResolvedValue(APPROVED);
    apiMocks.generateLongFormChapter.mockResolvedValue(GENERATED);
    apiMocks.reviewLongFormChapter.mockResolvedValue(REVIEWED);
    apiMocks.assembleLongFormPlan.mockResolvedValue(ASSEMBLED);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("builds, approves, generates, reviews, and assembles a fake plan", async () => {
    render(<LongFormPanel project={PROJECT} dirty={false} getAccessToken={async () => "token"} />);

    expect(await screen.findByText("1. Opening")).toBeTruthy();
    expect(apiMocks.getLongFormEntitlement).toHaveBeenCalledWith("token", PROJECT.id);
    const rebuild = await screen.findByRole("button", { name: "Rebuild outline" });
    await waitFor(() => expect((rebuild as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(rebuild);

    await waitFor(() =>
      expect(apiMocks.planLongFormProject).toHaveBeenCalledWith("token", PROJECT.id, {
        projectVersion: PROJECT.version,
        chapterCount: 4,
        targetDurationSeconds: 240,
      }),
    );

    const approve = await screen.findByRole("button", { name: "Approve outline" });
    fireEvent.click(approve);
    await waitFor(() => expect(apiMocks.approveLongFormOutline).toHaveBeenCalledWith("token", PROJECT.id, 1));

    const generate = await screen.findByRole("button", { name: "Generate chapter" });
    fireEvent.click(generate);
    await waitFor(() =>
      expect(apiMocks.generateLongFormChapter).toHaveBeenCalledWith("token", PROJECT.id, "chapter-1", 2),
    );

    const review = await screen.findByRole("button", { name: "Mark chapter reviewed" });
    fireEvent.click(review);
    await waitFor(() =>
      expect(apiMocks.reviewLongFormChapter).toHaveBeenCalledWith("token", PROJECT.id, "chapter-1", 3),
    );

    const assemble = await screen.findByRole("button", { name: "Assemble cut" });
    fireEvent.click(assemble);
    await waitFor(() =>
      expect(apiMocks.assembleLongFormPlan).toHaveBeenCalledWith("token", PROJECT.id, 4),
    );

    expect(await screen.findByText(/Fake assembly complete/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fake cut assembled" })).toBeTruthy();
    expect(screen.getByText("reviewed")).toBeTruthy();
  });

  it("shows an active Creator the Pro/Studio requirement before they start", async () => {
    apiMocks.getLongFormEntitlement.mockResolvedValue(
      entitlement({ allowed: false, planId: "creator", planName: "Creator", reason: "creator" }),
    );
    const onOpenBilling = vi.fn();
    render(
      <LongFormPanel
        project={PROJECT}
        dirty={false}
        getAccessToken={async () => "token"}
        onOpenBilling={onOpenBilling}
      />,
    );

    expect(await screen.findByText("Pro or Studio required")).toBeTruthy();
    const rebuild = screen.getByRole("button", { name: "Rebuild outline" }) as HTMLButtonElement;
    expect(rebuild.disabled).toBe(true);
    fireEvent.click(rebuild);
    expect(apiMocks.planLongFormProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "View plans & billing" }));
    expect(onOpenBilling).toHaveBeenCalledTimes(1);
  });

  it("tells a member to ask the owner instead of showing the member's billing", async () => {
    apiMocks.getLongFormEntitlement.mockResolvedValue(
      entitlement(
        { allowed: false, planId: "creator", planName: "Creator", reason: "creator" },
        false,
      ),
    );
    const onOpenBilling = vi.fn();
    render(
      <LongFormPanel
        project={PROJECT}
        dirty={false}
        getAccessToken={async () => "token"}
        onOpenBilling={onOpenBilling}
      />,
    );

    expect(await screen.findByText("Pro or Studio required")).toBeTruthy();
    expect(
      screen.getByText("Ask the project owner to upgrade to Pro or Studio."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View plans & billing" })).toBeNull();
    const rebuild = screen.getByRole("button", { name: "Rebuild outline" }) as HTMLButtonElement;
    expect(rebuild.disabled).toBe(true);
    expect(apiMocks.planLongFormProject).not.toHaveBeenCalled();
    expect(onOpenBilling).not.toHaveBeenCalled();
  });
});
