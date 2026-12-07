import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// `npm run check:auth-email-dns` runs this script by hand; `npm test` — and
// therefore CI — runs it here too. The script is plain .mjs outside the
// TypeScript project, so it is spawned rather than imported, which also
// exercises the command an operator runs. A failing fixture exits non-zero and
// its case is in the rejection's message.

const execFileAsync = promisify(execFile);
const fixtureScript = fileURLToPath(new URL("../scripts/check-auth-email-dns.mjs", import.meta.url));

describe("Resend DNS gate", () => {
  it("passes every fixture", async () => {
    const { stdout } = await execFileAsync(process.execPath, [fixtureScript]);
    // Pin the count as well as the result, so deleting a fixture cannot pass.
    expect(stdout).toContain("OK 8 DNS gate fixtures");
  }, 15_000);
});
