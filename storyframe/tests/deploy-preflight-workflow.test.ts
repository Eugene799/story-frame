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
const RENDER_CONFIG = readFileSync(join(REPO_ROOT, "storyframe/render.yaml"), "utf8");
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

/** The issue body the workflow files, marker line included. */
function issueBody(sha: string, extra: string[] = []): string {
  return [
    `The post-deploy verification of \`${sha}\` failed.`,
    "",
    ...extra,
    ...(extra.length > 0 ? [""] : []),
    `<!-- post-deploy-commit: ${sha} -->`,
  ].join("\n");
}

const BASELINE_STEP = "Record the release baseline and open the docs pull request";
const CLOSE_STEP = "Close the post-deploy failure issues after a passing run";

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

/** Read the job-level `concurrency:` block's scalar keys. */
function readConcurrency(source: string): Record<string, string> {
  const lines = source.split("\n");
  const start = lines.indexOf("concurrency:");
  if (start < 0) throw new Error("the workflow has no concurrency block");
  const block: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  ")) break;
    const entry = /^ {2}([a-z-]+): (.+)$/.exec(line);
    if (entry) block[entry[1]] = entry[2].trim();
  }
  return block;
}

type ConditionValue = string | boolean;

/**
 * Evaluate the subset of GitHub's expression syntax the workflow uses:
 * `always()`, `!cancelled()`, `steps.<id>.outcome` comparisons, `&&`, `||`,
 * `!`, and parentheses. A condition the evaluator cannot read throws instead
 * of silently passing.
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
    if (token === "always") {
      take("always");
      take("(");
      take(")");
      return true;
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
      const right = unary();
      value = Boolean(value) && Boolean(right);
    }
    return value;
  }

  function or(): ConditionValue {
    let value = and();
    while (peek() === "||") {
      take("||");
      const right = and();
      value = Boolean(value) || Boolean(right);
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
  /** Every `curl` the step made, as one line of arguments each. */
  curlLog: string;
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
  /** HTTP status the `curl` stub answers the deploy-list probe with. */
  renderProbeStatus?: string;
  /** Makes the open-issue listing report this issue for the verified commit. */
  existingIssue?: number;
  /** The issue body; it must contain the full SHA the issue recorded. */
  existingIssueBody?: string;
  /** Compare API answer for the issue SHA -> verified SHA. */
  compareStatus?: "ahead" | "identical" | "behind" | "diverged";
  /** Makes `gh issue close` fail, as it can when GitHub is unavailable. */
  failIssueClose?: boolean;
  /** Makes the post-merge preflight dispatch fail. */
  failWorkflowDispatch?: boolean;
  /** Makes the open-issue listing fail. */
  failIssueListing?: boolean;
  /** How many `gh issue create` calls fail before one succeeds. */
  failIssueCreate?: number;
  /** How many `gh issue comment` calls fail before one succeeds. */
  failIssueComment?: number;
  /** Makes a failed create leave a record behind, as a lost response would. */
  issueCreatedOnFailedCreate?: boolean;
  /** Makes the open-pull listing fail. */
  failPullListing?: boolean;
  /** Merge states the pull request reports, in order; the last one repeats. */
  mergeStates?: string;
  /** The head an update-branch produces, returned after the first behind read. */
  updatedHead?: string;
  /** Makes the update-branch call fail, as a conflicted branch would. */
  failBranchUpdate?: boolean;
}): GuardFixture {
  const directory = mkdtempSync(join(tmpdir(), "preflight-guard-"));
  mkdirSync(join(directory, "docs/runbooks"), { recursive: true });
  mkdirSync(join(directory, "bin"));
  mkdirSync(join(directory, "scripts"));
  writeFileSync(
    join(directory, "scripts/workflow-failure.sh"),
    readFileSync(join(REPO_ROOT, "storyframe/scripts/workflow-failure.sh")),
  );
  const runbookPath = join(directory, "docs/runbooks/release.md");
  const recoveredRunbookPath = join(directory, "docs/runbooks/release-recovered.md");
  const githubEnvPath = join(directory, "github.env");
  writeFileSync(runbookPath, RUNBOOK_FIXTURE);
  writeFileSync(recoveredRunbookPath, RUNBOOK_RECOVERED);
  writeFileSync(githubEnvPath, "");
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
  const curlLog = join(directory, "curl.log");
  const issueCreateCount = join(directory, "issue-create.count");
  const issueCommentCount = join(directory, "issue-comment.count");
  const issueCreatedFile = join(directory, "issue-created.number");
  const curl = join(directory, "bin/curl");
  writeFileSync(
    curl,
    [
      "#!/usr/bin/env bash",
      `printf 'curl %s\\n' "$*" >> ${JSON.stringify(curlLog)}`,
      // The baseline step only uses curl for the deploy-list probe before the
      // retry loop, and asks for the status alone (`-o /dev/null`), so print
      // nothing else.
      "printf '%s\\n' \"${RENDER_PROBE_STATUS:-200}\"",
      "",
    ].join("\n"),
  );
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
      '      *"--json mergeStateStatus"*)',
      '        if [ -n "${MERGE_STATE_SEQUENCE:-}" ]; then',
      '          count=0',
      '          if [ -f "$PR_VIEW_COUNT" ]; then count="$(cat "$PR_VIEW_COUNT")"; fi',
      '          count=$((count + 1))',
      '          printf "%s\\n" "$count" > "$PR_VIEW_COUNT"',
      '          state="$(printf "%s" "$MERGE_STATE_SEQUENCE" | cut -d, -f"$count")"',
      '          if [ -z "$state" ]; then state="CLEAN"; fi',
      '          head="$MERGE_SHA"',
      '          if [ "$count" -gt "${BEHIND_READS:-1}" ] && [ -n "${UPDATED_HEAD:-}" ]; then head="$UPDATED_HEAD"; fi',
      '          printf "%s\\t%s\\n" "$state" "$head"',
      '        else',
      '          printf "CLEAN\\t%s\\n" "$MERGE_SHA"',
      '        fi ;;',
      '      *"--json mergeCommit"*) echo "$MERGE_SHA" ;;',
      '      *) echo "unexpected pr view: $*" >&2; exit 99 ;;',
      '    esac',
      '    exit 0 ;;',
      '  "pr merge") exit 0 ;;',
      `  "run list") echo '[{"databaseId":1,"conclusion":"success"}]' ;;`,
      '  "workflow run") if [ "${FAIL_WORKFLOW_DISPATCH:-}" = "1" ]; then echo "simulated dispatch failure" >&2; exit 1; fi; exit 0 ;;',
      '  "issue create")',
      '    count=0',
      '    if [ -f "$ISSUE_CREATE_COUNT" ]; then count="$(cat "$ISSUE_CREATE_COUNT")"; fi',
      '    count=$((count + 1))',
      '    printf "%s\\n" "$count" > "$ISSUE_CREATE_COUNT"',
      '    if [ "$count" -le "${FAIL_ISSUE_CREATE:-0}" ]; then',
      '      if [ "${ISSUE_LANDS_ON_FAILURE:-}" = "1" ]; then printf "77\\n" > "$ISSUE_CREATED_FILE"; fi',
      '      echo "simulated create failure" >&2',
      '      exit 1',
      '    fi',
      '    exit 0 ;;',
      '  "issue comment")',
      '    count=0',
      '    if [ -f "$ISSUE_COMMENT_COUNT" ]; then count="$(cat "$ISSUE_COMMENT_COUNT")"; fi',
      '    count=$((count + 1))',
      '    printf "%s\\n" "$count" > "$ISSUE_COMMENT_COUNT"',
      '    if [ "$count" -le "${FAIL_ISSUE_COMMENT:-0}" ]; then echo "simulated comment failure" >&2; exit 1; fi',
      '    exit 0 ;;',
      '  "issue edit") exit 0 ;;',
      '  "label create") exit 0 ;;',
      '  "issue close") if [ "${FAIL_ISSUE_CLOSE:-}" = "1" ]; then echo "simulated close failure" >&2; exit 1; fi; exit 0 ;;',
      '  api*)',
      '    # Listings arrive as paginated JSON pages, as `gh api --paginate` reads',
      '    # them; the compare API answers with a single status word.',
      '    case "$*" in',
      '      *"/compare/"*) echo "${COMPARE_STATUS:-ahead}" ;;',
      '      *"/issues?state=open"*)',
      '        if [ "${FAIL_ISSUE_LISTING:-}" = "1" ]; then echo "simulated issue listing failure" >&2; exit 1; fi',
      '        if [ -f "$ISSUE_CREATED_FILE" ]; then',
      '          short="${EXPECTED_COMMIT:0:7}"',
      `          jq -cn --argjson number "$(cat "$ISSUE_CREATED_FILE")" --arg title "Post-deploy verification failed for $short" --arg body "The post-deploy verification of $EXPECTED_COMMIT failed." '[{number:$number,title:$title,body:$body}]'`,
      '        elif [ -n "${EXISTING_ISSUE:-}" ]; then',
      '          short="${EXPECTED_COMMIT:0:7}"',
      '          issue_body="${EXISTING_ISSUE_BODY:-The post-deploy verification of ${EXPECTED_COMMIT} failed.}"',
      `          jq -cn --argjson number "$EXISTING_ISSUE" --arg title "Post-deploy verification failed for $short" --arg body "$issue_body" '[{number:$number,title:$title,body:$body}]'`,
      '        else',
      '          echo "[]"',
      '        fi ;;',
      '      *"/pulls?state=open"*) if [ "${FAIL_PULL_LISTING:-}" = "1" ]; then echo "simulated pull listing failure" >&2; exit 1; fi; echo "[]" ;;',
      '      *"/update-branch"*) if [ "${FAIL_BRANCH_UPDATE:-}" = "1" ]; then echo "simulated branch update failure" >&2; exit 1; fi; echo "{}" ;;',
      '    esac',
      '    exit 0 ;;',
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
    'if [ "$1" = "run" ] && [ "$2" = "preflight:deploy" ]; then',
    '  echo "preflight exploded" >&2',
    "  exit 42",
    "fi",
    'echo "unexpected npm call: $*" >&2',
    "exit 99",
    "",
  );
  const npm = join(directory, "bin/npm");
  writeFileSync(npm, npmLines.join("\n"));
  chmodSync(gh, 0o755);
  chmodSync(npm, 0o755);
  chmodSync(curl, 0o755);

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
    GITHUB_ENV: githubEnvPath,
    NPM_COUNT: npmCount,
    CURL_LOG: curlLog,
    RENDER_PROBE_STATUS: options.renderProbeStatus ?? "200",
    NEW_COMMIT,
    MERGE_SHA,
    BASELINE_RETRY_DELAY_SECONDS: "0",
  };
  if (options.renderApiKey === null) delete env.RENDER_API_KEY;
  else env.RENDER_API_KEY = options.renderApiKey;
  if (options.existingIssue === undefined) delete env.EXISTING_ISSUE;
  else env.EXISTING_ISSUE = String(options.existingIssue);
  if (options.existingIssueBody === undefined) delete env.EXISTING_ISSUE_BODY;
  else env.EXISTING_ISSUE_BODY = options.existingIssueBody;
  if (options.compareStatus === undefined) delete env.COMPARE_STATUS;
  else env.COMPARE_STATUS = options.compareStatus;
  if (options.failIssueClose) env.FAIL_ISSUE_CLOSE = "1";
  else delete env.FAIL_ISSUE_CLOSE;
  if (options.failWorkflowDispatch) env.FAIL_WORKFLOW_DISPATCH = "1";
  else delete env.FAIL_WORKFLOW_DISPATCH;
  if (options.failIssueListing) env.FAIL_ISSUE_LISTING = "1";
  else delete env.FAIL_ISSUE_LISTING;
  if (options.failIssueCreate === undefined) delete env.FAIL_ISSUE_CREATE;
  else env.FAIL_ISSUE_CREATE = String(options.failIssueCreate);
  if (options.failIssueComment === undefined) delete env.FAIL_ISSUE_COMMENT;
  else env.FAIL_ISSUE_COMMENT = String(options.failIssueComment);
  if (options.issueCreatedOnFailedCreate) env.ISSUE_LANDS_ON_FAILURE = "1";
  else delete env.ISSUE_LANDS_ON_FAILURE;
  env.ISSUE_CREATE_COUNT = issueCreateCount;
  env.ISSUE_COMMENT_COUNT = issueCommentCount;
  env.ISSUE_CREATED_FILE = issueCreatedFile;
  env.ISSUE_RETRY_DELAY_SECONDS = "0";
  if (options.failPullListing) env.FAIL_PULL_LISTING = "1";
  else delete env.FAIL_PULL_LISTING;
  if (options.mergeStates === undefined) delete env.MERGE_STATE_SEQUENCE;
  else env.MERGE_STATE_SEQUENCE = options.mergeStates;
  if (options.updatedHead === undefined) delete env.UPDATED_HEAD;
  else env.UPDATED_HEAD = options.updatedHead;
  if (options.failBranchUpdate) env.FAIL_BRANCH_UPDATE = "1";
  else delete env.FAIL_BRANCH_UPDATE;
  env.PR_VIEW_COUNT = join(directory, "pr-view.count");

  return { directory, runbookPath, runbook: RUNBOOK_FIXTURE, ghLog, npmLog, curlLog, env };
}

function runBaselineStep(fixture: GuardFixture, baseline: RunnableStep): { status: number | null; output: string } {
  const result = spawnSync("bash", ["-c", baseline.run], {
    cwd: fixture.directory,
    env: fixture.env,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

/** Read the simple KEY=VALUE entries a failed step appends to `GITHUB_ENV`. */
function readRecordedEnv(path: string | undefined): Record<string, string> {
  if (!path || !existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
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

  const outcomes = {
    wait: "success",
    preflight: "success",
    runbook: "failure",
    baseline: "failure",
    close: "skipped",
  };
  expect(evaluateCondition(baseline.if!, outcomes)).toBe(true);
  expect(evaluateCondition(issue.if!, outcomes)).toBe(true);
  expect(issue.run).toContain("gh issue create");

  const issueRun = spawnSync("bash", ["-c", issue.run], {
    cwd: fixture.directory,
    env: {
      ...fixture.env,
      ...readRecordedEnv(fixture.env.GITHUB_ENV),
      WAIT_RESULT: "success",
      PREFLIGHT_RESULT: "success",
      RUNBOOK_RESULT: "failure",
      BASELINE_RESULT: "failure",
      CLOSE_RESULT: "skipped",
    },
    encoding: "utf8",
  });
  expect(issueRun.status).toBe(0);
  const ghCalls = readFileSync(fixture.ghLog, "utf8");
  expect(ghCalls).toContain("gh issue create");
  expect(ghCalls).toContain(`Post-deploy verification failed for ${SHORT}`);
  expect(ghCalls).toContain(`Failed step: ${BASELINE_STEP}`);
  expect(ghCalls).toContain("- Annotation: ");
  expect(ghCalls).toContain(
    "Step results: wait=success, preflight=success, runbook=failure, baseline=failure, close=skipped",
  );
  expect(ghCalls).toContain("--label post-deploy");
  expect(ghCalls).toContain(`<!-- post-deploy-commit: ${SHA} -->`);
}

describe("deploy preflight baseline guard", () => {
  const steps = readSteps(WORKFLOW);
  const baseline = step(steps, "Record the release baseline and open the docs pull request");
  const preflight = step(steps, "Run the deploy preflight");
  const runbook = step(steps, "Check the release runbook against the live deploy");
  const issue = step(steps, "File an issue instead of failing silently");
  const close = step(steps, "Close the post-deploy failure issues after a passing run");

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
    expect(readFileSync(fixture.ghLog, "utf8")).toContain(
      "The `Last deploy` row was not rewritten after 5 attempts",
    );
  });

  it("closes the issue once the baseline pull request merges", () => {
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      existingIssue: 71,
      existingIssueBody: issueBody(SHA),
      compareStatus: "identical",
    });
    const baselineRun = runBaselineStep(fixture, baseline);
    expect(baselineRun.status).toBe(0);

    expect(
      evaluateCondition(close.if!, {
        wait: "success",
        preflight: "success",
        runbook: "failure",
        baseline: "success",
      }),
    ).toBe(true);

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("gh issue close 71");
    expect(ghCalls).toContain("Closed automatically");
  });

  it("updates a behind baseline pull request and merges the new head", () => {
    // A baseline pull request goes behind whenever another merge lands first.
    // Failing after 9 minutes of polling cannot fix that; the branch update is
    // the fix, and the merge has to pin the head the update produces.
    const updated = "b".repeat(40);
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      mergeStates: "BEHIND,CLEAN",
      updatedHead: updated,
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(0);
    expect(output).toContain("was behind story-frame");
    expect(output).not.toContain("did not become mergeable");

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("gh api --method PUT repos/Eugene799/story-frame/pulls/1/update-branch");
    expect(ghCalls).toContain(`expected_head_sha=${MERGE_SHA}`);
    expect(ghCalls).toContain(`gh pr merge 1 --squash --match-head-commit ${updated}`);
  });

  it("fails with the update error when the behind branch cannot be updated", () => {
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      mergeStates: "BEHIND",
      updatedHead: "b".repeat(40),
      failBranchUpdate: true,
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("updating its branch failed");
    expect(readFileSync(fixture.ghLog, "utf8")).not.toContain("gh pr merge");
  });

  it("stops after two updates instead of updating forever", () => {
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      mergeStates: "BEHIND,BEHIND,BEHIND,BEHIND",
      updatedHead: "b".repeat(40),
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("still BEHIND story-frame after 2 branch updates");
    const updates = readFileSync(fixture.ghLog, "utf8")
      .split("\n")
      .filter((call) => call.includes("/update-branch"));
    expect(updates).toHaveLength(2);
    expect(readFileSync(fixture.ghLog, "utf8")).not.toContain("gh pr merge");
  });

  it("pins the squash merge to the head whose check approved it", () => {
    // A push can land while the workflow polls; the CLEAN state belongs to the
    // head it read. --match-head-commit makes GitHub refuse the merge if that
    // head moved, instead of merging a commit whose check never ran.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
    });
    expect(runBaselineStep(fixture, baseline).status).toBe(0);

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain(
      "gh pr view 1 --json mergeStateStatus,headRefOid,statusCheckRollup",
    );
    expect(ghCalls).toContain(`gh pr merge 1 --squash --match-head-commit ${MERGE_SHA}`);
  });

  it("fails the automation when the post-merge preflight cannot be dispatched", () => {
    // The merge is a push made with GITHUB_TOKEN, so GitHub starts no workflow
    // for it. Without the dispatch, the documentation-only deploy is never
    // verified; a warning would leave that gap invisible on a green run.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      failWorkflowDispatch: true,
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("could not dispatch the preflight");
    expect(output).not.toContain("::warning::Merged #");
    const recorded = readRecordedEnv(fixture.env.GITHUB_ENV);
    expect(recorded).toMatchObject({ POST_DEPLOY_FAILED_STEP: BASELINE_STEP });
    expect(recorded.POST_DEPLOY_ANNOTATION).toContain("could not dispatch the preflight");
    // The pull request merged before the dispatch, so the failure names it.
    expect(readFileSync(fixture.ghLog, "utf8")).toContain("gh pr merge 1 --squash");

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("closes the issue after a later run passes", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 72,
      existingIssueBody: issueBody("1111111111111111111111111111111111111111"),
      compareStatus: "ahead",
    });

    expect(
      evaluateCondition(close.if!, {
        wait: "success",
        preflight: "success",
        runbook: "success",
        baseline: "skipped",
      }),
    ).toBe(true);

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);
    expect(readFileSync(fixture.ghLog, "utf8")).toContain("gh issue close 72");
  });

  it("does not close a newer issue from a passing older run", () => {
    const newer = "d".repeat(40);
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 73,
      existingIssueBody: issueBody(newer),
      compareStatus: "behind",
    });

    expect(
      evaluateCondition(close.if!, {
        wait: "success",
        preflight: "success",
        runbook: "success",
        baseline: "skipped",
      }),
    ).toBe(true);

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);
    expect(closeRun.stdout).toContain("newer commit");

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain(
      `gh api repos/Eugene799/story-frame/compare/${newer}...${SHA}`,
    );
    expect(ghCalls).not.toContain("gh issue close 73");
  });

  it("treats a multi-line issue body as one record", () => {
    // The issue this workflow files is a multi-line report. A tab-separated
    // loop that reads the raw body turns every line after the first into
    // another issue, so the body has to arrive as one field.
    const body = [
      `The post-deploy verification of \`${SHA}\` failed.`,
      "",
      "- Run: https://github.com/Eugene799/story-frame/actions/runs/123456",
      "- Failed step: Run the deploy preflight",
      "- Annotation: The deploy preflight failed (exit 1); inspect the uploaded preflight.log.",
      "- Step results: wait=success, preflight=failure, runbook=skipped, baseline=skipped",
      "",
      "The commit is still live: the preflight verifies a deploy, it does not gate one.",
      "",
      `<!-- post-deploy-commit: ${SHA} -->`,
    ].join("\n");
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 75,
      existingIssueBody: body,
      compareStatus: "identical",
    });

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });

    expect(closeRun.status).toBe(0);
    expect(closeRun.stdout).toContain("Closed issue #75");
    // No line of the body may be mistaken for an issue of its own.
    expect(closeRun.stdout).not.toContain("does not name a commit");
    expect(closeRun.stdout).not.toContain("Could not determine");

    const ghCalls = readFileSync(fixture.ghLog, "utf8").trim().split("\n");
    const compares = ghCalls.filter((call) => call.includes("/compare/"));
    expect(compares).toHaveLength(1);
    expect(compares[0]).toContain(`/compare/${SHA}...${SHA}`);
    const closes = ghCalls.filter((call) => call.startsWith("gh issue close"));
    expect(closes).toHaveLength(1);
    expect(closes[0]).toContain("gh issue close 75");
  });

  it("closes on the marker line, not the first commit-like hex in the prose", () => {
    // The body's prose also names other SHAs (a related commit, a run URL).
    // Parsing the first 40-hex string in it can close the wrong issue.
    const decoy = "e".repeat(40);
    const body = [
      `A related deploy ${decoy} is not the commit this issue reports.`,
      "",
      `The post-deploy verification of \`${SHA}\` failed.`,
      "",
      `<!-- post-deploy-commit: ${SHA} -->`,
    ].join("\n");
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 78,
      existingIssueBody: body,
      compareStatus: "identical",
    });

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain(`gh api repos/Eugene799/story-frame/compare/${SHA}...${SHA}`);
    expect(ghCalls).not.toContain(decoy);
    expect(ghCalls).toContain("gh issue close 78");
  });

  it("does not close an issue that carries no commit marker", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 79,
      existingIssueBody: `The post-deploy verification of ${SHA} failed.`,
      compareStatus: "ahead",
    });

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);
    expect(closeRun.stdout).toContain("has no post-deploy commit marker");
    expect(readFileSync(fixture.ghLog, "utf8")).not.toContain("gh issue close 79");
  });

  it("files an issue when the close step fails after a passing run", () => {
    // The close step runs before the issue step, so a refused listing or a
    // refused close is still reported. Before the reorder the issue step had
    // already been skipped, so the run ended red with no record at all.
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      failIssueListing: true,
    });

    expect(
      evaluateCondition(close.if!, {
        wait: "success",
        preflight: "success",
        runbook: "success",
        baseline: "skipped",
      }),
    ).toBe(true);

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(1);
    const closeOutput = `${closeRun.stdout ?? ""}\n${closeRun.stderr ?? ""}`;
    expect(closeOutput).toContain("::error::Could not list the open post-deploy issues");
    expect(closeOutput).not.toContain("Closed issue");

    const recorded = readRecordedEnv(fixture.env.GITHUB_ENV);
    expect(recorded).toMatchObject({ POST_DEPLOY_FAILED_STEP: CLOSE_STEP });

    expect(
      evaluateCondition(issue.if!, {
        wait: "success",
        preflight: "success",
        runbook: "success",
        baseline: "skipped",
        close: "failure",
      }),
    ).toBe(true);

    const issueRun = spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        ...recorded,
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "success",
        RUNBOOK_RESULT: "success",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "failure",
        FAIL_ISSUE_LISTING: "",
      },
      encoding: "utf8",
    });
    expect(issueRun.status).toBe(0);

    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain(`Post-deploy verification failed for ${SHORT}`);
    expect(ghCalls).toContain(`Failed step: ${CLOSE_STEP}`);
    expect(ghCalls).toContain(
      "Step results: wait=success, preflight=success, runbook=success, baseline=skipped, close=failure",
    );
  });

  it("labels the issue it files and the one it comments on", () => {
    const created = createGuardFixture({ fix: "rewrite-nothing", renderApiKey: "test-render-key" });
    const createdRun = spawnSync("bash", ["-c", issue.run], {
      cwd: created.directory,
      env: {
        ...created.env,
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "failure",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });
    expect(createdRun.status).toBe(0);
    expect(readFileSync(created.ghLog, "utf8")).toContain("gh issue create");
    expect(readFileSync(created.ghLog, "utf8")).toContain("--label post-deploy");

    const commented = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 77,
    });
    const commentedRun = spawnSync("bash", ["-c", issue.run], {
      cwd: commented.directory,
      env: {
        ...commented.env,
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "failure",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });
    expect(commentedRun.status).toBe(0);
    const commentedCalls = readFileSync(commented.ghLog, "utf8");
    expect(commentedCalls).toContain("gh issue comment 77");
    expect(commentedCalls).toContain("gh issue edit 77 --add-label post-deploy");
    expect(commentedCalls).not.toContain("gh issue create");
  });

  it("files the issue from the verify job when the run is cancelled or times out", () => {
    // A job whose 25-minute limit fires ends `cancelled`. On a cancellation
    // GitHub re-evaluates the unfinished steps of a job that is already
    // running and runs only those guarded by `always()`/`cancelled()`; a
    // dependent job still waiting on `needs` is never re-evaluated, so a
    // separate record job would leave those runs with no issue at all.
    expect(WORKFLOW).not.toMatch(/^ {2}record:$/m);
    expect(issue.if).toContain("always()");
    expect(issue.if).not.toContain("!cancelled()");
    // One step files the issue, so a cancelled run cannot file it twice. The
    // call sits inside the retry loop's `elif`; comments that mention it are
    // not executable lines.
    expect(WORKFLOW.match(/^ +(?:elif )?gh issue create /gm)).toHaveLength(1);

    // A passing run still leaves the step off.
    expect(
      evaluateCondition(issue.if!, {
        wait: "success",
        preflight: "success",
        runbook: "success",
        baseline: "skipped",
        close: "success",
      }),
    ).toBe(false);
    // It runs whether the cancellation lands in the wait or mid-preflight.
    expect(
      evaluateCondition(issue.if!, {
        wait: "cancelled",
        preflight: "skipped",
        runbook: "skipped",
        baseline: "skipped",
        close: "skipped",
      }),
    ).toBe(true);
    expect(
      evaluateCondition(issue.if!, {
        wait: "success",
        preflight: "cancelled",
        runbook: "skipped",
        baseline: "skipped",
        close: "skipped",
      }),
    ).toBe(true);

    const fixture = createGuardFixture({ fix: "rewrite-nothing", renderApiKey: "test-render-key" });
    const result = spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        WAIT_RESULT: "cancelled",
        PREFLIGHT_RESULT: "skipped",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("gh issue create");
    expect(ghCalls).toContain(`Post-deploy verification failed for ${SHORT}`);
    expect(ghCalls).toContain("--label post-deploy");
    expect(ghCalls).toContain(`<!-- post-deploy-commit: ${SHA} -->`);
    expect(ghCalls).toContain(
      "Step results: wait=cancelled, preflight=skipped, runbook=skipped, baseline=skipped, close=skipped",
    );
    expect(ghCalls).toContain("the run was cancelled before a step could report a failure");
  });

  it("files the issue when CI fails on a deploy-branch push", () => {
    // Render deploys on the commit even when CI is red. The verify job must
    // still start (no conclusion gate on the job) so the guard can stop it and
    // the issue step can record that the push deployed unverified.
    const verifyStart = WORKFLOW.indexOf("  verify:");
    const verifyHeader = WORKFLOW.slice(
      verifyStart,
      WORKFLOW.indexOf("    runs-on:", verifyStart),
    );
    expect(verifyHeader).toContain("github.event.workflow_run.event == 'push'");
    expect(verifyHeader).not.toContain("conclusion");

    const guard = step(steps, "Stop when CI failed on the pushed commit");
    const names = [...steps.keys()];
    expect(names.indexOf(guard.name)).toBeLessThan(names.indexOf(preflight.name));
    // The guard sources scripts/workflow-failure.sh, so it runs after checkout.
    expect(WORKFLOW.indexOf(guard.name)).toBeGreaterThan(
      WORKFLOW.indexOf("uses: actions/checkout@v4"),
    );

    const fixture = createGuardFixture({ fix: "rewrite-nothing", renderApiKey: "test-render-key" });
    const guardRun = spawnSync("bash", ["-c", guard.run], {
      cwd: fixture.directory,
      env: { ...fixture.env, CI_RESULT: "failure" },
      encoding: "utf8",
    });
    expect(guardRun.status).toBe(1);
    expect(`${guardRun.stdout}${guardRun.stderr}`).toContain(`CI failure on ${SHA}`);
    expect(`${guardRun.stdout}${guardRun.stderr}`).toContain("Render deploys the commit regardless of CI");
    const recorded = readRecordedEnv(fixture.env.GITHUB_ENV);
    expect(recorded).toMatchObject({ POST_DEPLOY_FAILED_STEP: guard.name });
    expect(recorded.POST_DEPLOY_ANNOTATION).toContain("without any post-deploy verification");

    // The guard fails the job, so every verification step is skipped and the
    // issue step is the only record.
    const outcomes = {
      wait: "skipped",
      preflight: "skipped",
      runbook: "skipped",
      baseline: "skipped",
      close: "skipped",
    };
    expect(evaluateCondition(issue.if!, outcomes)).toBe(true);
    const issueRun = spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        ...recorded,
        WAIT_RESULT: "skipped",
        PREFLIGHT_RESULT: "skipped",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
        CI_RESULT: "failure",
      },
      encoding: "utf8",
    });
    expect(issueRun.status).toBe(0);
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("gh issue create");
    expect(ghCalls).toContain(`Post-deploy verification failed for ${SHORT}`);
    expect(ghCalls).toContain("--label post-deploy");
    expect(ghCalls).toContain(`<!-- post-deploy-commit: ${SHA} -->`);
    expect(ghCalls).toContain(`Failed step: ${guard.name}`);
    expect(ghCalls).toContain("CI result: failure");
  });

  it("fails instead of filing a duplicate when the open-issue listing fails", () => {
    // A failed read must not look like "no existing issue": that would open a
    // second issue for the same commit and leave the run green.
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      failIssueListing: true,
    });
    const result = spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "failure",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain("Could not list the open issues");
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).not.toContain("gh issue create");
    expect(ghCalls).not.toContain("gh issue comment");
  });

  it("fails when the open-issue listing fails before closing", () => {
    // A failed read must not look like "no open issues": the passing run would
    // stay green while every stale issue stayed open.
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      failIssueListing: true,
    });
    const result = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "Could not list the open post-deploy issues",
    );
    expect(readFileSync(fixture.ghLog, "utf8")).not.toContain("gh issue close");
  });

  it("fails when the open-pull listing fails after the merge", () => {
    // The baseline pull request has already merged; a failed listing must not
    // leave a superseded one open with the run still green.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      failPullListing: true,
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("Could not list the open baseline pull requests");
    expect(readRecordedEnv(fixture.env.GITHUB_ENV)).toMatchObject({
      POST_DEPLOY_FAILED_STEP: BASELINE_STEP,
    });

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("pages through the open issues and pull requests instead of stopping at 100", () => {
    // A listing capped at 100 silently skips the rest: a baseline pull request
    // or a failure issue past the first page would never be handled.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      existingIssue: 80,
      existingIssueBody: issueBody(SHA),
      compareStatus: "ahead",
    });
    expect(runBaselineStep(fixture, baseline).status).toBe(0);

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);

    const ghCalls = readFileSync(fixture.ghLog, "utf8").trim().split("\n");
    expect(ghCalls).toContain(
      "gh api --paginate repos/Eugene799/story-frame/issues?state=open&per_page=100",
    );
    expect(ghCalls).toContain(
      "gh api --paginate repos/Eugene799/story-frame/pulls?state=open&per_page=100",
    );
    expect(ghCalls.some((call) => call.startsWith("gh issue list"))).toBe(false);
    expect(ghCalls.some((call) => call.startsWith("gh pr list --state open"))).toBe(false);
  });

  it("warns but keeps the passing run green when closing an issue fails", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
      existingIssue: 74,
      existingIssueBody: issueBody(SHA),
      compareStatus: "ahead",
      failIssueClose: true,
    });

    const closeRun = spawnSync("bash", ["-c", close.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(closeRun.status).toBe(0);
    expect(closeRun.stdout).toContain("Could not close issue #74");
    expect(readFileSync(fixture.ghLog, "utf8")).toContain("gh issue close 74");
  });

  it("records a failing deploy preflight before the runner's -e shell exits", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-nothing",
      renderApiKey: "test-render-key",
    });
    const result = spawnSync("bash", ["-e", "-c", preflight.run], {
      cwd: fixture.directory,
      env: fixture.env,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain("The deploy preflight failed (exit 42)");
    expect(readRecordedEnv(fixture.env.GITHUB_ENV)).toMatchObject({
      POST_DEPLOY_FAILED_STEP: "Run the deploy preflight",
      POST_DEPLOY_ANNOTATION:
        "The deploy preflight failed (exit 42); inspect the uploaded preflight.log.",
    });
    expect(readFileSync(fixture.npmLog, "utf8")).toContain("preflight:deploy");

    const outcomes = {
      wait: "success",
      preflight: "failure",
      runbook: "skipped",
      baseline: "skipped",
      close: "skipped",
    };
    expect(evaluateCondition(issue.if!, outcomes)).toBe(true);
    const issueRun = spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        ...readRecordedEnv(fixture.env.GITHUB_ENV),
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "failure",
        RUNBOOK_RESULT: "skipped",
        BASELINE_RESULT: "skipped",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });
    expect(issueRun.status).toBe(0);
    const ghCalls = readFileSync(fixture.ghLog, "utf8");
    expect(ghCalls).toContain("Failed step: Run the deploy preflight");
    expect(ghCalls).toContain("The deploy preflight failed (exit 42)");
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

  it("queues a duplicate run instead of cancelling a baseline merge in flight", () => {
    // Cancelling a run that is between `gh pr create` and `gh pr merge` leaves
    // an open baseline pull request, no issue and no warning.
    const concurrency = readConcurrency(WORKFLOW);
    expect(concurrency["cancel-in-progress"]).toBe("false");
    expect(concurrency.group).toBe(
      "deploy-preflight-${{ github.event.workflow_run.head_sha || inputs.commit }}",
    );
  });

  it("reports a revoked RENDER_API_KEY instead of retrying the deploy list", () => {
    // A 401 means the key cannot read the deploys at all. Without the probe the
    // retry loop spends every attempt and the run fails with the lag message,
    // which points at Render rather than at the key.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "revoked-key",
      renderProbeStatus: "401",
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(1);
    expect(output).toContain("cannot read the deploys for srv-test (HTTP 401)");
    expect(output).toContain("revoked, or it does not grant access to that service");
    // The lag message must not be what fired, and no attempt may be spent.
    expect(output).not.toContain("no deploy that shipped the live commit");
    expect(existsSync(fixture.npmLog)).toBe(false);

    // The probe is authenticated and asks for a single deploy.
    const curlCalls = readFileSync(fixture.curlLog, "utf8");
    expect(curlCalls).toContain("authorization: Bearer revoked-key");
    expect(curlCalls).toContain("/deploys?limit=1");

    expectRedAndIssueFiled(fixture, baseline, runbook, issue);
  });

  it("keeps going when the deploy-list probe is briefly unavailable", () => {
    // A 503 is the transient case the retry loop exists for; it must warn, not
    // fail the release before the loop has tried.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      renderProbeStatus: "503",
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(0);
    expect(output).toContain("Could not confirm RENDER_API_KEY can read the deploys");
    expect(output).toContain("HTTP 503");
    expect(output).toContain("retrying the baseline lookup");
    expect(readFileSync(fixture.runbookPath, "utf8")).toContain("| Last deploy | `dep-recovered`");
  });

  it("stays quiet when the deploy-list probe answers 200", () => {
    // 200 is the key working. Warning here put a "could not confirm"
    // annotation on every successful baseline step.
    const fixture = createGuardFixture({
      fix: "miss-then-rewrite",
      renderApiKey: "test-render-key",
      renderProbeStatus: "200",
    });
    const { status, output } = runBaselineStep(fixture, baseline);

    expect(status).toBe(0);
    expect(output).not.toContain("Could not confirm RENDER_API_KEY");
    expect(output).not.toContain("cannot read the deploys");
    expect(output).toContain("retrying the baseline lookup");
    expect(readFileSync(fixture.runbookPath, "utf8")).toContain("| Last deploy | `dep-recovered`");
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
        wait: "success",
        preflight: "success",
        runbook: "failure",
        baseline: "success",
        close: "success",
      }),
    ).toBe(false);
    expect(
      evaluateCondition(close.if!, {
        wait: "success",
        preflight: "success",
        runbook: "failure",
        baseline: "failure",
      }),
    ).toBe(false);
    // A passing runbook check also leaves the baseline step unselected.
    expect(
      evaluateCondition(baseline.if!, { preflight: "success", runbook: "success" }),
    ).toBe(false);
  });
});

describe("deploy preflight issue filing", () => {
  const steps = readSteps(WORKFLOW);
  const issue = step(steps, "File an issue instead of failing silently");

  /** Run the real issue step with the outcomes a failed verification leaves. */
  function fileIssue(fixture: GuardFixture) {
    return spawnSync("bash", ["-c", issue.run], {
      cwd: fixture.directory,
      env: {
        ...fixture.env,
        ...readRecordedEnv(fixture.env.GITHUB_ENV),
        WAIT_RESULT: "success",
        PREFLIGHT_RESULT: "success",
        RUNBOOK_RESULT: "failure",
        BASELINE_RESULT: "failure",
        CLOSE_RESULT: "skipped",
      },
      encoding: "utf8",
    });
  }

  it("retries a failed issue create instead of losing the record", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-commit-row",
      renderApiKey: "test-render-key",
      failIssueCreate: 2,
    });

    const result = fileIssue(fixture);
    expect(result.status).toBe(0);
    const calls = readFileSync(fixture.ghLog, "utf8");
    expect(calls.match(/gh issue create/g)).toHaveLength(3);
    expect(result.stdout).toContain("Issue attempt 1/3 failed; retrying in 0s.");
    expect(calls).toContain(`Post-deploy verification failed for ${SHORT}`);
  });

  it("comments on a record a failed create already opened instead of opening a second", () => {
    // GitHub can accept a create and still fail its response. The retry must
    // find that record and comment on it, not open a duplicate for one failure.
    const fixture = createGuardFixture({
      fix: "rewrite-commit-row",
      renderApiKey: "test-render-key",
      failIssueCreate: 1,
      issueCreatedOnFailedCreate: true,
    });

    const result = fileIssue(fixture);
    expect(result.status).toBe(0);
    const calls = readFileSync(fixture.ghLog, "utf8");
    expect(calls.match(/gh issue create/g)).toHaveLength(1);
    expect(calls).toContain("gh issue comment 77");
    expect(calls).toContain("gh issue edit 77 --add-label post-deploy");
    expect(result.stdout).toContain("Commented on issue #77.");
  });

  it("fails with an actionable error when the record cannot be filed", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-commit-row",
      renderApiKey: "test-render-key",
      failIssueCreate: 3,
    });

    const result = fileIssue(fixture);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `Could not file or comment on the post-deploy failure record for ${SHORT} after 3 attempts`,
    );
    expect(readFileSync(fixture.ghLog, "utf8").match(/gh issue create/g)).toHaveLength(3);
  });

  it("retries a failed comment on an existing record", () => {
    const fixture = createGuardFixture({
      fix: "rewrite-commit-row",
      renderApiKey: "test-render-key",
      existingIssue: 71,
      existingIssueBody: issueBody(SHA),
      compareStatus: "identical",
      failIssueComment: 1,
    });

    const result = fileIssue(fixture);
    expect(result.status).toBe(0);
    const calls = readFileSync(fixture.ghLog, "utf8");
    expect(calls.match(/gh issue comment 71/g)).toHaveLength(2);
    expect(result.stdout).toContain("Commented on issue #71.");
  });
});

describe("render deploy trigger", () => {
  it("deploys on commit so the preflight cannot wait on its own check", () => {
    // `checksPass` waits for every check on the commit, including this
    // repository's "Deploy preflight" check, and the preflight waits for the
    // commit to be live. Pinning `commit` keeps that deadlock from returning.
    const trigger = /^\s*autoDeployTrigger:[ \t]*(\S+)[ \t]*$/m.exec(RENDER_CONFIG);
    expect(trigger?.[1]).toBe("commit");
    // One declaration: a later duplicate could otherwise override this one.
    expect(RENDER_CONFIG.match(/^\s*autoDeployTrigger:/gm)).toHaveLength(1);
  });
});
