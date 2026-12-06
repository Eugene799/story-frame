/**
 * Server-only Resend adapter for transactional messages: a workspace
 * invitation and a failed-payment notice. The API key and recipient address
 * are never logged.
 */
import type { PublicationNoticeReason } from "./publication-sweep";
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

export function paymentFailedEmailHtml(input: { planName: string; updateUrl: string }): string {
  return [
    `<p>We could not collect the payment for your StoryFrame ${escapeHtml(input.planName)} subscription, so it is now past due.</p>`,
    `<p><a href="${escapeHtml(input.updateUrl)}">Update your payment method</a></p>`,
    `<p>Renders and exports stay paused until a payment succeeds. If you already updated your card, you can ignore this message.</p>`,
  ].join("");
}

async function sendResendEmail(input: {
  settings: ResendSettings;
  to: string;
  subject: string;
  html: string;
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
        subject: input.subject,
        html: input.html,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ResendError(`Resend rejected the email (HTTP ${response.status}).`, response.status);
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

export async function sendInvitationEmail(input: {
  settings: ResendSettings;
  to: string;
  inviteUrl: string;
  expiresAt: string;
  inviterEmail?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  return sendResendEmail({
    settings: input.settings,
    to: input.to,
    subject: "You are invited to a StoryFrame workspace",
    html: invitationEmailHtml({
      inviteUrl: input.inviteUrl,
      expiresAt: input.expiresAt,
      inviterEmail: input.inviterEmail,
    }),
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
  });
}

const PUBLICATION_NOTICE_SUBJECTS: Record<PublicationNoticeReason, string> = {
  unresolved: "Action needed: a StoryFrame publication is unresolved",
  reauth: "Action needed: reconnect YouTube to finish a StoryFrame publication",
  connect: "Action needed: connect YouTube to finish a StoryFrame publication",
  "channel-changed":
    "Action needed: reconnect the YouTube channel used for a StoryFrame publication",
  multiple: "Action needed: choose the right video for a StoryFrame publication",
};

/** Each stopped-reconciliation reason says what the owner has to do next. */
function publicationNoticeText(
  reason: PublicationNoticeReason,
  title: string,
): { summary: string; action: string } {
  if (reason === "reauth") {
    return {
      summary: `YouTube rejected the channel authorization, so StoryFrame stopped checking whether \u201c${title}\u201d reached YouTube.`,
      action: "Reconnect the channel from the Studio, then reconcile the publication. It stays ambiguous so a retry cannot create a duplicate.",
    };
  }
  if (reason === "connect") {
    return {
      summary: `No YouTube channel is connected, so StoryFrame stopped checking whether \u201c${title}\u201d reached YouTube.`,
      action: "Connect the channel from the Studio, then reconcile the publication. It stays ambiguous so a retry cannot create a duplicate.",
    };
  }
  if (reason === "channel-changed") {
    return {
      summary: `The connected YouTube channel is not the one that received \u201c${title}\u201d, so StoryFrame stopped checking.`,
      action: "Reconnect the channel that received this upload, then reconcile the publication. It stays ambiguous so a retry cannot create a duplicate.",
    };
  }
  if (reason === "multiple") {
    return {
      summary: `More than one recent YouTube upload matches \u201c${title}\u201d, so StoryFrame cannot choose one automatically.`,
      action: "Open the publication, compare the matching videos, and attach the right one. It stays ambiguous so a retry cannot create a duplicate.",
    };
  }
  return {
    summary: `StoryFrame could not confirm whether \u201c${title}\u201d reached YouTube.`,
    action: "Automatic reconciliation has stopped after several attempts, and the publication stays ambiguous so a retry cannot create a duplicate.",
  };
}

export function publicationUnresolvedEmailHtml(input: {
  title: string;
  studioUrl: string;
  reason?: PublicationNoticeReason;
}): string {
  const { summary, action } = publicationNoticeText(input.reason ?? "unresolved", input.title);
  return [
    `<p>${escapeHtml(summary)}</p>`,
    `<p>${escapeHtml(action)}</p>`,
    `<p><a href="${escapeHtml(input.studioUrl)}">Review the publication</a></p>`,
  ].join("");
}

/** The unresolved-publication notice; only wired when Resend is configured. */
export async function sendPublicationUnresolvedEmail(input: {
  settings: ResendSettings;
  to: string;
  title: string;
  studioUrl: string;
  reason?: PublicationNoticeReason;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  return sendResendEmail({
    settings: input.settings,
    to: input.to,
    subject: PUBLICATION_NOTICE_SUBJECTS[input.reason ?? "unresolved"],
    html: publicationUnresolvedEmailHtml(input),
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
  });
}

/** The dunning notice; the caller only wires this when Resend is configured. */
export async function sendPaymentFailedEmail(input: {
  settings: ResendSettings;
  to: string;
  planName: string;
  updateUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  return sendResendEmail({
    settings: input.settings,
    to: input.to,
    subject: "Action needed: your StoryFrame payment failed",
    html: paymentFailedEmailHtml(input),
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
  });
}
