// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { emptyDocument } from "../shared/project-defaults";
import type { ProjectRecord, ProjectSummary } from "../shared/project-contract";
import type {
  AnalyticsObservation,
  ApiKeyCreated,
  ApiKeyView,
  DiscoveryEvidence,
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
  refreshStudioTemplate: vi.fn(),
  getSavedIdeas: vi.fn(),
  createProjectFromDiscoveryIdea: vi.fn(),
  refreshDiscovery: vi.fn(),
  putDiscoveryPreferences: vi.fn(),
  listTeam: vi.fn(),
  inviteTeamMember: vi.fn(),
  revokeTeamMember: vi.fn(),
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  listPublications: vi.fn(),
  updatePublicationDraft: vi.fn(),
  cancelPublicationDraft: vi.fn(),
  confirmPublication: vi.fn(),
  listPublicationCandidates: vi.fn(),
  reconcilePublication: vi.fn(),
  releasePublicationVideo: vi.fn(),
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

const IDEA_PROJECT: ProjectRecord = {
  ...PROJECT,
  id: "project-from-idea",
  title: "Reviewed coffee project",
  document: emptyDocument("story", "short"),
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
  reconcileAttempts: 0,
  reconcileNextAttemptAt: null,
  reconcileNotifiedAt: null,
  reconcileTerminalReason: null,
  reconcilePausedAt: null,
};

const DRAFT: Publication = {
  ...PUBLICATION,
  status: "draft",
  providerPostId: null,
  providerUrl: null,
  confirmedAt: null,
};

const SECOND_DRAFT: Publication = {
  ...DRAFT,
  id: "publication-2",
  title: "The afternoon pour",
  visibility: "unlisted",
  scheduledAt: "2027-01-02T12:00:00.000Z",
  projectVersion: 2,
  renderFingerprint: "e".repeat(64),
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

const FILTER_EVIDENCE: DiscoveryEvidence[] = [
  {
    id: "evidence-us-en",
    provider: "fake-demo",
    sourceUrl: "https://example.invalid/demo/us",
    sourceId: "demo-us",
    title: "US survey",
    publishedAt: null,
    retrievedAt: NOW,
    region: "US",
    language: "en",
    metrics: {},
    metricObservedAt: null,
    expiresAt: "2099-01-01T00:00:00.000Z",
    demo: true,
  },
  {
    id: "evidence-de-de",
    provider: "fake-demo",
    sourceUrl: "https://example.invalid/demo/de",
    sourceId: "demo-de",
    title: "DE survey",
    publishedAt: null,
    retrievedAt: NOW,
    region: "DE",
    language: "de",
    metrics: {},
    metricObservedAt: null,
    expiresAt: "2000-01-01T00:00:00.000Z",
    demo: true,
  },
];

const FILTER_DISCOVERY: DiscoveryStateResponse = {
  ...DISCOVERY,
  evidence: FILTER_EVIDENCE,
  ideas: [
    {
      ...DISCOVERY.ideas[0],
      id: "idea-filter-a",
      title: "Espresso for beginners",
      durationSeconds: 45,
      contentGoal: "educate",
      audienceFit: "New home baristas",
      prompt: "Open on a scale and a warm cup.",
      evidenceIds: ["evidence-us-en"],
      evidenceClass: "demo",
    },
    {
      ...DISCOVERY.ideas[0],
      id: "idea-filter-b",
      title: "The ten-minute pour-over ritual",
      durationSeconds: 600,
      contentGoal: "entertain",
      audienceFit: "Weekend hobbyists",
      prompt: "Cold open on a kettle.",
      evidenceIds: ["evidence-de-de"],
      evidenceClass: "demo",
    },
    {
      ...DISCOVERY.ideas[0],
      id: "idea-filter-c",
      title: "Milk steaming mistakes",
      durationSeconds: 30,
      contentGoal: "educate",
      audienceFit: null,
      prompt: "Show curdled milk first.",
      evidenceIds: [],
      evidenceClass: "none",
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
    apiMocks.updatePublicationDraft.mockResolvedValue(DRAFT);
    apiMocks.cancelPublicationDraft.mockResolvedValue({ ...DRAFT, status: "canceled" });
    apiMocks.confirmPublication.mockResolvedValue({
      ...DRAFT,
      status: "published",
      providerPostId: "fake-post-2",
      confirmedAt: NOW,
    });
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

  it("lets the owner edit and cancel a draft before confirmation", async () => {
    apiMocks.listPublications.mockResolvedValue([DRAFT]);
    apiMocks.updatePublicationDraft.mockImplementation(
      async (_token: string, _id: string, input: Partial<Publication>) => ({ ...DRAFT, ...input }),
    );
    apiMocks.cancelPublicationDraft.mockImplementation(async () => ({
      ...DRAFT,
      title: "Corrected draft title",
      status: "canceled",
    }));

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review draft" }));

    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Draft title"), {
      target: { value: "Corrected draft title" },
    });
    fireEvent.change(screen.getByLabelText("Draft visibility"), {
      target: { value: "unlisted" },
    });
    fireEvent.change(screen.getByLabelText("Draft scheduled at"), {
      target: { value: "2027-02-01T09:30:00.000Z" },
    });
    fireEvent.change(screen.getByLabelText("Draft timezone"), {
      target: { value: "America/New_York" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(apiMocks.updatePublicationDraft).toHaveBeenCalledWith("token", DRAFT.id, {
        title: "Corrected draft title",
        visibility: "unlisted",
        scheduledAt: "2027-02-01T09:30:00.000Z",
        timezone: "America/New_York",
      }),
    );
    expect(await screen.findByText(/Updated draft "Corrected draft title"/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancel" }));
    await waitFor(() =>
      expect(apiMocks.cancelPublicationDraft).toHaveBeenCalledWith("token", DRAFT.id),
    );
    expect(await screen.findByText(/Canceled draft "Corrected draft title"/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm exact fake publication" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Review draft" })).toBeNull();
  });

  it("closes the edit form when another draft is selected", async () => {
    apiMocks.listPublications.mockResolvedValue([DRAFT, SECOND_DRAFT]);
    apiMocks.updatePublicationDraft.mockImplementation(
      async (_token: string, id: string, input: Partial<Publication>) => ({
        ...(id === SECOND_DRAFT.id ? SECOND_DRAFT : DRAFT),
        ...input,
      }),
    );

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    fireEvent.click((await screen.findAllByRole("button", { name: "Review draft" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Draft title"), {
      target: { value: "Edit meant for the first draft" },
    });

    fireEvent.click(screen.getAllByRole("button", { name: "Review draft" })[1]);
    expect(screen.queryByLabelText("Draft title")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(screen.getByLabelText("Draft title")).toHaveValue("The afternoon pour");
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(apiMocks.updatePublicationDraft).toHaveBeenCalledWith("token", SECOND_DRAFT.id, {
        title: SECOND_DRAFT.title,
        visibility: SECOND_DRAFT.visibility,
        scheduledAt: SECOND_DRAFT.scheduledAt,
        timezone: SECOND_DRAFT.timezone,
      }),
    );
    expect(apiMocks.updatePublicationDraft).not.toHaveBeenCalledWith(
      "token",
      DRAFT.id,
      expect.objectContaining({ title: "Edit meant for the first draft" }),
    );
  });

  it("closes the edit form when the selected draft is confirmed", async () => {
    apiMocks.listPublications.mockResolvedValue([DRAFT]);

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(screen.getByLabelText("Draft title")).toHaveValue(DRAFT.title);

    fireEvent.click(screen.getByRole("button", { name: "Confirm exact fake publication" }));

    await waitFor(() =>
      expect(apiMocks.confirmPublication).toHaveBeenCalledWith(
        "token",
        DRAFT.id,
        DRAFT.renderFingerprint,
      ),
    );
    expect(screen.queryByLabelText("Draft title")).toBeNull();
  });

  it("reconciles an ambiguous publication and shows that it resolved", async () => {
    const ambiguous: Publication = {
      ...PUBLICATION,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
    };
    apiMocks.listPublications.mockResolvedValue([ambiguous]);
    apiMocks.reconcilePublication.mockResolvedValue({
      publication: {
        ...ambiguous,
        status: "published",
        providerPostId: "yt_live",
        providerUrl: "https://www.youtube.com/watch?v=yt_live",
        confirmedAt: NOW,
        demo: false,
      },
      reconciled: "published",
    });

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    const reconcile = await screen.findByRole("button", { name: "Reconcile with YouTube" });
    fireEvent.click(reconcile);

    await waitFor(() =>
      expect(apiMocks.reconcilePublication).toHaveBeenCalledWith("token", ambiguous.id, false),
    );
    expect(await screen.findByText(/Resolved: YouTube confirmed the upload/)).toBeTruthy();
  });

  it("shows the automatic reconciliation state and heals the card without a reload", async () => {
    const ambiguous: Publication = {
      ...PUBLICATION,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      reconcileAttempts: 2,
      reconcileNextAttemptAt: "2026-11-28T12:00:10.000Z",
      reconcileNotifiedAt: null,
    };
    const healed: Publication = {
      ...ambiguous,
      status: "published",
      providerPostId: "yt_auto",
      providerUrl: "https://www.youtube.com/watch?v=yt_auto",
      confirmedAt: NOW,
      demo: false,
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
    };
    apiMocks.listPublications.mockResolvedValueOnce([ambiguous]).mockResolvedValue([healed]);

    render(<StudioPanel getAccessToken={async () => "token"} publicationPollMs={100} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    expect(await screen.findByText(/Automatic checks: 2\./)).toBeTruthy();
    expect(screen.getByText(/Next check/)).toBeTruthy();

    // The background refresh replaces the card in place, with no reload.
    expect(await screen.findByRole("button", { name: "Load analytics" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconcile with YouTube" })).toBeNull();
    expect(screen.queryByText(/Automatic checks:/)).toBeNull();
  });

  it("releases a mistakenly linked live video only after confirmation", async () => {
    const linked: Publication = {
      ...PUBLICATION,
      status: "published",
      demo: false,
      providerPostId: "yt_wrong",
      providerUrl: "https://www.youtube.com/watch?v=yt_wrong",
      confirmedAt: NOW,
    };
    const released: Publication = {
      ...linked,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      reconcilePausedAt: NOW,
    };
    apiMocks.listPublications.mockResolvedValue([linked]);
    apiMocks.releasePublicationVideo.mockResolvedValue(released);

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    fireEvent.click(await screen.findByRole("button", { name: "Release linked video" }));
    expect(apiMocks.releasePublicationVideo).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm release" }));
    await waitFor(() =>
      expect(apiMocks.releasePublicationVideo).toHaveBeenCalledWith("token", linked.id),
    );
    expect(await screen.findByText(/Linked video released/)).toBeTruthy();
    expect(
      await screen.findByText(/Automatic checks are paused because you released the linked video/),
    ).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Reconcile with YouTube" })).toBeTruthy();
  });

  it("shows when automatic reconciliation stopped and notified the owner", async () => {
    const stopped: Publication = {
      ...PUBLICATION,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
      reconcileAttempts: 3,
      reconcileNextAttemptAt: null,
      reconcileNotifiedAt: NOW,
    };
    apiMocks.listPublications.mockResolvedValue([stopped]);

    render(<StudioPanel getAccessToken={async () => "token"} publicationPollMs={60_000} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    expect(
      await screen.findByText(/Automatic reconciliation stopped after 3 checks; the owner was notified/),
    ).toBeTruthy();
  });

  it.each([
    ["reauth", /Reconnect YouTube, then reconcile/],
    ["connect", /Connect a YouTube channel, then reconcile/],
    ["channel-changed", /Reconnect the YouTube channel that received this upload, then reconcile/],
    ["multiple", /Choose the matching video below, then attach it/],
  ] as const)(
    "shows the required %s action when reconciliation stopped without email",
    async (reason, action) => {
      const stopped: Publication = {
        ...PUBLICATION,
        status: "ambiguous",
        providerPostId: null,
        providerUrl: null,
        confirmedAt: null,
        reconcileAttempts: 0,
        reconcileNextAttemptAt: null,
        reconcileNotifiedAt: null,
        reconcileTerminalReason: reason,
      };
      apiMocks.listPublications.mockResolvedValue([stopped]);

      render(<StudioPanel getAccessToken={async () => "token"} publicationPollMs={60_000} />);
      await screen.findByText("The three-minute coffee ritual");
      fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

      expect(await screen.findByText(/Automatic reconciliation stopped/)).toBeTruthy();
      expect(screen.getByText(action)).toBeTruthy();
      expect(screen.queryByText(/owner was also notified/)).toBeNull();
    },
  );

  it("attaches a matching candidate from the video picker", async () => {
    const ambiguous: Publication = {
      ...PUBLICATION,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
    };
    apiMocks.listPublications.mockResolvedValue([ambiguous]);
    apiMocks.listPublicationCandidates.mockResolvedValue([
      {
        videoId: "yt_match",
        title: "Edited in YouTube Studio",
        publishedAt: NOW,
        url: "https://www.youtube.com/watch?v=yt_match",
      },
    ]);
    apiMocks.reconcilePublication.mockResolvedValue({
      publication: {
        ...ambiguous,
        status: "published",
        providerPostId: "yt_match",
        providerUrl: "https://www.youtube.com/watch?v=yt_match",
        confirmedAt: NOW,
        demo: false,
      },
      reconciled: "published",
    });

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    fireEvent.click(await screen.findByRole("button", { name: "Choose the video" }));
    await waitFor(() =>
      expect(apiMocks.listPublicationCandidates).toHaveBeenCalledWith("token", ambiguous.id),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Use this video" }));

    await waitFor(() =>
      expect(apiMocks.reconcilePublication).toHaveBeenCalledWith(
        "token",
        ambiguous.id,
        false,
        "yt_match",
      ),
    );
    expect(await screen.findByText(/Resolved: YouTube confirmed the upload/)).toBeTruthy();
  });

  it("shows pending, multiple-match, ambiguous, and retryable reconcile results", async () => {
    const ambiguous: Publication = {
      ...PUBLICATION,
      status: "ambiguous",
      providerPostId: null,
      providerUrl: null,
      confirmedAt: null,
    };
    apiMocks.listPublications.mockResolvedValue([ambiguous]);
    apiMocks.reconcilePublication
      .mockRejectedValueOnce(
        new AiRequestError(
          "PUBLICATION_RECONCILIATION_PENDING",
          "Wait 30 more seconds before reconciling; the upload may still appear.",
          409,
        ),
      )
      .mockRejectedValueOnce(
        new AiRequestError(
          "PUBLICATION_MULTIPLE_MATCHES",
          "More than one recent upload matches this draft.",
          409,
        ),
      )
      .mockRejectedValueOnce(
        new AiRequestError("PUBLICATION_AMBIGUOUS", "No matching upload was found.", 409),
      )
      .mockResolvedValueOnce({
        publication: { ...ambiguous, status: "draft" },
        reconciled: "not-uploaded",
      });

    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    fireEvent.click(await screen.findByRole("button", { name: "Reconcile with YouTube" }));
    expect(await screen.findByText(/Pending: Wait 30 more seconds/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reconcile with YouTube" }));
    expect(await screen.findByText(/Multiple matching uploads/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reconcile with YouTube" }));
    expect(await screen.findByText(/Still ambiguous: no matching upload/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm it wasn't uploaded" }));
    await waitFor(() =>
      expect(apiMocks.reconcilePublication).toHaveBeenLastCalledWith("token", ambiguous.id, true),
    );
    expect(await screen.findByText(/Needs a retry:/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconcile with YouTube" })).toBeNull();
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

  it("shows audience fit, prompt, and evidence status on each card", async () => {
    apiMocks.getDiscovery.mockResolvedValue(FILTER_DISCOVERY);
    render(<StudioPanel getAccessToken={async () => "token"} />);

    const current = (await screen.findByText("Espresso for beginners")).closest("article");
    expect(current).not.toBeNull();
    expect(within(current!).getByText("Audience fit: New home baristas")).toBeTruthy();
    expect(within(current!).getByText("Open on a scale and a warm cup.")).toBeTruthy();
    expect(within(current!).getByText(/Demo evidence · 1\/1 sources current/)).toBeTruthy();

    const expired = screen.getByText("The ten-minute pour-over ritual").closest("article");
    expect(within(expired!).getByText(/Demo evidence · 0\/1 sources current \(1 expired\)/)).toBeTruthy();

    const bare = screen.getByText("Milk steaming mistakes").closest("article");
    expect(within(bare!).getByText(/No evidence linked/)).toBeTruthy();
    expect(within(bare!).queryByText(/Audience fit/)).toBeNull();
  });

  it("filters the loaded cards by duration, goal, and evidence type", async () => {
    apiMocks.getDiscovery.mockResolvedValue(FILTER_DISCOVERY);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("Espresso for beginners");
    expect(screen.getByText("Showing 3 of 3 cards.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Duration"), { target: { value: "long" } });
    expect(screen.getByText("Showing 1 of 3 cards.")).toBeTruthy();
    expect(screen.getByText("The ten-minute pour-over ritual")).toBeTruthy();
    expect(screen.queryByText("Espresso for beginners")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "entertain" } });
    expect(screen.getByText("Showing 1 of 3 cards.")).toBeTruthy();
    expect(screen.getByText("The ten-minute pour-over ritual")).toBeTruthy();
    expect(screen.queryByText("Milk steaming mistakes")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByLabelText("Evidence type"), { target: { value: "none" } });
    expect(screen.getByText("Showing 1 of 3 cards.")).toBeTruthy();
    expect(screen.getByText("Milk steaming mistakes")).toBeTruthy();
    expect(screen.queryByText("Espresso for beginners")).toBeNull();
  });

  it("filters by keyword, evidence region, and evidence language", async () => {
    apiMocks.getDiscovery.mockResolvedValue(FILTER_DISCOVERY);
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("Espresso for beginners");

    fireEvent.change(screen.getByLabelText("Filter by niche or keyword"), { target: { value: "milk" } });
    expect(screen.getByText("Showing 1 of 3 cards.")).toBeTruthy();
    expect(screen.getByText("Milk steaming mistakes")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByLabelText("Evidence region"), { target: { value: "DE" } });
    expect(screen.getByText("Showing 1 of 3 cards.")).toBeTruthy();
    expect(screen.getByText("The ten-minute pour-over ritual")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Evidence language"), { target: { value: "de" } });
    expect(screen.getByText("The ten-minute pour-over ritual")).toBeTruthy();

    // A region and language that no single cited source satisfies empties the grid.
    fireEvent.change(screen.getByLabelText("Evidence region"), { target: { value: "US" } });
    expect(screen.getByText("Showing 0 of 3 cards.")).toBeTruthy();
    expect(
      screen.getByText("No cards match these filters. Clear the filters to see the whole batch."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Showing 3 of 3 cards.")).toBeTruthy();
  });

  it("reviews an editable project summary and creates nothing until it is accepted", async () => {
    apiMocks.createProjectFromDiscoveryIdea.mockResolvedValue({
      project: IDEA_PROJECT,
      idea: { ...DISCOVERY.ideas[0], state: "used", projectId: IDEA_PROJECT.id },
    });
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("button", { name: "Review project" }));

    // Opening the summary must not create a project by itself.
    expect(apiMocks.createProjectFromDiscoveryIdea).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Project title")).toHaveValue("The three-minute coffee ritual");
    expect(screen.getByLabelText("Topic")).toHaveValue("The three-minute coffee ritual");
    expect(screen.getByLabelText("Audience")).toHaveValue("first-time buyers");
    expect(screen.getByLabelText("Duration (seconds)")).toHaveValue(45);
    expect(screen.getByLabelText("Summary")).toHaveValue("Show the smallest useful setup.");
    expect(screen.getByLabelText("Scene outline (one scene per line)")).toHaveValue(
      "Opening\nSetup",
    );

    fireEvent.change(screen.getByLabelText("Project title"), {
      target: { value: "Reviewed coffee project" },
    });
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "A calmer morning" } });
    fireEvent.change(screen.getByLabelText("Duration (seconds)"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Scene outline (one scene per line)"), {
      target: { value: "Cold open\nGrind\nBrew" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(apiMocks.createProjectFromDiscoveryIdea).toHaveBeenCalledWith("token", "idea-1", {
        title: "Reviewed coffee project",
        topic: "A calmer morning",
        audience: "first-time buyers",
        goal: "educate",
        tone: "clear",
        durationSeconds: 30,
        summary: "Show the smallest useful setup.",
        outline: ["Cold open", "Grind", "Brew"],
      }),
    );
    expect(await screen.findByText(/Created "Reviewed coffee project"/)).toBeTruthy();
    expect(screen.queryByLabelText("Project title")).toBeNull();
  });

  it("cancels the project summary without creating anything", async () => {
    render(<StudioPanel getAccessToken={async () => "token"} />);
    await screen.findByText("The three-minute coffee ritual");

    fireEvent.click(screen.getByRole("button", { name: "Review project" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Project title")).toBeNull();
    expect(apiMocks.createProjectFromDiscoveryIdea).not.toHaveBeenCalled();
  });
});
