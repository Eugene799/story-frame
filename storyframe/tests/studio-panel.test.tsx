// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProjectSummary } from "../shared/project-contract";
import type {
  AnalyticsObservation,
  ApiKeyCreated,
  ApiKeyView,
  DiscoveryStateResponse,
  FormatPlan,
  LanguageVariant,
  Publication,
  TeamMember,
  YouTubeConnectionStatus,
} from "../shared/studio-contract";

const apiMocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  getDiscovery: vi.fn(),
  listBrandRecipes: vi.fn(),
  listPublishingAccounts: vi.fn(),
  listStudioTemplates: vi.fn(),
  getSavedIdeas: vi.fn(),
  refreshDiscovery: vi.fn(),
  putDiscoveryPreferences: vi.fn(),
  listTeam: vi.fn(),
  inviteTeamMember: vi.fn(),
  revokeTeamMember: vi.fn(),
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  listPublications: vi.fn(),
  getPublicationAnalytics: vi.fn(),
  getYouTubeConnectionStatus: vi.fn(),
  startYouTubeConnection: vi.fn(),
  disconnectYouTubeConnection: vi.fn(),
  listProjectFormats: vi.fn(),
  listProjectLanguages: vi.fn(),
  planProjectFormat: vi.fn(),
  deleteBrandRecipe: vi.fn(),
}));

vi.mock("../src/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api")>();
  return { ...actual, ...apiMocks };
});

import { AiRequestError } from "../src/api";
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

const MEMBER: TeamMember = {
  id: "member-1",
  email: "reviewer@example.com",
  role: "reviewer",
  status: "active",
  invitedAt: NOW,
  expiresAt: null,
};

const KEY: ApiKeyView = {
  id: "key-1",
  label: "Partner integration",
  scopes: ["projects:read"],
  createdAt: NOW,
  lastUsedAt: null,
  revokedAt: null,
};

const CREATED_KEY: ApiKeyCreated = {
  ...KEY,
  id: "key-2",
  label: "External client",
  token: "sf_test_token",
  webhookSecret: null,
};

const PUBLICATION: Publication = {
  id: "publication-1",
  projectId: PROJECT.id,
  accountId: "account-1",
  title: "The coffee ritual",
  description: "Fake publication",
  visibility: "private",
  scheduledAt: "2027-01-01T12:00:00.000Z",
  timezone: "UTC",
  projectVersion: 1,
  renderFingerprint: "f".repeat(64),
  status: "published",
  providerPostId: "fake-post-1",
  providerUrl: null,
  confirmedAt: NOW,
  demo: true,
};

const YOUTUBE_DISCONNECTED: YouTubeConnectionStatus = {
  connected: false,
  channel: null,
  scopes: [],
  expiresAt: null,
  needsReauth: false,
  revocationPending: false,
};

const YOUTUBE_CONNECTED: YouTubeConnectionStatus = {
  connected: true,
  channel: { id: "channel-1", title: "StoryFrame Test Channel" },
  scopes: ["https://www.googleapis.com/auth/youtube.upload"],
  expiresAt: "2026-11-28T13:00:00.000Z",
  needsReauth: false,
  revocationPending: false,
};

const ANALYTICS: AnalyticsObservation[] = [
  {
    metric: "views",
    value: 1250,
    definition: "Demo impressions counted once per simulated view.",
    windowStart: NOW,
    windowEnd: NOW,
    observedAt: NOW,
    demo: true,
  },
];

const FORMAT_PLAN: FormatPlan = {
  id: "format-1",
  projectId: PROJECT.id,
  format: "square",
  aspectRatio: "1:1",
  width: 1080,
  height: 1080,
  scenePlans: [],
  warnings: [],
  fingerprint: "e".repeat(64),
  createdAt: NOW,
};

const HORIZONTAL_PLAN: FormatPlan = {
  ...FORMAT_PLAN,
  id: "format-2",
  format: "horizontal",
  aspectRatio: "16:9",
  width: 1920,
  height: 1080,
  createdAt: "2026-11-29T12:00:00.000Z",
};

const LANGUAGE_VARIANT: LanguageVariant = {
  id: "language-1",
  projectId: PROJECT.id,
  language: "es",
  translator: "fake",
  voice: "fake-spanish",
  originalPreserved: true,
  scenes: [],
  glossary: [],
  warnings: [],
  createdAt: NOW,
};

const DISCOVERY: DiscoveryStateResponse = {
  ok: true,
  demo: true,
  format: "short",
  needsPreferences: false,
  needsBatch: false,
  savedBatch: true,
  staleBatch: false,
  account: null,
  quota: {
    status: "demo",
    day: null,
    buckets: [],
    batchCost: { search: 1, units: 1 },
    refreshCost: { search: 0, units: 1 },
    canRefresh: true,
    canRefreshSaved: true,
    reason: "demo",
  },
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
    shortFormDurationSeconds: 60,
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

const NEEDS_BATCH: DiscoveryStateResponse = {
  ...DISCOVERY,
  needsBatch: true,
  savedBatch: false,
  staleBatch: true,
  account: null,
  ideas: [],
};

describe("StudioPanel fake expansion", () => {
  beforeEach(() => {
    apiMocks.listProjects.mockResolvedValue([PROJECT]);
    apiMocks.getDiscovery.mockResolvedValue(DISCOVERY);
    apiMocks.listBrandRecipes.mockResolvedValue([]);
    apiMocks.listPublishingAccounts.mockResolvedValue([]);
    apiMocks.listStudioTemplates.mockResolvedValue([]);
    apiMocks.getSavedIdeas.mockResolvedValue([]);
    apiMocks.listTeam.mockResolvedValue([MEMBER]);
    apiMocks.inviteTeamMember.mockResolvedValue({
      ...MEMBER,
      id: "member-2",
      email: "new@example.com",
      status: "invited",
      expiresAt: "2026-12-06T12:00:00.000Z",
      inviteToken: "invite-token",
    });
    apiMocks.listApiKeys.mockResolvedValue([KEY]);
    apiMocks.createApiKey.mockResolvedValue(CREATED_KEY);
    apiMocks.listPublications.mockResolvedValue([PUBLICATION]);
    apiMocks.getPublicationAnalytics.mockResolvedValue(ANALYTICS);
    apiMocks.getYouTubeConnectionStatus.mockResolvedValue(YOUTUBE_DISCONNECTED);
    apiMocks.startYouTubeConnection.mockResolvedValue({
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=test",
      expiresAt: "2026-11-28T12:10:00.000Z",
    });
    apiMocks.disconnectYouTubeConnection.mockResolvedValue({ revoked: true });
    apiMocks.listProjectFormats.mockResolvedValue([]);
    apiMocks.listProjectLanguages.mockResolvedValue([]);
    apiMocks.planProjectFormat.mockResolvedValue(HORIZONTAL_PLAN);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("loads the selected project and demo ideas, and labels the fake providers", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByText("The three-minute coffee ritual")).toBeTruthy();
    expect(screen.getByText("Demo idea")).toBeTruthy();
    expect(screen.getByText("Fake integrations · demo content")).toBeTruthy();
    expect(screen.getByText("Demo discovery: live YouTube quota is not used.")).toBeTruthy();
    expect(apiMocks.listProjects).toHaveBeenCalledWith("token");
    expect(apiMocks.getDiscovery).toHaveBeenCalledWith("token", "short");
  });

  it("saves preferences through the read-only load and shows needsBatch", async () => {
    apiMocks.putDiscoveryPreferences.mockResolvedValue(DISCOVERY.preferences);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    apiMocks.getDiscovery.mockResolvedValue(NEEDS_BATCH);
    fireEvent.click(screen.getByRole("button", { name: "Edit preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Save preferences" }));

    await waitFor(() => expect(apiMocks.putDiscoveryPreferences).toHaveBeenCalledWith("token", DISCOVERY.preferences));
    await waitFor(() => expect(apiMocks.getDiscovery).toHaveBeenCalledTimes(2));
    expect(apiMocks.refreshDiscovery).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Preferences saved. No batch was generated; use New ideas when ready."),
    ).toBeTruthy();
    expect(
      screen.getByText("No batch is ready. Use New ideas when you are ready to spend quota."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "New ideas" })).toBeTruthy();
  });

  it("asks for new ideas and trend data as separate actions", async () => {
    apiMocks.refreshDiscovery.mockResolvedValue(DISCOVERY);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("button", { name: "New ideas" }));
    await waitFor(() =>
      expect(apiMocks.refreshDiscovery).toHaveBeenCalledWith("token", "short", "ideas"),
    );
    expect(await screen.findByText(/New ideas generated from the saved trend data/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Update trend data" }));
    await waitFor(() =>
      expect(apiMocks.refreshDiscovery).toHaveBeenCalledWith("token", "short", "evidence"),
    );
    expect(await screen.findByText(/Your cards are unchanged/)).toBeTruthy();
  });

  it("keeps new ideas available when only the trend-data refresh cap is exhausted", async () => {
    apiMocks.getDiscovery.mockResolvedValue({
      ...DISCOVERY,
      account: {
        batchesUsed: 0,
        batchesLimit: 4,
        refreshesUsed: 1,
        refreshesLimit: 1,
        nextBatchAt: null,
        searchInFlight: false,
      },
      quota: {
        ...DISCOVERY.quota,
        status: "ok" as const,
        day: "2026-12-01",
        reason: null,
      },
    });
    render(<StudioPanel getAccessToken={async () => "token"} />);

    await screen.findByText("The three-minute coffee ritual");
    // Building the next batch from stored evidence costs no provider call, so
    // only the source re-read is refused at the cap.
    expect(screen.getByRole("button", { name: "New ideas" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Update trend data" })).toBeDisabled();
    expect(screen.getByText(/Account today: 0\/4 batches, 1\/1 refreshes/)).toBeTruthy();
  });

  it("loads brands when the brands tab opens", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Brands" }));
    await waitFor(() => expect(apiMocks.listBrandRecipes).toHaveBeenCalledWith("token"));
    expect(await screen.findByText(/No brand recipes yet/)).toBeTruthy();
  });

  it("invites a team member and exposes the one-time token", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Team & review" }));
    await waitFor(() => expect(apiMocks.listTeam).toHaveBeenCalledWith("token"));
    expect(await screen.findByText("reviewer@example.com")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Invite email"), {
      target: { value: "new@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create invitation" }));

    await waitFor(() =>
      expect(apiMocks.inviteTeamMember).toHaveBeenCalledWith("token", {
        email: "new@example.com",
        role: "reviewer",
      }),
    );
    expect(await screen.findByDisplayValue("invite-token")).toBeTruthy();
  });

  it("creates an API key and shows the token once", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Developer" }));
    await waitFor(() => expect(apiMocks.listApiKeys).toHaveBeenCalledWith("token"));
    expect(await screen.findByText("Partner integration")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
    await waitFor(() =>
      expect(apiMocks.createApiKey).toHaveBeenCalledWith("token", { label: "External client" }),
    );
    expect(await screen.findByDisplayValue("sf_test_token")).toBeTruthy();
  });

  it("loads saved format plans and language variants in project tools", async () => {
    apiMocks.listProjectFormats.mockResolvedValue([FORMAT_PLAN]);
    apiMocks.listProjectLanguages.mockResolvedValue([LANGUAGE_VARIANT]);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Project tools" }));
    await waitFor(() => expect(apiMocks.listProjectFormats).toHaveBeenCalledWith("token", PROJECT.id));
    expect(await screen.findByText("Saved format plans")).toBeTruthy();
    expect(screen.getByText("Saved language variants")).toBeTruthy();
    expect(screen.getByText("square")).toBeTruthy();
    expect(screen.getByText("es")).toBeTruthy();
  });

  it("marks the newest saved format plan and moves the marker when a plan is created", async () => {
    apiMocks.listProjectFormats.mockResolvedValue([FORMAT_PLAN]);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Project tools" }));
    await waitFor(() => expect(apiMocks.listProjectFormats).toHaveBeenCalledWith("token", PROJECT.id));

    expect(screen.getByText(/Next export canvas:/)).toHaveTextContent("square · 1:1");
    const squareCard = screen.getByText("square", { selector: "strong" }).closest("article");
    expect(squareCard).not.toBeNull();
    expect(within(squareCard!).getByText("Next export")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Plan horizontal" }));
    await waitFor(() =>
      expect(apiMocks.planProjectFormat).toHaveBeenCalledWith("token", PROJECT.id, "horizontal"),
    );

    const horizontalCard = (await screen.findByText("horizontal", { selector: "strong" })).closest("article");
    expect(horizontalCard).not.toBeNull();
    expect(within(horizontalCard!).getByText("Next export")).toBeTruthy();
    expect(within(squareCard!).queryByText("Next export")).toBeNull();
    expect(screen.getByText(/Next export canvas:/)).toHaveTextContent("horizontal · 16:9");
  });

  it("loads YouTube status and opens Google consent from the Publishing tab", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      render(<StudioPanel getAccessToken={async () => "token"} />);
      await screen.findByText("The three-minute coffee ritual");

      fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
      await waitFor(() => expect(apiMocks.getYouTubeConnectionStatus).toHaveBeenCalledWith("token"));
      expect(await screen.findByText("No YouTube channel is connected.")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
      await waitFor(() => expect(apiMocks.startYouTubeConnection).toHaveBeenCalledWith("token"));
      expect(open).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth?state=test",
        "_self",
      );
    } finally {
      open.mockRestore();
    }
  });

  it("shows a connected YouTube channel and disconnects it", async () => {
    apiMocks.getYouTubeConnectionStatus.mockResolvedValue(YOUTUBE_CONNECTED);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
    expect(await screen.findByText("StoryFrame Test Channel")).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Disconnect YouTube" }));
    await waitFor(() => expect(apiMocks.disconnectYouTubeConnection).toHaveBeenCalledWith("token"));
    expect(await screen.findByText(/YouTube channel disconnected/)).toBeTruthy();
  });

  it("opens Publishing and checks status after the OAuth callback returns", async () => {
    window.history.replaceState(null, "", "/?youtube=connected");
    apiMocks.getYouTubeConnectionStatus.mockResolvedValue(YOUTUBE_CONNECTED);
    render(<StudioPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByText("StoryFrame Test Channel")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Publishing" }).getAttribute("aria-selected")).toBe("true");
    expect(window.location.search).toBe("");
  });

  it("opens Team & review with the invitation token from an email link", async () => {
    window.history.replaceState(null, "", "/?invite=email-token");
    render(<StudioPanel getAccessToken={async () => "token"} />);

    expect(await screen.findByDisplayValue("email-token")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Team & review" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(window.location.search).toBe("");
  });

  it("reports YouTube OAuth as unavailable without offering a broken connect action", async () => {
    apiMocks.getYouTubeConnectionStatus.mockRejectedValue(
      new AiRequestError("YOUTUBE_OAUTH_DISABLED", "YouTube OAuth is not configured.", 503),
    );
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
    expect(await screen.findByText(/not configured on this server/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect YouTube" })).toBeNull();
    expect(screen.getByRole("button", { name: "Check YouTube status" })).toBeTruthy();
  });

  it("loads clearly labeled demo analytics for a published draft", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
    await waitFor(() => expect(apiMocks.listPublications).toHaveBeenCalledWith("token"));
    fireEvent.click(await screen.findByRole("button", { name: "Load demo analytics" }));

    await waitFor(() =>
      expect(apiMocks.getPublicationAnalytics).toHaveBeenCalledWith("token", PUBLICATION.id),
    );
    expect(await screen.findByText(/Demo analytics/)).toBeTruthy();
    expect(screen.getByText(/Demo impressions counted once/)).toBeTruthy();
  });
});
