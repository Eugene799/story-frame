import { describe, expect, it } from "vitest";
import { providerReadiness } from "../server/provider-readiness";

function fetchRecorder(
  respond: (url: string) => Response = () => new Response("{}", { status: 200 }),
): { calls: string[]; fetchImpl: typeof fetch } {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return respond(url);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("provider readiness", () => {
  it("checks every provider with an account endpoint and keeps the rest present", async () => {
    const recorder = fetchRecorder();
    const readiness = await providerReadiness(
      {
        OLLAMA_API_KEY: "ollama-secret",
        DEEPGRAM_API_KEY: "deepgram-secret",
        JSON2VIDEO_API_KEY: "json2video-secret",
        LEONARDO_API_KEY: "leonardo-secret",
        CLOUDFLARE_ACCOUNT_ID: "account-id",
        CLOUDFLARE_AI_API_TOKEN: "cloudflare-secret",
        ELEVENLABS_API_KEY: "elevenlabs-secret",
        RESEND_API_KEY: "resend-secret",
        EVERYPIXEL_CLIENT_ID: "everypixel-id",
        EVERYPIXEL_SECRET_ID: "everypixel-secret",
        PEXELS_API_KEY: "pexels-secret",
        PIXABAY_API_KEY: "pixabay-secret",
      },
      { fetchImpl: recorder.fetchImpl, cache: false },
    );

    expect(readiness).toEqual({
      ollama: "working",
      deepgram: "working",
      json2video: "working",
      leonardo: "working",
      cloudflare: "working",
      elevenlabs: "working",
      resend: "working",
      everypixel: "present",
      pexels: "working",
      pixabay: "working",
    });

    // Cloudflare checks its user token and account token together.
    expect(recorder.calls).toHaveLength(10);
    expect(recorder.calls).toEqual(
      expect.arrayContaining([
        "https://ollama.com/api/balance",
        "https://api.deepgram.com/v1/auth/token",
        "https://api.json2video.com/v2/movies",
        "https://cloud.leonardo.ai/api/rest/v1/me",
        "https://api.cloudflare.com/client/v4/user/tokens/verify",
        "https://api.cloudflare.com/client/v4/accounts/account-id/tokens/verify",
        "https://api.elevenlabs.io/v1/models",
        "https://api.resend.com/domains",
        "https://api.pexels.com/v1/curated?per_page=1",
        "https://pixabay.com/api/?key=pixabay-secret&q=test&per_page=3&safesearch=true",
      ]),
    );

    const serialized = JSON.stringify(readiness);
    for (const secret of [
      "ollama-secret",
      "deepgram-secret",
      "json2video-secret",
      "leonardo-secret",
      "cloudflare-secret",
      "elevenlabs-secret",
      "resend-secret",
      "everypixel-secret",
      "pexels-secret",
      "pixabay-secret",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("reports a rejected key as invalid and an inconclusive check as unknown", async () => {
    const recorder = fetchRecorder((url) => {
      if (url.startsWith("https://ollama.com")) return new Response("", { status: 401 });
      if (url.startsWith("https://api.deepgram.com")) return new Response("", { status: 401 });
      if (url.startsWith("https://api.json2video.com")) return new Response("{}", { status: 400 });
      if (url.startsWith("https://api.elevenlabs.io")) return new Response("", { status: 500 });
      if (url.startsWith("https://api.pexels.com")) return new Response("", { status: 401 });
      if (url.startsWith("https://pixabay.com")) return new Response("", { status: 400 });
      return new Response("{}", { status: 200 });
    });
    const readiness = await providerReadiness(
      {
        OLLAMA_API_KEY: "ollama-secret",
        DEEPGRAM_API_KEY: "deepgram-secret",
        JSON2VIDEO_API_KEY: "json2video-secret",
        ELEVENLABS_API_KEY: "elevenlabs-secret",
        PEXELS_API_KEY: "pexels-secret",
        PIXABAY_API_KEY: "pixabay-secret",
      },
      { fetchImpl: recorder.fetchImpl, cache: false },
    );

    expect(readiness).toMatchObject({
      ollama: "invalid",
      deepgram: "invalid",
      json2video: "invalid",
      elevenlabs: "unknown",
      pexels: "invalid",
      pixabay: "invalid",
      leonardo: "missing",
    });
  });

  it("accepts a send-only Resend key but not a revoked one", async () => {
    const readinessFor = async (body: string, status: number) =>
      (
        await providerReadiness(
          { RESEND_API_KEY: "resend-secret" },
          {
            fetchImpl: fetchRecorder(() => new Response(body, { status })).fetchImpl,
            cache: false,
          },
        )
      ).resend;

    expect(await readinessFor(JSON.stringify({ name: "restricted_api_key" }), 401)).toBe(
      "working",
    );
    expect(await readinessFor(JSON.stringify({ name: "validation_error" }), 401)).toBe(
      "invalid",
    );
    expect(await readinessFor("not-json", 401)).toBe("unknown");
  });

  it("validates a Cloudflare token against the user or account endpoint", async () => {
    const accountOnly = fetchRecorder((url) =>
      url.includes("/user/tokens/verify")
        ? new Response("", { status: 401 })
        : new Response("{}", { status: 200 }),
    );
    const env = {
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      CLOUDFLARE_AI_API_TOKEN: "cf-secret",
    };
    expect(
      (await providerReadiness(env, { fetchImpl: accountOnly.fetchImpl, cache: false }))
        .cloudflare,
    ).toBe("working");

    const rejected = fetchRecorder(() => new Response("", { status: 401 }));
    expect(
      (await providerReadiness(env, { fetchImpl: rejected.fetchImpl, cache: false }))
        .cloudflare,
    ).toBe("invalid");
  });

  it("reports a rejected Leonardo key as invalid and an inconclusive check as unknown", async () => {
    const leonardo = async (status: number) =>
      (
        await providerReadiness(
          { LEONARDO_API_KEY: "leonardo-secret" },
          { fetchImpl: fetchRecorder(() => new Response("", { status })).fetchImpl, cache: false },
        )
      ).leonardo;

    expect(await leonardo(401)).toBe("invalid");
    expect(await leonardo(403)).toBe("invalid");
    expect(await leonardo(500)).toBe("unknown");

    const offline = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    expect(
      (
        await providerReadiness(
          { LEONARDO_API_KEY: "leonardo-secret" },
          { fetchImpl: offline, cache: false },
        )
      ).leonardo,
    ).toBe("unknown");
  });

  it("does not call a provider for a key without a live check", async () => {
    const recorder = fetchRecorder();
    const readiness = await providerReadiness(
      { EVERYPIXEL_CLIENT_ID: "everypixel-id", EVERYPIXEL_SECRET_ID: "everypixel-secret" },
      { fetchImpl: recorder.fetchImpl, cache: false },
    );
    expect(readiness.everypixel).toBe("present");
    expect(readiness.ollama).toBe("missing");
    expect(recorder.calls).toHaveLength(0);
  });

  it("caches each live result without storing the key", async () => {
    const recorder = fetchRecorder();
    const env = { LEONARDO_API_KEY: `cache-test-${process.pid}-${Date.now()}` };
    let now = 1_000;

    await providerReadiness(env, { fetchImpl: recorder.fetchImpl, cache: true, now: () => now });
    now += 1;
    await providerReadiness(env, { fetchImpl: recorder.fetchImpl, cache: true, now: () => now });
    expect(recorder.calls).toHaveLength(1);

    now += 5 * 60_000;
    await providerReadiness(env, { fetchImpl: recorder.fetchImpl, cache: true, now: () => now });
    expect(recorder.calls).toHaveLength(2);
  });
});
