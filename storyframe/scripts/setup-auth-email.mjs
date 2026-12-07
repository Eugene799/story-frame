#!/usr/bin/env node
// One-off setup for Resend -> Supabase Auth email.
//
//  1. Waits until the domain's Resend MX, SPF and DKIM records resolve.
//  2. Points Supabase Auth at Resend SMTP and sets the email rate limit.
//  3. Runs the account e2e with real inboxes, then asks you to confirm both
//     messages arrived.
//
// The project's .env is loaded automatically; variables already exported in the
// environment win over the file. Secrets are never printed.
//
// Usage:
//   SMTP_DOMAIN=auth.example.com \
//   E2E_SIGNUP_EMAIL=you+sf-signup@example.com \
//   E2E_ACCOUNT_EMAIL=you+sf-reset@example.com \
//     npm run setup:auth-email
//
//   npm run setup:auth-email -- --dry-run
//   npm run setup:auth-email -- --confirm-delivery
//
// The DNS gate accepts either the canonical Resend records:
//   MX   send.<domain>             10 feedback-smtp.<region>.amazonses.com
//   TXT  send.<domain>             v=spf1 include:amazonses.com ~all
//   TXT  resend._domainkey.<domain> p=...
// or, for Resend's CNAME-style domains, a CNAME at either name whose target is
// exactly the one shown in the Records tab (RESEND_SEND_CNAME_TARGET and
// RESEND_DKIM_CNAME_TARGET). Any other CNAME is rejected.

import { spawn } from "node:child_process";
import { promises as dns } from "node:dns";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { evaluateDns, normalizeCnameTarget } from "./auth-email-dns.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SMTP_HOST = "smtp.resend.com";
const SMTP_USER = "resend";
const SMTP_PORT = "465";
const SENDER_NAME = "StoryFrame";
const EMAIL_RATE_LIMIT = 30;
const SYNTHETIC_DOMAINS = [
  "example.com",
  "example.net",
  "example.org",
  "storyframe-e2e.dev",
  "resend.dev",
  "test",
  "invalid",
  "localhost",
];

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const dryRun = hasFlag("--dry-run");
const confirmDelivery = hasFlag("--confirm-delivery");

if (hasFlag("--help") || hasFlag("-h")) {
  printUsage();
  process.exit(0);
}

const secrets = [];
function scrub(value) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text;
}

function fail(message) {
  throw new Error(scrub(message));
}

function exitWith(error) {
  console.error(`\nFAIL ${scrub(error instanceof Error ? error.message : error)}`);
  process.exit(1);
}

// Configuration is read at module scope; route those errors through the same
// one-line report as failures inside main().
process.on("uncaughtException", exitWith);
process.on("unhandledRejection", exitWith);

const log = {
  step: (message) => console.log(`\n== ${message}`),
  ok: (message) => console.log(`   OK   ${message}`),
  info: (message) => console.log(`        ${message}`),
  warn: (message) => console.warn(`   WARN ${message}`),
};

const envPath = path.join(ROOT, ".env");
if (existsSync(envPath)) {
  if (typeof process.loadEnvFile !== "function") {
    fail("Node 20.12 or newer is required to load .env");
  }
  try {
    // Node's loader does not overwrite variables that are already set, so the
    // Cloud project secrets win over a stale local file.
    process.loadEnvFile(envPath);
    log.info(`loaded ${path.basename(envPath)}; existing environment variables win`);
  } catch (error) {
    fail(`could not load ${envPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
} else {
  log.info("no .env file; using the process environment");
}

// --- Inputs -----------------------------------------------------------------

const domain = (process.env.SMTP_DOMAIN || "").trim().toLowerCase().replace(/\.$/, "");
if (!domain) {
  fail("SMTP_DOMAIN is required, e.g. SMTP_DOMAIN=auth.example.com");
}
if (
  domain.length > 253 ||
  !/^(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/.test(domain) ||
  domain.includes("..")
) {
  fail(`"${domain}" is not a valid domain or subdomain name`);
}

const fromInput = (process.env.SMTP_FROM || `no-reply@${domain}`).trim();
const fromEmail = (fromInput.match(/<([^>]+)>/)?.[1] ?? fromInput).trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(fromEmail) || fromEmail.split("@")[1] !== domain) {
  fail(`SMTP_FROM must be an address on the verified domain ${domain} (got "${fromInput}")`);
}

const signupEmail = (process.env.E2E_SIGNUP_EMAIL || "").trim();
const accountEmail = (process.env.E2E_ACCOUNT_EMAIL || "").trim();

function inboxProblem(address) {
  const match = /^[^\s@]+@([^\s@]+\.[^\s@]{2,})$/.exec(address);
  if (!match) return "not a valid email address";
  const host = match[1].toLowerCase();
  if (SYNTHETIC_DOMAINS.some((reserved) => host === reserved || host.endsWith(`.${reserved}`))) {
    return `uses the reserved domain ${host}`;
  }
  return null;
}

if (!dryRun) {
  if (!signupEmail || !accountEmail) {
    fail("E2E_SIGNUP_EMAIL and E2E_ACCOUNT_EMAIL are required so the first live run uses real inboxes");
  }
  for (const [label, address] of [
    ["E2E_SIGNUP_EMAIL", signupEmail],
    ["E2E_ACCOUNT_EMAIL", accountEmail],
  ]) {
    const problem = inboxProblem(address);
    if (problem) fail(`${label} ${problem}; use a real inbox you can open`);
  }
  if (signupEmail.toLowerCase() === accountEmail.toLowerCase()) {
    fail("E2E_SIGNUP_EMAIL and E2E_ACCOUNT_EMAIL must be different addresses");
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    fail("SUPABASE_SERVICE_ROLE_KEY is required by the account e2e");
  }
  if (!(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY)) {
    fail("SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) is required by the account e2e");
  }
}

const baseURL = (process.env.SMOKE_BASE_URL || "http://127.0.0.1:3000/app").trim();
try {
  new URL(baseURL);
} catch {
  fail(`SMOKE_BASE_URL is not a valid URL: ${baseURL}`);
}

function positiveNumber(name, fallback) {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? Number(fallback) : Number(raw);
  if (!Number.isFinite(value) || value <= 0) fail(`${name} must be a positive number`);
  return value;
}

function optionalCnameTarget(name) {
  const raw = (process.env[name] || "").trim();
  if (!raw) return "";
  const value = normalizeCnameTarget(raw);
  if (value.length > 253 || !/^(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/.test(value)) {
    fail(`${name} must be the CNAME target from Resend -> Domains -> Records`);
  }
  return value;
}

// A dry run is a quick preflight; the real run waits for propagation.
const dnsTimeoutMs = positiveNumber("DNS_TIMEOUT_SECONDS", dryRun ? 120 : 1800) * 1000;
const dnsPollMs = positiveNumber("DNS_POLL_SECONDS", 15) * 1000;
const serverTimeoutMs = 90 * 1000;

const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const managementToken = process.env.SUPABASE_MANAGEMENT_API || process.env.SUPABASE_ACCESS_TOKEN || "";
const resendKey = process.env.RESEND_API_KEY || "";
const region = (process.env.RESEND_REGION || "us-east-1").trim();
const expectedMx = `feedback-smtp.${region}.amazonses.com`;
const expectedSendCname = optionalCnameTarget("RESEND_SEND_CNAME_TARGET");
const expectedDkimCname = optionalCnameTarget("RESEND_DKIM_CNAME_TARGET");

let projectRef = "";
if (!dryRun) {
  if (!supabaseUrl) fail("SUPABASE_URL is required");
  try {
    projectRef = new URL(supabaseUrl).hostname.split(".")[0];
  } catch {
    fail(`SUPABASE_URL is not a valid URL: ${supabaseUrl}`);
  }
  if (!projectRef) fail("could not derive the Supabase project ref from SUPABASE_URL");
  if (!managementToken) fail("SUPABASE_MANAGEMENT_API (or SUPABASE_ACCESS_TOKEN) is required");
  if (!resendKey) fail("RESEND_API_KEY is required (it becomes the SMTP password)");
  secrets.push(managementToken, resendKey);
}

// --- DNS gate ---------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function query(fn) {
  try {
    return { value: await fn(), error: null };
  } catch (error) {
    return { value: null, error };
  }
}

async function resolveTxtJoined(name) {
  const records = await dns.resolveTxt(name);
  return records.map((chunks) => chunks.join(""));
}

async function dnsState() {
  const [sendMx, sendTxt, sendCname, dkimTxt, dkimCname] = await Promise.all([
    query(() => dns.resolveMx(`send.${domain}`)),
    query(() => resolveTxtJoined(`send.${domain}`)),
    query(() => dns.resolveCname(`send.${domain}`)),
    query(() => resolveTxtJoined(`resend._domainkey.${domain}`)),
    query(() => dns.resolveCname(`resend._domainkey.${domain}`)),
  ]);

  return evaluateDns({
    expectedMx,
    expectedSendCname,
    expectedDkimCname,
    answers: { sendMx, sendTxt, sendCname, dkimTxt, dkimCname },
  });
}

function printDns(state) {
  const line = (ok, label, host, detail) =>
    console.log(`   ${ok ? "OK  " : "WAIT"} ${label.padEnd(4)} ${host.padEnd(38)} ${detail}`);
  line(state.mx.ok, "MX", `send.${domain}`, state.mx.detail);
  line(state.spf.ok, "SPF", `send.${domain}`, state.spf.detail);
  line(state.dkim.ok, "DKIM", `resend._domainkey.${domain}`, state.dkim.detail);
}

function dnsLabel(state) {
  const send = state.style.send === "cname" ? "send CNAME" : "MX + SPF";
  const dkim = state.style.dkim === "cname" ? "DKIM CNAME" : "DKIM TXT";
  return `${send} and ${dkim}`;
}

async function waitForDns() {
  log.step(`Resend DNS records for ${domain}`);
  log.info(`expected MX: 10 ${expectedMx}`);
  if (expectedSendCname) log.info(`expected send CNAME: ${expectedSendCname}`);
  if (expectedDkimCname) log.info(`expected DKIM CNAME: ${expectedDkimCname}`);
  log.info("copy the records from Resend -> Domains -> your domain -> Records; proxy must be off");

  const deadline = Date.now() + dnsTimeoutMs;
  let lastSignature = "";
  for (;;) {
    const state = await dnsState();
    const signature = JSON.stringify({
      mx: state.mx.ok,
      spf: state.spf.ok,
      dkim: state.dkim.ok,
      detail: [state.mx.detail, state.spf.detail, state.dkim.detail],
    });
    if (signature !== lastSignature) {
      printDns(state);
      lastSignature = signature;
    }

    if (state.ok) {
      if (state.spfRecords > 1) {
        log.warn(`found ${state.spfRecords} SPF TXT records on send.${domain}; keep exactly one`);
      }
      log.ok(`${dnsLabel(state)} resolve for ${domain}`);
      return state;
    }

    if (Date.now() >= deadline) {
      const seconds = Math.max(1, Math.round(dnsTimeoutMs / 1000));
      const waited = seconds >= 60 ? `${Math.round(seconds / 60)} minutes` : `${seconds} second${seconds === 1 ? "" : "s"}`;
      fail(
        `DNS records did not resolve within ${waited}. ` +
          "Pass with the MX + SPF TXT pair and the DKIM TXT record, or with a CNAME at either name " +
          "whose target exactly matches RESEND_SEND_CNAME_TARGET / RESEND_DKIM_CNAME_TARGET from " +
          "Resend -> Domains -> Records. Any other CNAME is rejected.",
      );
    }
    await sleep(dnsPollMs);
  }
}

// --- Supabase ---------------------------------------------------------------

function supabaseEndpoint(pathname) {
  return `https://api.supabase.com/v1/projects/${projectRef}${pathname}`;
}

async function supabaseRequest(pathname, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(supabaseEndpoint(pathname), {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${managementToken}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(body) {
  if (typeof body === "string" && body.trim()) return body.trim();
  if (body && typeof body === "object") {
    const value = body.message ?? body.msg ?? body.error ?? body.error_description;
    if (typeof value === "string" && value.trim()) return value.trim();
    return JSON.stringify(body).slice(0, 400);
  }
  return "no response body";
}

function plannedConfig() {
  return {
    smtp_admin_email: fromEmail,
    smtp_sender_name: SENDER_NAME,
    smtp_host: SMTP_HOST,
    smtp_port: SMTP_PORT,
    smtp_user: SMTP_USER,
    smtp_pass: "<redacted>",
    rate_limit_email_sent: EMAIL_RATE_LIMIT,
  };
}

async function applySupabase() {
  log.step("Supabase auth SMTP");
  const patch = await supabaseRequest("/config/auth", {
    method: "PATCH",
    body: JSON.stringify({ ...plannedConfig(), smtp_pass: resendKey }),
  });
  if (patch.status < 200 || patch.status >= 300) {
    fail(`Supabase rejected the SMTP settings (${patch.status}): ${messageOf(patch.body)}`);
  }
  log.ok(`PATCH accepted: ${SMTP_HOST}:${SMTP_PORT}, from ${fromEmail}, ${EMAIL_RATE_LIMIT} emails/hour`);

  let got = null;
  let problems = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const check = await supabaseRequest("/config/auth");
    if (check.status !== 200 || !check.body || typeof check.body !== "object") {
      fail(`could not read back the auth config (${check.status}): ${messageOf(check.body)}`);
    }

    got = check.body;
    problems = [];
    if (got.smtp_host !== SMTP_HOST) problems.push(`smtp_host=${got.smtp_host ?? "null"}`);
    if (String(got.smtp_port ?? "") !== SMTP_PORT) problems.push(`smtp_port=${got.smtp_port ?? "null"}`);
    if (got.smtp_user !== SMTP_USER) problems.push(`smtp_user=${got.smtp_user ?? "null"}`);
    if (got.smtp_admin_email !== fromEmail) problems.push(`smtp_admin_email=${got.smtp_admin_email ?? "null"}`);
    if (got.smtp_sender_name !== SENDER_NAME) problems.push(`smtp_sender_name=${got.smtp_sender_name ?? "null"}`);
    if (Number(got.rate_limit_email_sent) !== EMAIL_RATE_LIMIT) {
      problems.push(`rate_limit_email_sent=${got.rate_limit_email_sent ?? "null"}`);
    }
    if (!problems.length) break;
    if (attempt < 4) await sleep(2000);
  }

  if (problems.length) {
    fail(
      `Supabase did not persist the expected values: ${problems.join(", ")}. ` +
        "Set the SMTP fields and rate limit in one request (this script does) and confirm custom SMTP is enabled.",
    );
  }

  log.ok(`verified: ${got.smtp_host}:${got.smtp_port}, sender "${got.smtp_sender_name}", ${got.rate_limit_email_sent}/hour`);
}

// --- Account e2e ------------------------------------------------------------

let serverChild = null;

function stopServer() {
  if (!serverChild?.pid || serverChild.exitCode !== null) return;
  try {
    process.kill(-serverChild.pid, "SIGTERM");
  } catch {
    try {
      serverChild.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopServer();
    process.exit(130);
  });
}

async function probe(url) {
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(4000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

async function ensureServer() {
  log.step("Dev server");
  if (await probe(baseURL)) {
    log.ok(`reusing ${baseURL}`);
    return;
  }

  const hostname = new URL(baseURL).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(hostname)) {
    fail(`${baseURL} is not reachable. Start that deployment or point SMOKE_BASE_URL at a local dev server.`);
  }

  log.info(`starting npm run dev for ${baseURL} (billing provider set to fake)`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  serverChild = spawn(npm, ["run", "dev"], {
    cwd: ROOT,
    env: {
      ...process.env,
      BILLING_PROVIDER: "fake",
      BILLING_WEBHOOK_SECRET: "local-e2e-secret",
    },
    detached: true,
    // Do not let the dev server consume the terminal input used later by the
    // delivery-confirmation prompt.
    stdio: ["ignore", "inherit", "inherit"],
  });

  let spawnError = null;
  serverChild.on("error", (error) => {
    spawnError = error;
  });

  const deadline = Date.now() + serverTimeoutMs;
  for (;;) {
    if (spawnError) fail(`could not start npm run dev: ${spawnError.message}`);
    if (serverChild.exitCode !== null) {
      fail(`npm run dev exited with code ${serverChild.exitCode}; start it manually and rerun`);
    }
    if (await probe(baseURL)) {
      log.ok(`dev server ready at ${baseURL}`);
      return;
    }
    if (Date.now() >= deadline) {
      fail(`dev server did not answer ${baseURL} within ${Math.round(serverTimeoutMs / 1000)}s`);
    }
    await sleep(1000);
  }
}

function runCommand(command, args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      output += chunk.toString();
    });
    child.on("close", (code) => finish({ code: code ?? 1, output }));
    child.on("error", (error) => {
      output += `\nspawn error: ${error.message}`;
      finish({ code: 1, output });
    });
  });
}

async function runAccountE2E() {
  log.step("Account e2e with real inboxes");
  log.info(`sign-up confirmation -> ${signupEmail}`);
  log.info(`password reset      -> ${accountEmail}`);
  log.info(`base URL            -> ${baseURL}`);

  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = await runCommand(npm, ["run", "e2e:account"], {
    E2E_SIGNUP_EMAIL: signupEmail,
    E2E_ACCOUNT_EMAIL: accountEmail,
    SMOKE_BASE_URL: baseURL,
  });

  const blocked = (result.output.match(/^BLOCKED /gm) ?? []).length;
  const failed = (result.output.match(/^FAIL /gm) ?? []).length;
  const summary = result.output.match(/^SUMMARY .+$/m)?.[0] ?? "no summary line";

  if (result.code !== 0 || blocked > 0 || failed > 0) {
    fail(
      `account e2e did not pass cleanly: exit=${result.code}, ${blocked} blocked, ${failed} failed (${summary}). ` +
        "Delivery is not proven while a branch is blocked.",
    );
  }
  log.ok(summary);
}

// --- Delivery ---------------------------------------------------------------

async function confirmDeliveryProof() {
  log.step("Delivery check");
  if (confirmDelivery) {
    log.ok(`delivery confirmed by the operator for ${signupEmail} and ${accountEmail}`);
    return;
  }

  if (!process.stdin.isTTY) {
    fail("delivery is not confirmed. Check both inboxes, then rerun with --confirm-delivery.");
  }

  log.info("check both inboxes; this waits for your answer");
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const confirmation = await readline.question(`Did the sign-up confirmation arrive at ${signupEmail}? [y/N] `);
    if (!/^y(es)?$/i.test(confirmation.trim())) {
      fail("delivery not confirmed: no sign-up confirmation");
    }
    const reset = await readline.question(`Did the password-reset email arrive at ${accountEmail}? [y/N] `);
    if (!/^y(es)?$/i.test(reset.trim())) {
      fail("delivery not confirmed: no password-reset email");
    }
  } finally {
    readline.close();
  }
  log.ok("both messages arrived in the real inboxes");
}

// --- Main -------------------------------------------------------------------

async function main() {
  const dns = await waitForDns();

  if (dryRun) {
    log.step("Dry run");
    log.ok(`DNS is ready for ${domain}`);
    log.info("planned Supabase auth config:");
    console.log(JSON.stringify(plannedConfig(), null, 2));
    log.info("no changes made; rerun without --dry-run to apply and run the e2e");
    return;
  }

  await applySupabase();
  await ensureServer();
  await runAccountE2E();
  await confirmDeliveryProof();

  log.step("Setup complete");
  console.log(`   DNS        ${domain}: ${dnsLabel(dns)} resolve`);
  console.log(`   Supabase   ${SMTP_HOST}:${SMTP_PORT} as ${fromEmail}, ${EMAIL_RATE_LIMIT} emails/hour`);
  console.log(`   E2E        account flow passed with ${signupEmail} and ${accountEmail}`);
  console.log("   Delivery   both emails arrived in the real inboxes");
}

function printUsage() {
  console.log(`Verify Resend DNS, configure Supabase Auth SMTP, then run the account e2e.

Usage:
  SMTP_DOMAIN=auth.example.com \\
  E2E_SIGNUP_EMAIL=you+sf-signup@example.com \\
  E2E_ACCOUNT_EMAIL=you+sf-reset@example.com \\
    npm run setup:auth-email

Options:
  --dry-run            check DNS only; print the planned Supabase config
  --confirm-delivery   state that both messages were seen in the inboxes
  --help               show this text

Required:
  SMTP_DOMAIN             domain (or subdomain) verified in Resend
  E2E_SIGNUP_EMAIL        real inbox for the sign-up confirmation
  E2E_ACCOUNT_EMAIL       real inbox for the password-reset mail

Secrets, from the environment or .env:
  SUPABASE_URL
  SUPABASE_MANAGEMENT_API   or SUPABASE_ACCESS_TOKEN
  RESEND_API_KEY            send-only is fine (used as the SMTP password)
  SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY   for the e2e

Optional:
  SMTP_FROM                 default no-reply@<domain>
  RESEND_REGION             default us-east-1
  RESEND_SEND_CNAME_TARGET  CNAME target for send.<domain> (Resend -> Records)
  RESEND_DKIM_CNAME_TARGET  CNAME target for resend._domainkey.<domain>
  SMOKE_BASE_URL            default http://127.0.0.1:3000/app
  DNS_TIMEOUT_SECONDS       default 1800 (120 for --dry-run)
  DNS_POLL_SECONDS          default 15

The script always uses smtp.resend.com:465, sender name "StoryFrame", and a
30-emails/hour auth limit. DNS passes with the canonical MX + SPF TXT pair at
send.<domain> and a DKIM TXT at resend._domainkey.<domain>, or with a CNAME at
either name whose target exactly matches RESEND_SEND_CNAME_TARGET or
RESEND_DKIM_CNAME_TARGET. Any other CNAME is rejected. The .env file is loaded
automatically, with existing environment variables taking precedence.

The e2e creates and deletes its own Supabase users. Use plus-addressed
throwaway inboxes, not a primary account.`);
}

main().catch((error) => {
  console.error(`\nFAIL ${scrub(error instanceof Error ? error.message : error)}`);
  process.exitCode = 1;
}).finally(() => {
  stopServer();
});
