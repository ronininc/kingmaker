#!/usr/bin/env tsx
/**
 * PROOF: generic login-form field detection (S2).
 *
 * Drives server/src/connectors/login-form-detection.ts across the verified cascade
 * with pure DOM-snapshot descriptions (no real browser). Proves:
 *   1. Shopify-style TWO-STEP (email -> next -> password)   -> twoStep:true
 *   2. a bare username + password form                       -> both selectors, twoStep:false
 *   3. an OBFUSCATED (random name/id) form resolved via autocomplete
 *   4. a 2FA OTP field (autocomplete token AND numeric heuristic)
 *   5. an AMBIGUOUS form                                     -> low confidence, null selectors
 *   +  an ARIA accessible-name fallback (layer 2)
 */

import { detectLoginFields, type LoginFieldSnapshot } from '../../server/src/connectors/login-form-detection.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function main(): void {
  console.log('\n============================================================');
  console.log('  SOLOMON LOGIN-FORM FIELD DETECTION SUITE');
  console.log('============================================================\n');

  // 1. Shopify-style two-step: step 1 shows only the identifier (autocomplete=username).
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'email', name: 'account[email]', id: 'account_email', autocomplete: 'username', placeholder: 'Email', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-01 Shopify two-step sets twoStep', r.twoStep === true, `twoStep=${r.twoStep}`);
    check('LFD-01 username located, password absent (step 2 not in DOM)', r.usernameSelector !== null && r.passwordSelector === null, `username=${r.usernameSelector} password=${r.passwordSelector}`);
    check('LFD-01 primary autocomplete method, high confidence', r.method === 'autocomplete' && r.confidence >= 0.8, `method=${r.method} conf=${r.confidence}`);
  }

  // 2. A bare username + password form (no autocomplete tokens; clean ids).
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'username', id: 'username', placeholder: 'Username', visible: true },
      { type: 'password', name: 'password', id: 'password', placeholder: 'Password', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-02 bare form resolves both fields', r.usernameSelector === '#username' && r.passwordSelector === '#password', `username=${r.usernameSelector} password=${r.passwordSelector}`);
    check('LFD-02 single-step, confident', r.twoStep === false && r.confidence >= 0.8, `twoStep=${r.twoStep} conf=${r.confidence}`);
    check('LFD-02 no OTP invented', r.otpSelector === undefined, `otp=${String(r.otpSelector)}`);
  }

  // 3. Obfuscated form: random name/id, but standard autocomplete tokens present.
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'a7f3k9', id: 'x91ffz', autocomplete: 'username', visible: true },
      { type: 'password', name: 'q2m8ee', id: 'zz01af', autocomplete: 'current-password', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check(
      'LFD-03 obfuscated resolved via autocomplete selectors',
      r.usernameSelector === 'input[autocomplete="username"]' && r.passwordSelector === 'input[autocomplete="current-password"]',
      `username=${r.usernameSelector} password=${r.passwordSelector}`,
    );
    check('LFD-03 high confidence, single-step', r.method === 'autocomplete' && r.confidence >= 0.9 && r.twoStep === false, `method=${r.method} conf=${r.confidence} twoStep=${r.twoStep}`);
  }

  // 4a. 2FA OTP via autocomplete=one-time-code.
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'otp', id: 'otp-code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 6, visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-04a OTP token located', r.otpSelector === 'input[autocomplete="one-time-code"]', `otp=${String(r.otpSelector)}`);
    check('LFD-04a OTP does not fabricate username/password', r.usernameSelector === null && r.passwordSelector === null, `username=${r.usernameSelector} password=${r.passwordSelector}`);
    check('LFD-04a OTP confident', r.method === 'autocomplete' && r.confidence >= 0.8, `method=${r.method} conf=${r.confidence}`);
  }

  // 4b. 2FA OTP via numeric + short maxlength + code-ish label (no token).
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'tel', name: 'verification_code', id: 'vcode', inputmode: 'numeric', maxlength: 6, placeholder: 'Enter code', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-04b OTP heuristic located', r.otpSelector === '#vcode', `otp=${String(r.otpSelector)}`);
    check('LFD-04b OTP heuristic method', r.method === 'heuristic' && r.confidence > 0.5, `method=${r.method} conf=${r.confidence}`);
  }

  // 5. Ambiguous form: two generic text inputs, no password, no tokens, no labels.
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'field_a', id: 'field_a', visible: true },
      { type: 'text', name: 'field_b', id: 'field_b', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-05 ambiguous fails closed (null selectors)', r.usernameSelector === null && r.passwordSelector === null, `username=${r.usernameSelector} password=${r.passwordSelector}`);
    check('LFD-05 ambiguous low confidence + none method', r.method === 'none' && r.confidence < 0.5, `method=${r.method} conf=${r.confidence}`);
  }

  // 6. ARIA accessible-name fallback (layer 2): no token, no password anchor, aria says email.
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'j_id0', id: 'j_id0', ariaLabel: 'Email address', visible: true },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-06 ARIA accessible-name resolves username', r.usernameSelector === '#j_id0' && r.method === 'aria', `username=${r.usernameSelector} method=${r.method}`);
    check('LFD-06 ARIA-only form is two-step', r.twoStep === true, `twoStep=${r.twoStep}`);
  }

  // 7. Hidden fields are never selected (a hidden honeypot password must not win).
  {
    const inputs: LoginFieldSnapshot[] = [
      { type: 'text', name: 'user', id: 'user', autocomplete: 'username', visible: true },
      { type: 'password', name: 'trap', id: 'trap', visible: false },
    ];
    const r = detectLoginFields(inputs);
    check('LFD-07 hidden password ignored -> two-step', r.passwordSelector === null && r.twoStep === true, `password=${r.passwordSelector} twoStep=${r.twoStep}`);
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  LOGIN-FORM DETECTION: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main();
