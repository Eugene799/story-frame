/**
 * A publication's upload carries a stable marker in its description so
 * reconciliation can identify the exact video. Titles can be edited in YouTube
 * Studio and listing times can lag, and a plain title/description match can
 * also pick up another draft's upload. The marker removes both failure modes.
 */
const MAX_DESCRIPTION_CHARS = 5000;

export function withCorrelationToken(description: string, token: string): string {
  const base = description.trimEnd();
  const marker = `[storyframe:${token}]`;
  const suffix = base.length > 0 ? `\n\n${marker}` : marker;
  return `${base.slice(0, Math.max(0, MAX_DESCRIPTION_CHARS - suffix.length))}${suffix}`;
}

export function hasCorrelationToken(description: string, token: string): boolean {
  return description.includes(`[storyframe:${token}]`);
}
