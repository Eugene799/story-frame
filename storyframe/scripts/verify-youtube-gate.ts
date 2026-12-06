import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_YOUTUBE_GATE_FACTS_PATH,
  formatYouTubeGateReport,
  runYouTubeGate,
} from "../server/youtube-gate";
import {
  formatDiscoveryGateReport,
  runDiscoveryGate,
} from "../server/discovery-gate";

/**
 * Usage:
 *   npm run verify:youtube-gate
 *   npm run verify:youtube-gate -- --technical
 *   npm run verify:youtube-gate -- --facts docs/youtube-oauth/gate-facts.json
 *   npm run verify:youtube-gate -- --discovery
 *
 * The default command checks the four client inputs plus every documented
 * submission prerequisite. `--technical` runs only the local OAuth checks and
 * makes no network call, so it can pass before Google-side facts are supplied.
 * `--discovery` runs the separate live discovery readiness gate: mode, Data API
 * key, ledger configuration, migrations 41–42, and the release RPCs.
 *
 * Exit codes: 0 gate passed, 1 gate blocked, 2 invalid usage.
 */

const envPath = fileURLToPath(new URL("../.env", import.meta.url));

let fileEnv: NodeJS.ProcessEnv = {};
try {
  fileEnv = parseEnv(readFileSync(envPath, "utf8"));
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT") console.warn(`[youtube-gate] Could not load ${envPath} (${code ?? "unknown error"}).`);
}

/**
 * The OAuth client inputs this local preflight exists to verify. A rotated
 * value in .env may beat a stale one inherited from the shell, so these are
 * the only keys .env overrides. Everything else keeps normal precedence (the
 * environment wins, .env fills unset values), so an explicit `APP_ORIGIN` and
 * the live discovery inputs (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
 * `YOUTUBE_DISCOVERY_MODE`, `YOUTUBE_DATA_API_KEY`) always win over the file.
 */
const LOCAL_OAUTH_KEYS = [
  "YOUTUBE_DATA_CLIENT_ID",
  "YOUTUBE_DATA_CLIENT_SECRET",
  "YOUTUBE_OAUTH_FLOW",
  "YOUTUBE_OAUTH_REDIRECT_URI",
  "YOUTUBE_TOKEN_ENCRYPTION_KEY",
] as const;

const gateEnv: NodeJS.ProcessEnv = { ...fileEnv, ...process.env };
for (const key of LOCAL_OAUTH_KEYS) {
  const value = fileEnv[key];
  // An empty placeholder from a copied .env must not erase a real value.
  if (value?.trim()) gateEnv[key] = value;
}

const args = process.argv.slice(2);
let technicalOnly = false;
let discoveryOnly = false;
let json = false;
let factsPath = DEFAULT_YOUTUBE_GATE_FACTS_PATH;

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--technical") {
    technicalOnly = true;
  } else if (arg === "--discovery") {
    discoveryOnly = true;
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
        "Usage: npm run verify:youtube-gate -- [--technical|--discovery] [--json] [--facts <path>]",
        "",
        "Default: full OAuth submission gate; needs confirmed facts.",
        "--technical: local OAuth checks only; no facts manifest and no network call.",
        "--discovery: live discovery readiness; checks migrations 41-42 and ledger reads.",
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

if (discoveryOnly) {
  const discovery = await runDiscoveryGate({ env: gateEnv });
  console.log(json ? JSON.stringify(discovery, null, 2) : formatDiscoveryGateReport(discovery));
  process.exitCode = discovery.ok ? 0 : 1;
  process.exit();
}

const result = runYouTubeGate({ env: gateEnv, factsPath, technicalOnly });
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(formatYouTubeGateReport(result));
}
process.exitCode = result.ok ? 0 : 1;
