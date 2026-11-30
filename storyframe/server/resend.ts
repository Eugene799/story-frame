/**
 * Server-only Resend adapter for one transactional message: a workspace
 * invitation. The API key and recipient address are never logged.
 */
export interface ResendSettings {
  apiKey: string;
  from: string;
}

export class ResendError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "ResendError";
    this.status = status;
  }
}

const RESEND_URL = "https://api.resend.com/emails";

export function loadResendSettings(env: NodeJS.ProcessEnv): ResendSettings | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.RESEND_FROM_EMAIL?.trim();
  // Email is an optional capability. A partial setup must not prevent the
  // server from starting, especially because a sending-only Resend key can be
  // present before a verified from-address is chosen.
  if (!apiKey || !from) return null;
  if (/[\r\n]/.test(from) || !/^[^<>]*<[^<>\s]+@[^<>\s]+>$|^[^<>\s]+@[^<>\s]+$/.test(from)) {
    throw new Error("RESEND_FROM_EMAIL must be an email address or 'Name <address>'");
  }
  return { apiKey, from };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function invitationEmailHtml(input: {
  inviteUrl: string;
  expiresAt: string;
  inviterEmail?: string;
}): string {
  const inviter = input.inviterEmail
    ? `${escapeHtml(input.inviterEmail)} invited you`
    : "You have been invited";
  return [
    `<p>${inviter} to a StoryFrame workspace.</p>`,
    `<p><a href="${escapeHtml(input.inviteUrl)}">Accept the invitation</a></p>`,
    `<p>This one-time link expires at ${escapeHtml(input.expiresAt)} and works only for the invited email address.</p>`,
    `<p>If you were not expecting this, you can ignore the message.</p>`,
  ].join("");
}

export async function sendInvitationEmail(input: {
  settings: ResendSettings;
  to: string;
  inviteUrl: string;
  expiresAt: string;
  inviterEmail?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 10_000);
  try {
    const response = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.settings.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: input.settings.from,
        to: [input.to],
        subject: "You are invited to a StoryFrame workspace",
        html: invitationEmailHtml({
          inviteUrl: input.inviteUrl,
          expiresAt: input.expiresAt,
          inviterEmail: input.inviterEmail,
        }),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ResendError(`Resend rejected the invitation email (HTTP ${response.status}).`, response.status);
    }
    const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
    return { id: typeof body?.id === "string" ? body.id : null };
  } catch (error) {
    if (error instanceof ResendError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new ResendError("Resend did not answer before the timeout.");
    }
    throw new ResendError("Resend could not be reached.");
  } finally {
    clearTimeout(timer);
  }
}
