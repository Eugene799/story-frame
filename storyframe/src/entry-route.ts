/**
 * Which root the client mounts: the public landing page or the signed-in
 * workspace.
 *
 * `/app` is the canonical workspace. `/studio` stays a workspace entry because
 * YouTube OAuth returns there and invitation links are issued under it.
 * Supabase confirmation and recovery links created before the landing page
 * shipped still target `/`, so an auth callback keeps those working.
 */
export type EntryView = "workspace" | "landing";

export interface EntryLocation {
  pathname: string;
  search?: string;
  hash?: string;
}

export function resolveEntryView(location: EntryLocation): EntryView {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const query = new URLSearchParams(location.search ?? "");
  const hash = location.hash ?? "";
  const authCallback =
    query.has("code") ||
    hash.includes("access_token=") ||
    hash.includes("error_description=");
  // `?billing=...` is a Stripe return issued before checkout redirected to
  // `/app`; keep those sessions booting the workspace too.
  const legacyReturn = path === "/" && query.has("billing");
  const workspacePath = path === "/app" || path.startsWith("/app/") || path === "/studio" || path.startsWith("/studio/");
  return workspacePath || authCallback || legacyReturn ? "workspace" : "landing";
}
