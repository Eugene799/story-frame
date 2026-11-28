import { describe, expect, it } from "vitest";
import {
  createSupabaseR2UsageStore,
  recordR2UsageBestEffort,
  type R2UsageEntry,
} from "../server/r2-usage";
import { SERVICE_ROLE_KEY, USER_A, startFakeSupabase } from "./fake-supabase";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function entry(dedupeKey: string): R2UsageEntry {
  return {
    ownerId: USER_A.id,
    projectId: PROJECT_ID,
    mediaId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    operationClass: "a",
    operation: "put_object",
    quantity: 1,
    source: "media_lifecycle",
    estimated: true,
    dedupeKey,
  };
}

describe("R2 usage ledger", () => {
  it("ignores a retried lifecycle write with the same dedupe key", async () => {
    const supabase = await startFakeSupabase();
    try {
      const store = createSupabaseR2UsageStore({
        url: supabase.url,
        serviceRoleKey: SERVICE_ROLE_KEY,
        timeoutMs: 3000,
      });
      await store.record([entry("media-ready:one:a")]);
      await store.record([entry("media-ready:one:a")]);
      expect(supabase.r2Usage).toHaveLength(1);
    } finally {
      await supabase.close();
    }
  });

  it("keeps the media path alive when the ledger write fails", async () => {
    const supabase = await startFakeSupabase({
      failTableWrite: { table: "r2_usage", method: "POST" },
    });
    const errors: string[] = [];
    try {
      const store = createSupabaseR2UsageStore({
        url: supabase.url,
        serviceRoleKey: SERVICE_ROLE_KEY,
        timeoutMs: 3000,
      });
      await expect(
        recordR2UsageBestEffort(store, [entry("media-ready:two:a")], {
          error: (message) => errors.push(message),
        }),
      ).resolves.toBeUndefined();
      expect(errors).toEqual(["[r2] R2_USAGE_WRITE_FAILED"]);
      expect(supabase.r2Usage).toHaveLength(0);
    } finally {
      await supabase.close();
    }
  });
});
