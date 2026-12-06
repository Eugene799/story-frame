import { describe, expect, it } from "vitest";
import { hasCorrelationToken, withCorrelationToken } from "../server/publication-token";

describe("publication correlation token", () => {
  it("appends a stable marker that can be found again", () => {
    const description = withCorrelationToken("Uploaded through the adapter.", "tok-123");
    expect(description).toBe("Uploaded through the adapter.\n\n[storyframe:tok-123]");
    expect(hasCorrelationToken(description, "tok-123")).toBe(true);
    expect(hasCorrelationToken(description, "tok-124")).toBe(false);
  });

  it("keeps the uploaded description within YouTube's limit", () => {
    const description = withCorrelationToken("x".repeat(5000), "tok-123");
    expect(description).toHaveLength(5000);
    expect(description.endsWith("[storyframe:tok-123]")).toBe(true);
  });

  it("handles an empty description", () => {
    expect(withCorrelationToken("", "tok-123")).toBe("[storyframe:tok-123]");
  });
});
