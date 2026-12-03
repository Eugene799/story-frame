import { describe, expect, it } from "vitest";
import { loadConfig } from "../server/config";

// Pure configuration test: no provider, Supabase, or server request is made.

describe("transcription source URL lifetime", () => {
  it("exceeds the default provider timeout by 60 seconds", () => {
    const config = loadConfig({});
    expect(config.footageTranscription.timeoutMs).toBe(300_000);
    expect(config.footageTranscription.sourceUrlSeconds).toBe(360);
  });

  it("grows with a longer provider timeout", () => {
    const config = loadConfig({ FOOTAGE_TRANSCRIPTION_TIMEOUT_MS: "600000" });
    expect(config.footageTranscription.timeoutMs).toBe(600_000);
    expect(config.footageTranscription.sourceUrlSeconds).toBe(660);
  });
});

describe("video render ceiling", () => {
  it("defaults to the free JSON2Video plan's 60-second movie cap", () => {
    expect(loadConfig({}).video.maxSeconds).toBe(60);
  });

  it("accepts a lower ceiling", () => {
    expect(loadConfig({ VIDEO_MAX_SECONDS: "30" }).video.maxSeconds).toBe(30);
  });

  it("falls back to the default for an unusable value", () => {
    expect(loadConfig({ VIDEO_MAX_SECONDS: "zero" }).video.maxSeconds).toBe(60);
    expect(loadConfig({ VIDEO_MAX_SECONDS: "0" }).video.maxSeconds).toBe(1);
  });
});

describe("long-form duration bounds", () => {
  it("keeps the fixed 300-second cap despite a max override", () => {
    const config = loadConfig({ LONG_FORM_MIN_SECONDS: "120", LONG_FORM_MAX_SECONDS: "600" });
    expect(config.longForm.limits.targetDurationMax).toBe(300);
  });

  it("allows the 120-second floor and clamps lower values", () => {
    expect(loadConfig({ LONG_FORM_MIN_SECONDS: "120" }).longForm.limits.targetDurationMin).toBe(120);
    expect(loadConfig({ LONG_FORM_MIN_SECONDS: "60" }).longForm.limits.targetDurationMin).toBe(120);
  });

  it("keeps 180 seconds as the default floor", () => {
    expect(loadConfig({}).longForm.limits.targetDurationMin).toBe(180);
  });
});

describe("abandon threshold", () => {
  it("defaults comfortably above the provider and auth timeouts", () => {
    const config = loadConfig({});
    expect(config.providerTimeoutMs).toBe(30_000);
    expect(config.authTimeoutMs).toBe(5_000);
    expect(config.abandonAfterMs).toBe(90_000);
  });

  it("never falls below the provider timeout plus three auth timeouts", () => {
    const config = loadConfig({
      AI_ABANDON_AFTER_MS: "30000",
      AI_TIMEOUT_MS: "120000",
      AUTH_TIMEOUT_MS: "15000",
    });

    expect(config.providerTimeoutMs).toBe(120_000);
    expect(config.authTimeoutMs).toBe(15_000);
    expect(config.abandonAfterMs).toBe(120_000 + 3 * 15_000);
  });

  it("honors a longer explicit threshold", () => {
    expect(loadConfig({ AI_ABANDON_AFTER_MS: "600000" }).abandonAfterMs).toBe(600_000);
  });

  it("sizes the planning window for the disclosed repair call", () => {
    const config = loadConfig({
      AI_ABANDON_AFTER_MS: "30000",
      AI_TIMEOUT_MS: "60000",
      AUTH_TIMEOUT_MS: "5000",
    });

    expect(config.abandonAfterMs).toBe(60_000 + 3 * 5_000);
    expect(config.planningAbandonAfterMs).toBe(2 * 60_000 + 3 * 5_000);
  });
});
