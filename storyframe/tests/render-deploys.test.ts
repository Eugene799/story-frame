import { describe, expect, it } from "vitest";
import { parseDeploys, readDeploys } from "../scripts/render-deploys";

// Pure: the Render request is replaced with a fake fetch, so these tests read
// no credential and make no network call.

const LIVE = "668c1fbf680e3270c3eea8ec01fc3eaabd46c1c9";
const RECORDED = "633b3313daf43aebf4f14c7b6a99d64c4935ac4d";
const BUILDING = "46999994e67dd079a014ab8ee1314086cbcdbdef";

const deploy = (
  id: string,
  commit: string,
  finishedAt: string | null = "2026-12-04T07:12:32Z",
) => ({
  deploy: {
    id,
    commit: { id: commit },
    status: finishedAt ? "live" : "build_in_progress",
    createdAt: "2026-12-04T07:11:27Z",
    finishedAt,
  },
});

// Newest first, as Render returns it. The newest deploy is still starting with
// a commit the origin does not serve yet.
const deploys = [
  deploy("dep-building", BUILDING, null),
  deploy("dep-live", LIVE),
  deploy("dep-recorded", RECORDED),
];

type FetchCall = { url: string; init?: RequestInit };

function fakeFetch(body: unknown, options: { status?: number; throws?: boolean } = {}) {
  const calls: FetchCall[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (options.throws) throw new Error("network down");
    return new Response(JSON.stringify(body), { status: options.status ?? 200 });
  };
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

describe("Render deploy selection", () => {
  it("names the deploy that shipped the live commit, not the newest deploy", async () => {
    const { fetchImpl, calls } = fakeFetch(deploys);
    const result = await readDeploys({
      recordedId: "dep-recorded",
      liveCommit: LIVE,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.render.com/v1/services/srv-test/deploys?limit=20");
    expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer render-key");
    expect(result).toEqual({
      checked: true,
      latest: {
        id: "dep-building",
        commit: BUILDING,
        createdAt: "2026-12-04T07:11:27Z",
        finishedAt: null,
      },
      recorded: {
        id: "dep-recorded",
        commit: RECORDED,
        createdAt: "2026-12-04T07:11:27Z",
        finishedAt: "2026-12-04T07:12:32Z",
      },
      liveDeploy: {
        id: "dep-live",
        commit: LIVE,
        createdAt: "2026-12-04T07:11:27Z",
        finishedAt: "2026-12-04T07:12:32Z",
      },
    });
  });

  it("keys the lookup to the commit it is given, so a wrong commit cannot name the live deploy", async () => {
    const { fetchImpl } = fakeFetch(deploys);
    const recordedCommit = await readDeploys({
      recordedId: "dep-recorded",
      liveCommit: RECORDED,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl,
    });
    expect(recordedCommit.liveDeploy?.id).toBe("dep-recorded");
    expect(recordedCommit.liveDeploy?.id).not.toBe("dep-live");

    const unshipped = await readDeploys({
      recordedId: "dep-recorded",
      liveCommit: "ffffffffffffffffffffffffffffffffffffffff",
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl,
    });
    expect(unshipped.liveDeploy).toBeNull();
  });

  it("matches an abbreviated live commit", async () => {
    const { fetchImpl } = fakeFetch(deploys);
    const result = await readDeploys({
      recordedId: null,
      liveCommit: LIVE.slice(0, 7),
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl,
    });
    expect(result.liveDeploy?.id).toBe("dep-live");
  });

  it("reports an unchecked read when Render is not configured", async () => {
    const { fetchImpl, calls } = fakeFetch(deploys);
    const result = await readDeploys({
      recordedId: null,
      liveCommit: LIVE,
      apiKey: null,
      serviceId: "srv-test",
      fetchImpl,
    });
    expect(calls).toHaveLength(0);
    expect(result).toEqual({ checked: false, latest: null, recorded: null, liveDeploy: null });
  });

  it("reports an unchecked read when the API fails or returns no list", async () => {
    const failed = await readDeploys({
      recordedId: null,
      liveCommit: LIVE,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl: fakeFetch(deploys, { status: 500 }).fetchImpl,
    });
    expect(failed.checked).toBe(false);

    const thrown = await readDeploys({
      recordedId: null,
      liveCommit: LIVE,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl: fakeFetch(deploys, { throws: true }).fetchImpl,
    });
    expect(thrown.checked).toBe(false);

    const notAList = await readDeploys({
      recordedId: null,
      liveCommit: LIVE,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl: fakeFetch({ deploys }).fetchImpl,
    });
    expect(notAList.checked).toBe(false);
  });

  it("drops entries without an id or commit", () => {
    const parsed = parseDeploys([
      { deploy: { id: "dep-ok", commit: { id: LIVE } } },
      { deploy: { commit: { id: LIVE } } },
      { deploy: { id: "dep-no-commit" } },
      { notADeploy: true },
    ]);
    expect(parsed?.map((entry) => entry.id)).toEqual(["dep-ok"]);
    expect(parseDeploys({})).toBeNull();
  });

  it("keeps a deploy whose timestamps are missing", async () => {
    const { fetchImpl } = fakeFetch([{ deploy: { id: "dep-live", commit: { id: LIVE } } }]);
    const result = await readDeploys({
      recordedId: null,
      liveCommit: LIVE,
      apiKey: "render-key",
      serviceId: "srv-test",
      fetchImpl,
    });
    expect(result.liveDeploy).toEqual({
      id: "dep-live",
      commit: LIVE,
      createdAt: null,
      finishedAt: null,
    });
  });
});
