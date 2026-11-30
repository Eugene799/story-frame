import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_YOUTUBE_GATE_FACTS_PATH,
  formatYouTubeGateReport,
  runYouTubeGate,
} from "../server/youtube-gate";

/**
 * Usage:
 *   npm run verify:youtube-gate
 *   npm run verify:youtube-gate -- --technical
 *   npm run verify:youtube-gate -- --facts docs/youtube-oauth/gate-facts.json
 *
 * The default command checks the four client inputs plus every documented
 * submission prerequisite. `--technical` runs only the local OAuth checks and
 * is the mode that can pass before Google-side facts are supplied.
 *
 * Exit codes: 0 gate passed, 1 gate blocked, 2 invalid usage.
 */

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  loadEnvFile(envPath);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT") console.warn(`[youtube-gate] Could not load ${envPath} (${code ?? "unknown error"}).`);
}

const args = process.argv.slice(2);
let technicalOnly = false;
let json = false;
let factsPath = DEFAULT_YOUTUBE_GATE_FACTS_PATH;

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--technical") {
    technicalOnly = true;
  } else if (arg === "--json") {
    json = true;
  } else if (arg === "--facts") {
    const value = args[index + 1];
    if (!value) {
      console.error("Missing a path after --facts.");
      process.exitCode = 2;
      process.exit();
    }
    factsPath = value;
    index += 1;
  } else if (arg === "--help" || arg === "-h") {
    console.log(
      [
        "Usage: npm run verify:youtube-gate -- [--technical] [--json] [--facts <path>]",
        "",
        "Default: full submission gate; needs confirmed facts in the manifest.",
        "--technical: local OAuth checks only; does not read the facts manifest.",
        "--json: print the machine-readable result.",
        "",
        "Exit codes: 0 passed, 1 blocked, 2 invalid usage.",
      ].join("\n"),
    );
    process.exit();
  } else {
    console.error(`Unknown argument: ${arg}`);
    process.exitCode = 2;
    process.exit();
  }
}

const result = runYouTubeGate({ factsPath, technicalOnly });
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(formatYouTubeGateReport(result));
}
process.exitCode = result.ok ? 0 : 1;
