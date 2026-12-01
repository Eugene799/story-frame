import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { createSupabaseBillingStore } from "../server/billing";
import {
  BILLING_AUDIT_USAGE,
  billingAuditExitCode,
  billingAuditSweepAlarm,
  billingAuditSweepExitCode,
  formatBillingAudit,
  formatBillingAuditSweep,
  formatBillingAuditSweepJson,
  parseBillingAuditArguments,
  runBillingAuditSweep,
  runBillingDriftAudit,
  stripeKeyMode,
  type BillingAuditArguments,
} from "../server/billing-audit";
import {
  billingProviderReconciliationAlarm,
  billingProviderReconciliationExitCode,
  formatBillingProviderReconciliation,
  formatBillingProviderReconciliationJson,
  runBillingProviderReconciliation,
  type BillingProviderOrphan,
} from "../server/billing-reconcile";
import {
  assertBillingAuditStateMatches,
  nextBillingAuditState,
  nextBillingProviderCursorState,
  readBillingAuditState,
  readBillingProviderCursorState,
  writeBillingAuditState,
  writeBillingProviderCursorState,
  type BillingAuditState,
} from "../server/billing-audit-state";
import { loadConfig } from "../server/config";
import { createStripeBillingProvider } from "../server/stripe-billing";

/**
 * Read-only Stripe-vs-local subscription audit for one account or a bounded
 * all-account sweep.
 *
 * It reads the local billing rows and the authoritative Stripe subscriptions
 * via the existing comparison core. It never repairs, cancels, or writes
 * anything. Exit codes: 0 clean, 1 drift found, an account check failed, or
 * the sweep stopped before the end (so coverage is incomplete); 2 missing
 * configuration or usage.
 */

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  loadEnvFile(envPath);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "ENOENT") console.warn(`[billing-audit] Could not load ${envPath} (${code ?? "unknown error"}).`);
}

let request: BillingAuditArguments;
try {
  request = parseBillingAuditArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${BILLING_AUDIT_USAGE}\n${error instanceof Error ? error.message : "Invalid arguments."}`);
  process.exit(2);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(`SKIP  ${error instanceof Error ? error.message : "The environment is not valid."}`);
  process.exit(2);
}

const supabaseUrl = config.supabaseUrl;
const serviceRoleKey = config.supabaseServiceRoleKey;
if (!supabaseUrl || !serviceRoleKey) {
  console.error("SKIP  Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(2);
}

const selectedProvider = process.env.BILLING_PROVIDER?.trim().toLowerCase();
if (selectedProvider !== "stripe") {
  console.error('SKIP  Set BILLING_PROVIDER=stripe for the Stripe drift audit.');
  process.exit(2);
}
const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
if (!secretKey) {
  console.error("SKIP  Set STRIPE_SECRET_KEY for the Stripe drift audit.");
  process.exit(2);
}
const mode = stripeKeyMode(secretKey);
if (!mode) {
  console.error(
    "SKIP  STRIPE_SECRET_KEY must be a Stripe secret or restricted key (sk_test_, sk_live_, rk_test_, or rk_live_).",
  );
  process.exit(2);
}

if (
  request.mode === "sweep" &&
  (request.coverageAlarm || request.stateFile !== null) &&
  mode !== "test"
) {
  console.error(
    "SKIP  The scheduled/resumable coverage audit is test-mode only; use a Stripe test key.",
  );
  process.exit(2);
}

if (request.mode === "provider" && mode !== "test") {
  console.error(
    "SKIP  The provider-first reconciliation is test-mode only; use a Stripe test key.",
  );
  process.exit(2);
}

// Checkout and webhook settings are intentionally not required: this command
// only calls Stripe's read-only subscription endpoint.
const provider = createStripeBillingProvider({
  secretKey,
  webhookSecret: "",
  appOrigin: process.env.APP_ORIGIN?.trim() || "http://localhost:8787",
  timeoutMs: config.providerTimeoutMs,
});
const store = createSupabaseBillingStore({
  url: supabaseUrl,
  serviceRoleKey,
  timeoutMs: config.authTimeoutMs,
});

try {
  if (request.mode === "provider") {
    let previousCursor: string | null = null;
    let previousFindings: BillingProviderOrphan[] = [];
    if (request.stateFile) {
      try {
        const state = await readBillingProviderCursorState(request.stateFile);
        if (state) {
          previousCursor = state.cursor;
          previousFindings = state.findings;
        }
      } catch (error) {
        console.error(
          `SKIP  ${
            error instanceof Error
              ? error.message
              : "The provider audit state could not be read."
          }`,
        );
        process.exit(2);
      }
    }

    const resumeFrom = previousCursor ?? request.cursor;
    const report = await runBillingProviderReconciliation({
      store,
      provider,
      livemode: mode === "live",
      maxSubscriptions: request.maxSubscriptions,
      cursor: resumeFrom,
      previousFindings,
    });
    if (request.json) {
      console.log(formatBillingProviderReconciliationJson(report, mode));
    } else {
      console.log(`stripe mode: ${mode}`);
      console.log(formatBillingProviderReconciliation(report));
    }

    const alarm = request.coverageAlarm
      ? billingProviderReconciliationAlarm(report, { resumed: resumeFrom !== null })
      : [];
    if (alarm.length > 0) {
      console.error(`ALARM  ${alarm.join("; ")}. Nothing was changed.`);
    }
    let exitCode: number = request.coverageAlarm
      ? alarm.length > 0
        ? 1
        : 0
      : billingProviderReconciliationExitCode(report);

    if (request.stateFile) {
      try {
        await writeBillingProviderCursorState(
          request.stateFile,
          nextBillingProviderCursorState(report),
        );
      } catch (error) {
        console.error(
          `FAIL  The audit completed but its resume state could not be saved: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        );
        exitCode = 2;
      }
    }
    process.exitCode = exitCode;
  } else if (request.mode === "owner") {
    console.log(`stripe mode: ${mode}`);
    const report = await runBillingDriftAudit({ ownerId: request.ownerId, store, provider });
    console.log(formatBillingAudit(report, request.ownerId));
    process.exitCode = billingAuditExitCode(report);
  } else {
    let previousState: BillingAuditState | null = null;
    if (request.stateFile) {
      try {
        previousState = await readBillingAuditState(request.stateFile);
        if (previousState) assertBillingAuditStateMatches(previousState, provider.name, mode);
      } catch (error) {
        console.error(
          `SKIP  ${
            error instanceof Error ? error.message : "The billing audit state could not be read."
          }`,
        );
        process.exit(2);
      }
    }

    const report = await runBillingAuditSweep({
      store,
      provider,
      livemode: mode === "live",
      limit: request.limit,
      maxAccounts: request.maxAccounts,
      maxRuntimeMs: request.maxRuntimeMs,
      after: previousState ? previousState.after : request.after,
    });
    if (request.json) {
      // stdout stays one JSON object; the mode travels inside it.
      console.log(formatBillingAuditSweepJson(report, mode));
    } else {
      console.log(`stripe mode: ${mode}`);
      console.log(formatBillingAuditSweep(report));
    }

    const alarm = request.coverageAlarm ? billingAuditSweepAlarm(report) : [];
    if (alarm.length > 0) {
      console.error(`ALARM  ${alarm.join("; ")}. Nothing was changed.`);
    }
    let exitCode: number = request.coverageAlarm
      ? alarm.length > 0
        ? 1
        : 0
      : billingAuditSweepExitCode(report);

    if (request.stateFile) {
      try {
        await writeBillingAuditState(
          request.stateFile,
          nextBillingAuditState({
            report,
            provider: provider.name,
            mode,
          }),
        );
      } catch (error) {
        console.error(
          `FAIL  The audit completed but its resume state could not be saved: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        );
        exitCode = 2;
      }
    }
    process.exitCode = exitCode;
  }
} catch (error) {
  // A failed check is not "clean": report it as a failure, never as drift-free.
  const detail = error instanceof Error ? error.message : "unknown error";
  console.error(`\nFAIL  The billing audit could not complete, so drift is unknown: ${detail}`);
  process.exitCode = 1;
}
