#!/usr/bin/env node
// Fixture check for the Resend DNS gate in auth-email-dns.mjs.
//
//   npm run check:auth-email-dns
//
// tests/auth-email-dns-gate.test.ts runs this same script inside `npm test`,
// so CI covers the gate; the alias above reruns it alone.

import assert from "node:assert/strict";
import { evaluateDns } from "./auth-email-dns.mjs";

const DOMAIN = "auth.example.com";
const MX = { value: [{ priority: 10, exchange: "feedback-smtp.us-east-1.amazonses.com" }], error: null };
const SPF = { value: ["v=spf1 include:amazonses.com ~all"], error: null };
const DKIM = { value: [`p=${"A".repeat(120)}`], error: null };
const NONE = { value: [], error: Object.assign(new Error("ENODATA"), { code: "ENODATA" }) };

const SEND_CNAME = `send.${DOMAIN}.resend.com`;
const DKIM_CNAME = `resend.${DOMAIN}.resend-dns.com`;

function baseAnswers(overrides = {}) {
  return {
    sendMx: NONE,
    sendTxt: NONE,
    sendCname: NONE,
    dkimTxt: NONE,
    dkimCname: NONE,
    ...overrides,
  };
}

const cases = [
  {
    name: "canonical MX + SPF TXT + DKIM TXT passes",
    answers: baseAnswers({ sendMx: MX, sendTxt: SPF, dkimTxt: DKIM }),
    verify(state) {
      assert.equal(state.ok, true);
      assert.deepEqual([state.mx.ok, state.spf.ok, state.dkim.ok], [true, true, true]);
      assert.deepEqual(state.style, { send: "mx", dkim: "txt" });
    },
  },
  {
    name: "CNAME targets from the Records tab pass",
    targets: { send: SEND_CNAME, dkim: DKIM_CNAME },
    answers: baseAnswers({
      // DNS answers may be uppercase or carry a trailing dot.
      sendCname: { value: [`${SEND_CNAME.toUpperCase()}.`], error: null },
      dkimCname: { value: [DKIM_CNAME], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, true);
      assert.deepEqual(state.style, { send: "cname", dkim: "cname" });
      assert.match(state.mx.detail, /matches/);
    },
  },
  {
    name: "canonical send + matching DKIM CNAME passes",
    targets: { dkim: DKIM_CNAME },
    answers: baseAnswers({
      sendMx: MX,
      sendTxt: SPF,
      dkimCname: { value: [DKIM_CNAME], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, true);
      assert.deepEqual(state.style, { send: "mx", dkim: "cname" });
    },
  },
  {
    name: "canonical records still pass when CNAME targets are configured",
    targets: { send: SEND_CNAME, dkim: DKIM_CNAME },
    answers: baseAnswers({ sendMx: MX, sendTxt: SPF, dkimTxt: DKIM }),
    verify(state) {
      assert.equal(state.ok, true);
    },
  },
  {
    name: "stray CNAME at send is rejected with no target configured",
    answers: baseAnswers({
      sendCname: { value: ["u161779.wl030.sendgrid.net"], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, false);
      assert.equal(state.mx.ok, false);
      assert.equal(state.spf.ok, false);
      assert.match(state.mx.detail, /rejected/);
    },
  },
  {
    name: "send CNAME that differs from the Records tab target is rejected",
    targets: { send: SEND_CNAME, dkim: DKIM_CNAME },
    answers: baseAnswers({
      sendCname: { value: ["stray.sendgrid.net"], error: null },
      dkimCname: { value: [DKIM_CNAME], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, false);
      assert.equal(state.mx.ok, false);
      assert.match(state.mx.detail, /rejected/);
      assert.ok(state.mx.detail.includes(SEND_CNAME));
    },
  },
  {
    name: "matching send CNAME but stray DKIM CNAME is rejected",
    targets: { send: SEND_CNAME, dkim: DKIM_CNAME },
    answers: baseAnswers({
      sendCname: { value: [SEND_CNAME], error: null },
      dkimCname: { value: ["dkim.stray.example"], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, false);
      assert.equal(state.dkim.ok, false);
      assert.match(state.dkim.detail, /rejected/);
    },
  },
  {
    name: "DKIM CNAME is rejected when no target is configured",
    answers: baseAnswers({
      sendMx: MX,
      sendTxt: SPF,
      dkimCname: { value: [DKIM_CNAME], error: null },
    }),
    verify(state) {
      assert.equal(state.ok, false);
      assert.equal(state.dkim.ok, false);
    },
  },
];

let failures = 0;
for (const { name, targets = {}, answers, verify } of cases) {
  try {
    const state = evaluateDns({
      expectedMx: "feedback-smtp.us-east-1.amazonses.com",
      expectedSendCname: targets.send ?? "",
      expectedDkimCname: targets.dkim ?? "",
      answers,
    });
    verify(state);
    console.log(`   OK   ${name}`);
  } catch (error) {
    failures += 1;
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    console.error(`   FAIL ${name}`);
    console.error(`        ${message}`);
  }
}

if (failures) {
  console.error(`\nFAIL ${failures} of ${cases.length} DNS gate fixtures`);
  process.exit(1);
}
console.log(`\nOK ${cases.length} DNS gate fixtures`);
