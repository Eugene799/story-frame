import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applySuggestedRows,
  compareBaseline,
  isDocumentationPath,
  parseRecordedBaseline,
  pickDeploys,
  repoSlugFromUrl,
  sameCommit,
  suggestedRows,
  type LiveBaseline,
  type RecordedBaseline,
} from "../scripts/runbook-state";

// Pure: parses the shipped runbook and compares in-memory values. No network
// and no credential is read.

const runbook = readFileSync(new URL("../docs/runbooks/release.md", import.meta.url), "utf8");

const recorded: RecordedBaseline = {
  commit: "e22d22f92699a74a6dcc2fc2939a3ca81717c305",
  deployId: "dep-dc8i6ktg1s2s73e625ng",
};

const deploy = {
  id: "dep-dc8i6ktg1s2s73e625ng",
  commit: "e22d22f92699a74a6dcc2fc2939a3ca81717c305",
  createdAt: "2026-12-03T08:07:47.285659Z",
  finishedAt: "2026-12-03T08:08:58.181114Z",
};

describe("runbook baseline parsing", () => {
  it("reads a full commit and a deploy id from the shipped runbook", () => {
    // The rows move with every code release, so assert their shape rather than
    // a value that the check itself asks the operator to update.
    const shipped = parseRecordedBaseline(runbook);
    expect(shipped.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(shipped.deployId).toMatch(/^dep-[A-Za-z0-9]+$/);
  });

  it("returns nulls when the rows are missing", () => {
    expect(parseRecordedBaseline("# Release\n\nNo table here.\n")).toEqual({
      commit: null,
      deployId: null,
    });
  });

  it("accepts an abbreviated commit id in the row", () => {
    const markdown = "| Deployed commit | `8442ca6` |\n| Last deploy | `dep-abc123` |";
    expect(parseRecordedBaseline(markdown)).toEqual({
      commit: "8442ca6",
      deployId: "dep-abc123",
    });
  });
});

describe("commit matching", () => {
  it("treats an abbreviation as the same commit", () => {
    expect(sameCommit("8442ca6", "8442ca6624745c144e0ea13f239df421ce1a4e3a")).toBe(true);
  });

  it("does not match two different commits", () => {
    expect(sameCommit("8442ca6", "46999994e67dd079a014ab8ee1314086cbcdbdef")).toBe(false);
  });
});

describe("documentation paths", () => {
  it("counts Markdown and docs files as documentation", () => {
    expect(isDocumentationPath("storyframe/docs/runbooks/release.md")).toBe(true);
    expect(isDocumentationPath("README.md")).toBe(true);
    expect(isDocumentationPath("docs/ops.md")).toBe(true);
  });

  it("does not count code, config, or workflow files", () => {
    expect(isDocumentationPath("storyframe/server/app.ts")).toBe(false);
    expect(isDocumentationPath("storyframe/package.json")).toBe(false);
    expect(isDocumentationPath(".github/workflows/ci.yml")).toBe(false);
  });
});

describe("baseline comparison", () => {
  const exact: LiveBaseline = { commit: recorded.commit!, recordedDeploy: deploy, latestDeploy: deploy };
  const docsAhead: LiveBaseline = {
    commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
    recordedDeploy: deploy,
    latestDeploy: {
      id: "dep-dc8io4kipgvc73c2lthg",
      commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
      createdAt: "2026-12-03T08:45:06.515093Z",
      finishedAt: "2026-12-03T08:46:15.829386Z",
    },
    docsOnlyAhead: true,
  };

  it("passes when the record is the live commit and deploy", () => {
    const result = compareBaseline(recorded, exact);
    expect(result.status).toBe("pass");
    expect(result.problems).toEqual([]);
    expect(result.notes.join(" ")).toContain("is live");
  });

  it("passes when the live commit is ahead by documentation only", () => {
    const result = compareBaseline(recorded, docsAhead);
    expect(result.status).toBe("pass");
    expect(result.problems).toEqual([]);
    expect(result.notes.join(" ")).toContain("documentation-only");
    expect(result.notes.join(" ")).toContain("dep-dc8io4kipgvc73c2lthg");
  });

  it("fails when a code commit is live but the runbook still records the old one", () => {
    const result = compareBaseline(recorded, {
      commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
      recordedDeploy: deploy,
      docsOnlyAhead: false,
    });
    expect(result.status).toBe("fail");
    expect(result.problems.join(" ")).toContain("the runbook records e22d22f");
    expect(result.problems.join(" ")).toContain("serves 4699999");
  });

  it("fails when the gap could not be proven documentation-only", () => {
    const result = compareBaseline(recorded, {
      commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
      docsOnlyAhead: null,
    });
    expect(result.status).toBe("fail");
    expect(result.problems.join(" ")).toContain("could not be proven documentation-only");
  });

  it("fails when the recorded deploy is no longer in the service's history", () => {
    const result = compareBaseline(recorded, { ...exact, recordedDeploy: null });
    expect(result.status).toBe("fail");
    expect(result.problems.join(" ")).toContain("not among the service's recent deploys");
  });

  it("fails when the recorded deploy shipped a different commit", () => {
    const result = compareBaseline(recorded, {
      ...exact,
      recordedDeploy: { ...deploy, commit: "8442ca6624745c144e0ea13f239df421ce1a4e3a" },
    });
    expect(result.status).toBe("fail");
    expect(result.problems.join(" ")).toContain("shipped 8442ca6");
  });

  it("only notes the deploy check when Render was not consulted", () => {
    const result = compareBaseline(recorded, { commit: recorded.commit! });
    expect(result.status).toBe("pass");
    expect(result.notes.join(" ")).toContain("not checked (no Render credentials)");
  });

  it("fails when the runbook has no rows at all", () => {
    const result = compareBaseline(
      { commit: null, deployId: null },
      { commit: "46999994e67dd079a014ab8ee1314086cbcdbdef" },
    );
    expect(result.status).toBe("fail");
    expect(result.problems).toHaveLength(2);
  });
});

describe("suggested rows", () => {
  it("formats the deploy row the way the runbook writes it", () => {
    expect(
      suggestedRows({
        commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
        latestDeploy: {
          id: "dep-dc8io4kipgvc73c2lthg",
          commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
          createdAt: "2026-12-03T08:45:06.515093Z",
          finishedAt: "2026-12-03T08:46:15.829386Z",
        },
      }),
    ).toEqual([
      "| Deployed commit | `46999994e67dd079a014ab8ee1314086cbcdbdef` |",
      "| Last deploy | `dep-dc8io4kipgvc73c2lthg`, created `2026-12-03T08:45:06Z`, live `08:46:15Z` |",
    ]);
  });

  it("omits the deploy row when no deploy is known", () => {
    expect(suggestedRows({ commit: "8442ca6" })).toEqual(["| Deployed commit | `8442ca6` |"]);
  });

  it("pairs the live commit with the deploy that shipped it, not a newer deploy still starting", () => {
    const rows = suggestedRows({
      commit: recorded.commit!,
      liveDeploy: deploy,
      recordedDeploy: deploy,
      latestDeploy: {
        id: "dep-dc8io4kipgvc73c2lthg",
        commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
        createdAt: "2026-12-04T06:25:43Z",
        finishedAt: null,
      },
    });
    expect(rows[1]).toContain("dep-dc8i6ktg1s2s73e625ng");
    expect(rows[1]).toContain("2026-12-03T08:07:47Z");
    expect(rows.join("\n")).not.toContain("dep-dc8io4kipgvc73c2lthg");
  });

  it("omits the deploy row when no recent deploy shipped the live commit", () => {
    expect(
      suggestedRows({
        commit: recorded.commit!,
        liveDeploy: null,
        recordedDeploy: null,
        latestDeploy: {
          id: "dep-dc8io4kipgvc73c2lthg",
          commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
          createdAt: "2026-12-04T06:25:43Z",
          finishedAt: null,
        },
      }),
    ).toEqual(["| Deployed commit | `e22d22f92699a74a6dcc2fc2939a3ca81717c305` |"]);
  });
});

describe("deploy selection", () => {
  const liveCommit = "668c1fbf680e3270c3eea8ec01fc3eaabd46c1c9";
  const nextCommit = "46999994e67dd079a014ab8ee1314086cbcdbdef";
  const oldCommit = "633b3313daf43aebf4f14c7b6a99d64c4935ac4d";
  const newest = { id: "dep-newest", commit: nextCommit, createdAt: "2026-12-04T07:20:00Z", finishedAt: null };
  const live = { id: "dep-live", commit: liveCommit, createdAt: "2026-12-04T07:11:27Z", finishedAt: "2026-12-04T07:12:32Z" };
  const old = { id: "dep-recorded", commit: oldCommit, createdAt: "2026-12-04T06:25:43Z", finishedAt: "2026-12-04T06:26:48Z" };
  const deploys = [newest, live, old];

  it("names the newest deploy that shipped the commit, not the newest deploy", () => {
    const picked = pickDeploys(deploys, old.id, liveCommit);
    expect(picked.latest?.id).toBe("dep-newest");
    expect(picked.recorded?.id).toBe("dep-recorded");
    expect(picked.liveDeploy?.id).toBe("dep-live");
  });

  it("does not return the live deploy when the lookup is keyed to the recorded commit", () => {
    const picked = pickDeploys(deploys, old.id, oldCommit);
    expect(picked.liveDeploy?.id).toBe("dep-recorded");
    expect(picked.liveDeploy?.id).not.toBe("dep-live");
  });

  it("returns no deploy when no deploy shipped the commit it was given", () => {
    expect(pickDeploys(deploys, old.id, "ffffffffffffffffffffffffffffffffffffffff").liveDeploy).toBeNull();
    expect(pickDeploys(deploys, "dep-unknown", liveCommit).recorded).toBeNull();
    expect(pickDeploys([], old.id, liveCommit)).toEqual({ latest: null, recorded: null, liveDeploy: null });
  });

  it("cannot pair the live commit with a deploy selected by a wrong key", () => {
    const wrong = pickDeploys(deploys, old.id, oldCommit);
    expect(
      suggestedRows({
        commit: liveCommit,
        liveDeploy: wrong.liveDeploy,
        recordedDeploy: wrong.recorded,
        latestDeploy: wrong.latest,
      }),
    ).toEqual(["| Deployed commit | `668c1fbf680e3270c3eea8ec01fc3eaabd46c1c9` |"]);
  });
});

describe("repository slug", () => {
  it("reads an https remote", () => {
    expect(repoSlugFromUrl("https://github.com/Eugene799/story-frame.git")).toBe(
      "Eugene799/story-frame",
    );
  });

  it("reads an ssh remote", () => {
    expect(repoSlugFromUrl("git@github.com:Eugene799/story-frame.git")).toBe(
      "Eugene799/story-frame",
    );
  });

  it("rejects a remote that is not on GitHub", () => {
    expect(repoSlugFromUrl("https://gitlab.com/Eugene799/story-frame.git")).toBeNull();
  });
});

describe("--fix row rewriting", () => {
  const rows = [
    "| Deployed commit | `46999994e67dd079a014ab8ee1314086cbcdbdef` |",
    "| Last deploy | `dep-dc8io4kipgvc73c2lthg`, created `2026-12-03T08:45:06Z`, live `08:46:15Z` |",
  ];

  it("rewrites both rows and leaves every other line alone", () => {
    const result = applySuggestedRows(runbook, rows);
    expect(result.missing).toEqual([]);
    expect(result.replaced).toEqual(["Deployed commit", "Last deploy"]);
    expect(result.markdown).toContain(rows[0]);
    expect(result.markdown).toContain(rows[1]);
    expect(parseRecordedBaseline(result.markdown)).toEqual({
      commit: "46999994e67dd079a014ab8ee1314086cbcdbdef",
      deployId: "dep-dc8io4kipgvc73c2lthg",
    });
    // The prose around the table is untouched.
    expect(result.markdown).toContain("The `Deployed commit` and `Last deploy` rows are the **recorded baseline**");
    expect(result.markdown.split("\n").length).toBe(runbook.split("\n").length);
  });

  it("is idempotent", () => {
    const once = applySuggestedRows(runbook, rows).markdown;
    expect(applySuggestedRows(once, rows).markdown).toBe(once);
  });

  it("reports a row the document does not contain instead of inserting it", () => {
    const withoutDeploy = "| Deployed commit | `8442ca6` |\n";
    const result = applySuggestedRows(withoutDeploy, rows);
    expect(result.replaced).toEqual(["Deployed commit"]);
    expect(result.missing).toEqual(["Last deploy"]);
    expect(result.markdown).not.toContain("Last deploy");
  });
});
