import { describe, expect, it, vi } from "vitest";
import {
  invitationEmailHtml,
  loadResendSettings,
  paymentFailedEmailHtml,
  publicationUnresolvedEmailHtml,
  ResendError,
  sendInvitationEmail,
  sendPaymentFailedEmail,
  sendPublicationUnresolvedEmail,
} from "../server/resend";
import { USER_A } from "./fake-supabase";
import { apiRequest, startTestServer } from "./server-helpers";

describe("Resend invitation email", () => {
  it("is disabled when either value is missing and enabled with both", () => {
    expect(loadResendSettings({})).toBeNull();
    expect(loadResendSettings({ RESEND_API_KEY: "re_test" })).toBeNull();
    expect(loadResendSettings({ RESEND_FROM_EMAIL: "invite@example.com" })).toBeNull();
    expect(
      loadResendSettings({ RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "invite@example.com" }),
    ).toEqual({ apiKey: "re_test", from: "invite@example.com" });
    expect(() =>
      loadResendSettings({ RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "bad\nfrom@example.com" }),
    ).toThrow(/RESEND_FROM_EMAIL/);
  });

  it("escapes the inviter and invitation link in the HTML body", () => {
    const html = invitationEmailHtml({
      inviteUrl: "https://storyframe.test/studio?invite=a&b",
      expiresAt: "2026-12-06T12:00:00.000Z",
      inviterEmail: "owner+<script>@example.com",
    });
    expect(html).toContain("owner+&lt;script&gt;@example.com");
    expect(html).toContain("invite=a&amp;b");
    expect(html).not.toContain("<script>");
  });

  it("escapes the plan name and payment link in the dunning email", () => {
    const html = paymentFailedEmailHtml({
      planName: "Pro <script>",
      updateUrl: "https://storyframe.test/app?billing=past_due&from=email",
    });
    expect(html).toContain("StoryFrame Pro &lt;script&gt; subscription");
    expect(html).toContain("billing=past_due&amp;from=email");
    expect(html).not.toContain("<script>");
  });

  it("escapes the publication title and links the unresolved notice to the studio", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        from: "StoryFrame <notices@example.com>",
        to: ["owner@example.com"],
        subject: "Action needed: a StoryFrame publication is unresolved",
      });
      expect(body.html).toContain("StoryFrame &lt;script&gt;");
      expect(body.html).toContain("https://storyframe.test/studio");
      expect(body.html).not.toContain("<script>");
      return new Response(JSON.stringify({ id: "email-unresolved" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const html = publicationUnresolvedEmailHtml({
      title: "StoryFrame <script> launch",
      studioUrl: "https://storyframe.test/studio?publication=one&from=email",
    });
    expect(html).toContain("StoryFrame &lt;script&gt; launch");
    expect(html).toContain("publication=one&amp;from=email");

    const result = await sendPublicationUnresolvedEmail({
      settings: { apiKey: "re_test", from: "StoryFrame <notices@example.com>" },
      to: "owner@example.com",
      title: "StoryFrame <script> launch",
      studioUrl: "https://storyframe.test/studio",
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.id).toBe("email-unresolved");
  });

  it("names the owner action for each stopped-reconciliation reason", async () => {
    const subjects: string[] = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      subjects.push(body.subject);
      expect(body.html).toContain("Episode 4");
      return new Response(JSON.stringify({ id: "email-notice" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    for (const reason of ["reauth", "connect", "channel-changed", "multiple"] as const) {
      await sendPublicationUnresolvedEmail({
        settings: { apiKey: "re_test", from: "notices@example.com" },
        to: "owner@example.com",
        title: "Episode 4",
        studioUrl: "https://storyframe.test/studio",
        reason,
        fetchImpl: fetchImpl as typeof fetch,
      });
    }

    expect(subjects).toEqual([
      "Action needed: reconnect YouTube to finish a StoryFrame publication",
      "Action needed: connect YouTube to finish a StoryFrame publication",
      "Action needed: reconnect the YouTube channel used for a StoryFrame publication",
      "Action needed: choose the right video for a StoryFrame publication",
    ]);
    expect(
      publicationUnresolvedEmailHtml({
        title: "Episode 4",
        studioUrl: "https://storyframe.test/studio",
        reason: "reauth",
      }),
    ).toContain("Reconnect the channel");
    expect(
      publicationUnresolvedEmailHtml({
        title: "Episode 4",
        studioUrl: "https://storyframe.test/studio",
        reason: "connect",
      }),
    ).toContain("Connect the channel");
    expect(
      publicationUnresolvedEmailHtml({
        title: "Episode 4",
        studioUrl: "https://storyframe.test/studio",
        reason: "channel-changed",
      }),
    ).toContain("Reconnect the channel that received this upload");
    expect(
      publicationUnresolvedEmailHtml({
        title: "Episode 4",
        studioUrl: "https://storyframe.test/studio",
        reason: "multiple",
      }),
    ).toContain("attach the right one");
  });

  it("sends the dunning message with a link back to billing", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        from: "StoryFrame <billing@example.com>",
        to: ["owner@example.com"],
        subject: "Action needed: your StoryFrame payment failed",
      });
      expect(body.html).toContain("https://storyframe.test/app?billing=past_due");
      return new Response(JSON.stringify({ id: "email-dunning" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const result = await sendPaymentFailedEmail({
      settings: { apiKey: "re_test", from: "StoryFrame <billing@example.com>" },
      to: "owner@example.com",
      planName: "Pro",
      updateUrl: "https://storyframe.test/app?billing=past_due",
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.id).toBe("email-dunning");
  });

  it("sends one message and returns the provider id", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(_url).toBe("https://api.resend.com/emails");
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        from: "StoryFrame <invite@example.com>",
        to: ["reviewer@example.com"],
        subject: "You are invited to a StoryFrame workspace",
      });
      expect(body.html).toContain("https://storyframe.test/studio?invite=token");
      return new Response(JSON.stringify({ id: "email-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const result = await sendInvitationEmail({
      settings: { apiKey: "re_test", from: "StoryFrame <invite@example.com>" },
      to: "reviewer@example.com",
      inviteUrl: "https://storyframe.test/studio?invite=token",
      expiresAt: "2026-12-06T12:00:00.000Z",
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.id).toBe("email-1");
  });

  it("maps a provider failure without exposing its response body", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret body", { status: 422 }));
    await expect(
      sendInvitationEmail({
        settings: { apiKey: "re_test", from: "invite@example.com" },
        to: "reviewer@example.com",
        inviteUrl: "https://storyframe.test/studio?invite=token",
        expiresAt: "2026-12-06T12:00:00.000Z",
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: "ResendError", status: 422 });
    try {
      await sendInvitationEmail({
        settings: { apiKey: "re_test", from: "invite@example.com" },
        to: "reviewer@example.com",
        inviteUrl: "https://storyframe.test/studio?invite=token",
        expiresAt: "2026-12-06T12:00:00.000Z",
        fetchImpl: fetchImpl as typeof fetch,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ResendError);
      expect(String((error as Error).message)).not.toContain("secret body");
    }
  });

  it("reports delivery in the invitation route while keeping the token usable", async () => {
    const sent: { to: string[]; html: string }[] = [];
    const app = await startTestServer({
      env: {
        RESEND_API_KEY: "re_test",
        RESEND_FROM_EMAIL: "StoryFrame <invite@example.com>",
      },
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ id: "email-route" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });
    try {
      const response = await apiRequest(app.url, "/api/studio/team/invitations", {
        method: "POST",
        body: JSON.stringify({ email: "reviewer@example.com", role: "reviewer" }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        emailDelivery: string;
        member: { inviteToken: string; email: string };
      };
      expect(body.emailDelivery).toBe("sent");
      expect(body.member.inviteToken).toBeTruthy();
      expect(body.member.email).toBe("reviewer@example.com");
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toEqual(["reviewer@example.com"]);
      expect(sent[0].html).toContain(encodeURIComponent(body.member.inviteToken));
    } finally {
      await app.close();
    }
  });

  it("keeps the invitation valid when delivery fails", async () => {
    const app = await startTestServer({
      env: {
        RESEND_API_KEY: "re_test",
        RESEND_FROM_EMAIL: "invite@example.com",
      },
      fetchImpl: (async () => new Response("provider down", { status: 503 })) as typeof fetch,
    });
    try {
      const response = await apiRequest(app.url, "/api/studio/team/invitations", {
        method: "POST",
        body: JSON.stringify({ email: USER_A.email, role: "reviewer" }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        emailDelivery: string;
        member: { inviteToken: string };
      };
      expect(body.emailDelivery).toBe("failed");
      expect(body.member.inviteToken).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it("returns a token without attempting delivery when Resend is not configured", async () => {
    const app = await startTestServer();
    try {
      const response = await apiRequest(app.url, "/api/studio/team/invitations", {
        method: "POST",
        body: JSON.stringify({ email: "reviewer@example.com", role: "reviewer" }),
      });
      expect(response.status).toBe(201);
      expect(((await response.json()) as { emailDelivery: string }).emailDelivery).toBe(
        "not_configured",
      );
    } finally {
      await app.close();
    }
  });
});
