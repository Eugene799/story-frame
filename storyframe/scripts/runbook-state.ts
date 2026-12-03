/**
 * Pure comparison between the release runbook's recorded deploy baseline and
 * the deployment that is actually live.
 *
 * Nothing here performs I/O, reads a credential, or prints a value. The CLI in
 * `check-runbook-state.ts` fetches `/api/version`, the Render deploy list, and
 * the commit diff, then passes them through these functions so every judgement
 * can be unit-tested without a network.
 *
 * The recorded rows are a baseline, not a live reading. The live commit is
 * allowed to be ahead of the recorded one when every commit in between touches
 * documentation only: editing the runbook itself deploys a new commit, and the
 * check must not invalidate the table it just wrote.
 */

export type RecordedBaseline = {
  commit: string | null;
  deployId: string | null;
};

export type DeployRecord = {
  id: string;
  commit: string;
  createdAt: string | null;
  finishedAt: string | null;
};

export type LiveBaseline = {
  /** The commit `/api/version` reports. */
  commit: string;
  /**
   * The deploy that shipped the recorded commit, when the Render deploy list
   * was read. `null` means it was read and the recorded id is not there;
   * `undefined` means Render was not consulted.
   */
  recordedDeploy?: DeployRecord | null;
  /** The newest deploy in the list, when Render was consulted. */
  latestDeploy?: DeployRecord | null;
  /**
   * Whether the gap between the recorded and live commits is documentation
   * only. `null` means it could not be proven either way.
   */
  docsOnlyAhead?: boolean | null;
};

export type BaselineComparison = {
  status: "pass" | "fail";
  notes: string[];
  problems: string[];
  /** Markdown table rows that would make the runbook current. */
  suggestedRows: string[];
};

const COMMIT_ROW = /^\|\s*Deployed commit\s*\|\s*`?([0-9a-f]{7,40})`?\s*\|/im;
const DEPLOY_ROW = /^\|\s*Last deploy\s*\|\s*`?(dep-[A-Za-z0-9]+)`?/im;

/** Read the two hosted-settings rows the check enforces. */
export function parseRecordedBaseline(markdown: string): RecordedBaseline {
  const commit = COMMIT_ROW.exec(markdown)?.[1]?.toLowerCase() ?? null;
  const deployId = DEPLOY_ROW.exec(markdown)?.[1] ?? null;
  return { commit, deployId };
}

/** A commit id as it appears in a one-line report. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** Equal ids, or a recorded abbreviation of the live full id. */
export function sameCommit(left: string, right: string): boolean {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a === b) return true;
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  return shorter.length >= 7 && longer.startsWith(shorter);
}

/**
 * Documentation-only means a Markdown file or anything under a `docs/`
 * directory. Those commits change no deployed behaviour, so they may sit
 * between the recorded baseline and the live commit.
 */
export function isDocumentationPath(path: string): boolean {
  return /(^|\/)docs\//.test(path) || /\.mdx?$/i.test(path);
}

function isoSeconds(value: string | null): string {
  if (!value) return "unknown";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function clockTime(value: string | null): string {
  if (!value) return "unknown";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : `${parsed.toISOString().slice(11, 19)}Z`;
}

/** The hosted-settings rows a current record would contain. */
export function suggestedRows(live: LiveBaseline): string[] {
  const rows = [`| Deployed commit | \`${live.commit}\` |`];
  const deploy = live.latestDeploy ?? live.recordedDeploy ?? null;
  if (deploy) {
    rows.push(
      `| Last deploy | \`${deploy.id}\`, created \`${isoSeconds(deploy.createdAt)}\`, live \`${clockTime(deploy.finishedAt)}\` |`,
    );
  }
  return rows;
}

/**
 * Compare the recorded baseline with the live deployment. A pass needs the
 * recorded commit to be the live commit, or the live commit to be ahead by
 * documentation-only commits, and the recorded deploy (when it could be read)
 * to have shipped that same commit.
 */
export function compareBaseline(
  recorded: RecordedBaseline,
  live: LiveBaseline,
): BaselineComparison {
  const notes: string[] = [];
  const problems: string[] = [];

  if (!recorded.commit) {
    problems.push("the runbook has no `Deployed commit` row");
  } else if (sameCommit(recorded.commit, live.commit)) {
    notes.push(`the recorded commit ${shortCommit(recorded.commit)} is live`);
  } else if (live.docsOnlyAhead === true) {
    notes.push(
      `live ${shortCommit(live.commit)} is ahead of the recorded ${shortCommit(recorded.commit)} by documentation-only commits`,
    );
  } else {
    const unproven =
      live.docsOnlyAhead === null || live.docsOnlyAhead === undefined
        ? " and the gap could not be proven documentation-only"
        : "";
    problems.push(
      `the runbook records ${shortCommit(recorded.commit)} but the live origin serves ${shortCommit(live.commit)}${unproven}`,
    );
  }

  if (!recorded.deployId) {
    problems.push("the runbook has no `Last deploy` row");
  } else if (live.recordedDeploy === undefined) {
    notes.push(`the recorded deploy ${recorded.deployId} was not checked (no Render credentials)`);
  } else if (live.recordedDeploy === null) {
    problems.push(
      `the recorded deploy ${recorded.deployId} is not among the service's recent deploys`,
    );
  } else if (recorded.commit && !sameCommit(live.recordedDeploy.commit, recorded.commit)) {
    problems.push(
      `the recorded deploy ${recorded.deployId} shipped ${shortCommit(live.recordedDeploy.commit)}, not the recorded commit ${shortCommit(recorded.commit)}`,
    );
  } else {
    notes.push(`the recorded deploy ${recorded.deployId} shipped the recorded commit`);
  }

  if (
    live.latestDeploy &&
    recorded.deployId &&
    live.latestDeploy.id !== recorded.deployId &&
    live.docsOnlyAhead === true
  ) {
    notes.push(
      `the latest deploy is ${live.latestDeploy.id} (${shortCommit(live.latestDeploy.commit)}), a documentation-only release`,
    );
  }

  return {
    status: problems.length > 0 ? "fail" : "pass",
    notes,
    problems,
    suggestedRows: suggestedRows(live),
  };
}
