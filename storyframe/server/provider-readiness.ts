/**
 * Provider readiness for `/api/health`.
 *
 * `present` means the required setting exists but no cheap live check exists.
 * Providers with an account endpoint are checked with a short timeout and a
 * process-level cache, so health distinguishes a key that is merely present
 * from one the provider accepts or rejects. The checks run concurrently, and
 * every state is derived on the server; no key value is ever returned.
 */

import { createHash } from "node:crypto";
import {
  validateProviderKey,
  type LiveKeyStatus,
  type ProviderValidationStatus,
} from "./provider-validation";

export type ProviderState = "missing" | "present" | "working" | "invalid" | "unknown";
export type ProviderReadiness = Record<string, ProviderState>;

export interface ProviderReadinessOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Tests disable the shared cache so one scenario cannot seed another. */
  cache?: boolean;
  now?: () => number;
}

const CACHE_TTL_MS = 5 * 60_000;
const UNKNOWN_TTL_MS = 30_000;
const CHECK_TIMEOUT_MS = 1_500;

type CacheEntry = { status: LiveKeyStatus; expiresAt: number };

// Keyed by the setting name and a hash of the credential, never the credential.
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<LiveKeyStatus>>();

function fingerprint(secret: string, accountId: string): string {
  return createHash("sha256").update(secret).update("\n").update(accountId).digest("hex");
}

function liveStatus(status: ProviderValidationStatus): LiveKeyStatus {
  if (status === "working" || status === "invalid") return status;
  return "unknown";
}

async function checkLive(
  key: string,
  secret: string,
  env: NodeJS.ProcessEnv,
  options: ProviderReadinessOptions,
): Promise<ProviderState> {
  const run = async (): Promise<LiveKeyStatus> =>
    liveStatus(
      await validateProviderKey(key, secret, {
        timeoutMs: options.timeoutMs ?? CHECK_TIMEOUT_MS,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        env,
      }),
    );

  if (options.cache === false) return run();

  const accountScope =
    key === "CLOUDFLARE_AI_API_TOKEN" ? (env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "") : "";
  const cacheKey = `${key}:${fingerprint(secret, accountScope)}`;
  const now = options.now?.() ?? Date.now();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.status;

  const pending = inflight.get(cacheKey);
  if (pending) return pending;

  const next = run()
    .then((status) => {
      cache.set(cacheKey, {
        status,
        expiresAt: now + (status === "unknown" ? UNKNOWN_TTL_MS : CACHE_TTL_MS),
      });
      return status;
    })
    .finally(() => {
      inflight.delete(cacheKey);
    });
  inflight.set(cacheKey, next);
  return next;
}

export async function providerReadiness(
  env: NodeJS.ProcessEnv,
  options: ProviderReadinessOptions = {},
): Promise<ProviderReadiness> {
  const ollamaKey = env.OLLAMA_API_KEY?.trim();
  const deepgramKey = env.DEEPGRAM_API_KEY?.trim();
  const json2videoKey = env.JSON2VIDEO_API_KEY?.trim();
  const leonardoKey = env.LEONARDO_API_KEY?.trim();
  const cloudflareAccount = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
  const cloudflareToken =
    env.CLOUDFLARE_AI_API_TOKEN?.trim() || env.CF_API_TOKEN?.trim() || "";
  const elevenlabsKey = env.ELEVENLABS_API_KEY?.trim();
  const resendKey = env.RESEND_API_KEY?.trim();
  const pexelsKey = env.PEXELS_API_KEY?.trim();
  const pixabayKey = env.PIXABAY_API_KEY?.trim();

  const checks: (ProviderState | Promise<ProviderState>)[] = [
    ollamaKey ? checkLive("OLLAMA_API_KEY", ollamaKey, env, options) : "missing",
    deepgramKey ? checkLive("DEEPGRAM_API_KEY", deepgramKey, env, options) : "missing",
    json2videoKey
      ? checkLive("JSON2VIDEO_API_KEY", json2videoKey, env, options)
      : "missing",
    leonardoKey ? checkLive("LEONARDO_API_KEY", leonardoKey, env, options) : "missing",
    cloudflareAccount && cloudflareToken
      ? checkLive("CLOUDFLARE_AI_API_TOKEN", cloudflareToken, env, options)
      : "missing",
    elevenlabsKey
      ? checkLive("ELEVENLABS_API_KEY", elevenlabsKey, env, options)
      : "missing",
    resendKey ? checkLive("RESEND_API_KEY", resendKey, env, options) : "missing",
    pexelsKey ? checkLive("PEXELS_API_KEY", pexelsKey, env, options) : "missing",
    pixabayKey ? checkLive("PIXABAY_API_KEY", pixabayKey, env, options) : "missing",
  ];
  const [
    ollama,
    deepgram,
    json2video,
    leonardo,
    cloudflare,
    elevenlabs,
    resend,
    pexels,
    pixabay,
  ] = await Promise.all(checks);

  return {
    ollama,
    deepgram,
    json2video,
    leonardo,
    cloudflare,
    elevenlabs,
    resend,
    everypixel:
      env.EVERYPIXEL_CLIENT_ID?.trim() && env.EVERYPIXEL_SECRET_ID?.trim()
        ? "present"
        : "missing",
    pexels,
    pixabay,
  };
}
