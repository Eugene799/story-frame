import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createStoryframeServer, type ServerOptions } from "../server/app";
import type { ProviderReadiness } from "../server/provider-readiness";
import {
  PUBLISHABLE_KEY,
  SERVICE_ROLE_KEY,
  USER_A,
  startFakeSupabase,
  type FakeSupabase,
  type FakeSupabaseOptions,
} from "./fake-supabase";
import { startFakeR2, type FakeR2, type FakeR2Options } from "./fake-r2";

/** Fake Ollama key. Not a real credential. */
export const FAKE_KEY = "TEST_ONLY_FAKE_OLLAMA_KEY";
export const USER_A_TOKEN = USER_A.token;

let idempotencySequence = 0;

/** Mirrors the server's request fingerprint for a normalized model and prompt. */
export function requestHashFor(modelId: string, prompt: string): string {
  return createHash("sha256").update(modelId).update("\n").update(prompt).digest("hex");
}

export function nextIdempotencyKey(prefix = "test-idempotency"): string {
  idempotencySequence += 1;
  return `${prefix}-${idempotencySequence}`;
}

async function testProviderReadiness(env: NodeJS.ProcessEnv): Promise<ProviderReadiness> {
  const state = (value: string | undefined): "present" | "missing" =>
    value?.trim() ? "present" : "missing";
  const both = (left: string | undefined, right: string | undefined): "present" | "missing" =>
    left?.trim() && right?.trim() ? "present" : "missing";

  return {
    ollama: state(env.OLLAMA_API_KEY),
    deepgram: state(env.DEEPGRAM_API_KEY),
    json2video: state(env.JSON2VIDEO_API_KEY),
    leonardo: state(env.LEONARDO_API_KEY),
    cloudflare: both(env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_AI_API_TOKEN ?? env.CF_API_TOKEN),
    elevenlabs: state(env.ELEVENLABS_API_KEY),
    resend: state(env.RESEND_API_KEY),
    everypixel: both(env.EVERYPIXEL_CLIENT_ID, env.EVERYPIXEL_SECRET_ID),
    pexels: state(env.PEXELS_API_KEY),
    pixabay: state(env.PIXABAY_API_KEY),
  };
}

export interface TestApp {
  url: string;
  server: Server;
  supabase: FakeSupabase;
  r2: FakeR2;
  close: () => Promise<void>;
}

export async function startTestServer(
  options: Omit<ServerOptions, "env"> & {
    env?: NodeJS.ProcessEnv;
    supabase?: FakeSupabaseOptions;
    r2?: FakeR2Options;
    /** Reuse another test server's stores so two instances share durable state. */
    shared?: { supabase: FakeSupabase; r2: FakeR2 };
  } = {},
): Promise<TestApp> {
  const { supabase: supabaseOptions, r2: r2Options, shared, ...serverOptions } = options;
  const supabase = shared?.supabase ?? (await startFakeSupabase(supabaseOptions));
  const r2 = shared?.r2 ?? (await startFakeR2("storyframe-test-media", r2Options));
  const server = createStoryframeServer({
    ...serverOptions,
    env: {
      OLLAMA_API_KEY: FAKE_KEY,
      AI_MAX_REQUESTS_PER_MINUTE: "30",
      SUPABASE_URL: supabase.url,
      SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
      R2_ENDPOINT: r2.url,
      R2_BUCKET_NAME: r2.bucket,
      R2_ACCESS_KEY_ID: "test-access-key-id",
      R2_SECRET_ACCESS_KEY: "test-secret-access-key",
      MEDIA_SWEEP_INTERVAL_MS: "0",
      IMAGE_PENDING_SWEEP_INTERVAL_MS: "0",
      PUBLICATION_SWEEP_INTERVAL_MS: "0",
      BILLING_PROVIDER: "fake",
      BILLING_WEBHOOK_SECRET: "TEST_ONLY_FAKE_BILLING_WEBHOOK_SECRET",
      // Route tests stay provider-free unless a test opts into the real slice.
      LONG_FORM_PROVIDER: "fake",
      APP_ORIGIN: "https://storyframe.test",
      ...serverOptions.env,
    },
    providerReadiness: serverOptions.providerReadiness ?? testProviderReadiness,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    server,
    supabase,
    r2,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      if (!shared) {
        await supabase.close();
        await r2.close();
      }
    },
  };
}

export function postTest(
  appUrl: string,
  body: unknown,
  options: {
    token?: string | null;
    idempotencyKey?: string | null;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const token = options.token === undefined ? USER_A_TOKEN : options.token;
  const idempotencyKey =
    options.idempotencyKey === undefined ? nextIdempotencyKey() : options.idempotencyKey;
  return fetch(`${appUrl}/api/ai/test`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...options.headers,
    },
    body: JSON.stringify(body),
  });
}

export function apiRequest(
  appUrl: string,
  path: string,
  init: RequestInit = {},
  token: string | null = USER_A_TOKEN,
): Promise<Response> {
  return fetch(`${appUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
}

export function getUsage(appUrl: string, token: string | null = USER_A_TOKEN): Promise<Response> {
  return fetch(`${appUrl}/api/ai/usage`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

export function jsonProviderResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
