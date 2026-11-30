import { EventEmitter } from "node:events";
import type { LookupFunction } from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("node:https", () => ({ request }));

import { httpsWebhookRequest } from "../server/webhook-delivery";

const seen: Record<string, unknown>[] = [];

type FakeResponse = { statusCode: number; destroy: () => void };

function fakeOutbound(respond: (response: FakeResponse) => void) {
  const outbound = new EventEmitter() as EventEmitter & {
    end: (body: string) => void;
    destroy: (error?: Error) => void;
  };
  outbound.end = () => respond({ statusCode: 202, destroy: () => undefined });
  outbound.destroy = (error?: Error) => {
    if (error) outbound.emit("error", error);
  };
  return outbound;
}

const input = () => ({
  url: new URL("https://hooks.example.test/job?attempt=1"),
  address: "93.184.216.34",
  family: 4,
  headers: { "Idempotency-Key": "job:job-1" },
  body: '{"a":1}',
  timeoutMs: 1000,
});

beforeEach(() => {
  seen.length = 0;
  request.mockReset();
  request.mockImplementation(
    (options: Record<string, unknown>, respond: (response: FakeResponse) => void) => {
      seen.push(options);
      return fakeOutbound(respond);
    },
  );
});

describe("pinned HTTPS webhook request", () => {
  it("connects to the pinned address instead of resolving the hostname again", async () => {
    await expect(httpsWebhookRequest(input())).resolves.toBe(202);

    const options = seen[0];
    expect(options).toMatchObject({
      method: "POST",
      hostname: "hooks.example.test",
      port: 443,
      path: "/job?attempt=1",
      // A fresh socket is required: a pooled one may belong to an older answer.
      agent: false,
      servername: "hooks.example.test",
      headers: { "Idempotency-Key": "job:job-1", "Content-Length": "7" },
    });

    // The socket resolver answers with the validated address for any hostname,
    // which is what closes the rebinding window between the check and connect.
    const lookup = options.lookup as LookupFunction;
    const answer = await new Promise<unknown>((resolve, reject) =>
      lookup("hooks.example.test", {}, (error, address) =>
        error ? reject(error) : resolve(address),
      ),
    );
    expect(answer).toBe("93.184.216.34");
  });

  it("uses an IP-literal destination directly, without a lookup or SNI name", async () => {
    await expect(
      httpsWebhookRequest({ ...input(), url: new URL("https://93.184.216.34/hook") }),
    ).resolves.toBe(202);

    expect(seen[0]).toMatchObject({ hostname: "93.184.216.34", port: 443, agent: false });
    expect(seen[0].lookup).toBeUndefined();
    expect(seen[0].servername).toBeUndefined();
  });

  it("destroys the socket with a TIMEOUT code when no response arrives", async () => {
    request.mockImplementation(() =>
      fakeOutbound(() => undefined),
    );

    await expect(
      httpsWebhookRequest({ ...input(), timeoutMs: 10 }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });
});
