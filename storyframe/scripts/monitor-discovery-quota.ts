import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DISCOVERY_ALERT_THRESHOLDS,
  formatDiscoveryMonitorReport,
  readDiscoveryMonitor,
  resolveDiscoveryAlertThresholds,
} from "../server/discovery-monitor";

/**
 * Read-only discovery quota monitor.
 *
 * Usage:
 *   npm run monitor:discovery-quota
 *   npm run monitor:discovery-quota -- --json
 *   npm run monitor:discovery-quota -- --warning 70 --critical 90
 *
 * Reads the Pacific-Time quota and account ledgers through PostgREST. It never
 * reserves quota, writes a row, or calls YouTube. Thresholds are percentages of
 * each user cap: defaults are 70% warning and 90% critical.
 *
 * Exit codes: 0 clear, 1 warning, 2 critical, 3 unavailable/configuration,
 * 4 invalid usage.
 */

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  loadEnvFile(envPath);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT") console.warn(`[discovery-monitor] Could not load ${envPath} (${code ?? "unknown error"}).`);
}

const args = process.argv.slice(2);
let json = false;
let warning = DEFAULT_DISCOVERY_ALERT_THRESHOLDS.warning;
let critical = DEFAULT_DISCOVERY_ALERT_THRESHOLDS.critical;

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--json") {
    json = true;
  } else if (arg === "--warning" || arg === "--critical") {
    const value = args[index + 1];
    if (!value) {
      console.error(`Missing a percentage after ${arg}.`);
      process.exit(4);
    }
    const percent = Number(value);
    if (!Number.isFinite(percent)) {
      console.error(`${arg} must be a number between 0 and 100.`);
      process.exit(4);
    }
    if (arg === "--warning") warning = percent / 100;
    else critical = percent / 100;
    index += 1;
  } else if (arg === "--help" || arg === "-h") {
    console.log(
      [
        "Usage: npm run monitor:discovery-quota -- [--json] [--warning <pct>] [--critical <pct>]",
        "",
        "Read-only: reads the quota and account ledgers for the current Pacific day.",
        "Defaults: --warning 70 --critical 90 (percent of each user cap).",
        "",
        "Exit codes: 0 clear, 1 warning, 2 critical, 3 unavailable/configuration, 4 invalid usage.",
      ].join("\n"),
    );
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(4);
  }
}

let thresholds;
try {
  thresholds = resolveDiscoveryAlertThresholds({ warning, critical });
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid thresholds.");
  process.exit(4);
}

const url = (process.env.SUPABASE_URL ?? "").trim();
const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
if (!url || !serviceRoleKey) {
  console.error("SKIP  Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to read the discovery ledgers.");
  process.exit(3);
}

try {
  const report = await readDiscoveryMonitor({ url, serviceRoleKey, thresholds });
  console.log(json ? JSON.stringify(report, null, 2) : formatDiscoveryMonitorReport(report));
  process.exitCode = report.status === "critical" ? 2 : report.status === "warning" ? 1 : 0;
} catch (error) {
  console.error(`[discovery-monitor] ${error instanceof Error ? error.message : "The monitor could not complete."}`);
  process.exitCode = 3;
}
