import { describe, expect, it } from "vitest";
import { buildGateEnv } from "../scripts/gate-env";

const LOCAL_OAUTH_KEYS = [
  "YOUTUBE_DATA_CLIENT_ID",
  "YOUTUBE_DATA_CLIENT_SECRET",
  "YOUTUBE_OAUTH_FLOW",
  "YOUTUBE_OAUTH_REDIRECT_URI",
  "YOUTUBE_TOKEN_ENCRYPTION_KEY",
] as const;

describe("YouTube gate .env precedence", () => {
  it("lets .env override only the local OAuth keys", () => {
    const fileEnv: NodeJS.ProcessEnv = {
      SUPABASE_URL: "https://file.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "file-service-role",
      YOUTUBE_DISCOVERY_MODE: "demo",
      YOUTUBE_DATA_API_KEY: "file-data-api-key",
      APP_ORIGIN: "https://file.test",
    };
    const env: NodeJS.ProcessEnv = {
      SUPABASE_URL: "https://explicit.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "explicit-service-role",
      YOUTUBE_DISCOVERY_MODE: "live",
      YOUTUBE_DATA_API_KEY: "explicit-data-api-key",
      APP_ORIGIN: "https://explicit.test",
    };
    for (const key of LOCAL_OAUTH_KEYS) {
      fileEnv[key] = `rotated:${key}`;
      env[key] = `stale:${key}`;
    }

    const gateEnv = buildGateEnv(fileEnv, env);

    for (const key of LOCAL_OAUTH_KEYS) {
      expect(gateEnv[key]).toBe(`rotated:${key}`);
    }
    // The blanket override this replaced would have selected the file values.
    expect(gateEnv.SUPABASE_URL).toBe("https://explicit.supabase.co");
    expect(gateEnv.SUPABASE_SERVICE_ROLE_KEY).toBe("explicit-service-role");
    expect(gateEnv.YOUTUBE_DISCOVERY_MODE).toBe("live");
    expect(gateEnv.YOUTUBE_DATA_API_KEY).toBe("explicit-data-api-key");
    expect(gateEnv.APP_ORIGIN).toBe("https://explicit.test");
  });

  it("fills a key only when the environment leaves it unset", () => {
    const gateEnv = buildGateEnv({ SUPABASE_URL: "https://file.supabase.co" }, {});

    expect(gateEnv.SUPABASE_URL).toBe("https://file.supabase.co");
  });

  it("ignores empty and whitespace-only .env placeholders", () => {
    const fileEnv: NodeJS.ProcessEnv = {
      YOUTUBE_DATA_CLIENT_ID: "",
      YOUTUBE_DATA_CLIENT_SECRET: "   ",
      SUPABASE_URL: "",
    };
    const env: NodeJS.ProcessEnv = {
      YOUTUBE_DATA_CLIENT_ID: "real-client-id",
      YOUTUBE_DATA_CLIENT_SECRET: "real-client-secret",
      SUPABASE_URL: "https://explicit.supabase.co",
    };

    const gateEnv = buildGateEnv(fileEnv, env);

    for (const key of [
      "YOUTUBE_DATA_CLIENT_ID",
      "YOUTUBE_DATA_CLIENT_SECRET",
      "SUPABASE_URL",
    ] as const) {
      expect(gateEnv[key]).toBe(env[key]);
    }
  });
});
