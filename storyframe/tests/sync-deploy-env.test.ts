import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildPlan,
  isValidTokenKey,
  missingStripeSecrets,
  normalizeOrigin,
  normalizeTokenKey,
  parseDeployEnv,
  planTokenKey,
  serviceEnvValue,
  serviceOrigin,
  syncEnvVars,
  youtubeEntries,
} from "../scripts/sync-deploy-env";

// Pure: reads the deploy file, plans a request, and runs a fake fetch.
// No Render request is made and no credential is read.

const deployYaml = readFileSync(new URL("../render.yaml", import.meta.url), "utf8");
const deploy = parseDeployEnv(deployYaml);
const plan = buildPlan(deploy.values, "https://storyframe-nse9.onrender.com/");

function fetchRecorder(
  respond: (url: string, index: number) => Response = () => new Response("{}", { status: 200 }),
): { calls: { url: string; init: RequestInit }[]; fetchImpl: typeof fetch } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input), calls.length - 1);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("deploy env source", () => {
  it("takes only the literal render.yaml values and leaves every sync:false key alone", () => {
    expect(deploy.values).toEqual({
      NODE_ENV: "production",
      HOST: "0.0.0.0",
      BILLING_PROVIDER: "stripe",
      VIDEO_MAX_BYTES: "67108864",
      LIPSYNC_MAX_INPUT_BYTES: "16777216",
      LIPSYNC_MAX_OUTPUT_BYTES: "67108864",
    });
    // The credentials and the per-service origin are the dashboard's job; the
    // script must have no value for them to send.
    const syncFalseKeys = deployYaml.match(/^\s+sync:\s*false\s*$/gm) ?? [];
    expect(deploy.dashboardKeys).toHaveLength(syncFalseKeys.length);
    for (const key of [
      "APP_ORIGIN",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "SUPABASE_SERVICE_ROLE_KEY",
      "R2_SECRET_ACCESS_KEY",
      "OLLAMA_API_KEY",
    ]) {
      expect(deploy.dashboardKeys).toContain(key);
      expect(deploy.values).not.toHaveProperty(key);
    }
  });

  it("plans the seven non-secret values, deriving APP_ORIGIN from the service URL", () => {
    expect(plan).toHaveLength(7);
    expect(plan.at(-1)).toEqual({
      key: "APP_ORIGIN",
      value: "https://storyframe-nse9.onrender.com",
    });
    expect(plan.map((entry) => entry.value)).not.toContain("false");
  });

  it("rejects an origin with a path or a non-http scheme", () => {
    expect(() => normalizeOrigin("https://storyframe.test/api")).toThrow(/without a path/);
    expect(() => normalizeOrigin("ftp://storyframe.test")).toThrow(/http or https/);
  });
});

describe("deploy env CLI", () => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));

  function run(args: string[], env: Record<string, string> = {}): ReturnType<typeof spawnSync> {
    // The test runner may itself inherit project settings; strip them so each
    // case sees only the values it supplies and never a real credential.
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("YOUTUBE_")),
    );
    return spawnSync(process.execPath, ["--import", "tsx", "scripts/sync-deploy-env.ts", ...args], {
      cwd,
      env: {
        ...base,
        RENDER_API_KEY: "",
        STRIPE_SECRET_KEY: "sk_test_fake",
        STRIPE_WEBHOOK_SECRET: "whsec_fake",
        ...env,
      },
      encoding: "utf8",
    });
  }

  it("exits 2 with a usage message rather than a stack trace", () => {
    // A path in APP_ORIGIN is a configuration mistake, not a crash: the run must
    // stop before any request and say so.
    const badOrigin = run(["--service", "srv-test", "--origin", "https://storyframe.test/api", "--dry-run"]);
    expect(badOrigin.status).toBe(2);
    expect(badOrigin.stderr).toContain("nothing was written");
    expect(badOrigin.stderr).not.toContain("    at ");

    const noService = run(["--origin", "https://storyframe.test", "--dry-run"]);
    expect(noService.status).toBe(2);
    expect(noService.stderr).toContain("Pass --service");
  });

  it("refuses a stripe provider without both secrets", () => {
    const refused = run(["--service", "srv-test", "--origin", "https://storyframe.test", "--dry-run"], {
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("missing: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET");
    expect(refused.stderr).toContain("nothing was written");
    expect(refused.stdout).not.toContain("PLAN  ");
  });

  it("prints the plan and writes nothing on a dry run", () => {
    const dryRun = run([
      "--service",
      "srv-test",
      "--origin",
      "https://storyframe.test",
      "--dry-run",
    ]);
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("PLAN  APP_ORIGIN=https://storyframe.test");
    expect(dryRun.stdout).toContain("PASS  6 non-secret values from render.yaml");
    expect(dryRun.stdout).toContain("22 keys left alone");
    expect(dryRun.stdout).not.toContain("SET  ");
    expect(dryRun.stdout).not.toContain("undefined");
  });

  it("adds every YOUTUBE_* setting to the plan without printing its value", () => {
    const dryRun = run(
      ["--service", "srv-test", "--origin", "https://storyframe.test", "--dry-run", "--youtube"],
      {
        YOUTUBE_DATA_CLIENT_ID: "client-id.apps.googleusercontent.com",
        YOUTUBE_DATA_CLIENT_SECRET: "GOCSPX-test-secret",
        YOUTUBE_UNRELATED: "",
      },
    );
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("2 YOUTUBE_* values from project settings (values hidden)");
    expect(dryRun.stdout).toContain("PLAN  YOUTUBE_DATA_CLIENT_ID=<hidden>");
    expect(dryRun.stdout).toContain("PLAN  YOUTUBE_DATA_CLIENT_SECRET=<hidden>");
    expect(dryRun.stdout).not.toContain("GOCSPX-test-secret");
    expect(dryRun.stdout).not.toContain("client-id.apps.googleusercontent.com");
  });

  it("generates a token key only when asked, and never displays it", () => {
    const dryRun = run(
      [
        "--service",
        "srv-test",
        "--origin",
        "https://storyframe.test",
        "--dry-run",
        "--youtube",
        "--generate-token-key",
      ],
      { YOUTUBE_DATA_CLIENT_ID: "client-id.apps.googleusercontent.com" },
    );
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("GEN   YOUTUBE_TOKEN_ENCRYPTION_KEY");
    expect(dryRun.stdout).toContain("PLAN  YOUTUBE_TOKEN_ENCRYPTION_KEY=<hidden>");

    const withoutYouTube = run([
      "--service",
      "srv-test",
      "--origin",
      "https://storyframe.test",
      "--dry-run",
      "--generate-token-key",
    ]);
    expect(withoutYouTube.status).toBe(2);
    expect(withoutYouTube.stderr).toContain("only apply with --youtube");

    const forceOnly = run([
      "--service",
      "srv-test",
      "--origin",
      "https://storyframe.test",
      "--dry-run",
      "--force",
    ]);
    expect(forceOnly.status).toBe(2);
    expect(forceOnly.stderr).toContain("only apply with --youtube");
  });

  it("requires both Stripe secrets only when stripe is selected", () => {
    expect(
      missingStripeSecrets({ provider: "stripe", secretKey: null, webhookSecret: null }),
    ).toEqual(["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]);
    expect(
      missingStripeSecrets({ provider: "stripe", secretKey: "sk", webhookSecret: null }),
    ).toEqual(["STRIPE_WEBHOOK_SECRET"]);
    expect(
      missingStripeSecrets({ provider: "stripe", secretKey: "sk", webhookSecret: "whsec" }),
    ).toEqual([]);
    expect(
      missingStripeSecrets({ provider: "fake", secretKey: null, webhookSecret: null }),
    ).toEqual([]);
    expect(
      missingStripeSecrets({ provider: undefined, secretKey: null, webhookSecret: null }),
    ).toEqual([]);
  });

  it("reads only non-empty YOUTUBE_* settings, in key order", () => {
    expect(
      youtubeEntries({
        YOUTUBE_DATA_CLIENT_SECRET: "  secret  ",
        YOUTUBE_DATA_CLIENT_ID: "client-id",
        YOUTUBE_DISCOVERY_MODE: "   ",
        APP_ORIGIN: "https://storyframe.test",
        PATH: "/usr/bin",
      }),
    ).toEqual([
      { key: "YOUTUBE_DATA_CLIENT_ID", value: "client-id" },
      { key: "YOUTUBE_DATA_CLIENT_SECRET", value: "secret" },
    ]);
  });

  it("normalizes a 64-hex token key and validates 32 decoded bytes", () => {
    const hex = "ab".repeat(32);
    const base64 = Buffer.from(hex, "hex").toString("base64");
    expect(normalizeTokenKey(hex)).toBe(base64);
    expect(normalizeTokenKey(`  ${base64}  `)).toBe(base64);
    expect(isValidTokenKey(hex)).toBe(true);
    expect(isValidTokenKey(base64)).toBe(true);
    expect(isValidTokenKey("short")).toBe(false);
  });

  it("plans an explicit key, a generated key, or a refusal", () => {
    const hex = "ab".repeat(32);
    const base64 = Buffer.from(hex, "hex").toString("base64");
    expect(planTokenKey({ project: hex, existing: "old", generate: false, force: false })).toEqual({
      action: "keep",
      value: base64,
    });
    expect(
      planTokenKey({ project: "short", existing: null, generate: false, force: false }),
    ).toEqual({ action: "invalid" });
    expect(planTokenKey({ project: "", existing: null, generate: false, force: false })).toEqual({
      action: "none",
    });
    const generated = planTokenKey({ project: "", existing: null, generate: true, force: false });
    expect(generated.action).toBe("generate");
    if (generated.action === "generate") {
      expect(Buffer.from(generated.value, "base64")).toHaveLength(32);
    }
    expect(planTokenKey({ project: "", existing: "old", generate: true, force: false })).toEqual({
      action: "refuse",
    });
    expect(planTokenKey({ project: "", existing: "old", generate: true, force: true }).action).toBe(
      "generate",
    );
  });

  it("reads one service env value without writing it", async () => {
    const key = "test-token-key";
    const { calls, fetchImpl } = fetchRecorder(
      () => new Response(JSON.stringify({ key, value: "stored-key" }), { status: 200 }),
    );
    expect(
      await serviceEnvValue({
        serviceId: "srv-test",
        key,
        apiKey: "render-key",
        fetchImpl,
        apiBase: "https://api.test/v1",
      }),
    ).toBe("stored-key");
    expect(calls[0]?.url).toBe("https://api.test/v1/services/srv-test/env-vars/test-token-key");
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe(
      "Bearer render-key",
    );

    const missing = fetchRecorder(() => new Response("not found", { status: 404 }));
    expect(
      await serviceEnvValue({
        serviceId: "srv-test",
        key,
        apiKey: "render-key",
        fetchImpl: missing.fetchImpl,
        apiBase: "https://api.test/v1",
      }),
    ).toBeNull();

    const denied = fetchRecorder(() => new Response("unauthorized", { status: 401 }));
    await expect(
      serviceEnvValue({
        serviceId: "srv-test",
        key,
        apiKey: "render-key",
        fetchImpl: denied.fetchImpl,
        apiBase: "https://api.test/v1",
      }),
    ).rejects.toThrow(/401/);
  });
});

describe("deploy env sync", () => {
  it("PUTs each key on its own so a stored credential is never replaced", async () => {
    const { calls, fetchImpl } = fetchRecorder();
    const results = await syncEnvVars({
      serviceId: "srv-test",
      apiKey: "render-key",
      entries: plan,
      fetchImpl,
      apiBase: "https://api.test/v1",
    });

    expect(results.every((result) => result.ok)).toBe(true);
    expect(calls).toHaveLength(plan.length);
    expect(calls[0]?.url).toBe("https://api.test/v1/services/srv-test/env-vars/NODE_ENV");
    expect(calls[0]?.init.method).toBe("PUT");
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer render-key");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ value: "production" });

    // One key per request: no bulk body that could drop a credential.
    const sentKeys = calls.map((call) => call.url.slice(call.url.lastIndexOf("/") + 1));
    expect(sentKeys).toEqual(plan.map((entry) => entry.key));
    expect(sentKeys).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("reports a failed key and still attempts the rest", async () => {
    const { fetchImpl } = fetchRecorder((_url, index) =>
      index === 0 ? new Response("unauthorized", { status: 401 }) : new Response("{}", { status: 200 }),
    );
    const results = await syncEnvVars({
      serviceId: "srv-test",
      apiKey: "render-key",
      entries: plan,
      fetchImpl,
      apiBase: "https://api.test/v1",
    });

    expect(results[0]).toMatchObject({ key: "NODE_ENV", ok: false, status: 401 });
    expect(results.slice(1).every((result) => result.ok)).toBe(true);
  });

  it("reads APP_ORIGIN from the service's own URL", async () => {
    const { fetchImpl } = fetchRecorder(
      () =>
        new Response(JSON.stringify({ serviceDetails: { url: "https://storyframe-nse9.onrender.com" } }), {
          status: 200,
        }),
    );
    expect(await serviceOrigin({ serviceId: "srv-test", apiKey: "render-key", fetchImpl })).toBe(
      "https://storyframe-nse9.onrender.com",
    );

    const missing = fetchRecorder(() => new Response(JSON.stringify({ serviceDetails: {} }), { status: 200 }));
    await expect(
      serviceOrigin({ serviceId: "srv-test", apiKey: "render-key", fetchImpl: missing.fetchImpl }),
    ).rejects.toThrow(/no service URL/);
  });
});
