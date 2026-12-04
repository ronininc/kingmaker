/**
 * GENERIC LOGIN-FORM FIELD DETECTION (S2)
 * =======================================
 *
 * Deterministic, browser-free, unit-testable location of the username / password /
 * 2FA fields inside an ARBITRARY login form, with NO hand-written per-site selectors.
 *
 * WHY THIS EXISTS
 * ---------------
 * The universal connector drives a governed browser to log the operator into any
 * site. To do that it must find the identifier, password and one-time-code inputs
 * on a page it has never seen. Hard-coding selectors per site does not scale and is
 * exactly what the sovereign-augmentation doctrine forbids. This module takes a plain
 * DESCRIPTION of the page's inputs (a DOM snapshot serialised to data — so the pure
 * logic can be proven with zero real browser) and returns robust CSS selectors plus
 * an honest confidence and method.
 *
 * DESIGN CONSTRAINTS
 * ------------------
 *  - NO machine learning. Every decision is a transparent, auditable rule so the
 *    result fits the governed lane and can be replayed deterministically.
 *  - FAIL CLOSED. When the form is ambiguous the selectors come back null with a low
 *    confidence. The module NEVER guesses wildly — a wrong username/password target
 *    is worse than admitting we could not tell.
 *  - Selectors are built from the most STABLE attribute available (semantic
 *    `autocomplete` first, then a clean `id`, then `name`), so an obfuscated form
 *    whose `name`/`id` are randomised per load is still resolved via `autocomplete`.
 *
 * THE LAYERED CASCADE (first match wins, strongest layer reported)
 * ---------------------------------------------------------------
 *  1. autocomplete + input-type (PRIMARY):
 *       - `input[autocomplete=username]`            -> username
 *       - `input[type=email]`                       -> username
 *       - `input[type=password]`                    -> password anchor; the nearest
 *         PRECEDING visible text/email/tel input is the username
 *       - `input[autocomplete=current-password]`    -> password (login, not sign-up)
 *       - `input[autocomplete=one-time-code]`       -> 2FA OTP (often inputmode=numeric
 *         + short maxlength)
 *  2. ARIA / role fallback:
 *       - a textbox whose accessible-name matches /email|user|login|account/i -> username
 *       - password still identified by input[type=password]
 *  3. Chromium-style autofill heuristics (multilingual regex over
 *     name/id/placeholder/nearby-label text) classifying username / password / otp.
 */

/** A single input as seen in a DOM snapshot. No live browser is required. */
export interface LoginFieldSnapshot {
  /** The input's `type` (e.g. 'text', 'email', 'password', 'tel', 'number'). */
  type: string;
  name?: string;
  id?: string;
  /** The `autocomplete` token, e.g. 'username', 'current-password', 'one-time-code'. */
  autocomplete?: string;
  placeholder?: string;
  /** Accessible name (aria-label, or an associated <label> resolved by the caller). */
  ariaLabel?: string;
  /** The `inputmode` hint, e.g. 'numeric' (a common OTP signal). */
  inputmode?: string;
  /** The `maxlength` attribute; short values (<= 8) are a common OTP signal. */
  maxlength?: number;
  /** Whether the field is currently visible. Hidden fields are never selected. */
  visible: boolean;
}

/** Which layer of the cascade produced the result. 'none' = fail-closed. */
export type LoginDetectionMethod = 'autocomplete' | 'aria' | 'heuristic' | 'none';

export interface LoginFieldDetection {
  /** CSS selector for the username / identifier field, or null when undetermined. */
  usernameSelector: string | null;
  /** CSS selector for the password field, or null (e.g. step 1 of a two-step form). */
  passwordSelector: string | null;
  /** CSS selector for the 2FA one-time-code field. Present only when an OTP field was found. */
  otpSelector?: string | null;
  /** The strongest layer that contributed to the result. */
  method: LoginDetectionMethod;
  /** 0..1, limited by the weakest resolved signal. Low + null selectors when unsure. */
  confidence: number;
  /**
   * True for identifier-first flows (Shopify / Google style): a username field is
   * present but no usable password field is (yet) in the snapshot, so the caller must
   * submit the identifier, wait for step 2, then re-run detection for the password.
   */
  twoStep: boolean;
}

// ---------------------------------------------------------------------------
// Recognised autocomplete tokens (WHATWG autofill field names).
// ---------------------------------------------------------------------------
const AC_USERNAME = 'username';
const AC_CURRENT_PASSWORD = 'current-password';
const AC_NEW_PASSWORD = 'new-password';
const AC_ONE_TIME_CODE = 'one-time-code';

/** Semantic autocomplete tokens we will build a selector on directly. */
const SELECTOR_AUTOCOMPLETE_TOKENS = new Set<string>([
  AC_USERNAME,
  AC_CURRENT_PASSWORD,
  AC_NEW_PASSWORD,
  AC_ONE_TIME_CODE,
  'email',
]);

// ---------------------------------------------------------------------------
// Multilingual heuristic patterns (a compact subset of Chromium's BSD-licensed
// autofill regexes: English plus several common languages). ASCII-safe; matched
// case-insensitively against name/id/placeholder/aria text.
// ---------------------------------------------------------------------------
const USERNAME_RE = /(?:user|login|log-in|signin|sign-in|email|e-mail|account|benutzer|anmeld|usuario|correo|utilisateur|identifiant|courriel|nome?utente|gebruiker|uzytkownik|логин|пользовател|почт|用户|帳號|帳户|邮箱|信箱|ログイン|ユーザ)/i;
const PASSWORD_RE = /(?:pass|pwd|passwd|passwort|kennwort|contrase|mot-?de-?passe|senha|wachtwoord|haslo|пароль|密码|密碼|パスワード)/i;
const OTP_RE = /(?:otp|one-?time|1-?time|2fa|mfa|two-?factor|two-?step|verif|auth(?:enticat)?-?code|security-?code|sms-?code|passcode|pass-?code|einmal|token|totp|code)/i;

/** Text-like input types that can hold a username / identifier. */
const IDENTIFIER_TYPES = new Set<string>(['text', 'email', 'tel', '']);
/** Types an OTP box commonly uses. */
const OTP_TYPES = new Set<string>(['text', 'tel', 'number', '']);

interface Prepared {
  field: LoginFieldSnapshot;
  index: number;
  type: string;
  autocomplete: string;
  haystack: string;
}

function norm(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function prepare(inputs: readonly LoginFieldSnapshot[]): Prepared[] {
  return inputs.map((field, index) => ({
    field,
    index,
    type: norm(field.type) || 'text',
    autocomplete: norm(field.autocomplete),
    // Text pool the heuristic layer scans. aria/placeholder included for label text.
    haystack: [field.name, field.id, field.placeholder, field.ariaLabel].map(norm).join(' '),
  }));
}

// ---------------------------------------------------------------------------
// Selector construction — prefer the most stable / semantic attribute available.
// ---------------------------------------------------------------------------
function escapeAttr(value: string): string {
  return value.replace(/(["\\])/g, '\\$1');
}

function isCleanIdent(value: string): boolean {
  return /^[A-Za-z_][\w-]*$/.test(value);
}

/**
 * Build a robust CSS selector for a matched field. `autocompleteToken` is the token
 * that classified it (when any); a recognised token yields the most stable selector
 * and is what lets obfuscated forms — random name/id per load — still be targeted.
 */
function buildSelector(field: LoginFieldSnapshot, type: string, autocompleteToken?: string): string {
  const ac = norm(field.autocomplete);
  // 1. Semantic autocomplete token: survives randomised name/id (obfuscated forms).
  if (autocompleteToken && ac && ac === autocompleteToken && SELECTOR_AUTOCOMPLETE_TOKENS.has(ac)) {
    return `input[autocomplete="${escapeAttr(ac)}"]`;
  }
  if (ac && SELECTOR_AUTOCOMPLETE_TOKENS.has(ac)) {
    return `input[autocomplete="${escapeAttr(ac)}"]`;
  }
  // 2. A clean, human-authored id.
  if (field.id && isCleanIdent(field.id)) {
    return `#${field.id}`;
  }
  // 3. A name attribute.
  if (field.name) {
    return `input[name="${escapeAttr(field.name)}"]`;
  }
  // 4. Any id (even if it needs escaping).
  if (field.id) {
    return `input[id="${escapeAttr(field.id)}"]`;
  }
  // 5. Last resort: the input type. Least specific, but honest.
  return `input[type="${escapeAttr(type)}"]`;
}

// ---------------------------------------------------------------------------
// Per-field per-signal confidence (documented, deterministic).
// ---------------------------------------------------------------------------
const CONF = {
  primaryToken: 0.92, // explicit autocomplete token or type=email
  passwordType: 0.85, // a bare input[type=password] (unambiguous element)
  passwordToken: 0.94, // input[type=password][autocomplete=current-password]
  anchor: 0.8, // username = nearest preceding text input to a password anchor
  otpToken: 0.9, // autocomplete=one-time-code
  otpHeuristic: 0.62, // numeric + short maxlength + otp-ish label
  aria: 0.68, // accessible-name match
  heuristic: 0.55, // name/id/placeholder regex match
  pairBonus: 0.05, // both username AND password resolved
} as const;

const MethodRank: Record<Exclude<LoginDetectionMethod, 'none'>, number> = {
  autocomplete: 3,
  aria: 2,
  heuristic: 1,
};

function strongerMethod(a: LoginDetectionMethod, b: LoginDetectionMethod): LoginDetectionMethod {
  if (a === 'none') return b;
  if (b === 'none') return a;
  return MethodRank[a] >= MethodRank[b] ? a : b;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

interface Resolved {
  selector: string;
  confidence: number;
  method: LoginDetectionMethod;
}

// ---------------------------------------------------------------------------
// PASSWORD detection. A login password is input[type=password] whose autocomplete
// is NOT 'new-password' (that is a sign-up / change-password field, not a login).
// ---------------------------------------------------------------------------
function detectPassword(fields: Prepared[]): { resolved: Resolved | null; sawNewPassword: boolean } {
  const passwords = fields.filter((f) => f.type === 'password' && f.field.visible);
  let sawNewPassword = false;
  const loginCandidates: Prepared[] = [];
  for (const p of passwords) {
    if (p.autocomplete === AC_NEW_PASSWORD) {
      sawNewPassword = true;
      continue;
    }
    loginCandidates.push(p);
  }
  if (loginCandidates.length === 0) return { resolved: null, sawNewPassword };

  // Prefer an explicit current-password, else the first plain password field.
  const current = loginCandidates.find((p) => p.autocomplete === AC_CURRENT_PASSWORD);
  const chosen = current ?? loginCandidates[0];
  if (!chosen) return { resolved: null, sawNewPassword };
  const token = chosen.autocomplete === AC_CURRENT_PASSWORD ? AC_CURRENT_PASSWORD : undefined;
  return {
    resolved: {
      selector: buildSelector(chosen.field, chosen.type, token),
      confidence: token ? CONF.passwordToken : CONF.passwordType,
      method: 'autocomplete',
    },
    sawNewPassword,
  };
}

// ---------------------------------------------------------------------------
// USERNAME detection, layered.
// ---------------------------------------------------------------------------
function detectUsername(fields: Prepared[], passwordIndex: number | null): Resolved | null {
  const visible = fields.filter((f) => f.field.visible);

  // Layer 1a: explicit autocomplete=username.
  const byAutocomplete = visible.find((f) => f.autocomplete === AC_USERNAME);
  if (byAutocomplete) {
    return { selector: buildSelector(byAutocomplete.field, byAutocomplete.type, AC_USERNAME), confidence: CONF.primaryToken, method: 'autocomplete' };
  }

  // Layer 1b: an email input is, by type, an identifier.
  const byEmailType = visible.find((f) => f.type === 'email');
  if (byEmailType) {
    return { selector: buildSelector(byEmailType.field, byEmailType.type), confidence: CONF.primaryToken, method: 'autocomplete' };
  }

  // Layer 1c: input-type anchoring — the nearest PRECEDING visible identifier-typed
  // input before the password anchor is the username.
  if (passwordIndex !== null) {
    const anchor = [...visible]
      .filter((f) => f.index < passwordIndex && IDENTIFIER_TYPES.has(f.type))
      .sort((a, b) => b.index - a.index)[0];
    if (anchor) {
      return { selector: buildSelector(anchor.field, anchor.type), confidence: CONF.anchor, method: 'autocomplete' };
    }
  }

  // Layer 2: ARIA / role fallback — a textbox whose accessible-name reads like an identifier.
  const byAria = visible.find((f) => IDENTIFIER_TYPES.has(f.type) && norm(f.field.ariaLabel).length > 0 && USERNAME_RE.test(norm(f.field.ariaLabel)));
  if (byAria) {
    return { selector: buildSelector(byAria.field, byAria.type), confidence: CONF.aria, method: 'aria' };
  }

  // Layer 3: Chromium-style heuristic over name/id/placeholder/label.
  const byHeuristic = visible.find((f) => IDENTIFIER_TYPES.has(f.type) && f.type !== 'password' && USERNAME_RE.test(f.haystack));
  if (byHeuristic) {
    return { selector: buildSelector(byHeuristic.field, byHeuristic.type), confidence: CONF.heuristic, method: 'heuristic' };
  }

  return null;
}

// ---------------------------------------------------------------------------
// OTP / 2FA detection.
// ---------------------------------------------------------------------------
function detectOtp(fields: Prepared[]): Resolved | null {
  const visible = fields.filter((f) => f.field.visible && f.type !== 'password');

  // Definitive: autocomplete=one-time-code.
  const byToken = visible.find((f) => f.autocomplete === AC_ONE_TIME_CODE);
  if (byToken) {
    return { selector: buildSelector(byToken.field, byToken.type, AC_ONE_TIME_CODE), confidence: CONF.otpToken, method: 'autocomplete' };
  }

  // Heuristic: a short, numeric-ish box whose label reads like a verification code.
  const byHeuristic = visible.find((f) => {
    if (!OTP_TYPES.has(f.type)) return false;
    const numeric = norm(f.field.inputmode) === 'numeric' || f.type === 'tel' || f.type === 'number';
    const short = typeof f.field.maxlength === 'number' && f.field.maxlength > 0 && f.field.maxlength <= 8;
    return numeric && short && OTP_RE.test(f.haystack);
  });
  if (byHeuristic) {
    return { selector: buildSelector(byHeuristic.field, byHeuristic.type), confidence: CONF.otpHeuristic, method: 'heuristic' };
  }

  return null;
}

/**
 * Locate the username / password / OTP fields in a login form described by `inputs`.
 * Pure and deterministic: the same snapshot always yields the same result. Fails
 * closed (null selectors + low confidence) whenever the form is ambiguous.
 */
export function detectLoginFields(inputs: readonly LoginFieldSnapshot[]): LoginFieldDetection {
  const fields = prepare(Array.isArray(inputs) ? inputs : []);

  const { resolved: password, sawNewPassword } = detectPassword(fields);
  const passwordIndex = password ? indexOfSelector(fields, password.selector) : null;
  const username = detectUsername(fields, passwordIndex);
  const otp = detectOtp(fields);

  // Nothing usable resolved -> honest 'none'.
  if (!username && !password && !otp) {
    return { usernameSelector: null, passwordSelector: null, method: 'none', confidence: 0.1, twoStep: false };
  }

  // A username present with NO login password is an identifier-first (two-step) flow.
  const twoStep = Boolean(username) && !password;

  // Method = the strongest layer that contributed across the resolved fields.
  let method: LoginDetectionMethod = 'none';
  const contributing: number[] = [];
  if (username) {
    method = strongerMethod(method, username.method);
    contributing.push(username.confidence);
  }
  if (password) {
    method = strongerMethod(method, password.method);
    contributing.push(password.confidence);
  }
  if (otp && !username && !password) {
    // OTP-only step (e.g. a standalone 2FA screen): let it drive the method too.
    method = strongerMethod(method, otp.method);
    contributing.push(otp.confidence);
  }

  // Confidence is limited by the WEAKEST resolved signal (honest lower bound), with a
  // small bonus when a full username+password pair is in hand.
  let confidence = contributing.length > 0 ? Math.min(...contributing) : 0.1;
  if (username && password) confidence += CONF.pairBonus;

  // A visible sign-up signal (new-password) with no login password means we cannot
  // safely tell a login from a registration form -> pull the confidence down and do
  // not claim a two-step login.
  const registrationAmbiguity = sawNewPassword && !password;
  if (registrationAmbiguity) {
    confidence = Math.min(confidence, 0.35);
  }

  const result: LoginFieldDetection = {
    usernameSelector: registrationAmbiguity ? null : username?.selector ?? null,
    passwordSelector: password?.selector ?? null,
    method: registrationAmbiguity && !otp ? 'none' : method,
    confidence: round(Math.max(0, Math.min(1, confidence))),
    twoStep: registrationAmbiguity ? false : twoStep,
  };
  if (otp) result.otpSelector = otp.selector;
  return result;
}

/**
 * Recover a prepared field's index from the selector we built for it, so username
 * anchoring can compare positions. Falls back to the first password field.
 */
function indexOfSelector(fields: Prepared[], selector: string): number | null {
  const passwordFields = fields.filter((f) => f.type === 'password' && f.field.visible);
  for (const f of passwordFields) {
    if (buildSelector(f.field, f.type, f.autocomplete === AC_CURRENT_PASSWORD ? AC_CURRENT_PASSWORD : undefined) === selector) {
      return f.index;
    }
  }
  return passwordFields.length > 0 ? (passwordFields[0]?.index ?? null) : null;
}
