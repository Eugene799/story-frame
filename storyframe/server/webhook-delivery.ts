import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { defaultHostLookup, isPrivateAddress, isUnsafeHostname } from "./host-safety";
import type { HostAddress, HostLookup } from "./host-safety";
import type { StudioRow, StudioStore } from "./studio-store";

/**
 * Phase 21 outbound delivery. The public_job row is the durable queue record:
 * its webhook object stores the exact signed body, attempt count, next allowed
 * attempt, and the last safe failure summary. A process restart therefore
 * resumes the same delivery instead of losing an in-memory promise.
 */

export interface WebhookTransportResult {
  ok: boolean;
  statusCode: number | null;
  /** A short code such as NETWORK, TIMEOUT, or HTTP 503; never a response body. */
  error: string | null;
}

export interface WebhookTransport {
  deliver(input: {
    url: string;
    body: string;
    signature: string;
    idempotencyKey: string;
  }): Promise<WebhookTransportResult>;
}

interface WebhookDispatcher {
  /** One bounded pass; safe to call from a scheduler or a test. */
  sweep(): Promise<{ delivered: number; failed: number; skipped: number }>;
}

/** One outbound POST, with the destination already validated. */
export interface WebhookRequestInput {
  url: URL;
  /** The validated public address; the request must connect here and never re-resolve. */
  address: string;
  family: number;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

/**
 * Sends one POST and resolves its HTTP status. Tests inject a double, so the
 * SSRF policy is exercised without opening a socket.
 */
export type WebhookHttpsRequest = (input: WebhookRequestInput) => Promise<number>;

type PinnedCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | HostAddress[],
  family?: number,
) => void;

/**
 * A resolver that always answers with the address that already passed
 * validation. `https.request` calls it while opening the socket, so the TLS
 * connection lands on the checked IP even if the hostname's DNS answer changes
 * between the check and the connection (DNS rebinding).
 */
export function createPinnedLookup(address: string, family: number): LookupFunction {
  return (_hostname, options, callback) => {
    // Node overloads the callback for `all`; one cast covers both shapes.
    const done = callback as unknown as PinnedCallback;
    if (options.all) done(null, [{ address, family }], family);
    else done(null, address, family);
  };
}

/**
 * Node's own HTTPS client with the validated address pinned. `https.request`
 * never follows redirects, and its default resolver would otherwise look the
 * hostname up a second time and could be rebound to a private address.
 */
export const httpsWebhookRequest: WebhookHttpsRequest = (input) =>
  new Promise<number>((resolve, reject) => {
    const hostname = input.url.hostname.replace(/^\[|\]$/g, "");
    const literal = isIP(hostname) !== 0;
    const outbound = httpsRequest(
      {
        method: "POST",
        hostname,
        // Destination validation rejects every explicit port, so this is 443.
        port: 443,
        path: `${input.url.pathname}${input.url.search}`,
        headers: {
          ...input.headers,
          "Content-Length": String(Buffer.byteLength(input.body, "utf8")),
        },
        lookup: literal ? undefined : createPinnedLookup(input.address, input.family),
        // SNI and certificate checks still use the request's hostname.
        servername: literal ? undefined : hostname,
        // A pooled socket may belong to an earlier DNS answer, so every
        // delivery opens a fresh connection.
        agent: false,
      },
      (response) => {
        clearTimeout(timer);
        // The receiver's body is never read or stored.
        response.destroy();
        resolve(response.statusCode ?? 0);
      },
    );

    const timer = setTimeout(() => {
      outbound.destroy(Object.assign(new Error("The webhook request timed out."), { code: "TIMEOUT" }));
    }, input.timeoutMs);
    timer.unref();

    outbound.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    outbound.end(input.body);
  });

interface WebhookRecord {
  url: string;
  signature: string;
  body: string | null;
  status: "queued" | "retrying" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function string(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function integer(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function statusOf(value: unknown): WebhookRecord["status"] {
  return value === "retrying" || value === "delivered" || value === "failed" ? value : "queued";
}

function webhookFrom(row: StudioRow): WebhookRecord | null {
  const raw = row.data.webhook;
  if (!isRecord(raw)) return null;
  const url = string(raw.url);
  const signature = string(raw.signature);
  if (!url || !signature) return null;
  return {
    url,
    signature,
    body: string(raw.body),
    status: statusOf(raw.status),
    attempts: integer(raw.attempts),
    nextAttemptAt: string(raw.nextAttemptAt),
    deliveredAt: string(raw.deliveredAt),
    lastStatusCode: typeof raw.lastStatusCode === "number" ? raw.lastStatusCode : null,
    lastError: string(raw.lastError),
  };
}

function payloadFor(row: StudioRow, webhook: WebhookRecord): string {
  return (
    webhook.body ??
    JSON.stringify({ event: "job.succeeded", jobId: row.id, createdAt: row.createdAt })
  );
}

function retryDelayMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
}

type Destination =
  | { url: URL; address: string; family: number }
  | { error: "INVALID_URL" | "BLOCKED_DESTINATION" | "DNS_FAILED" };

/**
 * Resolve the destination before every delivery and refuse any internal
 * address. The returned address is the one the request must connect to, which
 * closes the gap between this check and the socket. Redirects are never
 * followed, so a public endpoint cannot bounce the request into a private one.
 */
async function publicDestination(raw: string, lookup: HostLookup): Promise<Destination> {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return { error: "INVALID_URL" };
  }
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.port !== ""
  ) {
    return { error: "INVALID_URL" };
  }

  const hostname = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isUnsafeHostname(hostname)) return { error: "BLOCKED_DESTINATION" };

  const literal = isIP(hostname);
  if (literal !== 0) {
    return isPrivateAddress(hostname)
      ? { error: "BLOCKED_DESTINATION" }
      : { url: target, address: hostname, family: literal };
  }

  let addresses;
  try {
    addresses = await lookup(hostname);
  } catch {
    return { error: "DNS_FAILED" };
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    return { error: "BLOCKED_DESTINATION" };
  }
  // Prefer IPv4, matching Node's own resolver order, so a host with both
  // record types stays reachable from a v4-only network. Every answer is
  // public by now, so any of them is safe to pin.
  const pinned = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  return { url: target, address: pinned.address, family: pinned.family };
}

export function createHttpWebhookTransport(input: {
  request?: WebhookHttpsRequest;
  timeoutMs?: number;
  hostLookup?: HostLookup;
} = {}): WebhookTransport {
  const send = input.request ?? httpsWebhookRequest;
  const timeoutMs = input.timeoutMs ?? 10_000;
  const lookup = input.hostLookup ?? defaultHostLookup;
  return {
    async deliver({ url, body, signature, idempotencyKey }) {
      const destination = await publicDestination(url, lookup);
      if ("error" in destination) {
        return { ok: false, statusCode: null, error: destination.error };
      }
      try {
        const statusCode = await send({
          url: destination.url,
          address: destination.address,
          family: destination.family,
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "StoryFrame-Webhook/1.0",
            "X-StoryFrame-Signature": signature,
            "X-StoryFrame-Event": "job.succeeded",
            "Idempotency-Key": idempotencyKey,
          },
          body,
          timeoutMs,
        });
        // 3xx counts as a failure: redirects are never followed.
        if (statusCode < 200 || statusCode >= 300) {
          return { ok: false, statusCode, error: `HTTP ${statusCode}` };
        }
        return { ok: true, statusCode, error: null };
      } catch (error) {
        return {
          ok: false,
          statusCode: null,
          error: (error as { code?: unknown }).code === "TIMEOUT" ? "TIMEOUT" : "NETWORK",
        };
      }
    },
  };
}

export function createWebhookDispatcher(input: {
  store: StudioStore;
  transport: WebhookTransport;
  now?: () => number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  limit?: number;
  logger?: { error(message: string): void };
}): WebhookDispatcher {
  const now = input.now ?? (() => Date.now());
  const maxAttempts = Math.max(1, input.maxAttempts ?? 5);
  const baseDelayMs = Math.max(1, input.baseDelayMs ?? 30_000);
  const maxDelayMs = Math.max(baseDelayMs, input.maxDelayMs ?? 60 * 60 * 1000);
  const limit = Math.max(1, input.limit ?? 25);
  // Read a page at a time so a page full of rows that are not due yet cannot
  // hide later deliveries. The cursor survives across sweeps, and the page cap
  // bounds one pass; the next pass continues where this one stopped.
  const pageSize = 200;
  const maxPages = 25;
  let cursor: string | null = null;

  type Outcome = "delivered" | "failed" | "skipped";

  /** Attempt one row and persist its new state; skipped means no state change. */
  async function deliverRow(row: StudioRow, webhook: WebhookRecord): Promise<Outcome> {
    const body = payloadFor(row, webhook);
    let result: WebhookTransportResult;
    try {
      result = await input.transport.deliver({
        url: webhook.url,
        body,
        signature: webhook.signature,
        idempotencyKey: `job:${row.id}`,
      });
    } catch {
      result = { ok: false, statusCode: null, error: "NETWORK" };
    }

    const attempts = webhook.attempts + 1;
    const exhausted = !result.ok && attempts >= maxAttempts;
    const next: WebhookRecord = {
      ...webhook,
      body,
      status: result.ok ? "delivered" : exhausted ? "failed" : "retrying",
      attempts,
      nextAttemptAt:
        result.ok || exhausted
          ? null
          : new Date(now() + retryDelayMs(attempts, baseDelayMs, maxDelayMs)).toISOString(),
      deliveredAt: result.ok ? new Date(now()).toISOString() : webhook.deliveredAt,
      lastStatusCode: result.statusCode,
      lastError: result.ok ? null : result.error ?? "DELIVERY_FAILED",
    };

    try {
      await input.store.update(
        row.ownerId,
        "public_job",
        row.id,
        { ...row.data, webhook: next },
        row.version,
      );
    } catch {
      // The delivery may have succeeded or failed, but a concurrent writer
      // changed the row. Leave it eligible for the next full cycle; the
      // stable idempotency key lets the receiver discard a duplicate.
      (input.logger ?? console).error("[webhook] WEBHOOK_RECORD_UPDATE_FAILED");
      return "skipped";
    }
    return result.ok ? "delivered" : "failed";
  }

  async function sweep(): Promise<{ delivered: number; failed: number; skipped: number }> {
    let delivered = 0;
    let failed = 0;
    let skipped = 0;
    let pages = 0;

    while (pages < maxPages && delivered + failed < limit) {
      const rows = await input.store.listAll("public_job", {
        limit: pageSize,
        afterId: cursor ?? undefined,
      });
      pages += 1;
      if (rows.length === 0) {
        cursor = null;
        break;
      }

      for (const row of rows) {
        if (delivered + failed >= limit) break;
        cursor = row.id;
        const webhook = webhookFrom(row);
        if (!webhook || webhook.status === "delivered" || webhook.status === "failed") {
          skipped += 1;
          continue;
        }
        const dueAt = webhook.nextAttemptAt ? Date.parse(webhook.nextAttemptAt) : 0;
        if (Number.isFinite(dueAt) && dueAt > now()) {
          skipped += 1;
          continue;
        }

        const outcome = await deliverRow(row, webhook);
        if (outcome === "delivered") delivered += 1;
        else if (outcome === "failed") failed += 1;
        else skipped += 1;
      }

      // When the budget runs out, the cursor stays on the last row examined so
      // the next pass resumes there instead of restarting the whole queue.
      if (rows.length < pageSize) {
        cursor = null;
        break;
      }
    }

    return { delivered, failed, skipped };
  }

  return { sweep };
}
