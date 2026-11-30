// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectRecord } from "../shared/project-contract";
import type { ProjectApproval, ProjectComment } from "../shared/studio-contract";

const apiMocks = vi.hoisted(() => ({
  listProjectComments: vi.fn(),
  addProjectComment: vi.fn(),
  getProjectApprovalState: vi.fn(),
  approveProject: vi.fn(),
}));

vi.mock("../src/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api")>();
  return { ...actual, ...apiMocks };
});

import { ReviewPanel } from "../src/workspace/ReviewPanel";

const NOW = "2026-11-29T12:00:00.000Z";
const PROJECT: ProjectRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  projectType: "story",
  title: "Review fixture",
  schemaVersion: 2,
  version: 3,
  document: emptyDocument("story"),
  createdAt: NOW,
  updatedAt: NOW,
};

const COMMENT: ProjectComment = {
  id: "comment-1",
  projectId: PROJECT.id,
  body: "Please tighten the opening.",
  authorRole: "reviewer",
  fingerprint: "a".repeat(64),
  reviewStatus: "open",
  createdAt: NOW,
};

const APPROVAL: ProjectApproval = {
  id: "approval-1",
  projectId: PROJECT.id,
  fingerprint: "a".repeat(64),
  approvedAt: NOW,
};

describe("ReviewPanel", () => {
  beforeEach(() => {
    apiMocks.listProjectComments.mockResolvedValue([COMMENT]);
    apiMocks.getProjectApprovalState.mockResolvedValue({
      currentFingerprint: "a".repeat(64),
      approval: null,
    });
    apiMocks.addProjectComment.mockResolvedValue({
      ...COMMENT,
      id: "comment-2",
      body: "The new ending works.",
      authorRole: "owner",
    });
    apiMocks.approveProject.mockResolvedValue(APPROVAL);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("loads comments and approves the exact current fingerprint", async () => {
    render(<ReviewPanel project={PROJECT} dirty={false} getAccessToken={async () => "token"} />);

    expect(await screen.findByText("Please tighten the opening.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve current version" }));

    await waitFor(() =>
      expect(apiMocks.approveProject).toHaveBeenCalledWith("token", PROJECT.id, "a".repeat(64)),
    );
    expect(await screen.findByText(/Approved .*2026/)).toBeTruthy();
    expect(apiMocks.listProjectComments).toHaveBeenCalledWith("token", PROJECT.id);
  });

  it("adds a review comment without changing the project", async () => {
    render(<ReviewPanel project={PROJECT} dirty={false} getAccessToken={async () => "token"} />);

    await screen.findByText("Please tighten the opening.");
    fireEvent.change(screen.getByLabelText("Add a review note"), {
      target: { value: "The new ending works." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));

    await waitFor(() =>
      expect(apiMocks.addProjectComment).toHaveBeenCalledWith("token", PROJECT.id, "The new ending works."),
    );
    expect(await screen.findByText("The new ending works.")).toBeTruthy();
  });

  it("keeps approval disabled while the draft has unsaved changes", async () => {
    render(<ReviewPanel project={PROJECT} dirty getAccessToken={async () => "token"} />);

    await screen.findByText("Please tighten the opening.");
    expect(screen.getByRole("button", { name: "Approve current version" })).toBeDisabled();
    expect(screen.getByText(/Save the project first/)).toBeTruthy();
    expect(apiMocks.approveProject).not.toHaveBeenCalled();
  });
});
