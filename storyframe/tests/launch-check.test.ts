import { describe, expect, it } from "vitest";
import {
  classifyAuthConfig,
  classifyHostedLegalPage,
  classifyRelationDrift,
  classifyVersionProbe,
  compareMigrations,
  diffEnvKeys,
  migrationVersion,
  scanLegalDocument,
  summarize,
} from "../scripts/launch-check";

describe("migration parity", () => {
  const local = [
    "20261128100000_add_rate_card.sql",
    "20261128110000_add_project_r2_accounting.sql",
  ];

  it("derives the version from the filename timestamp", () => {
    expect(migrationVersion(local[0])).toBe("20261128100000");
  });

  it("passes when the hosted history is exactly the local set", () => {
    expect(compareMigrations(local, ["20261128100000", "20261128110000"])).toMatchObject({
      status: "pass",
      localCount: 2,
      remoteCount: 2,
      missing: [],
      extra: [],
      duplicates: [],
    });
  });

  it("reports a migration that is missing on the host", () => {
    expect(compareMigrations(local, ["20261128100000"])).toMatchObject({
      status: "fail",
      missing: ["20261128110000"],
    });
  });

  it("reports a hosted migration that is not in the repository", () => {
    expect(compareMigrations(local, ["20261128100000", "20261128110000", "20261201000000"]))
      .toMatchObject({ status: "fail", extra: ["20261201000000"] });
  });

  it("reports a timestamp recorded twice", () => {
    expect(compareMigrations(local, ["20261128100000", "20261128100000", "20261128110000"]))
      .toMatchObject({ status: "fail", duplicates: ["20261128100000"] });
  });
});

describe("legal placeholders", () => {
  it("flags bracketed uppercase values and the draft banner", () => {
    const scan = scanLegalDocument(
      "PRIVACY_POLICY.md",
      "# Privacy\n\n> **Draft status — remove before publishing.**\n\nEffective [EFFECTIVE DATE].\n",
    );
    expect(scan.status).toBe("fail");
    expect(scan.draftBanner).toBe(true);
    expect(scan.placeholders).toEqual(["[EFFECTIVE DATE]"]);
  });

  it("does not treat a lowercase Markdown link as a placeholder", () => {
    const scan = scanLegalDocument(
      "TERMS.md",
      "# Terms\n\nSee the [Privacy Policy](PRIVACY_POLICY.md).\n",
    );
    expect(scan.status).toBe("pass");
    expect(scan.placeholders).toEqual([]);
  });

  it("fails a served page that still shows the draft notice", () => {
    expect(
      classifyHostedLegalPage(
        "/privacy",
        200,
        "text/html; charset=utf-8",
        '<p class="draft">Draft for review.</p>',
      ),
    ).toMatchObject({ ok: false, draftNotice: true });
  });

  it("accepts a clean served legal page with its heading", () => {
    expect(
      classifyHostedLegalPage(
        "/terms",
        200,
        "text/html; charset=utf-8",
        "<h1>StoryFrame Terms of Service</h1>",
      ),
    ).toMatchObject({ ok: true, status: 200, heading: true });
  });

  it("rejects a bare SPA shell without the legal heading", () => {
    expect(
      classifyHostedLegalPage("/privacy", 200, "text/html; charset=utf-8", '<div id="root"></div>'),
    ).toMatchObject({ ok: false, heading: false });
  });
});

describe("auth configuration", () => {
  const launchReady = {
    site_url: "https://storyframe.example",
    uri_allow_list: "https://storyframe.example,https://storyframe.example/app",
    mailer_autoconfirm: false,
    smtp_host: "smtp.resend.com",
    external_email_enabled: true,
  };

  it("passes an HTTPS site with a named allowlist, confirmation, and SMTP", () => {
    expect(classifyAuthConfig(launchReady)).toMatchObject({
      status: "pass",
      siteUrlIsHttps: true,
      allowListIncludesSite: true,
      allowListHasLoopback: false,
      emailConfirmationsRequired: true,
      customSmtpConfigured: true,
      findings: [],
    });
  });

  it("fails the localhost site URL and the loopback allowlist", () => {
    const check = classifyAuthConfig({
      ...launchReady,
      site_url: "http://localhost:3000",
      uri_allow_list: "http://localhost:3000",
    });
    expect(check.status).toBe("fail");
    expect(check.findings).toContain("site_url is not https");
    expect(check.findings).toContain("uri_allow_list still allows loopback");
  });

  it("fails autoconfirm and a missing SMTP sender", () => {
    const check = classifyAuthConfig({
      ...launchReady,
      mailer_autoconfirm: true,
      smtp_host: "",
    });
    expect(check.findings).toContain("mailer_autoconfirm is true");
    expect(check.findings).toContain("custom SMTP is not configured");
  });

  it("fails when mailer_autoconfirm is absent", () => {
    const check = classifyAuthConfig({
      site_url: launchReady.site_url,
      uri_allow_list: launchReady.uri_allow_list,
      smtp_host: launchReady.smtp_host,
      external_email_enabled: launchReady.external_email_enabled,
    });
    expect(check.status).toBe("fail");
    expect(check.findings).toContain("mailer_autoconfirm is missing");
  });
});

describe("expected hosted key names", () => {
  it("passes when every expected key is present", () => {
    expect(diffEnvKeys(["A", "B"], ["B", "A"])).toMatchObject({
      status: "pass",
      missing: [],
      unexpected: [],
    });
  });

  it("fails a missing required key", () => {
    expect(diffEnvKeys(["A", "B"], ["A"])).toMatchObject({
      status: "fail",
      missing: ["B"],
      missingRequired: ["B"],
      missingOptional: [],
    });
  });

  it("warns, but does not fail, when only optional provider keys are missing", () => {
    expect(diffEnvKeys(["A", "PEXELS_API_KEY"], ["A"])).toMatchObject({
      status: "warn",
      missingRequired: [],
      missingOptional: ["PEXELS_API_KEY"],
    });
    expect(
      diffEnvKeys(["A", "DEEPGRAM_API_KEY", "JSON2VIDEO_API_KEY", "OLLAMA_API_KEY"], ["A"]),
    ).toMatchObject({
      status: "warn",
      missingRequired: [],
      missingOptional: ["DEEPGRAM_API_KEY", "JSON2VIDEO_API_KEY", "OLLAMA_API_KEY"],
    });
  });

  it("warns about an extra key but does not fail", () => {
    expect(diffEnvKeys(["A"], ["A", "EXTRA"])).toMatchObject({
      status: "warn",
      unexpected: ["EXTRA"],
    });
  });

  it("fails a non-public VITE_ key", () => {
    expect(diffEnvKeys(["A"], ["A", "VITE_SECRET_TOKEN"])).toMatchObject({
      status: "fail",
      clientExposed: ["VITE_SECRET_TOKEN"],
    });
    expect(diffEnvKeys(["VITE_SUPABASE_URL"], ["VITE_SUPABASE_URL"]).status).toBe("pass");
  });
});

describe("RLS and grant drift", () => {
  const table = {
    name: "projects",
    kind: "r",
    rls: true,
    browserGrants: 0,
    serviceReads: true,
  };
  const view = {
    name: "project_spend_summary",
    kind: "v",
    rls: false,
    browserGrants: 0,
    serviceReads: true,
  };

  it("passes tables with RLS, no browser grants, and a service read", () => {
    expect(classifyRelationDrift([table, view])).toMatchObject({
      status: "pass",
      tables: 1,
      views: 1,
    });
  });

  it("fails a table without RLS", () => {
    expect(classifyRelationDrift([{ ...table, rls: false }])).toMatchObject({
      status: "fail",
      rlsDisabled: ["projects"],
    });
  });

  it("fails any browser grant, including on a view", () => {
    expect(classifyRelationDrift([{ ...view, browserGrants: 2 }])).toMatchObject({
      status: "fail",
      browserGrants: [{ name: "project_spend_summary", grants: 2 }],
    });
  });

  it("fails a relation the service role cannot read", () => {
    expect(classifyRelationDrift([{ ...table, serviceReads: false }])).toMatchObject({
      status: "fail",
      serviceReadMissing: ["projects"],
    });
  });
});

describe("deployed version probe", () => {
  const body = {
    commit: "0123456789abcdef0123456789abcdef01234567",
    builtAt: "2026-12-02T07:00:00Z",
  };

  it("passes when the origin reports the expected commit without caching", () => {
    expect(
      classifyVersionProbe({
        status: 200,
        contentType: "application/json; charset=utf-8",
        cacheControl: "no-store",
        body,
        expectedCommit: body.commit.toUpperCase(),
      }),
    ).toMatchObject({
      ok: true,
      commit: body.commit,
      builtAt: "2026-12-02T07:00:00.000Z",
      expectedCommit: body.commit,
      noStore: true,
      findings: [],
    });
  });

  it("fails when the origin serves a different commit", () => {
    const probe = classifyVersionProbe({
      status: 200,
      contentType: "application/json",
      cacheControl: "no-store",
      body,
      expectedCommit: "abcdef1",
    });
    expect(probe.ok).toBe(false);
    expect(probe.findings.join(" ")).toContain("does not match expected");
  });

  it("fails a cacheable or non-version response", () => {
    const probe = classifyVersionProbe({
      status: 200,
      contentType: "text/html",
      cacheControl: "public, max-age=60",
      body: null,
    });
    expect(probe.ok).toBe(false);
    expect(probe.findings).toEqual(
      expect.arrayContaining([
        "content-type is not JSON",
        "body has no build commit",
        "Cache-Control is not no-store",
      ]),
    );
  });

  it("passes without an expected commit and reports the live one", () => {
    expect(
      classifyVersionProbe({
        status: 200,
        contentType: "application/json",
        cacheControl: "no-store",
        body,
      }),
    ).toMatchObject({ ok: true, commit: body.commit, expectedCommit: null });
  });
});

describe("launch summary", () => {
  it("is ready only when nothing failed and nothing was skipped", () => {
    expect(summarize(["pass", "warn"])).toMatchObject({ ready: true, pass: 1, warn: 1 });
    expect(summarize(["pass", "skip"])).toMatchObject({ ready: false, skip: 1 });
    expect(summarize(["pass", "fail"])).toMatchObject({ ready: false, fail: 1 });
  });
});
