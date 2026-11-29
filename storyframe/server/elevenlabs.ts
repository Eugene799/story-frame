import {
  ElevenLabsClient,
  ElevenLabsError,
  ElevenLabsTimeoutError,
} from "@elevenlabs/elevenlabs-js";
import { ApiError } from "./api-error";

/**
 * Server-only ElevenLabs client.
 *
 * The SDK reads ELEVENLABS_API_KEY from the environment when no key is passed
 * and sends it as the `xi-api-key` header. Keep this module on the server side:
 * never import it from `src/`, which is bundled for the browser.
 *
 * Setup only. Narration and localization still use Deepgram; no route, job, or
 * narration adapter imports this client yet. `toElevenLabsApiError` is the
 * boundary those callers should use so provider text and keys never reach a
 * response.
 */

/** One request must finish well inside the default 60s narration budget. */
export const ELEVENLABS_DEFAULT_TIMEOUT_MS = 30_000;
/** Matches the upper bound of NARRATION_TIMEOUT_MS in server/config.ts. */
export const ELEVENLABS_MAX_TIMEOUT_MS = 180_000;
/** TTS is billed per character, so a retry after a timeout can bill twice. */
export const ELEVENLABS_DEFAULT_MAX_RETRIES = 0;
export const ELEVENLABS_MAX_RETRIES = 2;

export interface ElevenLabsClientOptions {
  /** Whole-request timeout in milliseconds; defaults to 30s, capped at 180s. */
  timeoutMs?: number;
  /** 0, 1, or 2. Defaults to 0 to avoid duplicate character billing. */
  maxRetries?: number;
}

export function elevenLabsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  return apiKey !== undefined && apiKey.length > 0;
}

export interface ResolvedElevenLabsClientOptions {
  timeoutInSeconds: number;
  maxRetries: number;
}

/**
 * Validates and converts the public options once, so callers and tests can
 * assert the exact SDK values without reaching into the client's internals.
 */
export function resolveElevenLabsClientOptions(
  options: ElevenLabsClientOptions = {},
): ResolvedElevenLabsClientOptions {
  const timeoutMs = options.timeoutMs ?? ELEVENLABS_DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > ELEVENLABS_MAX_TIMEOUT_MS) {
    throw new ApiError(
      500,
      "ELEVENLABS_CLIENT_OPTIONS_INVALID",
      `ElevenLabs timeoutMs must be between 1000 and ${ELEVENLABS_MAX_TIMEOUT_MS} milliseconds.`,
    );
  }

  const maxRetries = options.maxRetries ?? ELEVENLABS_DEFAULT_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > ELEVENLABS_MAX_RETRIES) {
    throw new ApiError(
      500,
      "ELEVENLABS_CLIENT_OPTIONS_INVALID",
      `ElevenLabs maxRetries must be an integer from 0 to ${ELEVENLABS_MAX_RETRIES}.`,
    );
  }

  return { timeoutInSeconds: timeoutMs / 1000, maxRetries };
}

/**
 * Builds a client on demand instead of caching one, so a rotated key or a test
 * environment takes effect without restarting the process.
 */
export function createElevenLabsClient(
  env: NodeJS.ProcessEnv = process.env,
  options: ElevenLabsClientOptions = {},
): ElevenLabsClient {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) {
    throw new ApiError(
      503,
      "NARRATION_PROVIDER_DISABLED",
      "ElevenLabs narration is disabled because ELEVENLABS_API_KEY is not configured.",
    );
  }

  return new ElevenLabsClient({ apiKey, ...resolveElevenLabsClientOptions(options) });
}

/**
 * Converts every provider outcome into the app's stable error shape. Provider
 * messages and bodies are deliberately dropped: they can echo the key, the
 * script, or an upstream stack trace.
 */
export function toElevenLabsApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  if (error instanceof ElevenLabsTimeoutError) {
    return new ApiError(
      504,
      "NARRATION_PROVIDER_TIMEOUT",
      "ElevenLabs did not answer before the narration timeout.",
    );
  }

  const status = error instanceof ElevenLabsError ? error.statusCode : undefined;
  if (status === 401 || status === 403) {
    return new ApiError(
      502,
      "NARRATION_PROVIDER_AUTH_FAILED",
      `ElevenLabs rejected the credentials (HTTP ${status}).`,
    );
  }
  if (status === 429) {
    return new ApiError(
      503,
      "NARRATION_PROVIDER_BUSY",
      "ElevenLabs is rate-limiting narration requests; try again shortly.",
    );
  }
  if (typeof status === "number" && status >= 500) {
    return new ApiError(
      502,
      "NARRATION_PROVIDER_FAILED",
      `ElevenLabs failed the narration request (HTTP ${status}).`,
    );
  }
  if (typeof status === "number") {
    return new ApiError(
      502,
      "NARRATION_PROVIDER_FAILED",
      `ElevenLabs rejected the narration request (HTTP ${status}).`,
    );
  }
  return new ApiError(
    502,
    "NARRATION_PROVIDER_FAILED",
    "ElevenLabs could not be reached.",
  );
}
