/**
 * Solomon Sovereign macOS Control Foundation
 * ------------------------------------------
 * Proprietary Solomon runtime that gives the governed intelligence layer a real,
 * on-device control surface for macOS: screen capture, optical text recall,
 * spoken output, application awareness, and dictation insertion.
 *
 * This is Solomon-native architecture. It re-implements the class of local
 * operating-system control found in open desktop assistants, but as an original
 * TypeScript runtime bound to Solomon's governance boundary:
 *
 *   - Every primitive is a governed descriptor, never an ambient capability.
 *   - Wake / voice / transcript flows do NOT auto-execute host mutations.
 *   - No external provider token is required for any native primitive.
 *   - No raw audio is retained by this layer.
 *   - No direct LLM browsing or hidden internet call originates here.
 *
 * Capability reporting is honest: a primitive is only reported LIVE when the
 * underlying macOS tool actually resolves on this device. Otherwise it is
 * CONFIG_HOLD (host could support it, operator setup required) or UNSUPPORTED
 * (wrong platform). I never claim readiness I cannot demonstrate.
 */

import { existsSync, statSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchElements, typingRefusal, MAX_PASTE_CHARS } from '../control-surface/providers/mac/backend.js';
import { parseFrontmost, parseSnapshot, SNAPSHOT_MAX_ITEMS } from '../control-surface/providers/mac/osascript-backend.js';
import { FRONTMOST_SCRIPT, osascriptArgs, PASTE_SCRIPT, PRESS_SCRIPT, SCROLL_SCRIPT, SNAPSHOT_SCRIPT } from '../control-surface/providers/mac/osascript-scripts.js';

export type NativeCapabilityState = 'LIVE' | 'CONFIG_HOLD' | 'UNSUPPORTED';

/**
 * Governance authority tier for a native primitive.
 *  - READ_ONLY_CUSTOMER_SAFE: observes host, no mutation, no sensitive capture.
 *  - OUTPUT_ONLY_CUSTOMER_SAFE: emits output (speech), no mutation, no capture.
 *  - PRIVACY_GOVERNED: reads sensitive host surface (screen pixels) -> ROOT.
 *  - HOST_MUTATION_GOVERNED: changes host state (focus, keystrokes) -> ROOT + confirm.
 */
export type NativeControlAuthority =
  | 'READ_ONLY_CUSTOMER_SAFE'
  | 'OUTPUT_ONLY_CUSTOMER_SAFE'
  | 'PRIVACY_GOVERNED'
  | 'HOST_MUTATION_GOVERNED';

export type NativeCapabilityId =
  | 'screen_capture'
  | 'optical_text_recall'
  | 'spoken_output'
  | 'application_awareness'
  | 'host_automation'
  | 'audio_capture';

export interface NativeCapabilityReport {
  id: NativeCapabilityId;
  title: string;
  state: NativeCapabilityState;
  tool: string | null;
  toolResolvedPath: string | null;
  reason: string;
}

export type NativeControlPrimitiveId =
  | 'speak'
  | 'frontmost_application'
  | 'list_applications'
  | 'inspect_accessibility_tree'
  | 'capture_screen'
  | 'recall_screen_text'
  | 'activate_application'
  | 'focus_accessibility_element'
  | 'press_accessibility_element'
  | 'insert_dictation_text'
  | 'scroll_accessibility';

export interface AccessibilityElementSnapshot {
  index: number;
  role: string;
  title: string;
  description: string;
  identifier: string;
}

export interface NativeControlPrimitiveDescriptor {
  id: NativeControlPrimitiveId;
  title: string;
  authority: NativeControlAuthority;
  requiresCapability: NativeCapabilityId;
  mutatesHostState: boolean;
  requiresExplicitConfirmation: boolean;
  /** Governance truth flags — asserted by marker-scan proofs. */
  governance: NativeControlGovernanceFlags;
}

export interface NativeControlGovernanceFlags {
  noAutoExecution: true;
  providerTokenRequired: false;
  rawAudioStored: false;
  directLlmBrowsingAllowed: false;
  hiddenInternetCallAllowed: false;
}

export const NATIVE_CONTROL_GOVERNANCE: NativeControlGovernanceFlags = {
  noAutoExecution: true,
  providerTokenRequired: false,
  rawAudioStored: false,
  directLlmBrowsingAllowed: false,
  hiddenInternetCallAllowed: false,
};

export interface NativeControlFoundationStatus {
  platform: NodeJS.Platform;
  supported: boolean;
  foundationState: NativeCapabilityState;
  capabilities: NativeCapabilityReport[];
  primitives: NativeControlPrimitiveDescriptor[];
  governance: NativeControlGovernanceFlags;
  requiredCopy: string[];
  probedAt: string;
}

const IS_DARWIN = process.platform === 'darwin';

/**
 * The OS-boundary runner for the governed AX primitives (press / focus / type / scroll). Default:
 * spawnSync with an argv array (no shell). Tests inject a fake runner — and the platform it pretends to
 * be — through setNativeControlRunnerForTests; nothing else can replace it.
 */
export interface NativeControlRunResult { status: number | null; stdout: string | Buffer; stderr: string }
export type NativeControlRunner = (cmd: string, args: string[], opts: { input?: string | Buffer; timeoutMs: number; encoding?: 'utf8' | 'buffer' }) => NativeControlRunResult;
let runnerOverride: { platform: NodeJS.Platform; run: NativeControlRunner } | null = null;
export function setNativeControlRunnerForTests(override: { platform: NodeJS.Platform; run: NativeControlRunner } | null): void {
  runnerOverride = override;
}
function hostIsDarwin(): boolean { return runnerOverride ? runnerOverride.platform === 'darwin' : IS_DARWIN; }
function runTool(cmd: string, args: string[], opts: { input?: string | Buffer; timeoutMs: number; encoding?: 'utf8' | 'buffer' }): NativeControlRunResult {
  if (runnerOverride) return runnerOverride.run(cmd, args, opts);
  const proc = spawnSync(cmd, args, { encoding: opts.encoding === 'buffer' ? 'buffer' : 'utf8', input: opts.input, windowsHide: true, timeout: opts.timeoutMs });
  return { status: proc.status, stdout: proc.stdout as string | Buffer, stderr: String(proc.stderr ?? '') };
}

function resolveTool(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (candidate.includes('/')) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
    const result = spawnSync(lookup, [candidate], { encoding: 'utf8', windowsHide: true });
    if (result.status === 0) {
      const resolved = String(result.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      if (resolved) return resolved;
    }
  }
  return null;
}

function localAsrConfigured(): { configured: boolean; resolved: string | null } {
  const command = String(process.env.SOLOMON_LOCAL_ASR_COMMAND ?? '').trim();
  if (!command) return { configured: false, resolved: null };
  const first = command.match(/"[^"]+"|'[^']+'|\S+/g)?.[0]?.replace(/^['"]|['"]$/g, '') ?? '';
  if (!first) return { configured: false, resolved: null };
  if (first.includes('/')) return { configured: true, resolved: existsSync(first) ? first : null };
  return { configured: true, resolved: resolveTool([first]) };
}

function darwinCapability(
  id: NativeCapabilityId,
  title: string,
  toolCandidates: string[],
  liveReason: string,
  holdReason: string,
): NativeCapabilityReport {
  if (!IS_DARWIN) {
    return {
      id,
      title,
      state: 'UNSUPPORTED',
      tool: null,
      toolResolvedPath: null,
      reason: 'Native macOS control primitives are only available on darwin hosts.',
    };
  }
  const resolved = resolveTool(toolCandidates);
  return {
    id,
    title,
    state: resolved ? 'LIVE' : 'CONFIG_HOLD',
    tool: toolCandidates[0] ?? null,
    toolResolvedPath: resolved,
    reason: resolved ? liveReason : holdReason,
  };
}

function accessibilityPermissionReady(): boolean {
  if (!IS_DARWIN) return false;
  const script = 'tell application "System Events" to get name of first application process whose frontmost is true';
  const probe = spawnSync('osascript', ['-e', script], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
  return probe.status === 0 && String(probe.stdout ?? '').trim().length > 0;
}

/**
 * Probe the host and report — honestly — which native control capabilities are
 * live on this device right now. Never asserts readiness that cannot be shown.
 */
export function probeNativeControlCapabilities(): NativeCapabilityReport[] {
  const localStt = localAsrConfigured();
  const accessibilityReady = accessibilityPermissionReady();
  const sttReport: NativeCapabilityReport = (() => {
    if (!IS_DARWIN && process.platform !== 'linux' && process.platform !== 'win32') {
      return { id: 'audio_capture', title: 'Local audio capture bridge', state: 'UNSUPPORTED', tool: null, toolResolvedPath: null, reason: 'Unsupported host platform.' };
    }
    const audioTool = resolveTool(['sox', 'rec', 'ffmpeg']);
    return {
      id: 'audio_capture',
      title: 'Local audio capture bridge',
      state: audioTool ? 'LIVE' : 'CONFIG_HOLD',
      tool: 'sox',
      toolResolvedPath: audioTool,
      reason: audioTool
        ? 'Local capture tool resolved. Solomon streams to the configured local ASR bridge; no raw audio is retained.'
        : 'No local capture tool (sox/rec/ffmpeg) resolved. Configure one to enable on-device capture.',
    };
  })();

  return [
    darwinCapability(
      'screen_capture',
      'Screen capture',
      ['screencapture', '/usr/sbin/screencapture'],
      'macOS screencapture is available. Capture is PRIVACY_GOVERNED and requires ROOT authority.',
      'screencapture was not resolved on this device.',
    ),
    darwinCapability(
      'optical_text_recall',
      'Optical text recall (OCR)',
      [String(process.env.SOLOMON_TESSERACT ?? '').trim(), 'tesseract', '/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract'].filter(Boolean),
      'A local OCR engine is available for on-device screen text recall.',
      'No local OCR engine (tesseract) resolved. Install one to enable optical text recall; I will not claim it prematurely.',
    ),
    darwinCapability(
      'spoken_output',
      'Spoken output (TTS)',
      ['say', '/usr/bin/say'],
      'macOS say is available for on-device spoken responses. Output only, no provider token, no raw audio retained.',
      'say was not resolved on this device.',
    ),
    (() => {
      const report = darwinCapability(
        'application_awareness',
        'Application and accessibility awareness',
        ['osascript', '/usr/bin/osascript'],
        'macOS Accessibility is available for application awareness and semantic UI inspection.',
        'osascript was not resolved on this device.',
      );
      return report.state === 'LIVE' && !accessibilityReady
        ? { ...report, state: 'CONFIG_HOLD' as const, reason: 'macOS Accessibility permission is not currently effective for Solomon; semantic UI inspection remains unavailable.' }
        : report;
    })(),
    (() => {
      const report = darwinCapability(
        'host_automation',
        'Accessibility host automation (focus / press / type / scroll)',
        ['osascript', '/usr/bin/osascript'],
        'macOS Accessibility is effective. Host mutations remain ROOT-gated and require explicit confirmation.',
        'osascript was not resolved on this device.',
      );
      return report.state === 'LIVE' && !accessibilityReady
        ? { ...report, state: 'CONFIG_HOLD' as const, reason: 'macOS Accessibility permission is not currently effective for Solomon; focus, press, type, and scroll remain unavailable.' }
        : report;
    })(),
    {
      ...sttReport,
      reason: localStt.configured
        ? `${sttReport.reason} Local ASR command bridge is configured${localStt.resolved ? ' and resolved.' : ' but the executable was not found.'}`
        : `${sttReport.reason} SOLOMON_LOCAL_ASR_COMMAND is not configured.`,
    },
  ];
}

/** The governed primitive catalogue Solomon exposes over the native control layer. */
export function nativeControlPrimitiveDescriptors(): NativeControlPrimitiveDescriptor[] {
  const base = (
    id: NativeControlPrimitiveId,
    title: string,
    authority: NativeControlAuthority,
    requiresCapability: NativeCapabilityId,
    mutatesHostState: boolean,
    requiresExplicitConfirmation: boolean,
  ): NativeControlPrimitiveDescriptor => ({
    id,
    title,
    authority,
    requiresCapability,
    mutatesHostState,
    requiresExplicitConfirmation,
    governance: NATIVE_CONTROL_GOVERNANCE,
  });

  return [
    base('speak', 'Speak a governed response aloud', 'OUTPUT_ONLY_CUSTOMER_SAFE', 'spoken_output', false, false),
    // Reading the frontmost app / running-app list is host-activity information.
    // It is privacy-governed (ROOT), not customer-safe, to avoid leaking what the
    // user is running to an unauthenticated caller.
    base('frontmost_application', 'Read the frontmost application', 'PRIVACY_GOVERNED', 'application_awareness', false, false),
    base('list_applications', 'List running applications', 'PRIVACY_GOVERNED', 'application_awareness', false, false),
    base('inspect_accessibility_tree', 'Inspect the front window accessibility tree', 'PRIVACY_GOVERNED', 'application_awareness', false, true),
    base('capture_screen', 'Capture the screen for evidence', 'PRIVACY_GOVERNED', 'screen_capture', false, true),
    base('recall_screen_text', 'Recall on-screen text via OCR', 'PRIVACY_GOVERNED', 'optical_text_recall', false, true),
    base('activate_application', 'Bring an application to the foreground', 'HOST_MUTATION_GOVERNED', 'host_automation', true, true),
    base('focus_accessibility_element', 'Focus a semantic accessibility element', 'HOST_MUTATION_GOVERNED', 'host_automation', true, true),
    base('press_accessibility_element', 'Press a semantic accessibility element', 'HOST_MUTATION_GOVERNED', 'host_automation', true, true),
    base('insert_dictation_text', 'Insert dictated text into the active field', 'HOST_MUTATION_GOVERNED', 'host_automation', true, true),
    base('scroll_accessibility', 'Scroll the active accessibility surface', 'HOST_MUTATION_GOVERNED', 'host_automation', true, true),
  ];
}

function foldFoundationState(capabilities: NativeCapabilityReport[]): NativeCapabilityState {
  if (!IS_DARWIN) return 'UNSUPPORTED';
  const core: NativeCapabilityId[] = ['spoken_output', 'application_awareness', 'screen_capture', 'host_automation'];
  const coreReports = capabilities.filter((cap) => core.includes(cap.id));
  if (coreReports.every((cap) => cap.state === 'LIVE')) return 'LIVE';
  return 'CONFIG_HOLD';
}

export function getNativeControlFoundationStatus(): NativeControlFoundationStatus {
  const capabilities = probeNativeControlCapabilities();
  return {
    platform: process.platform,
    supported: IS_DARWIN,
    foundationState: foldFoundationState(capabilities),
    capabilities,
    primitives: nativeControlPrimitiveDescriptors(),
    governance: NATIVE_CONTROL_GOVERNANCE,
    requiredCopy: [
      'Native control is Solomon-native architecture. It changes what I can do on this device; it does not bypass governance.',
      'Screen capture and OCR are privacy-governed and require ROOT authority. Host focus and dictation insertion require ROOT authority and explicit confirmation.',
      'Accessibility control is semantic and bounded: inspect, focus, press, paste, scroll, then re-inspect to verify the resulting state.',
      'No external provider token is required for any native primitive. No raw audio is retained. No direct LLM browsing or hidden internet call originates here.',
    ],
    probedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Governed execution primitives.
//
// These run the real macOS tools. They are only reached through the governed
// native-control route, which enforces authority (ROOT) and, for host-mutating
// primitives, explicit confirmation. Nothing here executes ambiently.
// ---------------------------------------------------------------------------

export interface NativeExecutionResult<TData> {
  ok: boolean;
  primitive: NativeControlPrimitiveId;
  data: TData | null;
  error: string | null;
  governance: NativeControlGovernanceFlags;
  executedAt: string;
}

function ensureDarwin(primitive: NativeControlPrimitiveId): string | null {
  if (hostIsDarwin()) return null;
  return `NATIVE_CONTROL_UNSUPPORTED: ${primitive} requires a macOS host.`;
}

function result(primitive: NativeControlPrimitiveId, data: null, error: string): NativeExecutionResult<never>;
function result<TData>(primitive: NativeControlPrimitiveId, data: TData, error: null): NativeExecutionResult<TData>;
function result<TData>(primitive: NativeControlPrimitiveId, data: TData | null, error: string | null): NativeExecutionResult<TData> {
  return {
    ok: error === null,
    primitive,
    data,
    error,
    governance: NATIVE_CONTROL_GOVERNANCE,
    executedAt: new Date().toISOString(),
  };
}

/** Speak text on-device via macOS `say`. Output only; no raw audio retained. */
export function speakGovernedResponse(text: string, voice?: string): NativeExecutionResult<{ spokenLength: number; voice: string | null }> {
  const unsupported = ensureDarwin('speak');
  if (unsupported) return result('speak', null, unsupported);
  const clean = String(text ?? '').trim();
  if (!clean) return result('speak', null, 'NATIVE_CONTROL_EMPTY_INPUT: nothing to speak.');
  const args = voice ? ['-v', voice, '--', clean] : ['--', clean];
  const proc = spawnSync('say', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (proc.status !== 0) {
    return result('speak', null, `NATIVE_CONTROL_SPEAK_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  return result('speak', { spokenLength: clean.length, voice: voice ?? null }, null);
}

/** Read the frontmost application name (read-only). */
export function readFrontmostApplication(): NativeExecutionResult<{ frontmostApplication: string }> {
  const unsupported = ensureDarwin('frontmost_application');
  if (unsupported) return result('frontmost_application', null, unsupported);
  const proc = spawnSync('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (proc.status !== 0) {
    return result('frontmost_application', null, `NATIVE_CONTROL_QUERY_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  const name = String(proc.stdout ?? '').trim();
  if (!name) return result('frontmost_application', null, 'NATIVE_CONTROL_EMPTY_RESULT: no frontmost application resolved.');
  return result('frontmost_application', { frontmostApplication: name }, null);
}

/** List running (visible) applications (read-only). */
export function listRunningApplications(): NativeExecutionResult<{ applications: string[] }> {
  const unsupported = ensureDarwin('list_applications');
  if (unsupported) return result('list_applications', null, unsupported);
  const proc = spawnSync('osascript', ['-e', 'tell application "System Events" to get name of every application process whose background only is false'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (proc.status !== 0) {
    return result('list_applications', null, `NATIVE_CONTROL_QUERY_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  const apps = String(proc.stdout ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return result('list_applications', { applications: apps }, null);
}

const ACCESSIBILITY_INSPECTION_SCRIPT = [
  'tell application "System Events"',
  'set p to first application process whose frontmost is true',
  'set appName to name of p',
  'if (count of windows of p) is 0 then return appName & linefeed & "NO_WINDOW"',
  'set elems to entire contents of front window of p',
  'set output to appName',
  'set itemCount to count of elems',
  'if itemCount > 250 then set itemCount to 250',
  'repeat with i from 1 to itemCount',
  'set e to item i of elems',
  'set r to ""',
  'set t to ""',
  'set d to ""',
  'set ident to ""',
  'try',
  'set r to role of e as text',
  'end try',
  'try',
  'set t to title of e as text',
  'end try',
  'try',
  'set d to description of e as text',
  'end try',
  'try',
  'set ident to value of attribute "AXIdentifier" of e as text',
  'end try',
  'set output to output & linefeed & r & tab & t & tab & d & tab & ident',
  'end repeat',
  'return output',
  'end tell',
];

function appleScriptArgs(lines: string[], args: string[] = []): string[] {
  return [...lines.flatMap((line) => ['-e', line]), '--', ...args];
}

function cleanAccessibilityField(value: string): string {
  const text = String(value || '').replace(/\r?\n|\t/g, ' ').replace(/\s+/g, ' ').trim();
  return text === 'missing value' ? '' : text.slice(0, 240);
}

/** Inspect semantic UI metadata only; field values and document contents are not returned. */
export function inspectAccessibilityTree(confirmed: boolean): NativeExecutionResult<{
  application: string;
  elements: AccessibilityElementSnapshot[];
  truncated: boolean;
}> {
  const unsupported = ensureDarwin('inspect_accessibility_tree');
  if (unsupported) return result('inspect_accessibility_tree', null, unsupported);
  if (confirmed !== true) {
    return result('inspect_accessibility_tree', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: accessibility inspection is privacy-governed and requires explicit confirmation.');
  }
  const proc = spawnSync('osascript', appleScriptArgs(ACCESSIBILITY_INSPECTION_SCRIPT), { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  if (proc.status !== 0) {
    return result('inspect_accessibility_tree', null, `NATIVE_CONTROL_ACCESSIBILITY_INSPECTION_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  const lines = String(proc.stdout ?? '').replace(/\r/g, '').split('\n');
  const application = cleanAccessibilityField(lines.shift() ?? '');
  const elements = lines
    .filter((line) => line && line !== 'NO_WINDOW')
    .map((line, index) => {
      const [role = '', title = '', description = '', identifier = ''] = line.split('\t');
      return {
        index,
        role: cleanAccessibilityField(role),
        title: cleanAccessibilityField(title),
        description: cleanAccessibilityField(description),
        identifier: cleanAccessibilityField(identifier),
      };
    });
  return result('inspect_accessibility_tree', { application, elements, truncated: elements.length >= 250 }, null);
}

/**
 * Focus or press ONE semantic element. The frontmost window is snapshotted by index, the element is
 * matched in TypeScript (EXACT label > whole word > substring; a tie is refused as ambiguous rather
 * than guessed), and only that element is pressed — by index, bound to the frontmost pid, after the
 * script re-verifies its role and label (any change is TARGET_DRIFT and nothing is pressed). This
 * replaces the old "press the FIRST element whose title contains the label" loop, which pressed
 * "Send Later" for "Send". A secure (password) field is never acted on.
 */
function accessibilityElementAction(
  primitive: 'focus_accessibility_element' | 'press_accessibility_element',
  action: 'focus' | 'press',
  input: { label: string; role?: string; confirmed: boolean },
): NativeExecutionResult<{ application: string; role: string; title: string; description: string; action: 'focus' | 'press' }> {
  const unsupported = ensureDarwin(primitive);
  if (unsupported) return result(primitive, null, unsupported);
  if (input.confirmed !== true) {
    return result(primitive, null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: accessibility mutation requires explicit confirmation.');
  }
  const label = cleanAccessibilityField(input.label);
  const role = cleanAccessibilityField(input.role ?? '');
  if (!label || label.length > 160 || role.length > 80) {
    return result(primitive, null, 'NATIVE_CONTROL_INVALID_TARGET: a bounded semantic label is required.');
  }
  const snap = runTool('osascript', osascriptArgs(SNAPSHOT_SCRIPT, ['', SNAPSHOT_MAX_ITEMS]), { timeoutMs: 20_000 });
  if (snap.status !== 0) {
    return result(primitive, null, `NATIVE_CONTROL_ACCESSIBILITY_ACTION_FAILED: ${String(snap.stderr ?? '').trim() || `exit ${snap.status}`}`);
  }
  const { front, nodes } = parseSnapshot(String(snap.stdout ?? ''));
  if (!front || !front.pid) return result(primitive, null, 'NATIVE_CONTROL_ACCESSIBILITY_ACTION_FAILED: no frontmost process resolved.');
  const found = matchElements(nodes, { label, role: role || undefined });
  if (found.status === 'AMBIGUOUS') {
    return result(primitive, null, `NATIVE_CONTROL_AMBIGUOUS_TARGET: ${found.candidates.length} elements match "${label}" (${found.candidates.map((c) => `${c.role} "${c.label}"`).join(', ')}); refusing to guess.`);
  }
  if (found.status !== 'FOUND' || !found.node) return result(primitive, null, 'NATIVE_CONTROL_ACCESSIBILITY_ACTION_FAILED: ELEMENT_NOT_FOUND');
  const node = found.node;
  if (node.secure) return result(primitive, null, 'NATIVE_CONTROL_PROHIBITED: secure (password) fields are never focused or pressed by Solomon.');
  const index = Number(node.ref.split(':').pop());
  const proc = runTool('osascript', osascriptArgs(PRESS_SCRIPT, [front.pid, index, node.role, node.label, action]), { timeoutMs: 20_000 });
  if (proc.status !== 0) {
    return result(primitive, null, `NATIVE_CONTROL_ACCESSIBILITY_ACTION_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  const [application = '', matchedRole = '', title = '', description = ''] = String(proc.stdout ?? '').trim().split('\t');
  return result(primitive, {
    application: cleanAccessibilityField(application),
    role: cleanAccessibilityField(matchedRole),
    title: cleanAccessibilityField(title),
    description: cleanAccessibilityField(description),
    action,
  }, null);
}

export function focusAccessibilityElement(input: { label: string; role?: string; confirmed: boolean }) {
  return accessibilityElementAction('focus_accessibility_element', 'focus', input);
}

export function pressAccessibilityElement(input: { label: string; role?: string; confirmed: boolean }) {
  return accessibilityElementAction('press_accessibility_element', 'press', input);
}

/**
 * Paste dictated text through the current focused field without embedding it in AppleScript.
 * Refused before any clipboard change when the focused field is secure, the frontmost app is a
 * credential store or a privacy pane (PROHIBITED), or a shell app (RED — this legacy lane has no RED
 * confirmation, so it refuses). Capped at 2000 characters; the owner's clipboard is saved and restored;
 * the paste is bound to the frontmost pid.
 */
export function insertDictationText(text: string, confirmed: boolean): NativeExecutionResult<{ insertedLength: number }> {
  const unsupported = ensureDarwin('insert_dictation_text');
  if (unsupported) return result('insert_dictation_text', null, unsupported);
  if (confirmed !== true) {
    return result('insert_dictation_text', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: text insertion requires explicit confirmation.');
  }
  const clean = String(text ?? '').replace(/\u0000/g, '');
  if (!clean.trim()) return result('insert_dictation_text', null, 'NATIVE_CONTROL_EMPTY_INPUT: nothing to insert.');
  if (clean.length > MAX_PASTE_CHARS) return result('insert_dictation_text', null, `NATIVE_CONTROL_TOO_LONG: at most ${MAX_PASTE_CHARS} characters per insertion.`);
  const frontProc = runTool('osascript', osascriptArgs(FRONTMOST_SCRIPT), { timeoutMs: 8_000 });
  const front = frontProc.status === 0 ? parseFrontmost(String(frontProc.stdout ?? '')) : null;
  const refusal = typingRefusal(front);
  if (refusal) {
    const code = refusal.refusal === 'PROHIBITED' ? 'NATIVE_CONTROL_PROHIBITED' : refusal.refusal === 'RED' ? 'NATIVE_CONTROL_RED_REQUIRED' : 'NATIVE_CONTROL_QUERY_FAILED';
    return result('insert_dictation_text', null, `${code}: ${refusal.detail}`);
  }
  const previous = runTool('pbpaste', [], { encoding: 'buffer', timeoutMs: 5_000 });
  try {
    const copied = runTool('pbcopy', [], { input: Buffer.from(clean, 'utf8'), timeoutMs: 5_000 });
    if (copied.status !== 0) return result('insert_dictation_text', null, 'NATIVE_CONTROL_CLIPBOARD_FAILED: text could not be staged locally.');
    const pasted = runTool('osascript', osascriptArgs(PASTE_SCRIPT, [front!.pid ?? 0]), { timeoutMs: 10_000 });
    if (pasted.status !== 0) {
      return result('insert_dictation_text', null, `NATIVE_CONTROL_INSERT_FAILED: ${String(pasted.stderr ?? '').trim() || `exit ${pasted.status}`}`);
    }
    return result('insert_dictation_text', { insertedLength: clean.length }, null);
  } finally {
    if (previous.status === 0 && previous.stdout) {
      runTool('pbcopy', [], { input: previous.stdout, timeoutMs: 5_000 });
    }
  }
}

/** Bounded keyboard scrolling on the active accessibility surface, bound to the frontmost pid. */
export function scrollAccessibility(
  direction: 'up' | 'down',
  amount: number,
  confirmed: boolean,
): NativeExecutionResult<{ direction: 'up' | 'down'; amount: number }> {
  const unsupported = ensureDarwin('scroll_accessibility');
  if (unsupported) return result('scroll_accessibility', null, unsupported);
  if (confirmed !== true) {
    return result('scroll_accessibility', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: accessibility scrolling requires explicit confirmation.');
  }
  if (direction !== 'up' && direction !== 'down') {
    return result('scroll_accessibility', null, 'NATIVE_CONTROL_INVALID_DIRECTION: scroll direction must be up or down.');
  }
  const bounded = Math.max(1, Math.min(8, Math.round(Number(amount) || 1)));
  const keyCode = direction === 'down' ? 121 : 116;
  const frontProc = runTool('osascript', osascriptArgs(FRONTMOST_SCRIPT), { timeoutMs: 8_000 });
  const front = frontProc.status === 0 ? parseFrontmost(String(frontProc.stdout ?? '')) : null;
  if (!front?.pid) return result('scroll_accessibility', null, 'NATIVE_CONTROL_SCROLL_FAILED: no frontmost process resolved.');
  const proc = runTool('osascript', osascriptArgs(SCROLL_SCRIPT, [front.pid, keyCode, bounded]), { timeoutMs: 10_000 });
  if (proc.status !== 0) {
    return result('scroll_accessibility', null, `NATIVE_CONTROL_SCROLL_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  return result('scroll_accessibility', { direction, amount: bounded }, null);
}

/**
 * Capture the screen to a temporary PNG. PRIVACY_GOVERNED — the caller (route)
 * must have already enforced ROOT authority and explicit confirmation.
 */
export function captureScreenEvidence(confirmed: boolean): NativeExecutionResult<{ path: string; bytes: number }> {
  const unsupported = ensureDarwin('capture_screen');
  if (unsupported) return result('capture_screen', null, unsupported);
  if (confirmed !== true) {
    return result('capture_screen', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: screen capture is privacy-governed and requires explicit confirmation.');
  }
  const path = join(tmpdir(), `solomon-native-capture-${Date.now()}.png`);
  const proc = spawnSync('screencapture', ['-x', path], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  if (proc.status !== 0 || !existsSync(path)) {
    return result('capture_screen', null, `NATIVE_CONTROL_CAPTURE_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  return result('capture_screen', { path, bytes: statSync(path).size }, null);
}

/**
 * Bring an application to the foreground. HOST_MUTATION_GOVERNED — the route must
 * enforce ROOT authority; this function additionally fails closed without
 * explicit confirmation.
 */
export function activateApplication(name: string, confirmed: boolean): NativeExecutionResult<{ activated: string }> {
  const unsupported = ensureDarwin('activate_application');
  if (unsupported) return result('activate_application', null, unsupported);
  if (confirmed !== true) {
    return result('activate_application', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: host focus change requires explicit confirmation.');
  }
  const clean = String(name ?? '').trim();
  if (!clean || !/^[\w .+-]{1,64}$/.test(clean)) {
    return result('activate_application', null, 'NATIVE_CONTROL_INVALID_TARGET: application name is empty or unsafe.');
  }
  const proc = spawnSync('osascript', ['-e', `tell application ${JSON.stringify(clean)} to activate`], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (proc.status !== 0) {
    return result('activate_application', null, `NATIVE_CONTROL_ACTIVATE_FAILED: ${String(proc.stderr ?? '').trim() || `exit ${proc.status}`}`);
  }
  return result('activate_application', { activated: clean }, null);
}

/** Resolve the local OCR engine (tesseract) from env, PATH, then homebrew paths. */
function resolveTesseract(): string | null {
  const explicit = String(process.env.SOLOMON_TESSERACT ?? '').trim();
  if (explicit) return existsSync(explicit) ? explicit : resolveTool([explicit]);
  return resolveTool(['tesseract', '/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract']);
}

/**
 * Recall on-screen text via local OCR. PRIVACY_GOVERNED — the route enforces ROOT
 * authority; this additionally fails closed without explicit confirmation. When
 * no imagePath is supplied it captures the screen, OCRs it, and DISCARDS the
 * screenshot (screen pixels are sensitive and are never retained). A caller-owned
 * imagePath is OCR'd in place and never deleted. Fails closed if no OCR engine
 * resolves — I never fabricate recalled text.
 */
export function recallScreenText(input: { imagePath?: string; confirmed: boolean }): NativeExecutionResult<{ text: string; wordCount: number; source: 'screen' | 'provided' }> {
  const unsupported = ensureDarwin('recall_screen_text');
  if (unsupported) return result('recall_screen_text', null, unsupported);
  if (input.confirmed !== true) {
    return result('recall_screen_text', null, 'NATIVE_CONTROL_CONFIRMATION_REQUIRED: optical text recall is privacy-governed and requires explicit confirmation.');
  }
  const tesseract = resolveTesseract();
  if (!tesseract) {
    return result('recall_screen_text', null, 'NATIVE_CONTROL_OCR_UNAVAILABLE: no local OCR engine (tesseract) resolved on this device.');
  }

  const provided = typeof input.imagePath === 'string' && input.imagePath.trim() ? input.imagePath.trim() : null;
  const source: 'screen' | 'provided' = provided ? 'provided' : 'screen';
  let capturedScreenshot: string | null = null;

  try {
    let image: string;
    if (provided) {
      if (!existsSync(provided) || !statSync(provided).isFile()) {
        return result('recall_screen_text', null, `NATIVE_CONTROL_IMAGE_MISSING: ${provided}`);
      }
      image = provided;
    } else {
      capturedScreenshot = join(tmpdir(), `solomon-ocr-capture-${Date.now()}.png`);
      const cap = spawnSync('screencapture', ['-x', capturedScreenshot], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
      if (cap.status !== 0 || !existsSync(capturedScreenshot)) {
        return result('recall_screen_text', null, `NATIVE_CONTROL_CAPTURE_FAILED: ${String(cap.stderr ?? '').trim() || `exit ${cap.status}`}`);
      }
      image = capturedScreenshot;
    }

    const ocr = spawnSync(tesseract, [image, 'stdout', '-l', 'eng'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    if (ocr.status !== 0) {
      return result('recall_screen_text', null, `NATIVE_CONTROL_OCR_FAILED: ${String(ocr.stderr ?? '').trim() || `exit ${ocr.status}`}`);
    }
    const text = String(ocr.stdout ?? '').replace(/\r/g, '').trim();
    const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
    return result('recall_screen_text', { text, wordCount, source }, null);
  } finally {
    // GOVERNANCE: a screenshot captured for OCR contains sensitive screen pixels
    // and is discarded immediately. Caller-provided images are never deleted.
    if (capturedScreenshot) {
      try { rmSync(capturedScreenshot, { force: true }); } catch { /* best effort */ }
    }
  }
}

export {
  IS_DARWIN as isDarwinHost,
};
