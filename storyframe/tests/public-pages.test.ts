import { describe, expect, it } from "vitest";
import { startTestServer } from "./server-helpers";

// MOCKED: both pages read the reviewed Markdown docs from this checkout.

describe("public legal pages", () => {
  it("serves the privacy policy without a session or draft checklist", async () => {
    const app = await startTestServer();
    try {
      const response = await fetch(`${app.url}/privacy`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toContain("public");
      const html = await response.text();
      expect(html).toContain("StoryFrame Privacy Policy");
      expect(html).toContain('href="/terms"');
      expect(html).toContain('href="/app"');
      expect(html).not.toContain("Draft status — remove before publishing");
      expect(html).toContain("Draft for review");
    } finally {
      await app.close();
    }
  });

  it("serves the terms and supports HEAD", async () => {
    const app = await startTestServer();
    try {
      const response = await fetch(`${app.url}/terms`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("StoryFrame Terms of Service");
      expect(html).toContain("YouTube Terms of Service");
      expect(html).not.toContain("Draft status — remove before publishing");

      const head = await fetch(`${app.url}/terms`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toContain("text/html");
      expect(await head.text()).toBe("");
    } finally {
      await app.close();
    }
  });

  it("renders a legal page with a trailing slash instead of the SPA shell", async () => {
    const app = await startTestServer();
    try {
      const response = await fetch(`${app.url}/privacy/`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("StoryFrame Privacy Policy");
      expect(html).not.toContain('id="root"');
    } finally {
      await app.close();
    }
  });

  it("rejects a write to a legal page", async () => {
    const app = await startTestServer();
    try {
      const response = await fetch(`${app.url}/privacy`, { method: "POST" });
      expect(response.status).toBe(405);
    } finally {
      await app.close();
    }
  });
});
