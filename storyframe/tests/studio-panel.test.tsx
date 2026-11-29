// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProjectSummary } from "../shared/project-contract";
import type { DiscoveryStateResponse } from "../shared/studio-contract";

const apiMocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  getDiscovery: vi.fn(),
  listBrandRecipes: vi.fn(),
  listPublishingAccounts: vi.fn(),
  listStudioTemplates: vi.fn(),
  getSavedIdeas: vi.fn(),
  refreshDiscovery: vi.fn(),
  putDiscoveryPreferences: vi.fn(),
}));

vi.mock("../src/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api")>();
  return { ...actual, ...apiMocks };
});

import { StudioPanel } from "../src/workspace/StudioPanel";

const NOW = "2026-11-28T12:00:00.000Z";

const PROJECT: ProjectSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  projectType: "story",
  title: "The coffee ritual",
  schemaVersion: 2,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

const DISCOVERY: DiscoveryStateResponse = {
  ok: true,
  demo: true,
  format: "short",
  needsPreferences: false,
  staleBatch: false,
  evidence: [],
  preferences: {
    niche: "home coffee",
    subniches: [],
    audience: "first-time buyers",
    region: "US",
    language: "en",
    platforms: ["youtube"],
    contentGoal: "educate",
    tone: "clear",
    shortFormDurationSeconds: 45,
    longFormDurationSeconds: 600,
    avoidTopics: [],
  },
  ideas: [
    {
      id: "idea-1",
      format: "short",
      title: "The three-minute coffee ritual",
      hook: "A repeatable morning routine.",
      angle: "Show the smallest useful setup.",
      audienceFit: "First-time buyers",
      durationSeconds: 45,
      contentGoal: "educate",
      prompt: "demo",
      outline: ["Opening", "Setup"],
      evidenceIds: [],
      evidenceClass: "demo",
      limitations: ["Demo data"],
      state: "new",
      projectId: null,
      createdAt: NOW,
      demo: true,
    },
  ],
};

describe("StudioPanel fake expansion", () => {
  beforeEach(() => {
    apiMocks.listProjects.mockResolvedValue([PROJECT]);
    apiMocks.getDiscovery.mockResolvedValue(DISCOVERY);
    apiMocks.listBrandRecipes.mockResolvedValue([]);
    apiMocks.listPublishingAccounts.mockResolvedValue([]);
    apiMocks.listStudioTemplates.mockResolvedValue([]);
    apiMocks.getSavedIdeas.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("loads the selected project and demo ideas, and labels the fake providers", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByText("The three-minute coffee ritual")).toBeTruthy();
    expect(screen.getByText("Demo idea")).toBeTruthy();
    expect(screen.getByText("Fake integrations · demo content")).toBeTruthy();
    expect(apiMocks.listProjects).toHaveBeenCalledWith("token");
    expect(apiMocks.getDiscovery).toHaveBeenCalledWith("token", "short");
  });

  it("loads brands when the brands tab opens", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Brands" }));
    await waitFor(() => expect(apiMocks.listBrandRecipes).toHaveBeenCalledWith("token"));
    expect(await screen.findByText(/No brand recipes yet/)).toBeTruthy();
  });
});
