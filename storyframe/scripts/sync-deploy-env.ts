import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  validateProviderKey,
  type ProviderValidationStatus,
} from "../server/provider-validation";
export { validateProviderKey };

/**
 * Push the deploy's non-secret environment onto a Render service.
 *
 * `render.yaml` is the source of truth for the values that are safe to write by
 * hand: `NODE_ENV`, `HOST`, `BILLING_PROVIDER`, and the three measured caps.
 * Everything marked `sync: false` is a credential (or a per-service or build-time
 * browser value) and is never sent — those values stay in the dashboard.
 * `APP_ORIGIN` is `sync: false` too because it is per-service, so it is derived
 * from the service's own URL instead of being typed in.
 *
 *   npm run deploy:env -- --service srv-xxxx [--origin https://<host>] [--dry-run]
 *
 * `RENDER_API_KEY` comes from the shell or `.env`; `RENDER_SERVICE_ID` can stand
 * in for `--service`. Each key is written with PUT /env-vars/{key}, which adds or
 * updates that key alone, so a credential already on the service is untouched.
 * Render does not deploy env changes by itself: run a deploy afterwards.
 *
 * `--youtube` also copies every non-empty `YOUTUBE_*` value from project settings
 * (the shell, or `.env`) to the service. Those values are credentials, so they are
 * never printed: the plan shows `<hidden>` and a write prints only the key name.
 * `--generate-token-key` creates `YOUTUBE_TOKEN_ENCRYPTION_KEY` (base64 of 32
 * random bytes) when project settings do not have one; the value goes straight to
 * Render and is never written here or shown. A generated key never replaces one
 * already on Render: the run stops before writing anything unless `--force` is
 * passed. An explicit key in project settings is always written; a 64-hex key is
 * normalized to base64 first.
 *
 * `--providers` also syncs provider credentials from project settings, but only
 * a key that passes a cheap live account check is written. Ollama, Deepgram,
 * JSON2Video, Leonardo, Cloudflare (with its account id), ElevenLabs, Resend,
 * Pexels, and Pixabay are checked; a rejected, unreachable, or unvalidated key
 * is skipped (EveryPixel has no cheap check), so it cannot replace the working
 * value already on Render. Provider values are always hidden.
 *
 * `BILLING_PROVIDER=stripe` is refused unless both `STRIPE_SECRET_KEY` and
 * `STRIPE_WEBHOOK_SECRET` are already on the service (or in project settings for
 * a keyless dry run). The check runs before any write and never prints values.
 *
 * Exit codes: 0 every value set, 1 a write failed or a provider key was skipped,
 * 2 usage or configuration.
 */

const RENDER_API = "https://api.render.com/v1";
const DEPLOY_FILE = new URL("../render.yaml", import.meta.url);

export interface DeployEnv {
  /** Keys with a literal `value:` in the deploy file, in file order. */
  values: Record<string, string>;
  /** Keys marked `sync: false`: credentials, plus the per-service `APP_ORIGIN`. */
  dashboardKeys: string[];
}

export interface SyncResult {
  key: string;
  ok: boolean;
  status?: number;
  detail?: string;
}

/** Reads the literal `value:` entries and the `sync: false` keys from render.yaml. */
export function parseDeployEnv(yaml: string): DeployEnv {
  const values: Record<string, string> = {};
  const dashboardKeys: string[] = [];
  let key: string | null = null;
  let literal: string | null = null;
  let fromDashboard = false;

  const flush = (): void => {
    if (key === null) return;
    if (literal !== null) values[key] = literal;
    else if (fromDashboard) dashboardKeys.push(key);
    key = null;
    literal = null;
    fromDashboard = false;
  };

  for (const line of yaml.split(/\r?\n/)) {
    const keyMatch = /^\s*-\s*key:\s*(\S+)\s*$/.exec(line);
    if (keyMatch) {
      flush();
      key = keyMatch[1] ?? "";
      continue;
    }
    if (key === null) continue;
    const valueMatch = /^\s+value:\s*(.+?)\s*$/.exec(line);
    if (valueMatch) {
      const raw = valueMatch[1] ?? "";
      literal = raw.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
      continue;
    }
    if (/^\s+sync:\s*false\s*$/.test(line)) fromDashboard = true;
  }
  flush();

  return { values, dashboardKeys };
}

/** An origin only: http(s), a host, no path, no trailing slash. */
export function normalizeOrigin(raw: string): string {
  const url = new URL(raw.trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`APP_ORIGIN must be http or https, not ${url.protocol}`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`APP_ORIGIN must be an origin without a path: ${url.origin}`);
  }
  return `${url.protocol}//${url.host}`;
}

/** The deploy values plus `APP_ORIGIN` for this service, ready to write. */
export function buildPlan(values: Record<string, string>, appOrigin: string): { key: string; value: string }[] {
  const origin = normalizeOrigin(appOrigin);
  const plan = Object.entries(values).map(([key, value]) => ({ key, value }));
  return [...plan.filter((entry) => entry.key !== "APP_ORIGIN"), { key: "APP_ORIGIN", value: origin }];
}

/** Every non-empty `YOUTUBE_*` value in project settings, in key order. */
export function youtubeEntries(env: NodeJS.ProcessEnv): { key: string; value: string }[] {
  return Object.entries(env)
    .filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith("YOUTUBE_") && typeof entry[1] === "string" && entry[1].trim().length > 0,
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value: value.trim() }));
}

/** Marks a plan entry whose value is a credential and must never be printed. */
function label(entry: { key: string; value: string }, hidden: ReadonlySet<string>): string {
  return hidden.has(entry.key) ? `${entry.key}=<hidden>` : `${entry.key}=${entry.value}`;
}

/** A key may be base64 of 32 bytes, or the same key written as 64 hex characters. */
export function normalizeTokenKey(raw: string): string {
  const value = raw.trim();
  return /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex").toString("base64") : value;
}

/** The app's loader requires exactly 32 bytes after base64 decoding. */
export function isValidTokenKey(raw: string): boolean {
  return Buffer.from(normalizeTokenKey(raw), "base64").length === 32;
}

/** Provider credentials that `--providers` may write, in display order. */
export const PROVIDER_KEYS = [
  "OLLAMA_API_KEY",
  "DEEPGRAM_API_KEY",
  "JSON2VIDEO_API_KEY",
  "LEONARDO_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_AI_API_TOKEN",
  "EVERYPIXEL_CLIENT_ID",
  "EVERYPIXEL_SECRET_ID",
  "PEXELS_API_KEY",
  "PIXABAY_API_KEY",
  "RESEND_API_KEY",
  "ELEVENLABS_API_KEY",
] as const;

/** The legacy Cloudflare names the app still accepts, mapped to canonical keys. */
const PROVIDER_ALIASES: Record<string, readonly string[]> = {
  CLOUDFLARE_AI_API_TOKEN: ["CF_API_TOKEN"],
};

export type ProviderKeyStatus = ProviderValidationStatus;

/** Every non-empty provider setting, canonicalized and in `PROVIDER_KEYS` order. */
export function providerEntries(env: NodeJS.ProcessEnv): { key: string; value: string }[] {
  return PROVIDER_KEYS.flatMap((key) => {
    const names = [key, ...(PROVIDER_ALIASES[key] ?? [])];
    const value = names.map((name) => env[name]?.trim()).find((candidate) => Boolean(candidate));
    return value ? [{ key, value }] : [];
  });
}

/**
 * Splits provider entries into validated writes and keys that must be preserved.
 * A rejection, timeout, 5xx, network error, or provider without a validator is
 * skipped, so no unvalidated value can replace a working one.
 */
export function partitionProviderEntries(
  entries: { key: string; value: string }[],
  statuses: Readonly<Record<string, ProviderKeyStatus>>,
): {
  write: { key: string; value: string }[];
  skipped: { key: string; status: ProviderKeyStatus }[];
} {
  const write: { key: string; value: string }[] = [];
  const skipped: { key: string; status: ProviderKeyStatus }[] = [];
  for (const entry of entries) {
    const status = statuses[entry.key] ?? "unverified";
    if (status === "working") write.push(entry);
    else skipped.push({ key: entry.key, status });
  }
  return { write, skipped };
}

export type TokenKeyPlan =
  | { action: "none" }
  | { action: "keep"; value: string }
  | { action: "generate"; value: string }
  | { action: "invalid" }
  | { action: "refuse" };

/**
 * Decides what to write for `YOUTUBE_TOKEN_ENCRYPTION_KEY`. An explicit key in
 * project settings is an intentional update and is always kept (64 hex is
 * normalized). Only a generated key is refused when one already exists on Render
 * and `--force` is absent: that is the path that would replace a key the user
 * cannot see.
 */
export function planTokenKey(options: {
  project: string;
  existing: string | null;
  generate: boolean;
  force: boolean;
}): TokenKeyPlan {
  const projectKey = normalizeTokenKey(options.project);
  if (projectKey && !isValidTokenKey(projectKey)) return { action: "invalid" };
  if (projectKey) return { action: "keep", value: projectKey };
  if (!options.generate) return { action: "none" };
  if (options.existing && !options.force) return { action: "refuse" };
  return { action: "generate", value: randomBytes(32).toString("base64") };
}

/**
 * The Stripe secrets that would make `BILLING_PROVIDER=stripe` undeployable.
 * Empty when another provider is selected, so unsetting stripe never requires
 * Stripe credentials.
 */
export function missingStripeSecrets(options: {
  provider: string | undefined;
  secretKey: string | null;
  webhookSecret: string | null;
}): string[] {
  if (options.provider?.trim().toLowerCase() !== "stripe") return [];
  const missing: string[] = [];
  if (!options.secretKey?.trim()) missing.push("STRIPE_SECRET_KEY");
  if (!options.webhookSecret?.trim()) missing.push("STRIPE_WEBHOOK_SECRET");
  return missing;
}

/** One env value from the service, read-only, used to guard token-key rotation. */
export async function serviceEnvValue(options: {
  serviceId: string;
  key: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  apiBase?: string;
}): Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase ?? RENDER_API;
  const response = await fetchImpl(
    `${apiBase}/services/${encodeURIComponent(options.serviceId)}/env-vars/${encodeURIComponent(options.key)}`,
    {
      headers: { authorization: `Bearer ${options.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `Render returned ${response.status} reading ${options.key} for ${options.serviceId}`,
    );
  }
  const body = (await response.json()) as { value?: string; envVar?: { value?: string } };
  return body.value ?? body.envVar?.value ?? null;
}

/** Adds or updates each key on its own, so no existing credential is replaced. */
export async function syncEnvVars(options: {
  serviceId: string;
  apiKey: string;
  entries: { key: string; value: string }[];
  fetchImpl?: typeof fetch;
  apiBase?: string;
}): Promise<SyncResult[]> {
  const { serviceId, apiKey, entries } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase ?? RENDER_API;
  const results: SyncResult[] = [];

  for (const { key, value } of entries) {
    try {
      const response = await fetchImpl(
        `${apiBase}/services/${encodeURIComponent(serviceId)}/env-vars/${encodeURIComponent(key)}`,
        {
          method: "PUT",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ value }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      results.push({
        key,
        ok: response.ok,
        status: response.status,
        detail: response.ok ? undefined : (await response.text()).slice(0, 200),
      });
    } catch (error) {
      results.push({ key, ok: false, detail: error instanceof Error ? error.message : "request failed" });
    }
  }
  return results;
}

/** The service's own URL, which is what `APP_ORIGIN` has to name. */
export async function serviceOrigin(options: {
  serviceId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  apiBase?: string;
}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase ?? RENDER_API;
  const response = await fetchImpl(`${apiBase}/services/${encodeURIComponent(options.serviceId)}`, {
    headers: { authorization: `Bearer ${options.apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(
      `Render returned ${response.status} for ${options.serviceId}; check RENDER_API_KEY and the service id`,
    );
  }
  const body = (await response.json()) as { serviceDetails?: { url?: string | null } };
  const url = body.serviceDetails?.url;
  if (!url) throw new Error(`${options.serviceId} has no service URL yet`);
  return normalizeOrigin(url);
}

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
}

async function main(): Promise<void> {
  try {
    loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.warn(`[deploy:env] Could not load .env (${code ?? "unknown error"}).`);
  }

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(
      "usage: npm run deploy:env -- --service <srv-id> [--origin https://<host>] [--youtube [--generate-token-key] [--force]] [--providers] [--dry-run]",
    );
    return;
  }

  const serviceId = arg("service") ?? process.env.RENDER_SERVICE_ID?.trim() ?? "";
  const apiKey = process.env.RENDER_API_KEY?.trim() ?? "";
  const dryRun = process.argv.includes("--dry-run");
  const youtube = process.argv.includes("--youtube");
  const generateTokenKey = process.argv.includes("--generate-token-key");
  const force = process.argv.includes("--force");
  const providers = process.argv.includes("--providers");
  const requestedOrigin = arg("origin");
  if ((generateTokenKey || force) && !youtube) {
    console.error("SKIP  --generate-token-key and --force only apply with --youtube; nothing was written.");
    process.exitCode = 2;
    return;
  }
  // A dry run with an explicit origin needs no key: it prints the plan and writes nothing.
  if (!serviceId || (!apiKey && !(dryRun && requestedOrigin))) {
    console.error(
      "SKIP  Pass --service <srv-id> (or RENDER_SERVICE_ID) and set RENDER_API_KEY; nothing was written.",
    );
    process.exitCode = 2;
    return;
  }

  const yaml = readFileSync(DEPLOY_FILE, "utf8");
  const deploy = parseDeployEnv(yaml);

  // Refuse a stripe plan before the first request that writes. A credential
  // already on the service wins; a keyless dry run can only inspect project
  // settings. Values are read but never printed.
  let stripeGuard: "service" | "project" | null = null;
  const provider = deploy.values.BILLING_PROVIDER;
  if (provider?.trim().toLowerCase() === "stripe") {
    let secretKey: string | null;
    let webhookSecret: string | null;
    if (apiKey) {
      try {
        [secretKey, webhookSecret] = await Promise.all([
          serviceEnvValue({ serviceId, key: "STRIPE_SECRET_KEY", apiKey }),
          serviceEnvValue({ serviceId, key: "STRIPE_WEBHOOK_SECRET", apiKey }),
        ]);
      } catch (error) {
        console.error(
          `SKIP  ${error instanceof Error ? error.message : "could not read the service env vars"}; nothing was written.`,
        );
        process.exitCode = 2;
        return;
      }
      stripeGuard = "service";
    } else {
      secretKey = process.env.STRIPE_SECRET_KEY ?? null;
      webhookSecret = process.env.STRIPE_WEBHOOK_SECRET ?? null;
      stripeGuard = "project";
    }
    const missing = missingStripeSecrets({ provider, secretKey, webhookSecret });
    if (missing.length > 0) {
      console.error(
        `SKIP  BILLING_PROVIDER=stripe requires both Stripe secrets ${stripeGuard === "service" ? "on the service" : "in project settings (keyless dry run)"}; missing: ${missing.join(", ")}; nothing was written.`,
      );
      process.exitCode = 2;
      return;
    }
  }

  let origin: string;
  try {
    origin = requestedOrigin ? normalizeOrigin(requestedOrigin) : await serviceOrigin({ serviceId, apiKey });
  } catch (error) {
    console.error(`SKIP  ${error instanceof Error ? error.message : "could not read the service origin"}; nothing was written.`);
    process.exitCode = 2;
    return;
  }
  // Read only the token key before planning a write. A generated key must never
  // replace one already on Render without --force; an explicit project-settings
  // key is an intentional update. A keyless dry run cannot compare values.
  let existingTokenKey: string | null = null;
  if (youtube && apiKey) {
    try {
      existingTokenKey = await serviceEnvValue({
        serviceId,
        key: "YOUTUBE_TOKEN_ENCRYPTION_KEY",
        apiKey,
      });
    } catch (error) {
      console.error(
        `SKIP  ${error instanceof Error ? error.message : "could not read the service env vars"}; nothing was written.`,
      );
      process.exitCode = 2;
      return;
    }
  }
  const tokenPlan = youtube
    ? planTokenKey({
        project: process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY ?? "",
        existing: existingTokenKey,
        generate: generateTokenKey,
        force,
      })
    : ({ action: "none" } as const);
  if (tokenPlan.action === "invalid") {
    console.error(
      "SKIP  YOUTUBE_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes (base64, or 64 hex characters); nothing was written.",
    );
    process.exitCode = 2;
    return;
  }
  if (tokenPlan.action === "refuse") {
    console.error(
      "SKIP  YOUTUBE_TOKEN_ENCRYPTION_KEY already exists on Render; refusing to generate a replacement without --force. Keep the deployed key and update project settings to match, or pass --force to rotate it.",
    );
    process.exitCode = 2;
    return;
  }
  if (youtube && !apiKey && generateTokenKey && !process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY?.trim()) {
    console.log("CHECK existing token key not read (dry run without RENDER_API_KEY).");
  }
  const secrets = youtube
    ? youtubeEntries(process.env).filter((entry) => entry.key !== "YOUTUBE_TOKEN_ENCRYPTION_KEY")
    : [];
  const hidden = new Set(secrets.map((entry) => entry.key));
  if (tokenPlan.action === "keep" || tokenPlan.action === "generate") {
    secrets.push({ key: "YOUTUBE_TOKEN_ENCRYPTION_KEY", value: tokenPlan.value });
    hidden.add("YOUTUBE_TOKEN_ENCRYPTION_KEY");
    if (tokenPlan.action === "generate") {
      console.log("GEN   YOUTUBE_TOKEN_ENCRYPTION_KEY (32 random bytes; value hidden)");
    }
  }
  const providerEntriesToSync = providers ? providerEntries(process.env) : [];
  const providerStatuses: Record<string, ProviderKeyStatus> = Object.fromEntries(
    await Promise.all(
      providerEntriesToSync.map(async (entry) => [
        entry.key,
        await validateProviderKey(entry.key, entry.value, { env: process.env }),
      ] as const),
    ),
  );
  const partitionedProviders = partitionProviderEntries(providerEntriesToSync, providerStatuses);
  for (const entry of providerEntriesToSync) hidden.add(entry.key);
  for (const skipped of partitionedProviders.skipped) {
    const reason =
      skipped.status === "invalid"
        ? "provider rejected the key"
        : skipped.status === "unknown"
          ? "could not verify the key"
          : "no live validation is available";
    console.log(`SKIP  ${skipped.key} (${reason}; existing Render value preserved)`);
  }
  const plan = [...buildPlan(deploy.values, origin), ...secrets, ...partitionedProviders.write];

  const providerWriteKeys = new Set(partitionedProviders.write.map((entry) => entry.key));
  const untouchedDashboardKeys = deploy.dashboardKeys.filter(
    (key) => !providerWriteKeys.has(key),
  ).length;
  console.log(`StoryFrame deploy env for ${serviceId}`);
  console.log(`PASS  ${Object.keys(deploy.values).length} non-secret values from render.yaml; ${untouchedDashboardKeys} keys left alone`);
  if (stripeGuard) {
    console.log(
      `PASS  Stripe billing secrets present ${stripeGuard === "service" ? "on the service" : "in project settings"}`,
    );
  }
  if (youtube) console.log(`PASS  ${secrets.length} YOUTUBE_* values from project settings (values hidden)`);
  if (providers) {
    console.log(
      `PASS  ${partitionedProviders.write.length} provider values validated; ${partitionedProviders.skipped.length} skipped (unvalidated or rejected)`,
    );
  }
  if (dryRun) {
    for (const entry of plan) console.log(`PLAN  ${label(entry, hidden)}`);
    if (partitionedProviders.skipped.length > 0) process.exitCode = 1;
    return;
  }

  const results = await syncEnvVars({ serviceId, apiKey, entries: plan });
  for (const result of results) {
    const printed = plan.find((entry) => entry.key === result.key)?.value ?? "";
    // A provider error body can echo the submitted value, so a credential's
    // response detail is never printed.
    const detail = hidden.has(result.key)
      ? "response body hidden for a credential"
      : (result.detail ?? "request failed");
    console.log(
      result.ok
        ? hidden.has(result.key)
          ? `SET   ${result.key}`
          : `SET   ${result.key}=${printed}`
        : `FAIL  ${result.key}  (${result.status ? `status=${result.status} ` : ""}${detail})`,
    );
  }

  const failed = results.filter((result) => !result.ok).length;
  console.log(`\n${results.length - failed}/${results.length} values synced`);
  console.log("Render does not deploy env changes on its own: deploy the service to apply them.");
  process.exitCode = failed === 0 && partitionedProviders.skipped.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main().catch((error: unknown) => {
    console.error(`FAIL  ${error instanceof Error ? error.message : "unexpected failure"}`);
    process.exitCode = 2;
  });
}
