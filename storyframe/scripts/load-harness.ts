/**
 * Pure pieces of the Phase 22 load harness. The CLI lives in verify-load.ts;
 * keeping parsing and statistics here makes the thresholds testable without a
 * hosted server or a network request.
 */

export interface LoadOptions {
  baseUrl: string | null;
  projectId: string | null;
  requests: number;
  concurrency: number;
  warmup: number;
  p95Ms: number;
  maxErrorRate: number;
  timeoutMs: number;
  json: boolean;
  approve: boolean;
  reportPath: string | null;
}

export interface LoadSample {
  /** 0 means the request failed before an HTTP response was read. */
  status: number;
  latencyMs: number;
}

export interface LoadThresholds {
  p95Ms: number;
  maxErrorRate: number;
}

export interface LoadSummary {
  total: number;
  ok: number;
  failed: number;
  /** Fraction in [0, 1]. */
  errorRate: number;
  statuses: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  elapsedMs: number;
  throughputPerSecond: number;
}

export interface ParsedLoadArgs {
  options: LoadOptions;
  error: string | null;
  help: boolean;
}

export const DEFAULT_LOAD_OPTIONS: LoadOptions = {
  baseUrl: null,
  projectId: null,
  requests: 100,
  concurrency: 10,
  warmup: 5,
  p95Ms: 1_000,
  maxErrorRate: 0,
  timeoutMs: 15_000,
  json: false,
  approve: false,
  reportPath: null,
};

function optionValue(
  argv: string[],
  index: number,
  inline: string | undefined,
  name: string,
): { value: string; nextIndex: number } | { error: string } {
  if (inline !== undefined) {
    if (inline === "") return { error: `${name} requires a value.` };
    return { value: inline, nextIndex: index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    return { error: `${name} requires a value.` };
  }
  return { value, nextIndex: index + 1 };
}

function integerOption(
  value: string,
  name: string,
  minimum: number,
  maximum: number,
): { value: number } | { error: string } {
  if (!/^-?\d+$/.test(value)) return { error: `${name} must be an integer.` };
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return { error: `${name} must be between ${minimum} and ${maximum}.` };
  }
  return { value: parsed };
}

function numberOption(value: string, name: string, minimum: number): { value: number } | { error: string } {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    return { error: `${name} must be a number of at least ${minimum}.` };
  }
  return { value: parsed };
}

export function parseLoadArgs(argv: string[]): ParsedLoadArgs {
  const options: LoadOptions = { ...DEFAULT_LOAD_OPTIONS };
  let help = false;
  let warmupSet = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const equals = argument.startsWith("--") ? argument.indexOf("=") : -1;
    const flag = equals >= 0 ? argument.slice(0, equals) : argument;
    const inline = equals >= 0 ? argument.slice(equals + 1) : undefined;

    if (flag === "--help" || flag === "-h") {
      help = true;
      continue;
    }
    if (flag === "--json" || flag === "--approve") {
      if (inline !== undefined) return { options, error: `${flag} does not take a value.`, help };
      if (flag === "--json") options.json = true;
      else options.approve = true;
      continue;
    }
    if (
      ![
        "--base-url",
        "--project-id",
        "--report",
        "--requests",
        "--concurrency",
        "--warmup",
        "--p95-ms",
        "--max-error-rate",
        "--timeout-ms",
      ].includes(flag)
    ) {
      return { options, error: `Unknown option: ${flag}`, help };
    }

    const read = optionValue(argv, index, inline, flag);
    if ("error" in read) return { options, error: read.error, help };
    index = read.nextIndex;

    if (flag === "--base-url") {
      options.baseUrl = read.value;
    } else if (flag === "--project-id") {
      options.projectId = read.value;
    } else if (flag === "--report") {
      options.reportPath = read.value;
    } else if (flag === "--requests") {
      const parsed = integerOption(read.value, flag, 1, 10_000);
      if ("error" in parsed) return { options, error: parsed.error, help };
      options.requests = parsed.value;
    } else if (flag === "--concurrency") {
      const parsed = integerOption(read.value, flag, 1, 100);
      if ("error" in parsed) return { options, error: parsed.error, help };
      options.concurrency = parsed.value;
    } else if (flag === "--warmup") {
      const parsed = integerOption(read.value, flag, 0, 100);
      if ("error" in parsed) return { options, error: parsed.error, help };
      options.warmup = parsed.value;
      warmupSet = true;
    } else if (flag === "--p95-ms") {
      const parsed = numberOption(read.value, flag, 1);
      if ("error" in parsed) return { options, error: parsed.error, help };
      options.p95Ms = parsed.value;
    } else if (flag === "--max-error-rate") {
      const parsed = numberOption(read.value, flag, 0);
      if ("error" in parsed) return { options, error: parsed.error, help };
      if (parsed.value > 1) return { options, error: "--max-error-rate must be between 0 and 1.", help };
      options.maxErrorRate = parsed.value;
    } else if (flag === "--timeout-ms") {
      const parsed = integerOption(read.value, flag, 1, 120_000);
      if ("error" in parsed) return { options, error: parsed.error, help };
      options.timeoutMs = parsed.value;
    }
  }

  if (options.warmup > options.requests) {
    if (warmupSet) {
      return { options, error: "--warmup cannot exceed --requests.", help };
    }
    // The warmup default must not make a small --requests run invalid.
    options.warmup = options.requests;
  }
  return { options, error: null, help };
}

/**
 * Nearest-rank percentile. It deliberately reports a real observed latency
 * rather than interpolating, so a p95 threshold is never met by a value no
 * request produced.
 */
export function percentile(values: readonly number[], quantile: number): number {
  if (values.length === 0) return 0;
  if (!(quantile >= 0 && quantile <= 1)) {
    throw new RangeError("quantile must be between 0 and 1");
  }
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.ceil(quantile * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

export function summarizeLoad(samples: readonly LoadSample[], elapsedMs: number): LoadSummary {
  const latencies = samples.map((sample) => sample.latencyMs);
  const statuses: Record<string, number> = {};
  let ok = 0;
  for (const sample of samples) {
    const key = String(sample.status);
    statuses[key] = (statuses[key] ?? 0) + 1;
    if (sample.status >= 200 && sample.status < 300) ok += 1;
  }
  const failed = samples.length - ok;
  const safeElapsed = Math.max(0, elapsedMs);
  return {
    total: samples.length,
    ok,
    failed,
    errorRate: samples.length === 0 ? 0 : failed / samples.length,
    statuses,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    maxMs: latencies.length === 0 ? 0 : Math.max(...latencies),
    elapsedMs: safeElapsed,
    throughputPerSecond: safeElapsed === 0 ? 0 : samples.length / (safeElapsed / 1000),
  };
}

export function loadFailures(summary: LoadSummary, thresholds: LoadThresholds): string[] {
  const failures: string[] = [];
  if (summary.total === 0) failures.push("no requests completed");
  // The error budget is the single threshold. With the default of 0 any non-2xx
  // response fails the run; a wider budget reports how many responses failed.
  if (summary.errorRate > thresholds.maxErrorRate) {
    failures.push(
      `error rate ${(summary.errorRate * 100).toFixed(1)}% (${summary.failed} of ${summary.total}) exceeds ${(thresholds.maxErrorRate * 100).toFixed(1)}%`,
    );
  }
  if (summary.p95Ms > thresholds.p95Ms) {
    failures.push(`p95 ${summary.p95Ms.toFixed(0)}ms exceeds ${thresholds.p95Ms.toFixed(0)}ms`);
  }
  return failures;
}
