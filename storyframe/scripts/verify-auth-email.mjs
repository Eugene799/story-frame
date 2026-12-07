#!/usr/bin/env node
// Read-only check of the hosted Supabase auth email setup: one GET of the
// project's auth config plus live Resend DNS. It never writes or sends mail.
//
//   npm run verify:auth-email
//   npm run verify:auth-email -- --help
//
// SMTP_DOMAIN names the sending domain; unset, it comes from the hosted
// smtp_admin_email. Exit codes: 0 passed, 1 failed, 2 missing configuration.

import { promises as dns } from "node:dns";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { evaluateDns, normalizeCnameTarget } from "./auth-email-dns.mjs";

const SMTP_HOST = "smtp.resend.com";
const SMTP_USER = "resend";
const SMTP_PORT = "465";
const SENDER_NAME = "StoryFrame";
const MIN_EMAIL_RATE_LIMIT = 30;

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  loadEnvFile(envPath);
} catch (error) {
  if (error?.code !== "ENOENT") {
    console.warn(`[auth-email] Could not load ${envPath} (${error?.code ?? "unknown error"}).`);
  }
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(
    [
      "Usage: npm run verify:auth-email",
      "",
      "Reads the hosted Supabase auth config and the live Resend DNS records.",
      "Changes nothing: one GET request and DNS lookups only.",
      "",
      "  SUPABASE_URL              project URL; the ref is derived from it",
      "  SUPABASE_MANAGEMENT_API   Management API token (SUPABASE_ACCESS_TOKEN also works)",
      "  SMTP_DOMAIN               optional sending domain; defaults to the hosted sender's domain",
      "  SMTP_FROM                 optional exact sender address to require",
      "  RESEND_REGION             default us-east-1",
      "  RESEND_SEND_CNAME_TARGET  send CNAME target from Resend -> Records",
      "  RESEND_DKIM_CNAME_TARGET  DKIM CNAME target from Resend -> Records",
      "",
      "Exit codes: 0 passed, 1 failed, 2 missing configuration.",
    ].join("\n"),
  );
  process.exit(0);
}
const unknown = argv.find((arg) => arg !== "--");
if (unknown) {
  console.error(`Unknown argument: ${unknown}`);
  process.exit(2);
}

function value(name) {
  return process.env[name]?.trim() || null;
}

function exitUsage(message) {
  console.error(`SKIP  ${message}`);
  process.exit(2);
}

const supabaseUrl = (value("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const managementToken = value("SUPABASE_MANAGEMENT_API") ?? value("SUPABASE_ACCESS_TOKEN");
if (!supabaseUrl || !managementToken) {
  exitUsage("Set SUPABASE_URL and SUPABASE_MANAGEMENT_API (or SUPABASE_ACCESS_TOKEN).");
}

let projectRef = "";
try {
  projectRef = new URL(supabaseUrl).hostname.split(".")[0];
} catch {
  exitUsage(`SUPABASE_URL is not a valid URL: ${supabaseUrl}`);
}
if (!projectRef) exitUsage("Could not derive the Supabase project ref from SUPABASE_URL.");

function validDomain(domain) {
  return Boolean(domain) && !domain.includes("..") && /^(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/.test(domain);
}

const configuredDomain = value("SMTP_DOMAIN")?.toLowerCase() ?? null;
if (configuredDomain && !validDomain(configuredDomain)) {
  exitUsage(`SMTP_DOMAIN is not a valid domain: ${configuredDomain}`);
}
const configuredFrom = value("SMTP_FROM")?.toLowerCase() ?? null;
const region = value("RESEND_REGION") ?? "us-east-1";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}
function finish() {
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

let config;
try {
  const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/config/auth`, {
    headers: { Authorization: `Bearer ${managementToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
  config = JSON.parse(text);
  if (!config || typeof config !== "object") throw new Error("the config response was not a JSON object");
  check("Supabase auth config is readable", true);
} catch (error) {
  check("Supabase auth config is readable", false, error instanceof Error ? error.message : String(error));
  finish();
}

const adminEmail = typeof config.smtp_admin_email === "string" ? config.smtp_admin_email.trim().toLowerCase() : "";
const senderDomain = adminEmail.includes("@") ? adminEmail.split("@").pop() : "";

check("custom SMTP points at Resend", config.smtp_host === SMTP_HOST, `smtp_host=${config.smtp_host ?? "null"}`);
check("SMTP port is 465 (SSL)", String(config.smtp_port ?? "") === SMTP_PORT, `smtp_port=${config.smtp_port ?? "null"}`);
check("SMTP user is resend", config.smtp_user === SMTP_USER, `smtp_user=${config.smtp_user ?? "null"}`);
check("sender name is StoryFrame", config.smtp_sender_name === SENDER_NAME, `smtp_sender_name=${config.smtp_sender_name ?? "null"}`);
check(
  configuredDomain ? `sender address is on ${configuredDomain}` : "sender address is set",
  configuredDomain ? senderDomain === configuredDomain : Boolean(adminEmail),
  `smtp_admin_email=${adminEmail || "null"}`,
);
if (configuredFrom) {
  check("sender address matches SMTP_FROM", adminEmail === configuredFrom, `smtp_admin_email=${adminEmail || "null"}`);
}

const rateLimit = Number(config.rate_limit_email_sent);
check(
  `email rate limit is at least ${MIN_EMAIL_RATE_LIMIT}/hour`,
  Number.isFinite(rateLimit) && rateLimit >= MIN_EMAIL_RATE_LIMIT,
  `got ${config.rate_limit_email_sent ?? "null"}; the built-in sender caps at 2/hour`,
);

const dnsDomain = configuredDomain ?? (validDomain(senderDomain) ? senderDomain : null);

async function query(fn) {
  try {
    return { value: await fn(), error: null };
  } catch (error) {
    return { value: null, error };
  }
}

async function txt(name) {
  const records = await dns.resolveTxt(name);
  return records.map((chunks) => chunks.join(""));
}

if (!dnsDomain) {
  console.log("SKIP  Resend DNS records  (set SMTP_DOMAIN or configure smtp_admin_email)");
} else {
  const [sendMx, sendTxt, sendCname, dkimTxt, dkimCname] = await Promise.all([
    query(() => dns.resolveMx(`send.${dnsDomain}`)),
    query(() => txt(`send.${dnsDomain}`)),
    query(() => dns.resolveCname(`send.${dnsDomain}`)),
    query(() => txt(`resend._domainkey.${dnsDomain}`)),
    query(() => dns.resolveCname(`resend._domainkey.${dnsDomain}`)),
  ]);
  const state = evaluateDns({
    expectedMx: `feedback-smtp.${region}.amazonses.com`,
    expectedSendCname: normalizeCnameTarget(value("RESEND_SEND_CNAME_TARGET") ?? ""),
    expectedDkimCname: normalizeCnameTarget(value("RESEND_DKIM_CNAME_TARGET") ?? ""),
    answers: { sendMx, sendTxt, sendCname, dkimTxt, dkimCname },
  });
  check(`MX record for send.${dnsDomain}`, state.mx.ok, state.mx.detail);
  check(`SPF record for send.${dnsDomain}`, state.spf.ok, state.spf.detail);
  check(`DKIM record for resend._domainkey.${dnsDomain}`, state.dkim.ok, state.dkim.detail);
}

finish();
