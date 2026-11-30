import type { StudioProviders } from "./fake-studio";

/**
 * DeepL is reached only through the injected fetch, and the translation text
 * is never logged. Without DEEPL_API_KEY the Studio service keeps the existing
 * deterministic fake translator.
 */
export interface DeepLSettings {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
}

const DEEPL_HOSTS = new Set(["api.deepl.com", "api-free.deepl.com"]);
const TARGET_LANGUAGES: Record<string, string> = {
  es: "ES",
  fr: "FR",
  de: "DE",
  ja: "JA",
};

export class DeepLError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "DeepLError";
    this.status = status;
  }
}

export function loadDeepLSettings(env: NodeJS.ProcessEnv): DeepLSettings | null {
  const apiKey = env.DEEPL_API_KEY?.trim();
  if (!apiKey) return null;
  const configured = env.DEEPL_API_URL?.trim();
  const raw = configured || (apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("DEEPL_API_URL must be a valid https URL");
  }
  if (url.protocol !== "https:" || !DEEPL_HOSTS.has(url.hostname)) {
    throw new Error("DEEPL_API_URL must use https://api.deepl.com or https://api-free.deepl.com");
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new Error("DEEPL_API_URL must not include a path");
  }
  return {
    apiKey,
    baseUrl: url.origin,
    timeoutMs: intEnv(env, "DEEPL_TIMEOUT_MS", 15_000, 1_000, 60_000),
  };
}

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function timingSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round((words / 2.5) * 10) / 10);
}

export async function translateWithDeepL(input: {
  settings: DeepLSettings;
  text: string;
  language: string;
  fetchImpl?: typeof fetch;
}): Promise<{ text: string; timingSeconds: number }> {
  const target = TARGET_LANGUAGES[input.language];
  if (!target) {
    throw new DeepLError(`DeepL does not support the ${input.language} target language.`);
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.settings.timeoutMs);
  try {
    const response = await fetchImpl(`${input.settings.baseUrl}/v2/translate`, {
      method: "POST",
      headers: {
        Authorization: `DeepL-Auth-Key ${input.settings.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        text: [input.text],
        target_lang: target,
        preserve_formatting: true,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new DeepLError(`DeepL rejected the translation (HTTP ${response.status}).`, response.status);
    }
    const body = (await response.json().catch(() => null)) as {
      translations?: { text?: unknown }[];
    } | null;
    const text = typeof body?.translations?.[0]?.text === "string" ? body.translations[0].text : "";
    if (!text.trim()) {
      throw new DeepLError("DeepL returned an empty translation.");
    }
    return { text, timingSeconds: timingSeconds(text) };
  } catch (error) {
    if (error instanceof DeepLError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new DeepLError("DeepL did not answer before the timeout.");
    }
    throw new DeepLError("DeepL could not be reached.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keep every other fake-backed Studio capability unchanged, but make language
 * variants use DeepL. The name/translator fields let the service label stored
 * variants accurately.
 */
export function withDeepLStudioTranslation(
  base: StudioProviders,
  settings: DeepLSettings,
  fetchImpl?: typeof fetch,
): StudioProviders {
  return {
    ...base,
    name: "deepl",
    translator: "deepl",
    async translate({ text, language, glossary }) {
      const translated = await translateWithDeepL({ settings, text, language, fetchImpl });
      return {
        text: translated.text,
        glossary: glossary.filter((term) => text.toLowerCase().includes(term.toLowerCase())),
        timingSeconds: translated.timingSeconds,
        translator: "deepl",
      };
    },
  };
}
