import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  emptyYouTubeGateFacts,
  formatYouTubeGateReport,
  loadYouTubeGateFacts,
  runYouTubeGate,
  type YouTubeGateFacts,
} from "../server/youtube-gate";

const CLIENT_ID = "gate-test.apps.googleusercontent.com";
const ENV: NodeJS.ProcessEnv = {
  APP_ORIGIN: "https://storyframe.test",
  YOUTUBE_DATA_CLIENT_ID: CLIENT_ID,
  YOUTUBE_DATA_CLIENT_SECRET: "gate-test-secret",
  YOUTUBE_OAUTH_FLOW: "secret",
  YOUTUBE_OAUTH_REDIRECT_URI: "https://storyframe.test/api/oauth/google/callback",
  YOUTUBE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64"),
};

function completeFacts(): YouTubeGateFacts {
  return {
    schemaVersion: 1,
    clientType: "web",
    project: {
      id: "storyframe-production",
      number: "123456789012",
      ownsClientId: true,
      ownsApiKey: true,
      registeredRedirectUris: [
        "https://storyframe.test/api/oauth/google/callback",
        "http://localhost:8787/api/oauth/google/callback",
      ],
    },
    channel: {
      authorized: true,
      channelId: "UC-test-channel",
      testUploadVideoId: "abc123",
      demoVideoUrl: "https://youtu.be/abc123",
    },
    legal: {
      privacyPolicyUrl: "https://storyframe.test/privacy",
      termsUrl: "https://storyframe.test/terms",
    },
    confirmed: {
      projectApisAndConsent: true,
      legalLinksAndReview: true,
      complianceTermsAndPolicies: true,
      complianceJustificationQuotaAuditVerification: true,
      lifecycle: true,
    },
  };
}

describe("YouTube submission gate", () => {
  it("passes the full gate only when local checks and every fact are confirmed", () => {
    const result = runYouTubeGate({ env: ENV, facts: completeFacts(), factsPath: "test-facts.json" });
    expect(result.summary.failed).toBe(0);
    expect(result.summary.pending).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.checks.every((item) => item.state === "pass")).toBe(true);
    expect(result.checks.filter((item) => item.id === "channel-authorized")).toHaveLength(1);
  });

  it("runs only local OAuth checks with --technical and does not read facts", () => {
    const result = runYouTubeGate({
      env: ENV,
      technicalOnly: true,
      factsPath: "/definitely/missing/youtube-gate-facts.json",
    });
    expect(result.ok).toBe(true);
    expect(result.factsError).toBeNull();
    expect(result.checks.every((item) => item.local)).toBe(true);
    expect(result.checks.some((item) => item.id === "facts-manifest")).toBe(false);
    expect(result.checks.some((item) => item.id === "legal-privacy-policy")).toBe(false);
    expect(result.checks.some((item) => item.id === "implementation")).toBe(true);
  });

  it("fails the credential flow when the confidential client has no secret", () => {
    const result = runYouTubeGate({
      env: { ...ENV, YOUTUBE_DATA_CLIENT_SECRET: "" },
      facts: completeFacts(),
      technicalOnly: true,
    });
    expect(result.ok).toBe(false);
    expect(result.checks.find((item) => item.id === "credential-flow")?.state).toBe("fail");
  });

  it("keeps unconfirmed client inputs and submission facts pending", () => {
    const result = runYouTubeGate({ env: ENV, facts: emptyYouTubeGateFacts(), factsPath: "test-facts.json" });
    expect(result.ok).toBe(false);
    expect(result.checks.find((item) => item.id === "client-type")?.state).toBe("pending");
    expect(result.checks.find((item) => item.id === "project-ownership")?.state).toBe("pending");
    expect(result.checks.find((item) => item.id === "legal-privacy-policy")?.state).toBe("pending");
  });

  it("fails a legal page that is not public HTTPS on the app host", () => {
    const facts = completeFacts();
    facts.legal.privacyPolicyUrl = "http://storyframe.test/privacy";
    const result = runYouTubeGate({ env: ENV, facts, factsPath: "test-facts.json" });
    expect(result.ok).toBe(false);
    expect(result.checks.find((item) => item.id === "legal-privacy-policy")?.state).toBe("fail");
  });

  it("fails registered callbacks that omit the local redirect", () => {
    const facts = completeFacts();
    facts.project.registeredRedirectUris = ["https://storyframe.test/api/oauth/google/callback"];
    const result = runYouTubeGate({ env: ENV, facts, factsPath: "test-facts.json" });
    expect(result.checks.find((item) => item.id === "project-redirects")?.state).toBe("fail");
  });

  it("loads the checked-in facts manifest without inventing confirmations", () => {
    const loaded = loadYouTubeGateFacts();
    expect(loaded.error).toBeNull();
    expect(loaded.facts.schemaVersion).toBe(1);
    expect(loaded.facts.clientType).toBe("unknown");
    expect(loaded.facts.confirmed.projectApisAndConsent).toBeNull();
  });

  it("reports an unreadable or malformed facts file instead of throwing", () => {
    const directory = mkdtempSync(join(tmpdir(), "youtube-gate-"));
    try {
      const malformed = join(directory, "facts.json");
      writeFileSync(malformed, "{not-json");
      expect(loadYouTubeGateFacts(malformed).error).toContain("Could not read gate facts");
      expect(loadYouTubeGateFacts(join(directory, "missing.json")).error).toContain("Could not read gate facts");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("formats a readable blocked report without secrets", () => {
    const result = runYouTubeGate({ env: ENV, facts: emptyYouTubeGateFacts(), factsPath: "test-facts.json" });
    const report = formatYouTubeGateReport(result);
    expect(report).toContain("YouTube submission gate: BLOCKED");
    expect(report).toContain("Client inputs");
    expect(report).toContain("PENDING");
    expect(report).not.toContain(ENV.YOUTUBE_DATA_CLIENT_SECRET as string);
  });
});
