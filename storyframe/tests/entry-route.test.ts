import { describe, expect, it } from "vitest";
import { resolveEntryView } from "../src/entry-route";

describe("client entry route split", () => {
  it("serves the public landing page at the root and on unknown paths", () => {
    expect(resolveEntryView({ pathname: "/" })).toBe("landing");
    expect(resolveEntryView({ pathname: "/foo" })).toBe("landing");
  });

  it("serves the workspace at /app and below it", () => {
    expect(resolveEntryView({ pathname: "/app" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/app/" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/app/projects" })).toBe("workspace");
  });

  it("keeps the legacy /studio entry working for YouTube and invitations", () => {
    expect(resolveEntryView({ pathname: "/studio", search: "?youtube=connected" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/studio", search: "?invite=token" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/studio/" })).toBe("workspace");
  });

  it("keeps Supabase callbacks on the old root URL signed in", () => {
    expect(resolveEntryView({ pathname: "/", search: "?code=abc" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/", hash: "#access_token=abc&type=recovery" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/", hash: "#error_description=denied" })).toBe("workspace");
  });

  it("keeps an old Stripe return on the root in the workspace", () => {
    expect(resolveEntryView({ pathname: "/", search: "?billing=success&checkout=abc" })).toBe("workspace");
    expect(resolveEntryView({ pathname: "/", search: "?billing=canceled" })).toBe("workspace");
  });

  it("does not boot the workspace for the public legal pages", () => {
    expect(resolveEntryView({ pathname: "/privacy" })).toBe("landing");
    expect(resolveEntryView({ pathname: "/terms" })).toBe("landing");
  });
});
