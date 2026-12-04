import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// This test executes the real `run` scripts from the deploy-preflight workflow
// against a throwaway git repository, with `gh` and `npm` replaced by stubs. It
// forces each baseline-step guard that can be reached without a network, then
// evaluates the workflow's own `if` expressions for the resulting outcomes and
// runs the issue step against a recording stub. It touches no real pull request
// or issue.

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WORKFLOW = readFileSync(join(REPO_ROOT, ".github/workflows/deploy-preflight.yml"), "utf8");
const SHA = "668c1fbf680e3270c3eea8ec01fc3eaabd46c1c9";
const SHORT = SHA.slice(0, 7);
const NEW_COMMIT = "a".repeat(40);
const MERGE_SHA = "c".repeat(40);

const RUNBOOK_FIXTURE = [
  "# Release runbook",
  "",
  "| Setting | Value verified read-only on 2026-12-04 |",
  "| --- | --- |",
  `| Deployed commit | \`${SHA}\` |`,
  "| Last deploy | `dep-recorded`, created `2026-12-04T06:25:43Z`, live `06:26:48Z` |",
  "",
].join("\n");

const RUNBOOK_RECOVERED = RUNBOOK_FIXTURE.replace(SHA, NEW_COMMIT).replace(
  "dep-recorded",
  "dep-recovered",
);

type WorkflowStep = {
  name: string;
  if: string | null;
  run: string | null;
  continueOnError: boolean;
};

type RunnableStep = WorkflowStep & { run: string };

/**
 * Read the step properties this test needs. The file is a regular Actions
 * workflow, and extracting four properties avoids adding a YAML dependency for
 * one test while still running the exact script the runner would execute.
 */
function readSteps(source: string): Map<string, WorkflowStep> {
  const lines = source.split("\n");
  const steps = new Map<string, WorkflowStep>();
  let index = 0;

  while (index < lines.length) {
    const header = /^ {6}- name: (.+)$/.exec(lines[index]);
    if (!header) {
      index += 1;
      continue;
    }

    const step: WorkflowStep = {
      name: header[1].trim(),
      if: null,
      run: null,
      continueOnError: false,
    };
    index += 1;

    while (index < lines.length) {
      const line = lines[index];
      if (/^ {6}- name: /.test(line)) break;

      const property = /^ {8}([a-z-]+):(?:[ \t]+(.*))?$/.exec(line);
      if (property) {
        const [, key, inline = ""] = property;
        if ((key === "if" || key === "run") && /^[|>][-+]?$/.test(inline.trim())) {
          index += 1;
          const block: string[] = [];
          while (index < lines.length) {
            const inner = lines[index];
            if (inner.trim().length === 0) {
              block.push("");
              index += 1;
              continue;
            }
            if (!inner.startsWith("          ")) break;
            block.push(inner.slice(10));
            index += 1;
          }
          if (key === "if") {
            step.if = block
              .map((value) => value.trim())
              .filter((value) => value.length > 0)
              .join(" ");
          } else {
            step.run = block.join("\n");
          }
          continue;
        }
        if (key === "if") step.if = inline.trim();
        if (key === "run") step.run = inline;
        if (key === "continue-on-error") step.continueOnError = inline.trim() === "true";
      }
      index += 1;
    }

    steps.set(step.name, step);
  }

  return steps;
}

type ConditionValue = string | boolean;

/**
 * Evaluate the subset of GitHub's expression syntax the workflow uses:
 * `!cancelled()`, `steps.<id>.outcome` comparisons, `&&`, `||`, `!`, and
 * parentheses. A condition the evaluator cannot read throws instead of
 * silently passing.
 */
function evaluateCondition(expression: string, outcomes: Record<string, string>): boolean {
  const tokens =
    expression.match(/'(?:[^']*)'|[A-Za-z_][A-Za-z0-9_.]*|==|!=|&&|\|\||!|\(|\)/g) ?? [];
  let position = 0;

  function peek(): string | undefined {
    return tokens[position];
  }

  function take(expected?: string): string {
    const token = tokens[position];
    if (token === undefined || (expected !== undefined && token !== expected)) {
      throw new Error(
        `unexpected token ${token ?? "<end>"}, expected ${expected ?? "a token"} in ${expression}`,
      );
    }
    position += 1;
    return token;
  }

  function primary(): ConditionValue {
    const token = peek();
    if (token === "(") {
      take("(");
      const value = or();
      take(")");
      return value;
    }
    if (token === "cancelled") {
      take("cancelled");
      take("(");
      take(")");
      return false;
    }
    if (token?.startsWith("'")) return take().slice(1, -1);
    if (token !== undefined) {
      take();
      const match = /^steps\.([A-Za-z0-9_-]+)\.outcome$/.exec(token);
      if (!match) throw new Error(`unsupported identifier ${token} in ${expression}`);
      const outcome = outcomes[match[1]];
      if (outcome === undefined) throw new Error(`no outcome for ${match[1]} in ${expression}`);
      return outcome;
    }
    throw new Error(`unexpected end of ${expression}`);
  }

  function comparison(): ConditionValue {
    const left = primary();
    const operator = peek();
    if (operator === "==" || operator === "!=") {
      take();
      const right = primary();
      return operator === "==" ? String(left) === String(right) : String(left) !== String(right);
    }
    return left;
  }

  function unary(): ConditionValue {
    if (peek() === "!") {
      take("!");
      return !unary();
    }
    return comparison();
  }

  function and(): ConditionValue {
    let value = unary();
    while (peek() === "&&") {
      take("&&");
      value = Boolean(value) && Boolean(unary());
    }
    return value;
  }

  function or(): ConditionValue {
    let value = and();
    while (peek() === "||") {
      take("||");
      value = Boolean(value) || Boolean(and());
    }
    return value;
  }

  const result = or();
  if (position !== tokens.length) {
    throw new Error(`unconsumed tokens in ${expression}: ${tokens.slice(position).join(" ")}`);
  }
  return Boolean(result);
}

function step(steps: Map<string, WorkflowStep>, name: string): RunnableStep {
  const found = steps.get(name);
  if (!found?.run) throw new Error(`the workflow has no runnable step named ${name}`);
  return { ...found, run: found.run };
}

/** What the `npm run check:runbook --fix` stub does. */
type FixBehavior = "rewrite-commit-row" | "rewrite-nothing" | "miss-then-rewrite";

type GuardFixture = {
  directory: string;
  runbookPath: string;
  /** The runbook as it was committed, before the baseline step ran. */
  runbook: string;
  ghLog: string;
  npmLog: string;
  env: NodeJS.ProcessEnv;
};

/**
 * Build a throwaway repository and the stubs the baseline step calls. The npm
 * stub stands in for `--fix`: either it rewrites only the `Deployed commit`
 * row, or it writes nothing at all.
 */
function createGuardFixture(options: {
  fix: FixBehavior;
  /** `null` removes RENDER_API_KEY, including one inherited from the host. */
  renderApiKey: string | null;
}): GuardFixture {
  const directory = mkdtempSync(join(tmpdir(), "preflight-guard-"));
  mkdirSync(join(directory, "docs/runbooks"), { recursive: true });
  mkdirSync(join(directory, "bin"));
  const runbookPath = join(directory, "docs/runbooks/release.md");
  const recoveredRunbookPath = join(directory, "docs/runbooks/release-recovered.md");
  writeFileSync(runbookPath, RUNBOOK_FIXTURE);
  writeFileSync(recoveredRunbookPath, RUNBOOK_RECOVERED);
  execFileSync("git", ["init", "-q"], { cwd: directory });
  execFileSync("git", ["config", "user.email", "preflight-test@example.com"], { cwd: directory });
  execFileSync("git", ["config", "user.name", "Preflight test"], { cwd: directory });
  execFileSync("git", ["add", "-A"], { cwd: directory });
  execFileSync("git", ["commit", "-qm", "fixture"], { cwd: directory });
  const remote = join(directory, "remote.git");
  execFileSync("git", ["init", "--bare", "-q", remote]);
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: directory });

  const ghLog = join(directory, "gh.log");
  const npmLog = join(directory, "npm.log");
  const gh = join(directory, "bin/gh");
  writeFileSync(
    gh,
    [
      "#!/usr/bin/env bash",
      `printf 'gh %s\\n' "$*" >> ${JSON.stringify(ghLog)}`,
      'case "$1 $2" in',
      '  "pr list") exit 0 ;;',
      '  "pr create") echo "https://github.com/Eugene799/story-frame/pull/1"; exit 0 ;;',
      '  "pr view")',
      '    case "$*" in',
      '      *"--json number"*) echo 1 ;;',
      '      *"--json mergeStateStatus,statusCheckRollup"*) printf "CLEAN\\n" ;;',
      '      *"--json mergeCommit"*) echo "$MERGE_SHA" ;;',
      '      *) echo "unexpected pr view: $*" >&2; exit 99 ;;',
      '    esac',
      '    exit 0 ;;',
      '  "pr merge") exit 0 ;;',
      `  "run list") echo '[{"databaseId":1,"conclusion":"success"}]' ;;`,
      '  "workflow run") exit 0 ;;',
      '  "issue list") exit 0 ;;',
      '  "issue create") exit 0 ;;',
      '  *) echo "unexpected gh call: $*" >&2; exit 99 ;;',
      "esac",
      "",
    ].join("\n"),
  );
  const npmCount = join(directory, "npm.count");
  const npmLines = [
    "#!/usr/bin/env bash",
    `printf 'npm %s\\n' "$*" >> ${JSON.stringify(npmLog)}`,
    'if [ "$1" = "run" ] && [ "$2" = "check:runbook" ]; then',
    '  count=0',
    '  if [ -f "$NPM_COUNT" ]; then count="$(cat "$NPM_COUNT")"; fi',
    '  count=$((count + 1))',
    '  printf "%s\\n" "$count" > "$NPM_COUNT"',
  ];
  if (options.fix === "rewrite-commit-row") {
    // Reproduces `--fix` when `suggestedRows` has no deploy row to offer: the
    // commit row is rewritten and the recorded `Last deploy` row is untouched.
    npmLines.push(
      `  awk -v commit="$NEW_COMMIT" '/^\\| Deployed commit \\|/ { print "| Deployed commit | \`" commit "\` |"; next } { print }' "$RUNBOOK" > "$RUNBOOK.tmp"`,
      '  mv "$RUNBOOK.tmp" "$RUNBOOK"',
    );
  } else if (options.fix === "miss-then-rewrite") {
    // The first lookup sees only the commit row; the retry sees the deploy that
    // shipped it. This is the transient Render list miss that must not fail the
    // baseline step.
    npmLines.push(
      '  if [ "$count" -eq 1 ]; then',
      `    awk -v commit="$NEW_COMMIT" '/^\\| Deployed commit \\|/ { print "| Deployed commit | \`" commit "\` |"; next } { print }' "$RUNBOOK" > "$RUNBOOK.tmp"`,
      '    mv "$RUNBOOK.tmp" "$RUNBOOK"',
      '  else',
      '    cp "$RUNBOOK_RECOVERED" "$RUNBOOK"',
      '  fi',
    );
  }
  npmLines.push(
    "  exit 0",
    "fi",
    'echo "unexpected npm call: $*" >&2',
    "exit 99",
    "",
  );
  const npm = join(directory, "bin/npm");
  writeFileSync(npm, npmLines.join("\n"));
  chmodSync(gh, 0o755);
  chmodSync(npm, 0o755);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
    HOME: directory,
    RENDER_SERVICE_ID: "srv-test",
    EXPECTED_COMMIT: SHA,
    PREFLIGHT_ORIGIN: "https://origin.invalid",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "Eugene799/story-frame",
    GITHUB_RUN_ID: "1",
    BASE_BRANCH: "story-frame",
    RUNBOOK: runbookPath,
    RUNBOOK_RECOVERED: recoveredRunbookPath,
    NPM_COUNT: npmCount,
    NEW_COMMIT,
    MERGE_SHA,
    BASELINE_RETRY_DELAY_SECONDS: "0",
  };
  if (options.renderApiKey === null) delete env.RENDER_API_KEY;
  else env.RENDER_API_KEY = options.renderApiKey;

  return { directory, runbookPath, runbook: RUNBOOK_FIXTURE, ghLog, npmLog, env };
}

function runBaselineStep(fixture: GuardFixture, baseline: RunnableStep): { status: number | null; output: string } {
  const result = spawnSync("bash", ["-c", baseline.run], {
    cwd: fixture.directory,
    env: fixture.env,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

/**
 * The shared expectation for every baseline failure this test forces: the step
 * has no `continue-on-error` (so it fails the job), the issue condition selects
 * the issue step for that outcome, and the real issue script files the issue.
 */
function expectRedAndIssueFiled(
  fixture: GuardFixture,
  baseline: RunnableStep,
  runbook: RunnableStep,
  issue: RunnableStep,
): void {
  expect(baseline.continueOnError).toBe(false);
  expect(runbook.continueOnError).toBe(true);

  const outcomes = { preflight: "success", runbook: "failure", baseline: "failure" };
  expect(evaluateCondition(baseline.if!, outcomes)).toBe(true);
  expect(evaluateCondition(issue.if!, outcomes)).toBe(true);
  expect(issue.run).toContain("gh issue create");

  const issueRun = spawnSync("bash", ["-c", issue.run], {
    cwd: fixture.directory,
    env: { ...fixture.env, PREFLIGHT_RESULT: "success", RUNBOOK_RESULT: "failure" },
    encoding: "utf8",
  });
  expect(issueRun.status).toBe(0);
  const ghCalls = readFileSync(fixture.ghLog, "utf8");
  expect(ghCalls).toContain("gh issue create");
  expect(ghCalls).toContain(`Post-deploy verification failed for ${SHORT}`);
  expect(ghCalls).toContain("Release runbook check: failure");
}

describe("deploy preflight baseline guard", () => {
  const steps = readSteps(WORKFLOW);
  const baseline = step(steps, "Record the release baseline and open the docs pull request");
  const runbook = step(steps, "Check the release runbook against the live deploy");
  const issue = step(steps, "File an issue instead of failing silently");

  it("fails the run and files the issue when no deploy shipped the live commit", () => {
    const fixture = createGuardFixture({ fix: "rewrite-commit-row", renderApiKey: "test-render-key" });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("no deploy that shipped the live commit could be named");
    // The earlier guard must not be what fired: --fix did rewrite the runbook.
    expect(output).not.toContain("rewrote nothing");

    const rewritten = readFileSync(fixture.runbookPath, "utf8");
    expect(rewritten).toContain(`| Deployed commit | \`${NEW_COMMIT}\` |`);
    expect(rewritten).toContain("| Last deploy | `dep-recorded`");

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("retries a transient deploy-list miss before opening the pull request", () => {
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(0);
    expect(output).toContain("retrying the baseline lookup");
    expect(output).not.toContain("no deploy that shipped the live commit could be named");

    const npmCalls = readFileSync(fixture.npmLog, "utf8").trim().split("\n");
    expect(npmCalls).toHaveLength(2);
    expect(readFileSync(fixture.runbookPath, "utf8")).toContain("| Last deploy | `dep-recovered`");

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("gh pr create");
    expect(ghCalls).toContain("gh pr merge");
  });

  it("fails the run and files the issue when --fix rewrites nothing", () => {
    const fixture = createGuardFixture({ fix: "rewrite-nothing", renderApiKey: "test-render-key" });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("--fix rewrote nothing");
    // The no-deploy guard must not be what fired: the runbook never changed.
    expect(output).not.toContain("no deploy that shipped the live commit");

    expect(readFileSync(fixture.runbookPath, "utf8")).toBe(fixture.runbook);
    expect(readFileSync(fixture.npmLog, "utf8")).toContain("check:runbook");
    // `gh pr list` ran, but the step stopped before opening anything.
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("pr list");
    expect(ghCalls).not.toContain("pr create");

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("fails the run and files the issue when RENDER_API_KEY is missing", () => {
    const fixture = createGuardFixture({ fix: "rewrite-nothing", renderApiKey: null });
    // The host may export a real key; prove the fixture removed it.
    expect(fixture.env.RENDER_API_KEY).toBeUndefined();

    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("Set RENDER_API_KEY as a repository secret");
    expect(output).not.toContain("--fix rewrote nothing");
    expect(output).not.toContain("no deploy that shipped the live commit");

    // The step exits before it calls any tooling that could open a pull request.
    expect(existsSync(fixture.npmLog)).toBe(false);
    expect(existsSync(fixture.ghLog)).toBe(false);
    expect(readFileSync(fixture.runbookPath, "utf8")).toBe(fixture.runbook);

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("keeps the issue step off when the baseline step handled the stale record", () => {
    expect(
      evaluateCondition(issue.if!, {
        preflight: "success",
        runbook: "failure",
        baseline: "success",
      }),
    ).toBe(false);
    // A passing runbook check also leaves the baseline step unselected.
    expect(
      evaluateCondition(baseline.if!, { preflight: "success", runbook: "success" }),
    ).toBe(false);
  });
});
