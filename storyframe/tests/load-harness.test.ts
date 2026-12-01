import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOAD_OPTIONS,
  loadFailures,
  parseLoadArgs,
  percentile,
  summarizeLoad,
} from "../scripts/load-harness";

describe("load harness arguments", () => {
  it("uses safe defaults", () => {
    expect(parseLoadArgs([])).toEqual({
      options: DEFAULT_LOAD_OPTIONS,
      error: null,
      help: false,
    });
  });

  it("parses overrides in both flag forms", () => {
    const parsed = parseLoadArgs([
      "--base-url",
      "https://staging.example.com",
      "--project-id=project-1",
      "--requests",
      "40",
      "--concurrency=4",
      "--warmup",
      "2",
      "--p95-ms",
      "750",
      "--max-error-rate",
      "0.01",
      "--timeout-ms=5000",
      "--report",
      "artifacts/load.json",
      "--json",
      "--approve",
    ]);
    expect(parsed.error).toBeNull();
    expect(parsed.options).toMatchObject({
      baseUrl: "https://staging.example.com",
      projectId: "project-1",
      requests: 40,
      concurrency: 4,
      warmup: 2,
      p95Ms: 750,
      maxErrorRate: 0.01,
      timeoutMs: 5000,
      reportPath: "artifacts/load.json",
      json: true,
      approve: true,
    });
  });

  it("rejects unknown, missing, and out-of-range values", () => {
    expect(parseLoadArgs(["--unknown"]).error).toContain("Unknown option");
    expect(parseLoadArgs(["--requests"]).error).toContain("requires a value");
    expect(parseLoadArgs(["--requests", "0"]).error).toContain("between 1 and 10000");
    expect(parseLoadArgs(["--concurrency", "101"]).error).toContain("between 1 and 100");
    expect(parseLoadArgs(["--max-error-rate", "2"]).error).toContain("between 0 and 1");
    expect(parseLoadArgs(["--warmup", "9", "--requests", "5"]).error).toContain(
      "cannot exceed",
    );
    expect(parseLoadArgs(["--json=true"]).error).toContain("does not take a value");
  });

  it("shrinks the warmup default to a short run instead of rejecting it", () => {
    expect(parseLoadArgs(["--requests", "3"]).options.warmup).toBe(3);
    expect(parseLoadArgs(["--requests", "3", "--warmup", "0"]).options.warmup).toBe(0);
    expect(parseLoadArgs(["--requests", "3", "--warmup", "4"]).error).toContain(
      "cannot exceed",
    );
  });

  it("supports help without requiring the approved-run flag", () => {
    expect(parseLoadArgs(["--help"])).toMatchObject({ help: true, error: null });
  });
});

describe("load harness metrics", () => {
  it("uses nearest-rank percentiles and handles an empty sample", () => {
    expect(percentile([], 0.95)).toBe(0);
    expect(percentile([40, 10, 30, 20], 0.5)).toBe(20);
    expect(percentile([40, 10, 30, 20], 0.95)).toBe(40);
    expect(() => percentile([1], 1.1)).toThrow("quantile");
  });

  it("counts statuses, failures, and throughput", () => {
    const summary = summarizeLoad(
      [
        { status: 200, latencyMs: 10 },
        { status: 200, latencyMs: 20 },
        { status: 500, latencyMs: 30 },
        { status: 0, latencyMs: 40 },
      ],
      1_000,
    );
    expect(summary).toMatchObject({
      total: 4,
      ok: 2,
      failed: 2,
      errorRate: 0.5,
      statuses: { "0": 1, "200": 2, "500": 1 },
      p50Ms: 20,
      p95Ms: 40,
      p99Ms: 40,
      maxMs: 40,
      elapsedMs: 1_000,
      throughputPerSecond: 4,
    });
  });

  it("reports every threshold that failed", () => {
    const summary = summarizeLoad(
      [
        { status: 200, latencyMs: 100 },
        { status: 503, latencyMs: 900 },
      ],
      1_000,
    );
    expect(loadFailures(summary, { p95Ms: 500, maxErrorRate: 0 })).toEqual([
      "error rate 50.0% (1 of 2) exceeds 0.0%",
      "p95 900ms exceeds 500ms",
    ]);
    // An error budget that covers the observed rate leaves only the p95 bound.
    expect(loadFailures(summary, { p95Ms: 500, maxErrorRate: 0.5 })).toEqual([
      "p95 900ms exceeds 500ms",
    ]);
    expect(loadFailures(summary, { p95Ms: 1_000, maxErrorRate: 0.6 })).toEqual([]);
  });

  it("treats an empty run as a failure", () => {
    expect(loadFailures(summarizeLoad([], 0), { p95Ms: 1, maxErrorRate: 0 })).toContain(
      "no requests completed",
    );
  });
});
