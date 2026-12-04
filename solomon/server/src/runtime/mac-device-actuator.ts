// MAC DEVICE ACTUATOR — increment 5 of the device-orchestration loop.
//
// A concrete DeviceActuator that drives Apple Messages (iMessage + SMS) on the operator's Mac, under the
// same propose→confirm→execute gate the executor enforces. Grounded design decision (macOS Sonoma/Sequoia/
// Tahoe): the Messages object-model `send` verb is unreliable (it silently fails for a never-before-
// messaged recipient), so SEND is DECOUPLED from PROOF-OF-SEND:
//   • navigate()  opens/focuses the recipient thread via the imessage://|sms:// URL scheme — NO send.
//   • typeDraft() stages a VISIBLE-BUT-UNSENT draft by focusing the compose field and PASTING the body
//                 (the untrusted body travels via the clipboard set from ARGV — never interpolated — and a
//                 real Cmd-V fires the change events that enable Send, which a bare AXValue set does not),
//                 then READS IT BACK to confirm the draft is really sitting there before the evidence
//                 square is shown, and restores the operator's clipboard.
//   • commit()    records a chat.db ROWID baseline, re-focuses the compose field, issues the send as a
//                 single `key code 36` (Return) carrying ZERO untrusted input, then polls chat.db and marks
//                 landed=true ONLY when a NEW outgoing row appears to the right handle with error=0,
//                 is_sent=1, AND a body that corroborates the drafted message. The osascript exit code is
//                 NEVER trusted. No corroborated row → honest UNVERIFIED. commit is at-most-once per draft.
//
// Every OS call goes through one injected ExecRunner (real impl = node execFile, NO shell), so a mock
// proves control flow + the exact generated argv deterministically with zero real sends — the same way
// the sibling BrowserDeviceActuator proved itself against a data: URL. I never type an Apple ID
// password / enters payment / solves a CAPTCHA — a Messages send needs none; a signed-out state fails
// closed and hands back to the operator.
//
// LIVE-SMOKE TUNING (needs the operator's Mac + Accessibility/Automation/Full Disk Access): the compose
// text-area locator (COMPOSE_LOCATOR) and the attributedBody→UTF-8 corroboration are the two behaviours
// to confirm on real hardware; both fail CLOSED (report UNVERIFIED) if the guess is off, never open.

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { getEvidenceScreenshotsDir } from '../utils/runtime-paths.js';
import { canonicalHandle, handlesMatch, normHandle } from './handle-normalization.js';
import type { DeviceActuator, DeviceActuatorScreenshot } from './device-action-executor.js';
import type { DeviceActionStep } from './device-action-governance.js';

export interface ExecResult { code: number; stdout: string; stderr: string }
export interface ExecRunner { run(file: string, args: string[], opts?: { timeoutMs?: number }): Promise<ExecResult> }

/** The real runner: execFile (NOT exec) so no shell parses the args — shell metacharacters are inert. */
export const execFileRunner: ExecRunner = {
  run(file, args, opts) {
    return new Promise<ExecResult>((resolve) => {
      execFile(file, args, { timeout: opts?.timeoutMs ?? 15_000, maxBuffer: 8 << 20, windowsHide: true }, (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : (err ? 1 : 0);
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      });
    });
  },
};

export type MacMessageService = 'imessage' | 'sms';
export interface CommitResult { landed: boolean; landedUrl?: string; detail: string }

export interface MacDeviceActuatorOptions {
  /** The recipient HANDLE — a phone number or email. A display name must be resolved to a handle first. */
  recipient: string;
  /** iMessage (default) or SMS. An email recipient forces iMessage (SMS to an email is impossible). */
  service?: MacMessageService;
  /** Injected for tests; defaults to the real execFile runner. */
  runner?: ExecRunner;
  timeoutMs?: number;
  /** chat.db verify polling (delivery is async). */
  pollAttempts?: number;
  pollIntervalMs?: number;
  /** Injectable so tests don't actually wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Override the chat.db path (tests / non-default homes). */
  chatDbPath?: string;
}

interface ChatDbRow {
  ROWID?: number; is_from_me?: number; is_sent?: number; error?: number;
  service?: string; body?: string; textcol?: string; date_delivered?: number; handle?: string;
}

// The single, tunable compose-field locator (a CONSTANT — never carries untrusted input). `last text area`
// targets the bottom compose box; `entire contents` is the robust-but-slow discovery walk (the #1
// live-smoke tuning point — a bounded path is faster once the real AX tree is known).
const COMPOSE_LOCATOR = 'last text area of (entire contents of window 1)';

/** Does a chat.db row's body corroborate the drafted message? Prefer the plain `text` column (older
 *  macOS); else the UTF-8 bytes of the draft must appear in the hex(attributedBody) typedstream blob
 *  (Ventura+). Empty draft → nothing to corroborate (vacuously true). */
function bodyCorroborates(row: ChatDbRow, draft: string): boolean {
  const d = draft.trim();
  if (!d) return true;
  const textCol = String(row.textcol ?? '');
  if (textCol && textCol.includes(d)) return true;
  const bodyHex = String(row.body ?? '').toLowerCase();
  return bodyHex.length > 0 && bodyHex.includes(Buffer.from(d, 'utf8').toString('hex').toLowerCase());
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0; let i = haystack.indexOf(needle);
  while (i !== -1) { count += 1; i = haystack.indexOf(needle, i + needle.length); }
  return count;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isTransientDbError = (stderr: string) => /locked|busy|unable to open|disk i\/o|no such|temporarily/i.test(stderr) && !/not permitted|denied|authoriz/i.test(stderr);

export class MacDeviceActuator implements DeviceActuator {
  private readonly runner: ExecRunner;
  private readonly recipient: string;
  private readonly service: MacMessageService;
  private readonly timeoutMs: number;
  private readonly pollAttempts: number;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly chatDbPath: string;
  private readonly canonical: { handle: string; kind: 'phone' | 'email' } | null;
  private lastDraft = '';
  // Idempotency: once a send is issued for the current staged draft, never re-issue it (double-send guard).
  private sentForDraft: string | null = null;
  private sentResult: CommitResult | null = null;

  constructor(opts: MacDeviceActuatorOptions) {
    this.runner = opts.runner ?? execFileRunner;
    this.recipient = String(opts.recipient ?? '').trim();
    this.canonical = canonicalHandle(this.recipient);
    const wanted = opts.service ?? 'imessage';
    // An email handle is iMessage-only — but only auto-select iMessage when the caller did NOT explicitly
    // ask for SMS. If SMS was explicitly requested for an email handle, keep 'sms' so requireHandle() fails
    // CLOSED (MAC_ACTUATOR_UNREACHABLE) instead of silently sending on a channel the operator never approved.
    this.service = this.canonical?.kind === 'email' && wanted !== 'sms' ? 'imessage' : wanted;
    this.timeoutMs = Math.max(2_000, Math.min(opts.timeoutMs ?? 15_000, 120_000));
    this.pollAttempts = Math.max(1, Math.min(opts.pollAttempts ?? 10, 40));
    this.pollIntervalMs = Math.max(50, Math.min(opts.pollIntervalMs ?? 500, 5_000));
    this.sleep = opts.sleep ?? realSleep;
    this.chatDbPath = opts.chatDbPath ?? join(homedir(), 'Library', 'Messages', 'chat.db');
  }

  private requireHandle(): string {
    if (!this.canonical) throw new Error(`MAC_ACTUATOR_INVALID_RECIPIENT: "${this.recipient}" is not a phone or email handle — resolve the display name to a handle (contacts/CRM) before sending.`);
    if (this.service === 'sms' && this.canonical.kind === 'email') throw new Error('MAC_ACTUATOR_UNREACHABLE: cannot SMS an email address.');
    return this.canonical.handle;
  }

  private get dbUri(): string { return `file:${this.chatDbPath}?mode=ro`; } // mode=ro honors the live -wal (immutable=1 would hide fresh rows)

  /** Open/focus the recipient thread via the URL scheme. No send. Handle travels as trailing argv. */
  async navigate(_target?: string): Promise<void> {
    const handle = this.requireHandle();
    const scheme = this.service === 'sms' ? 'sms://' : 'imessage://'; // constant, not untrusted
    const r = await this.runner.run('osascript', [
      '-e', 'on run argv',
      '-e', 'tell application "Messages" to activate',
      '-e', `open location ("${scheme}" & item 1 of argv)`,
      '-e', 'end run', '--', handle,
    ], { timeoutMs: this.timeoutMs });
    if (r.code !== 0) throw new Error(`MAC_ACTUATOR_NAVIGATE_FAILED: ${r.stderr.trim() || `osascript exit ${r.code}`}`);
  }

  /** Read-only observation — a chat.db tail (includes hex(attributedBody) so it isn't empty on Ventura+). */
  async read(_target?: string): Promise<string> {
    const r = await this.runner.run('sqlite3', ['-readonly', this.dbUri,
      "SELECT is_from_me, COALESCE(text,''), hex(attributedBody) FROM message ORDER BY ROWID DESC LIMIT 10;"], { timeoutMs: this.timeoutMs });
    return r.code === 0 ? r.stdout.trim() : '';
  }

  /** Stage a VISIBLE-BUT-UNSENT draft: focus the compose field and PASTE the body (set from argv via the
   *  clipboard, so a real Cmd-V fires the change events that enable Send). Never presses Return. Reads the
   *  field back to confirm, restores the operator's clipboard, and resets the double-send guard. */
  async typeDraft(_target: string, text: string): Promise<void> {
    const body = String(text ?? '');

    // PRE-READ the compose field: never touch an unsent draft the operator already typed. Cmd-V APPENDS to
    // the field, so pasting into an occupied box would corrupt their text (and only trip the readback AFTER
    // the damage). Refuse an occupied field outright — their draft is left exactly as it was.
    const prior = await this.runner.run('osascript', [
      '-e', '-- preread active compose field',
      '-e', 'tell application "System Events" to tell process "Messages"',
      '-e', `get value of (${COMPOSE_LOCATOR})`,
      '-e', 'end tell',
    ], { timeoutMs: this.timeoutMs });
    const priorValue = prior.code === 0 ? prior.stdout.trim() : '';
    if (priorValue) {
      // The confirmed-send path builds a FRESH actuator and replays the whole action, but the approved
      // message was already staged into the compose field during the preview drive. If the field ALREADY
      // holds exactly this message, it is our own staged draft — verify and REUSE it (re-arm the send
      // guard) instead of refusing the only path that carries live evidence. Any OTHER text is the
      // operator's own unsent draft and is still protected: refuse rather than append to / overwrite it.
      if (priorValue === body.trim()) {
        this.lastDraft = body;
        this.sentForDraft = null; // the reused draft re-arms the send
        this.sentResult = null;
        return;
      }
      throw new Error(`MAC_ACTUATOR_DRAFT_FIELD_OCCUPIED: the compose field already holds an unsent draft (${JSON.stringify(priorValue.slice(0, 48))}) — refusing to append to or overwrite your text. Clear or send that draft first.`);
    }

    const set = await this.runner.run('osascript', [
      '-e', 'on run argv',
      '-e', 'set theText to item 1 of argv',
      '-e', 'set hadClip to false',
      '-e', 'set savedClip to ""',
      // Capture the operator's clipboard ONLY when it is text. A non-text pasteboard (image/file) makes
      // `the clipboard as text` fail, leaving hadClip=false — so the restore below never clobbers it with "".
      '-e', 'try', '-e', 'set savedClip to (the clipboard as text)', '-e', 'set hadClip to true', '-e', 'end try',
      '-e', 'set the clipboard to theText',
      '-e', 'set pasteErr to ""',
      // Paste inside a guarded block so the clipboard is ALWAYS restored, even if the keystroke throws
      // (an Accessibility error mid-paste must not strand our text in the operator's clipboard).
      '-e', 'try',
      '-e', 'tell application "System Events" to tell process "Messages"',
      '-e', 'set frontmost to true',
      '-e', `set ta to (${COMPOSE_LOCATOR})`,
      '-e', 'set focused of ta to true',
      '-e', 'keystroke "v" using command down',
      '-e', 'end tell',
      '-e', 'on error errMsg',
      '-e', 'set pasteErr to errMsg',
      '-e', 'end try',
      '-e', 'try', '-e', 'if hadClip then set the clipboard to savedClip', '-e', 'end try',
      '-e', 'if pasteErr is not "" then error pasteErr',
      '-e', 'end run', '--', body,
    ], { timeoutMs: this.timeoutMs });
    if (set.code !== 0) throw new Error(`MAC_ACTUATOR_DRAFT_FAILED: ${set.stderr.trim() || `osascript exit ${set.code}`}`);

    // READBACK — prove the draft is really sitting in the field before the evidence square is shown.
    const back = await this.runner.run('osascript', [
      '-e', 'tell application "System Events" to tell process "Messages"',
      '-e', `get value of (${COMPOSE_LOCATOR})`,
      '-e', 'end tell',
    ], { timeoutMs: this.timeoutMs });
    if (back.code !== 0) throw new Error(`MAC_ACTUATOR_DRAFT_READBACK_FAILED: ${back.stderr.trim() || `osascript exit ${back.code}`}`);
    if (back.stdout.trim() !== body.trim()) {
      // The paste did not land cleanly. We started from an empty field (guarded above), so clear it back to
      // that empty pre-state — never leave a partial/garbled draft behind — then fail closed.
      await this.runner.run('osascript', [
        '-e', 'tell application "System Events" to tell process "Messages"',
        '-e', `set value of (${COMPOSE_LOCATOR}) to ""`,
        '-e', 'end tell',
      ], { timeoutMs: this.timeoutMs }).catch(() => undefined);
      throw new Error(`MAC_ACTUATOR_DRAFT_UNCONFIRMED: the compose field shows ${JSON.stringify(back.stdout.trim().slice(0, 48))}, not the drafted message — refusing to offer send on an unverified draft.`);
    }
    this.lastDraft = body;
    this.sentForDraft = null; // a fresh draft re-arms the send
    this.sentResult = null;
  }

  /** Pin the live screen for the evidence square (same contract as the browser actuator). */
  async screenshot(): Promise<DeviceActuatorScreenshot> {
    const dir = getEvidenceScreenshotsDir();
    mkdirSync(dir, { recursive: true });
    const name = `device-action-${createHash('sha256').update(`mac:${this.recipient}:${Date.now()}`).digest('hex').slice(0, 16)}.png`;
    const path = join(dir, name);
    const cap = await this.runner.run('screencapture', ['-x', '-o', path], { timeoutMs: this.timeoutMs }); // -x silent, -o no shadow
    // NEVER return a "pinned" path for a capture that did not happen. screencapture exits nonzero (or writes
    // no file) when Screen Recording permission is absent — throwing here makes the executor record NO live
    // screenshot (it catches and pins null) rather than surface a preview URL for a file that does not exist.
    if (cap.code !== 0 || !existsSync(path)) {
      throw new Error(`MAC_ACTUATOR_SCREENSHOT_FAILED: ${cap.code !== 0 ? `screencapture exit ${cap.code}${cap.stderr.trim() ? `: ${cap.stderr.trim()}` : ''}` : 'screencapture produced no file'} — no live screen captured (grant Screen Recording permission).`);
    }
    return { path, previewUrl: `/evidence-screenshots/${encodeURIComponent(name)}` };
  }

  /** The ACTUAL send. Only ever called after the executor's gate confirmed it. chat.db is the sole arbiter
   *  of landed. At-most-once per staged draft — a repeat call for the same draft returns the prior result
   *  instead of pressing Return again. */
  async commit(_step: DeviceActionStep): Promise<CommitResult> {
    const handle = this.requireHandle();
    if (this.sentForDraft !== null && this.sentForDraft === this.lastDraft && this.sentResult) return this.sentResult;

    // STAGE 1: chat.db ROWID baseline (integer only). Retry a transient WAL/lock error; a real permission
    // denial (no Full Disk Access) or a malformed baseline falls back to the UI-only verify path.
    let base = await this.runner.run('sqlite3', ['-readonly', this.dbUri, 'SELECT IFNULL(MAX(ROWID),0) FROM message;'], { timeoutMs: this.timeoutMs });
    for (let t = 0; base.code !== 0 && isTransientDbError(base.stderr) && t < 3; t += 1) {
      await this.sleep(this.pollIntervalMs);
      base = await this.runner.run('sqlite3', ['-readonly', this.dbUri, 'SELECT IFNULL(MAX(ROWID),0) FROM message;'], { timeoutMs: this.timeoutMs });
    }
    if (base.code !== 0 || !/^\d+$/.test(base.stdout.trim())) return this.commitWithoutDb(); // no FDA / malformed → fail closed off the DB path
    const baseline = parseInt(base.stdout.trim(), 10);

    // STAGE 2: issue the send = re-focus the compose field + a single Return keypress. ZERO untrusted input.
    this.sentForDraft = this.lastDraft; // mark BEFORE the keypress so a re-invoke never double-sends
    const send = await this.issueSend();
    // The osascript exit code is NEVER trusted as proof of anything: a keypress can fire and THEN osascript
    // exit nonzero. So we still run the chat.db verify (the keypress may have landed) and only note the exit.
    const sendWarn = send.code !== 0 ? ` (the send keystroke returned exit ${send.code}${send.stderr.trim() ? `: ${send.stderr.trim()}` : ''})` : '';

    // STAGE 3: chat.db ground-truth verify. Only the integer baseline enters SQL; handle + body matched in TS.
    const sql = `SELECT m.ROWID AS ROWID, m.is_from_me AS is_from_me, m.is_sent AS is_sent, m.error AS error, m.service AS service, hex(m.attributedBody) AS body, COALESCE(m.text,'') AS textcol, m.date_delivered AS date_delivered, h.id AS handle FROM message m JOIN handle h ON h.ROWID = m.handle_id WHERE m.ROWID > ${baseline} AND m.is_from_me = 1 ORDER BY m.ROWID DESC LIMIT 10;`;
    let sawQueued = false; let sawUncorroborated = false;
    for (let attempt = 0; attempt < this.pollAttempts; attempt += 1) {
      const res = await this.runner.run('sqlite3', ['-readonly', '-json', this.dbUri, sql], { timeoutMs: this.timeoutMs });
      if (res.code === 0) {
        let rows: ChatDbRow[] = [];
        try { rows = JSON.parse(res.stdout.trim() || '[]') as ChatDbRow[]; } catch { rows = []; }
        const mine = rows.filter((r) => handlesMatch(String(r.handle ?? ''), handle));
        const failed = mine.find((r) => Number(r.error) !== 0 && bodyCorroborates(r, this.lastDraft));
        if (failed) return this.remember({ landed: false, detail: `Send FAILED: chat.db row ${failed.ROWID} to ${this.recipient} has error ${failed.error} (Not Delivered).` });
        const good = mine.find((r) => Number(r.error) === 0 && Number(r.is_sent) === 1 && bodyCorroborates(r, this.lastDraft));
        if (good) {
          const delivered = Number(good.date_delivered) > 0;
          return this.remember({ landed: true, landedUrl: `chatdb://message/${good.ROWID}`, detail: `Sent via ${good.service ?? this.service}${delivered ? ' (delivered)' : ' (sent)'} to ${this.recipient}; verified by a new outgoing chat.db row (ROWID ${good.ROWID}, error 0, is_sent 1, body matched).` });
        }
        if (mine.some((r) => Number(r.error) === 0 && Number(r.is_sent) !== 1 && bodyCorroborates(r, this.lastDraft))) sawQueued = true;
        if (mine.some((r) => Number(r.error) === 0 && Number(r.is_sent) === 1 && !bodyCorroborates(r, this.lastDraft))) sawUncorroborated = true;
      }
      if (attempt < this.pollAttempts - 1) await this.sleep(this.pollIntervalMs);
    }
    const why = sawQueued ? 'an outgoing row appeared but is_sent=0 (queued — possibly offline)'
      : sawUncorroborated ? 'an outgoing row appeared but its body did not match the drafted message — not attributing it to this send'
        : 'no matching outgoing row appeared in chat.db';
    return this.remember({ landed: false, detail: `UNVERIFIED: the send keypress was issued but ${why} within ${this.pollAttempts * this.pollIntervalMs}ms — not claiming success.${sendWarn}` });
  }

  private issueSend(): Promise<ExecResult> {
    return this.runner.run('osascript', [
      '-e', 'tell application "System Events" to tell process "Messages"',
      '-e', 'set frontmost to true',
      '-e', `set focused of (${COMPOSE_LOCATOR}) to true`,
      '-e', 'key code 36',
      '-e', 'end tell',
    ], { timeoutMs: this.timeoutMs });
  }

  private remember(result: CommitResult): CommitResult { this.sentResult = result; return result; }

  private async readTranscript(): Promise<string> {
    const r = await this.runner.run('osascript', [
      '-e', 'tell application "System Events" to tell process "Messages"',
      '-e', 'set out to ""',
      '-e', 'repeat with st in (static texts of (entire contents of window 1))',
      '-e', 'try', '-e', 'set out to out & (value of st) & linefeed', '-e', 'end try',
      '-e', 'end repeat', '-e', 'return out', '-e', 'end tell',
    ], { timeoutMs: this.timeoutMs });
    return r.code === 0 ? r.stdout : '';
  }

  /** No Full Disk Access: take a pre-send transcript baseline, send once, then require a NEW occurrence of
   *  the drafted text to appear — so a pre-existing identical bubble can never read as a fresh send. Weaker
   *  than DB proof (delivery status unknown), reported honestly, and never a confident DB-verified landing. */
  private async commitWithoutDb(): Promise<CommitResult> {
    if (this.sentForDraft !== null && this.sentForDraft === this.lastDraft && this.sentResult) return this.sentResult;
    const draft = this.lastDraft.trim();
    const beforeCount = draft ? countOccurrences(await this.readTranscript(), draft) : 0;

    this.sentForDraft = this.lastDraft;
    const send = await this.issueSend();
    // Never trust the exit code as proof of non-delivery: still check the transcript for a NEW bubble.
    const sendWarn = send.code !== 0 ? ` (the send keystroke returned exit ${send.code}${send.stderr.trim() ? `: ${send.stderr.trim()}` : ''})` : '';

    if (draft) {
      for (let attempt = 0; attempt < this.pollAttempts; attempt += 1) {
        if (countOccurrences(await this.readTranscript(), draft) > beforeCount) {
          return this.remember({ landed: true, detail: 'UI-verified only (Full Disk Access not granted): the drafted message newly appeared in the Messages transcript. Delivery status unknown — enable Full Disk Access for chat.db confirmation.' });
        }
        if (attempt < this.pollAttempts - 1) await this.sleep(this.pollIntervalMs);
      }
    }
    return this.remember({ landed: false, detail: `UNVERIFIED: send issued but neither chat.db (no Full Disk Access) nor a NEW transcript bubble could confirm it landed — not claiming success. Enable Full Disk Access to verify sends.${sendWarn}` });
  }
}

/** Honest, side-effect-free readiness — never claims LIVE it cannot demonstrate. */
export function macDeviceActuatorReadiness(): { platform: NodeJS.Platform; supported: boolean; requiredPermissions: string[] } {
  return {
    platform: process.platform,
    supported: process.platform === 'darwin',
    requiredPermissions: [
      'Accessibility — to focus the compose field, paste the draft, and press Return (System Events UI scripting).',
      'Automation / Apple Events — to control Messages and open the thread.',
      'Full Disk Access — to read ~/Library/Messages/chat.db and PROVE the send landed (without it, sends are reported UNVERIFIED).',
      'Screen Recording — for the evidence-square screenshot to include the Messages window.',
      'iPhone Text Message Forwarding + proximity — for SMS (green) sends; iMessage (blue) needs a signed-in Apple Account.',
    ],
  };
}
