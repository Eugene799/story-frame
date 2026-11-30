import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ApiError } from "./api-error";

/**
 * Public legal pages are rendered from the reviewed Markdown sources in
 * `docs/youtube-oauth`, so the published copy and the OAuth packet cannot drift
 * apart. The docs stay the source of truth; this module is a deliberately small
 * renderer for the Markdown subset those files use.
 */
export type LegalPage = "privacy" | "terms";

const FILES: Record<LegalPage, string> = {
  privacy: "PRIVACY_POLICY.md",
  terms: "TERMS_OF_SERVICE.md",
};

const TITLES: Record<LegalPage, string> = {
  privacy: "StoryFrame Privacy Policy",
  terms: "StoryFrame Terms of Service",
};

const DESCRIPTIONS: Record<LegalPage, string> = {
  privacy: "How StoryFrame collects, uses, stores, shares, and deletes personal data.",
  terms: "The terms that govern use of the StoryFrame website, application, API, and YouTube features.",
};

const cache = new Map<LegalPage, string>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(raw: string): string | null {
  if (raw === "PRIVACY_POLICY.md") return "/privacy";
  if (raw === "TERMS_OF_SERVICE.md") return "/terms";
  if (/^(https?:\/\/|mailto:|\/|#)/.test(raw)) return raw;
  return null;
}

function inlineMarkdown(value: string): string {
  let text = escapeHtml(value);
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, href: string) => {
    // The surrounding text was escaped before this match, so an `&` in a URL
    // arrives as `&amp;`. Restore it before validating and escaping exactly once.
    const safe = safeHref(href.replace(/&amp;/g, "&"));
    if (!safe) return label;
    const external = /^https?:\/\//.test(safe) ? ' rel="noopener noreferrer"' : "";
    return `<a href="${escapeHtml(safe)}"${external}>${label}</a>`;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");
  return text;
}

function renderTable(lines: string[]): string {
  const cells = (line: string) =>
    line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const header = cells(lines[0]);
  const body = lines.slice(2);
  return [
    "<div class=\"table-wrap\"><table>",
    `<thead><tr>${header.map((cell) => `<th>${inlineMarkdown(cell)}</th>`).join("")}</tr></thead>`,
    "<tbody>",
    ...body.map(
      (line) =>
        `<tr>${cells(line)
          .map((cell) => `<td>${inlineMarkdown(cell)}</td>`)
          .join("")}</tr>`,
    ),
    "</tbody></table></div>",
  ].join("\n");
}

function markdownToHtml(markdown: string): string {
  // The first blockquote in both drafts is an internal publishing checklist, not
  // legal copy. Keep it in the source file and out of the public page.
  const withoutDraftBlock = markdown.replace(/^> .*(?:\n> .*)*\n?/m, "");
  const lines = withoutDraftBlock.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }

    if (line.startsWith("# ")) {
      blocks.push(`<h1>${inlineMarkdown(line.slice(2).trim())}</h1>`);
      index += 1;
      continue;
    }
    if (line.startsWith("## ")) {
      blocks.push(`<h2>${inlineMarkdown(line.slice(3).trim())}</h2>`);
      index += 1;
      continue;
    }
    if (line.startsWith("### ")) {
      blocks.push(`<h3>${inlineMarkdown(line.slice(4).trim())}</h3>`);
      index += 1;
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      blocks.push("<hr />");
      index += 1;
      continue;
    }

    if (line.trimStart().startsWith("|")) {
      const tableLines: string[] = [];
      while (index < lines.length && lines[index].trimStart().startsWith("|")) {
        tableLines.push(lines[index].trim());
        index += 1;
      }
      if (tableLines.length >= 2) blocks.push(renderTable(tableLines));
      continue;
    }

    if (/^[-*] /.test(line.trimStart())) {
      const items: string[] = [];
      while (index < lines.length && /^[-*] /.test(lines[index].trimStart())) {
        items.push(lines[index].trimStart().slice(2).trim());
        index += 1;
      }
      blocks.push(`<ul>${items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</ul>`);
      continue;
    }

    // A paragraph ends at a blank line or at the next block-level construct.
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (
        current.trim() === "" ||
        current.startsWith("#") ||
        current.trimStart().startsWith("|") ||
        /^[-*] /.test(current.trimStart()) ||
        /^---+$/.test(current.trim())
      ) {
        break;
      }
      paragraph.push(current.trim());
      index += 1;
    }
    blocks.push(`<p>${inlineMarkdown(paragraph.join(" "))}</p>`);
  }

  return blocks.join("\n");
}

function layout(page: LegalPage, content: string, draft: boolean): string {
  const title = TITLES[page];
  const otherPage = page === "privacy" ? "terms" : "privacy";
  const otherLabel = page === "privacy" ? "Terms" : "Privacy";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="description" content="${escapeHtml(DESCRIPTIONS[page])}" />
    <meta name="color-scheme" content="dark" />
    <title>${escapeHtml(title)}</title>
    <style>
      :root { color-scheme: dark; --bg: #0b0f16; --raised: #121824; --border: #233047; --text: #e8edf7; --muted: #93a1ba; --accent: #f4b860; }
      * { box-sizing: border-box; }
      body { margin: 0; background: radial-gradient(900px 420px at 85% -10%, rgba(244,184,96,.08), transparent 60%), var(--bg); color: var(--text); font-family: Inter, "Segoe UI", system-ui, -apple-system, sans-serif; line-height: 1.65; }
      a { color: var(--accent); text-underline-offset: 3px; }
      .shell { max-width: 900px; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
      header.site { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; justify-content: space-between; padding-bottom: 1.25rem; border-bottom: 1px solid var(--border); }
      .brand { color: var(--text); font-weight: 700; letter-spacing: .02em; text-decoration: none; }
      nav { display: flex; flex-wrap: wrap; gap: 1rem; font-size: .9rem; }
      nav a { color: var(--muted); text-decoration: none; }
      nav a:hover { color: var(--text); }
      article { margin-top: 2rem; }
      h1 { font-size: clamp(2rem, 4vw, 2.8rem); line-height: 1.15; margin: 0 0 1.25rem; letter-spacing: -.02em; }
      h2 { margin: 2.5rem 0 .75rem; font-size: 1.25rem; letter-spacing: -.01em; }
      h3 { margin: 1.75rem 0 .5rem; font-size: 1.05rem; }
      p, li { color: #d7dfed; }
      ul { padding-left: 1.35rem; }
      li { margin: .3rem 0; }
      code { font-family: "JetBrains Mono", SFMono-Regular, ui-monospace, monospace; font-size: .86em; background: #0d1320; border: 1px solid var(--border); border-radius: 5px; padding: .08rem .3rem; overflow-wrap: anywhere; }
      .table-wrap { overflow-x: auto; margin: 1rem 0 1.5rem; border: 1px solid var(--border); border-radius: 10px; }
      table { width: 100%; border-collapse: collapse; font-size: .9rem; min-width: 640px; }
      th, td { text-align: left; vertical-align: top; padding: .65rem .75rem; border-bottom: 1px solid var(--border); }
      th { background: var(--raised); color: var(--text); }
      tr:last-child td { border-bottom: 0; }
      .draft { margin: 1.5rem 0 0; border: 1px solid rgba(240,138,122,.45); background: rgba(240,138,122,.08); border-radius: 10px; padding: .85rem 1rem; font-size: .9rem; color: #ffd9d3; }
      footer { margin-top: 3rem; padding-top: 1.25rem; border-top: 1px solid var(--border); color: var(--muted); font-size: .85rem; display: flex; flex-wrap: wrap; gap: .75rem 1.25rem; }
      footer a { color: var(--muted); }
      @media (max-width: 640px) { .shell { padding: 1.25rem 1rem 3rem; } }
    </style>
  </head>
  <body>
    <div class="shell">
      <header class="site">
        <a class="brand" href="/">StoryFrame</a>
        <nav aria-label="Public pages">
          <a href="/">Home</a>
          <a href="/app">Workspace</a>
          <a href="/${otherPage}">${otherLabel}</a>
        </nav>
      </header>
      <article>
        ${content}
        ${draft ? '<p class="draft"><strong>Draft for review.</strong> This page still contains bracketed placeholders and has not completed legal review. Replace those values before presenting it as final legal copy.</p>' : ""}
      </article>
      <footer>
        <span>StoryFrame</span>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
        <a href="/app">Open workspace</a>
      </footer>
    </div>
  </body>
</html>`;
}

/** Render one public legal page, caching the result until the process restarts. */
export function renderLegalPage(page: LegalPage): string {
  const cached = cache.get(page);
  if (cached) return cached;

  const file = fileURLToPath(new URL(`../docs/youtube-oauth/${FILES[page]}`, import.meta.url));
  let markdown: string;
  try {
    markdown = readFileSync(file, "utf8");
  } catch {
    throw new ApiError(503, "LEGAL_PAGE_UNAVAILABLE", "The legal page source is not available on this instance.");
  }

  // Bracketed values are deliberate placeholders in the reviewed drafts; the
  // notice stays until every one has been replaced or legal signs off on it.
  const draft = /\[[A-Z][A-Z0-9 /&'-]*\]/.test(markdown);
  const html = layout(page, markdownToHtml(markdown), draft);
  cache.set(page, html);
  return html;
}
