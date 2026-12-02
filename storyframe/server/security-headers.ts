/**
 * Response security headers for every route.
 *
 * The app is a single-origin server-rendered client, so the policy can stay
 * tight: scripts are files served from this origin, styles may be inline
 * (React writes style attributes), and the browser connects only to this
 * origin, the Supabase project, and the private R2 endpoint. Images and media
 * also come from stock providers and short-lived presigned R2 URLs, which is
 * why those two directives allow https rather than naming every host.
 *
 * Builders are pure: the caller passes URLs, never credentials. HSTS is sent on
 * every response; browsers ignore it on plain HTTP, and the hosted service is
 * HTTPS-only.
 */

export interface SecurityHeaderSources {
  supabaseUrl?: string | null;
  r2Endpoint?: string | null;
}

export const HSTS_VALUE = "max-age=31536000; includeSubDomains";
export const REFERRER_POLICY_VALUE = "strict-origin-when-cross-origin";

function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(sources: SecurityHeaderSources = {}): string {
  const connect: string[] = ["'self'"];
  const supabase = originOf(sources.supabaseUrl);
  if (supabase) {
    connect.push(supabase);
    // The browser client uses the HTTPS API; realtime would use the same host.
    if (supabase.startsWith("https://")) {
      connect.push(`wss://${new URL(supabase).host}`);
    }
  }
  const r2 = originOf(sources.r2Endpoint);
  if (r2) connect.push(r2);

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ].join("; ");
}

export function buildSecurityHeaders(
  sources: SecurityHeaderSources = {},
): Record<string, string> {
  return {
    "Content-Security-Policy": contentSecurityPolicy(sources),
    "Strict-Transport-Security": HSTS_VALUE,
    "X-Content-Type-Options": "nosniff",
    // frame-ancestors covers modern browsers; this covers the rest.
    "X-Frame-Options": "DENY",
    "Referrer-Policy": REFERRER_POLICY_VALUE,
  };
}
