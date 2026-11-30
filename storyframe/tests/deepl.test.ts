import { describe, expect, it, vi } from "vitest";
import {
  DeepLError,
  loadDeepLSettings,
  translateWithDeepL,
  withDeepLStudioTranslation,
} from "../server/deepl";
import { createFakeStudioProviders } from "../server/fake-studio";

describe("DeepL translation", () => {
  it("is disabled without a key and chooses the free endpoint for an fx key", () => {
    expect(loadDeepLSettings({})).toBeNull();
    expect(loadDeepLSettings({ DEEPL_API_KEY: "test-key:fx" })).toMatchObject({
      baseUrl: "https://api-free.deepl.com",
      timeoutMs: 15_000,
    });
    expect(loadDeepLSettings({ DEEPL_API_KEY: "test-key" })).toMatchObject({
      baseUrl: "https://api.deepl.com",
    });
  });

  it("refuses a non-DeepL or insecure endpoint", () => {
    expect(() =>
      loadDeepLSettings({ DEEPL_API_KEY: "test-key", DEEPL_API_URL: "http://api.deepl.com" }),
    ).toThrow(/https/);
    expect(() =>
      loadDeepLSettings({ DEEPL_API_KEY: "test-key", DEEPL_API_URL: "https://example.com" }),
    ).toThrow(/api\.deepl\.com/);
    expect(() =>
      loadDeepLSettings({
        DEEPL_API_KEY: "test-key",
        DEEPL_API_URL: "https://api.deepl.com/v2",
      }),
    ).toThrow(/path/);
  });

  it("sends one scene and returns the translated text with a timing estimate", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(_url).toBe("https://api-free.deepl.com/v2/translate");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "DeepL-Auth-Key test-key:fx",
      );
      expect(JSON.parse(String(init?.body))).toEqual({
        text: ["A short opening about coffee."],
        target_lang: "ES",
        preserve_formatting: true,
      });
      return new Response(
        JSON.stringify({
          translations: [{ detected_source_language: "EN", text: "Una apertura breve sobre el café." }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const settings = loadDeepLSettings({ DEEPL_API_KEY: "test-key:fx" })!;
    const translated = await translateWithDeepL({
      settings,
      text: "A short opening about coffee.",
      language: "es",
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(translated.text).toBe("Una apertura breve sobre el café.");
    expect(translated.timingSeconds).toBe(2.4);
  });

  it("maps provider failures to a DeepL error without exposing the body", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret provider body", { status: 429 }));
    const settings = { apiKey: "test-key", baseUrl: "https://api.deepl.com", timeoutMs: 1000 };
    await expect(
      translateWithDeepL({
        settings,
        text: "Hello",
        language: "de",
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: "DeepLError", status: 429 });
    try {
      await translateWithDeepL({
        settings,
        text: "Hello",
        language: "de",
        fetchImpl: fetchImpl as typeof fetch,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(DeepLError);
      expect(String((error as Error).message)).not.toContain("secret provider body");
    }
  });

  it("keeps the fake provider for other slices while translating through DeepL", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ translations: [{ text: "Bonjour le monde" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const providers = withDeepLStudioTranslation(
      createFakeStudioProviders(),
      { apiKey: "test-key:fx", baseUrl: "https://api-free.deepl.com", timeoutMs: 1000 },
      fetchImpl as typeof fetch,
    );
    expect(providers.name).toBe("deepl");
    expect(providers.translator).toBe("deepl");
    const translated = await providers.translate({
      text: "Hello world",
      language: "fr",
      glossary: ["Hello"],
    });
    expect(translated).toMatchObject({
      text: "Bonjour le monde",
      translator: "deepl",
      glossary: ["Hello"],
    });
  });
});
