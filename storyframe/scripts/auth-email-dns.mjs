// Pure DNS gate shared by scripts/setup-auth-email.mjs and its fixture check.
//
// A name passes with the canonical Resend record:
//   send.<domain>              MX 10 feedback-smtp.<region>.amazonses.com + SPF TXT
//   resend._domainkey.<domain> TXT p=...
// or, for Resend's CNAME-style domains, with a CNAME whose target is exactly
// the one shown in Resend -> Domains -> Records. Targets are account-specific,
// so the caller passes them in; a CNAME that does not match is a stray record
// and fails the gate.
//
// answers holds raw node:dns results:
//   sendMx:    { value: [{ priority, exchange }] | null, error }
//   sendTxt:   { value: [joined TXT strings] | null, error }
//   sendCname: { value: [target] | null, error }
//   dkimTxt:   { value: [joined TXT strings] | null, error }
//   dkimCname: { value: [target] | null, error }

export function normalizeCnameTarget(value) {
  return String(value ?? "").trim().replace(/\.$/, "").toLowerCase();
}

function firstCname(result) {
  return normalizeCnameTarget((result.value ?? [])[0]);
}

function dnsError(error) {
  return error?.code || error?.message || "query failed";
}

function strayDetail(value, expected, hint) {
  return expected
    ? `CNAME ${value} (rejected; expected ${expected} from Resend -> Records)`
    : `CNAME ${value} (rejected; ${hint})`;
}

export function evaluateDns({
  expectedMx,
  expectedSendCname = "",
  expectedDkimCname = "",
  answers,
}) {
  const { sendMx, sendTxt, sendCname, dkimTxt, dkimCname } = answers;

  const mxRecords = (sendMx.value ?? []).map((record) => ({
    priority: record.priority,
    exchange: normalizeCnameTarget(record.exchange),
  }));
  const mxMatch = mxRecords.find((record) => record.exchange === expectedMx);
  const mxOtherRegion = mxRecords.find(
    (record) => record.exchange.endsWith(".amazonses.com") && record.exchange !== expectedMx,
  );

  const sendCnameValue = firstCname(sendCname);
  const dkimCnameValue = firstCname(dkimCname);
  const sendCnameMatches = Boolean(expectedSendCname) && sendCnameValue === expectedSendCname;
  const dkimCnameMatches = Boolean(expectedDkimCname) && dkimCnameValue === expectedDkimCname;
  const sendCnameStray = Boolean(sendCnameValue) && !sendCnameMatches;
  const dkimCnameStray = Boolean(dkimCnameValue) && !dkimCnameMatches;

  const spfRecords = (sendTxt.value ?? []).filter((value) => /^v=spf1\b/i.test(value.trim()));
  const spfRecord = spfRecords.find((value) => /include:amazonses\.com/i.test(value));

  const dkimRecords = (dkimTxt.value ?? []).filter((value) => /\bp\s*=\s*[A-Za-z0-9+/=]+/.test(value));
  const dkimRecord = dkimRecords.find(
    (value) => value.replace(/[\s\S]*?\bp\s*=\s*/i, "").replace(/\s+/g, "").length >= 100,
  );

  const mxOk = sendCnameMatches || (!sendCnameValue && Boolean(mxMatch));
  const spfOk = sendCnameMatches || (!sendCnameValue && Boolean(spfRecord));
  const dkimOk = dkimCnameMatches || (!dkimCnameValue && Boolean(dkimRecord));

  const mxDetail = sendCnameMatches
    ? `CNAME ${sendCnameValue} (matches Resend -> Records)`
    : sendCnameStray
      ? strayDetail(
          sendCnameValue,
          expectedSendCname,
          "add the MX + SPF TXT pair, or set RESEND_SEND_CNAME_TARGET",
        )
      : mxMatch
        ? `${mxMatch.priority} ${mxMatch.exchange}`
        : mxOtherRegion
          ? `region mismatch: ${mxOtherRegion.exchange} (set RESEND_REGION to its region)`
          : sendMx.error
            ? `query failed (${dnsError(sendMx.error)})`
            : mxRecords.length
              ? mxRecords.map((record) => `${record.priority} ${record.exchange}`).join(", ")
              : "no MX record";

  const spfDetail = sendCnameMatches
    ? `CNAME ${sendCnameValue} (covers MX and SPF)`
    : sendCnameStray
      ? strayDetail(
          sendCnameValue,
          expectedSendCname,
          "add the SPF TXT record, or set RESEND_SEND_CNAME_TARGET",
        )
      : spfRecord
        ? spfRecord
        : spfRecords.length
          ? `unexpected record: ${spfRecords[0]}`
          : sendTxt.error
            ? `query failed (${dnsError(sendTxt.error)})`
            : "no SPF TXT record";

  const dkimDetail = dkimCnameMatches
    ? `CNAME ${dkimCnameValue} (matches Resend -> Records)`
    : dkimCnameStray
      ? strayDetail(
          dkimCnameValue,
          expectedDkimCname,
          "DKIM must be a TXT p= record, or set RESEND_DKIM_CNAME_TARGET",
        )
      : dkimRecord
        ? `${dkimRecord.slice(0, 24)}… (${dkimRecord.length} chars)`
        : dkimTxt.error
          ? `query failed (${dnsError(dkimTxt.error)})`
          : "no DKIM TXT record";

  return {
    ok: mxOk && spfOk && dkimOk,
    mx: { ok: mxOk, detail: mxDetail },
    spf: { ok: spfOk, detail: spfDetail },
    dkim: { ok: dkimOk, detail: dkimDetail },
    spfRecords: spfRecords.length,
    style: {
      send: sendCnameMatches ? "cname" : "mx",
      dkim: dkimCnameMatches ? "cname" : "txt",
    },
  };
}
