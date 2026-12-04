#!/usr/bin/env node
// ── Attach a Claude brain to a running Solomon (subscription path, no paid key) ───────────────────
// The one-command operator path for the subscription login the app advertises:
//
//   1. claude setup-token          # browser login to your Claude account; prints an OAuth token
//   2. node scripts/solomon-attach-brain.mjs   # paste the token when prompted (input is hidden)
//
// This POSTs the token to the LOCAL running server's seal endpoint (/api/frontier-brain/attach),
// which stores it in Solomon's sealed store so resolveClaudeCodeAuth() returns source:'oauth' and
// the frontier / immune live-run can reach the brain. The token is sent ONLY to 127.0.0.1 and is
// never written to disk, argv, or shell history by this script.
//
// Flags:
//   (no flag)     attach — prompt for the token (hidden) or read $SOLOMON_CLAUDE_CODE_TOKEN
//   --status      just print the current brain + egress-consent readiness
//   --detach      remove the sealed subscription token (rotation / revoke)
//
// Env:
//   SOLOMON_BASE_URL   override the base (default http://127.0.0.1:3001)
//   SOLOMON_CLAUDE_CODE_TOKEN   non-interactive token source (skips the prompt)

import { createInterface } from 'node:readline';

const BASE = (process.env.SOLOMON_BASE_URL ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');
const arg = process.argv[2] ?? '';

function printReadiness(body) {
  if (!body || body.ok === false) {
    console.error(`\n✗ ${body?.error ?? 'request failed'}${body?.detail ? ` — ${body.detail}` : ''}`);
    return;
  }
  const b = body.brain ?? {};
  const c = body.consent ?? {};
  const brainLine = b.attached
    ? `attached via ${b.source}${b.hasSubscriptionToken ? ' (sealed subscription token)' : b.hasApiKeyEnv ? ' (ANTHROPIC_API_KEY env)' : ''}`
    : 'NOT attached';
  const consentLine = !c.enforced
    ? 'enforcement OFF (SOLOMON_FRONTIER_CONSENT_REQUIRED=0)'
    : c.granted ? 'granted' : `NOT granted (status: ${c.status})`;
  console.log('\nSolomon brain readiness');
  console.log(`  brain:   ${brainLine}`);
  console.log(`  consent: ${consentLine}`);
  console.log(`  live-run ready: ${body.ready ? 'YES' : 'no'}`);
  if (!body.ready) {
    if (!b.attached) console.log('  → attach a brain: run this script with no flag, or set ANTHROPIC_API_KEY.');
    else if (c.enforced && !c.granted) console.log('  → grant external_llm consent (propose→confirm), or set SOLOMON_FRONTIER_CONSENT_REQUIRED=0 for a one-off.');
  }
}

async function call(path, method, payload) {
  try {
    const res = await fetch(`${BASE}${path}`, method === 'GET'
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch (error) {
    console.error(`\n✗ Could not reach Solomon at ${BASE} — is the server running? (${error.message})`);
    process.exit(1);
  }
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const stdout = process.stdout;
    // Mute echo so the pasted token never appears on screen.
    const origWrite = stdout.write.bind(stdout);
    rl._writeToOutput = (str) => { if (str.includes(question)) origWrite(str); };
    rl.question(question, (answer) => { rl.close(); origWrite('\n'); resolve(answer.trim()); });
  });
}

async function main() {
  if (arg === '--status') {
    const { body } = await call('/api/frontier-brain', 'GET');
    printReadiness(body);
    return;
  }
  if (arg === '--detach') {
    const { body } = await call('/api/frontier-brain/detach', 'POST');
    console.log(body?.removed ? '\n✓ Subscription token detached.' : '\nNo token was attached.');
    printReadiness(body);
    return;
  }

  let token = (process.env.SOLOMON_CLAUDE_CODE_TOKEN ?? '').trim();
  if (!token) {
    console.log('Paste the token printed by `claude setup-token` (input hidden), then press Enter:');
    token = await promptHidden('token> ');
  }
  if (!token) { console.error('✗ No token provided.'); process.exit(1); }

  const { status, body } = await call('/api/frontier-brain/attach', 'POST', { token });
  if (status >= 400 || body?.ok === false) {
    console.error(`\n✗ Attach failed (${status}): ${body?.error ?? 'unknown'}${body?.detail ? ` — ${body.detail}` : ''}`);
    process.exit(1);
  }
  console.log('\n✓ Brain attached.');
  printReadiness(body);
}

main();
