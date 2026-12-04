// FEATURE READINESS REGISTRY (server side) — "is this feature usable right now, and if not, why?"
//
// Operator rule (2026-09-28, HARD): Solomon does not report the status of anything unless the operator
// tries to use it prematurely. Then — and only then — the app shows a VISUAL, UNSPOKEN pop-up:
// "<Feature> isn't ready yet" + the reason (LOADING → progress, FAILED → error code + cause + fix).
// This registry is the server's half of that truth: the features whose readiness lives in THIS process
// (God's Eye, CodeGen, Titan, research, CRM, Mac control). Voice lives in the desktop and is derived in
// the renderer from the launch contract's arm stages.
//
// Cheap by construction: readiness is computed ONCE into a cache and recomputed only on an EVENT — a
// desktop snapshot landing (permissions/voice changed), or the operator trying to use a feature the
// cache says is not ready (that use is the event: ?refresh=1). Never a timer, never a probe per check.
// A recompute that changes any state is PUBLISHED on the tenant turn feed (kind 'feature-readiness'),
// so an open pop-up updates by itself.

import { createConnection } from 'node:net';

import { onDesktopSnapshot, freshestCachedDesktop } from './desktop-health-cache.js';
import type { DesktopHealthSnapshot } from './self-assessment-engine.js';
import { godsEyeInstalled, GODS_EYE_URL } from './gods-eye-host.js';
import { godsEyeInstallStatus } from './gods-eye-install.js';
import { getSovereignOllamaReadiness } from './sovereign-ollama-orchestrator.js';
import { resolveBlenderBin } from './render-asset-authoring.js';
import { resolveGodot } from './godot-render-lane.js';
import { resolveLocalSearchService } from './local-service-fetch.js';
import { RONIN_CRM_CONNECT_HINT, isRoninCrmConfigured, onRoninCrmConnectionChanged } from './ronin-crm-mcp.js';
import { macHandsConfigured } from './mac-hands.js';
import { macControlEnabled } from './mac-control-intent.js';
import { publishTurnEvent } from './turn-feed.js';

export type ServerFeatureId = 'gods-eye' | 'codegen' | 'titan' | 'research' | 'crm' | 'mac-control';
export const SERVER_FEATURES: readonly ServerFeatureId[] = ['gods-eye', 'codegen', 'titan', 'research', 'crm', 'mac-control'];
export const FEATURE_LABELS: Record<ServerFeatureId, string> = {
  'gods-eye': "Ronin Atlas",
  codegen: 'CodeGen',
  titan: 'Titan',
  research: 'Web research',
  crm: 'CRM',
  'mac-control': 'Mac control',
};

export type FeatureReadiness =
  | { state: 'READY'; note?: string }
  | { state: 'LOADING'; percent: number; etaMs?: number; stage: string }
  | { state: 'FAILED'; code: string; cause: string; fix: string };

export interface FeatureReadinessSnapshot {
  generatedAt: string;
  features: Record<ServerFeatureId, FeatureReadiness>;
}

/** Everything the derivation needs — gathered once per recompute (cheap, bounded), injectable for tests. */
export interface FeatureReadinessInputs {
  env: NodeJS.ProcessEnv;
  desktop?: DesktopHealthSnapshot;
  godsEyeInstalled: boolean;
  /** Installed with an older Solomon patch (re-applied on first use). */
  godsEyeOutdated?: boolean;
  /** undefined = not probed */
  godsEyeReachable?: boolean;
  ollamaReady: boolean;
  ollamaError?: string;
  codegenModel: string;
  blenderBin: string | null;
  godotBin: string | null;
  /** undefined = not probed */
  searchReachable?: boolean;
  crmConfigured: boolean;
  ghostConfigured: boolean;
  macControlEnabled: boolean;
}

const ready = (note?: string): FeatureReadiness => (note ? { state: 'READY', note } : { state: 'READY' });
const failed = (code: string, cause: string, fix: string): FeatureReadiness => ({ state: 'FAILED', code, cause, fix });

/** PURE: inputs → per-feature readiness. The error codes are stable (tests + the pop-up rely on them). */
export function deriveServerFeatureReadiness(i: FeatureReadinessInputs): Record<ServerFeatureId, FeatureReadiness> {
  // God's Eye: the console at :4173 plus its camera registry (the console's own backend).
  let godsEye: FeatureReadiness;
  if (!i.godsEyeInstalled) godsEye = failed('GODS_EYE_NOT_INSTALLED', "The Ronin Atlas console is not installed on this Mac.", 'Run npm run solomon:gods-eye-setup once, then try again.');
  // An older Solomon patch is re-applied by the first God's Eye turn (ensureGodsEyeRunning): say so.
  else if (i.godsEyeOutdated === true) godsEye = ready('Solomon patch out of date; updates on first use');
  else if (i.godsEyeReachable === true) godsEye = ready();
  // Installed but not answering: the first God's Eye turn starts it (ensureGodsEyeRunning), so this is
  // not "not ready" — using it IS the fix. Honest note, no pop-up.
  else godsEye = ready('starts on first use');

  // CodeGen: a local coding model on a running Ollama.
  let codegen: FeatureReadiness;
  if (!i.ollamaReady) codegen = failed('OLLAMA_DOWN', `The local model runtime (Ollama) is not answering${i.ollamaError ? ` (${i.ollamaError.slice(0, 80)})` : ''}.`, 'Start Ollama (open the Ollama app or run: ollama serve).');
  else if (!i.codegenModel) codegen = failed('NO_CODING_MODEL', 'No local coding model is installed.', 'Pull one, e.g.: ollama pull granite-code:3b');
  else codegen = ready();

  // Titan: a renderer on this Mac — Blender or Godot.
  const titan = i.blenderBin || i.godotBin
    ? ready()
    : failed('TITAN_RENDERER_MISSING', 'Neither Blender nor Godot is installed.', 'Install Blender or Godot (or set SOLOMON_BLENDER_BIN / SOLOMON_GODOT_BIN).');

  // Research: the local SearXNG search service.
  const search = resolveLocalSearchService(i.env);
  let research: FeatureReadiness;
  if (!search.ok) research = failed(`SEARXNG_${search.code}`, search.code === 'NOT_CONFIGURED' ? 'Local web search (SearXNG) is not configured.' : search.reason, 'Start SearXNG and set SOLOMON_SEARXNG_PORT to its port.');
  else if (i.searchReachable === false) research = failed('SEARXNG_DOWN', `SearXNG is not answering on port ${search.config.port}.`, 'Start the SearXNG service, then try again.');
  else research = ready();

  // CRM: the Ronin CRM over MCP needs its Solomon token, which lives in the credentials vault (key handoff).
  const crm = i.crmConfigured
    ? ready()
    : failed('CRM_NOT_CONNECTED', 'No Solomon CRM token is in the vault, so Solomon cannot reach the Ronin CRM.', RONIN_CRM_CONNECT_HINT);

  // Mac control: the lane switch, ghost-os, and the macOS Accessibility + Screen Recording grants.
  let mac: FeatureReadiness;
  const perms = i.desktop?.permissions;
  if (!i.macControlEnabled) mac = failed('MAC_CONTROL_OFF', 'Mac control is switched off.', 'Set SOLOMON_DEVICE_MAC_CONTROL_ENABLED=true.');
  else if (!i.ghostConfigured) mac = String(i.env?.SOLOMON_MAC_HANDS ?? '').trim().toLowerCase() === 'peekaboo'
    ? failed('HANDS_OF_HORUS_NOT_CONFIGURED', 'Hands of Horus, the selected Mac control server, is not installed.', 'Install it (brew install openclaw/tap/peekaboo) or set SOLOMON_PEEKABOO_MCP_CMD.')
    : failed('GHOST_OS_NOT_CONFIGURED', 'The ghost-os control server is not configured.', 'Install ghost-os and set SOLOMON_GHOST_MCP_CMD.');
  else if (perms && perms.accessibility && perms.accessibility !== 'granted' && perms.accessibility !== 'platform_managed') mac = failed('ACCESSIBILITY_NOT_GRANTED', `macOS Accessibility permission is "${perms.accessibility}".`, 'System Settings ▸ Privacy & Security ▸ Accessibility → turn on Solomon.');
  else if (perms && perms.screen && perms.screen !== 'granted' && perms.screen !== 'platform_managed') mac = failed('SCREEN_RECORDING_NOT_GRANTED', `macOS Screen Recording permission is "${perms.screen}".`, 'System Settings ▸ Privacy & Security ▸ Screen Recording → turn on Solomon.');
  else mac = ready();

  return { 'gods-eye': godsEye, codegen, titan, research, crm, 'mac-control': mac };
}

// ── bounded probes (only on a recompute) ──────────────────────────────────────────────────────────
function tcpReachable(port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (ok: boolean) => { try { socket.destroy(); } catch { /* */ } resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })]);
  } catch { return fallback; } finally { if (timer) clearTimeout(timer); }
}

export async function gatherFeatureReadinessInputs(env: NodeJS.ProcessEnv = process.env): Promise<FeatureReadinessInputs> {
  const search = resolveLocalSearchService(env);
  const godsEyePort = Number(new URL(GODS_EYE_URL).port) || 4173;
  const installed = (() => { try { return godsEyeInstalled(); } catch { return false; } })();
  const godsEyeOutdated = installed && (() => { try { return godsEyeInstallStatus().outdated; } catch { return false; } })();
  const [ollama, searchReachable, godsEyeReachable] = await Promise.all([
    withTimeout(getSovereignOllamaReadiness().then((r) => ({ ok: r.states.includes('OLLAMA_READY'), model: String(env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim() || r.selectedCodegenModel || '', error: r.error })), 2_500, { ok: false, model: '', error: 'status timed out' }),
    search.ok ? tcpReachable(search.config.port) : Promise.resolve(undefined),
    installed ? tcpReachable(godsEyePort) : Promise.resolve(undefined),
  ]);
  let crmConfigured = false;
  try { crmConfigured = isRoninCrmConfigured(env); } catch { crmConfigured = false; }
  return {
    env,
    desktop: freshestCachedDesktop(),
    godsEyeInstalled: installed,
    godsEyeOutdated,
    godsEyeReachable,
    ollamaReady: ollama.ok,
    ollamaError: ollama.error,
    codegenModel: ollama.model,
    blenderBin: resolveBlenderBin(env),
    godotBin: resolveGodot(env),
    searchReachable,
    crmConfigured,
    ghostConfigured: macHandsConfigured(env),
    macControlEnabled: macControlEnabled(env),
  };
}

// ── the cache + its events ────────────────────────────────────────────────────────────────────────
let cached: FeatureReadinessSnapshot | null = null;
let stale = true;
let inFlight: Promise<FeatureReadinessSnapshot> | null = null;
const knownTenants = new Set<string>();
let gather: (env: NodeJS.ProcessEnv) => Promise<FeatureReadinessInputs> = gatherFeatureReadinessInputs;
let unsubscribeDesktop: (() => void) | null = null;
let unsubscribeCrm: (() => void) | null = null;
/** The macOS grants the cached registry was computed from — a snapshot that does not change them is a no-op. */
let lastPermissionsKey = '';

function permissionsKey(desktop: DesktopHealthSnapshot | undefined): string {
  return JSON.stringify(desktop?.permissions ?? null);
}

function ensureSubscribed(): void {
  // A CRM token sealed (or replaced) through the key handoff is the event that flips the CRM's readiness.
  if (!unsubscribeCrm) unsubscribeCrm = onRoninCrmConnectionChanged(() => invalidateFeatureReadiness('crm_connection'));
  if (unsubscribeDesktop) return;
  // A desktop snapshot landing is the event that may change readiness — but only its macOS grants feed
  // this registry, so a snapshot that leaves them unchanged (a finished voice turn, the visibility
  // refresh) recomputes nothing: no probe, no vault read.
  unsubscribeDesktop = onDesktopSnapshot(() => {
    if (permissionsKey(freshestCachedDesktop()) === lastPermissionsKey) return;
    invalidateFeatureReadiness('desktop_permissions');
  });
}

/** Mark the cache stale; the next read recomputes (and publishes if anything changed). */
export function invalidateFeatureReadiness(_reason = 'event'): void {
  stale = true;
  if (knownTenants.size > 0) void getFeatureReadiness({});
}

function signature(s: FeatureReadinessSnapshot | null): string {
  if (!s) return '';
  return SERVER_FEATURES.map((id) => { const r = s.features[id]; return `${id}:${r.state}:${r.state === 'FAILED' ? r.code : ''}`; }).join('|');
}

/**
 * The cached registry. Recomputes only when stale (an event happened) or when `refresh` is set — the
 * renderer sets it when the operator tries to USE a feature the cache says is not ready.
 */
export async function getFeatureReadiness(options: { refresh?: boolean; tenantId?: string; env?: NodeJS.ProcessEnv } = {}): Promise<FeatureReadinessSnapshot> {
  ensureSubscribed();
  if (options.tenantId) knownTenants.add(options.tenantId);
  if (cached && !stale && !options.refresh) return cached;
  if (inFlight) return inFlight;
  const before = signature(cached);
  inFlight = (async () => {
    stale = false;
    const inputs = await gather(options.env ?? process.env);
    lastPermissionsKey = permissionsKey(inputs.desktop);
    const next: FeatureReadinessSnapshot = { generatedAt: new Date().toISOString(), features: deriveServerFeatureReadiness(inputs) };
    cached = next;
    if (before && signature(next) !== before) publishFeatureReadiness(next);
    return next;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

function publishFeatureReadiness(snapshot: FeatureReadinessSnapshot): void {
  for (const tenantId of knownTenants) {
    try {
      publishTurnEvent('feature-readiness', 'executed', 'Feature readiness changed', {
        tenantId,
        meta: { kind: 'feature-readiness', features: snapshot.features, generatedAt: snapshot.generatedAt },
      });
    } catch { /* observation never breaks the registry */ }
  }
}

export function __setFeatureReadinessGatherForTests(fn: ((env: NodeJS.ProcessEnv) => Promise<FeatureReadinessInputs>) | null): void {
  gather = fn ?? gatherFeatureReadinessInputs;
  cached = null; stale = true; inFlight = null; knownTenants.clear(); lastPermissionsKey = '';
}
