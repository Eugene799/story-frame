import {
  ElevenLabsClient,
  ElevenLabsError,
  ElevenLabsTimeoutError,
} from "@elevenlabs/elevenlabs-js";
import { describe, expect, it } from "vitest";
import { ApiError } from "../server/api-error";
import {
  createElevenLabsClient,
  ELEVENLABS_DEFAULT_MAX_RETRIES,
  ELEVENLABS_DEFAULT_TIMEOUT_MS,
  ELEVENLABS_MAX_RETRIES,
  ELEVENLABS_MAX_TIMEOUT_MS,
  elevenLabsConfigured,
  resolveElevenLabsClientOptions,
  toElevenLabsApiError,
  type ElevenLabsClientOptions,
} from "../server/elevenlabs";

const KEY = "sk_test_only_never_a_real_key";

function catchApiError(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("Expected an ApiError, but the call succeeded.");
}

describe("ElevenLabs server client", () => {
  it("reports configuration only for a non-blank key", () => {
    expect(elevenLabsConfigured({ ELEVENLABS_API_KEY: KEY })).toBe(true);
    expect(elevenLabsConfigured({ ELEVENLABS_API_KEY: `  ${KEY}  ` })).toBe(true);
    expect(elevenLabsConfigured({ ELEVENLABS_API_KEY: "   " })).toBe(false);
    expect(elevenLabsConfigured({})).toBe(false);
  });

  it("refuses to build a client without a key and names only the variable", () => {
    const error = catchApiError(() => createElevenLabsClient({}));
    expect(error.status).toBe(503);
    expect(error.code).toBe("NARRATION_PROVIDER_DISABLED");
    expect(error.message).toContain("ELEVENLABS_API_KEY");
    expect(error.message).not.toContain(KEY);
  });

  it("defaults to an explicit timeout and no retries", () => {
    expect(resolveElevenLabsClientOptions()).toEqual({
      timeoutInSeconds: ELEVENLABS_DEFAULT_TIMEOUT_MS / 1000,
      maxRetries: ELEVENLABS_DEFAULT_MAX_RETRIES,
    });
    expect(ELEVENLABS_DEFAULT_MAX_RETRIES).toBe(0);
  });

  it("accepts an explicit timeout and retry bound", () => {
    expect(resolveElevenLabsClientOptions({ timeoutMs: 12_000, maxRetries: 1 })).toEqual({
      timeoutInSeconds: 12,
      maxRetries: 1,
    });
  });

  it("constructs the SDK client when the key is present", () => {
    expect(createElevenLabsClient({ ELEVENLABS_API_KEY: KEY })).toBeInstanceOf(ElevenLabsClient);
  });

  it("rejects out-of-range timeout and retry values", () => {
    const invalid: ElevenLabsClientOptions[] = [
      { timeoutMs: 999 },
      { timeoutMs: ELEVENLABS_MAX_TIMEOUT_MS + 1 },
      { timeoutMs: Number.NaN },
      { maxRetries: -1 },
      { maxRetries: ELEVENLABS_MAX_RETRIES + 1 },
      { maxRetries: 1.5 },
    ];
    for (const options of invalid) {
      const error = catchApiError(() => resolveElevenLabsClientOptions(options));
      expect(error.status).toBe(500);
      expect(error.code).toBe("ELEVENLABS_CLIENT_OPTIONS_INVALID");
    }
  });

  it("maps authentication, rate limit, timeout, and server failures", () => {
    const auth = toElevenLabsApiError(
      new ElevenLabsError({ message: `bad key ${KEY}`, statusCode: 401 }),
    );
    expect(auth).toMatchObject({
      status: 502,
      code: "NARRATION_PROVIDER_AUTH_FAILED",
    });
    expect(auth.message).toBe("ElevenLabs rejected the credentials (HTTP 401).");

    const busy = toElevenLabsApiError(
      new ElevenLabsError({ message: "slow down", statusCode: 429 }),
    );
    expect(busy).toMatchObject({ status: 503, code: "NARRATION_PROVIDER_BUSY" });

    const timeout = toElevenLabsApiError(
      new ElevenLabsTimeoutError(`timed out with ${KEY}`),
    );
    expect(timeout).toMatchObject({
      status: 504,
      code: "NARRATION_PROVIDER_TIMEOUT",
    });
    expect(timeout.message).not.toContain(KEY);

    const upstream = toElevenLabsApiError(
      new ElevenLabsError({ message: "stack trace and script text", statusCode: 503 }),
    );
    expect(upstream).toMatchObject({
      status: 502,
      code: "NARRATION_PROVIDER_FAILED",
    });
    expect(upstream.message).toBe("ElevenLabs failed the narration request (HTTP 503).");
  });

  it("maps network failures without echoing the key or provider text", () => {
    const error = toElevenLabsApiError(new Error(`socket closed for ${KEY}`));
    expect(error).toMatchObject({ status: 502, code: "NARRATION_PROVIDER_FAILED" });
    expect(error.message).toBe("ElevenLabs could not be reached.");
    expect(error.message).not.toContain(KEY);
  });

  it("passes an already-mapped ApiError through unchanged", () => {
    const original = new ApiError(
      503,
      "NARRATION_PROVIDER_DISABLED",
      "already mapped",
    );
    expect(toElevenLabsApiError(original)).toBe(original);
  });
});
