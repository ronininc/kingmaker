// TRADING AUTOPILOT — "trade" and forget: one switch for the whole chain, and one honest report of where it stands.
//
// Operator, 2026-10-06: "make sure that kronos inside solomon is being used in tandem with jev and the robin hood model
// for trading; eventually i want to tell it to trade and forget about it." The chain, in order:
//   KRONOS   forecasts the watchlist on this machine (kronos-supervisor.ts keeps the relay alive) and pushes each pass
//            to the CRM's Markets room;
//   THE DESK the CRM's paper copy desk judges every batch the moment it lands: the live rules (confidence and a move
//            that beats costs), then JEV as the judge, under the grant, the red line and the owner's money rules;
//   ROBINHOOD this machine's live desk (live-crypto-desk.ts) buys only crypto the live rules opened AND a real Jev
//            agreed with, re-checked against the money rules and the account's settled buying power.
// ON starts Kronos and puts the live desk to work: back to LIVE only if the owner already confirmed live and nothing
// changed or halted since (otherwise DRY RUN, and the report says what is needed). OFF stops Kronos and turns the live
// desk off (it still settles anything it left open). The state survives a restart: an autopilot that was on comes back on.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { getDataRoot } from '../../utils/runtime-paths.js';
import { logger } from '../../utils/logging.js';
import { resolveRoninCrm, roninCrmOwnerTenant } from '../ronin-crm-mcp.js';
import { KronosSupervisor, type KronosStatus } from './kronos-supervisor.js';
import { relayTokenFromVault } from './kronos-relay-token.js';
import { liveDeskLastReport, liveResumeAllowed, liveSettings, ownerPaperDesk, setLiveMode, sharedLiveLedger, vaultKeyStore, verifyRobinhood, PAPER_DESK_ROLE, type LiveDeskDeps } from './live-crypto-desk.js';

interface AutopilotState { on: boolean; by: string; at: number; note: string }

export interface AutopilotDeps {
  live: LiveDeskDeps;
  kronos: KronosSupervisor;
  /** The CRM paper desk's raw status (null when no CRM declares one). */
  deskStatus?: () => Promise<Record<string, unknown> | null>;
  stateFile?: string;
  now?: () => number;
}

const stateFileOf = (deps: AutopilotDeps) => deps.stateFile ?? join(getDataRoot(), 'trading', 'autopilot.json');
const nowOf = (deps: AutopilotDeps) => deps.now?.() ?? Math.floor(Date.now() / 1000);

export function autopilotState(deps: AutopilotDeps): AutopilotState {
  try { const s = JSON.parse(readFileSync(stateFileOf(deps), 'utf8')) as AutopilotState; if (typeof s.on === 'boolean') return s; } catch { /* first run */ }
  return { on: false, by: '', at: 0, note: 'The trading autopilot has never been switched on.' };
}

function saveState(deps: AutopilotDeps, s: AutopilotState): void {
  const file = stateFileOf(deps);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
}

/** The owner's "trade". */
export async function autopilotOn(deps: AutopilotDeps, actor: string): Promise<TradingChainStatus> {
  saveState(deps, { on: true, by: actor, at: nowOf(deps), note: `Switched on by ${actor}.` });
  deps.kronos.start();
  await bringLiveDeskUp(deps, actor);
  logger.audit('trading-autopilot', 'Trading autopilot on', { actor });
  return tradingChainStatus(deps);
}

/** The owner's (or any operator's) "stop trading". */
export async function autopilotOff(deps: AutopilotDeps, actor: string): Promise<TradingChainStatus> {
  saveState(deps, { on: false, by: actor, at: nowOf(deps), note: `Switched off by ${actor}.` });
  deps.kronos.stop();
  if (deps.live.ledger.mode() === 'live' || deps.live.ledger.mode() === 'dry-run') setLiveMode(deps.live, actor, 'off');
  logger.audit('trading-autopilot', 'Trading autopilot off', { actor });
  return tradingChainStatus(deps);
}

/** Put the live desk to work as far as the owner has already allowed — never further. */
async function bringLiveDeskUp(deps: AutopilotDeps, actor: string): Promise<void> {
  const ledger = deps.live.ledger;
  const mode = ledger.mode();
  if (mode === 'live' || mode === 'halted') return;
  if (!deps.live.keys.present()) return;
  const resume = liveResumeAllowed(ledger);
  if (!resume.ok && mode === 'dry-run') return; // already as far as the owner allowed
  const v = await verifyRobinhood(deps.live, 'trading-autopilot');
  if (!v.ok) return;
  if (resume.ok) {
    ledger.append({ kind: 'mode', mode: 'live', actor: 'trading-autopilot', note: `Resumed live for ${actor}: the owner confirmed live at ledger #${resume.confirmedSeq} and nothing changed or halted since.` });
    return;
  }
  if (mode !== 'dry-run') setLiveMode(deps.live, 'trading-autopilot', 'dry-run');
}

export interface TradingChainStatus {
  autopilot: AutopilotState;
  verdict: 'live' | 'dry-run' | 'paper-only' | 'off';
  summary: string;
  fixes: string[];
  kronos: KronosStatus & { forecasts_age_s: number | null };
  desk: { found: boolean; paused: boolean | null; shift: string | null; halted: string | null; practice: boolean | null; last_batch_at: number | null };
  jev: { connected: boolean; real: boolean; label: string; required: boolean };
  live: { mode: string; keys: boolean; verified_age_s: number | null; resume: string; last_note: string | null };
}

export async function tradingChainStatus(deps: AutopilotDeps): Promise<TradingChainStatus> {
  const now = nowOf(deps);
  const state = autopilotState(deps);
  const fixes: string[] = [];
  const k = deps.kronos.status();
  let desk: Record<string, unknown> | null = null;
  try { desk = deps.deskStatus ? await deps.deskStatus() : null; } catch { desk = null; }
  const lastBatch = desk ? Number((desk.last_batch as { at?: unknown } | undefined)?.at) || null : null;
  const forecastsAge = lastBatch ? now - lastBatch : null;
  const jevRaw = (desk?.jev ?? {}) as { connected?: unknown; stub?: unknown; label?: unknown };
  const settings = liveSettings(deps.live.ledger);
  const jev = { connected: jevRaw.connected === true, real: jevRaw.connected === true && jevRaw.stub !== true, label: String(jevRaw.label ?? 'unknown (no paper desk read)'), required: settings.requireJev };
  const redLine = (desk?.red_line ?? {}) as { halted?: unknown; reason?: unknown };
  const shift = (desk?.shift ?? {}) as { on?: unknown; reason?: unknown; crypto_only?: unknown };
  const deskSettings = (desk?.settings ?? {}) as { practice_mode?: unknown; crypto_around_clock?: unknown };
  const v = deps.live.ledger.latest('verify');
  const mode = deps.live.ledger.mode();
  const resume = liveResumeAllowed(deps.live.ledger);

  // Kronos
  if (k.state === 'blocked') fixes.push(`Kronos: ${k.note}`);
  if (state.on && k.state === 'stopped') fixes.push('Kronos is not running — switch the autopilot off and on.');
  if (forecastsAge != null && forecastsAge > 2 * 3600) fixes.push(`The desk's last forecast batch is ${Math.round(forecastsAge / 60)} min old — check Kronos and that the Markets room is green (START) in the CRM.`);
  // The desk and the judge
  if (!desk) fixes.push(`No paper desk to follow: connect the CRM ("connect my CRM"); its desk tool must declare ${PAPER_DESK_ROLE}.`);
  else {
    if (desk.paused === true) fixes.push('The Copy Trader belt is paused in Station — press START there.');
    if (redLine.halted === true) fixes.push(`The paper desk is halted: ${String(redLine.reason ?? 'red line')} — re-arm it in Station.`);
    if (shift.on === false && Number(deskSettings.crypto_around_clock) !== 1) fixes.push('The desk is off shift — turn on "Crypto around the clock" in the Copy Trader settings so crypto trades overnight.');
  }
  if (jev.required && !jev.real) fixes.push(`Jev is ${jev.connected ? 'only the offline stub' : 'not connected'} — the live desk buys nothing without a real judge. Set JEV_API_KEY (or OPENROUTER_API_KEY) on the CRM Worker.`);
  // Robinhood
  if (!deps.live.keys.present()) fixes.push('Robinhood: make the keypair, register the public key, attach the API key, verify (docs/trading/robinhood-live-pilot.md).');
  else if (!v?.ok) fixes.push(`Robinhood: the last read-only verify failed${v?.error ? ` (${v.error})` : ''} — fix the keys and verify again.`);
  if (mode === 'halted') fixes.push('The live desk is halted — read its last ledger lines, then set the mode again yourself.');
  else if (mode !== 'live' && deps.live.keys.present() && v?.ok && !resume.ok) fixes.push(`To trade real money: ${resume.why}.`);

  const verdict: TradingChainStatus['verdict'] = !state.on ? 'off' : mode === 'live' ? 'live' : mode === 'dry-run' ? 'dry-run' : 'paper-only';
  const summary = verdict === 'off' ? 'The trading autopilot is off.'
    : verdict === 'live' ? `Trading live: Kronos ${k.state}, Jev ${jev.real ? 'judging' : 'NOT judging (no buys)'}, the $${settings.grantUsd} Robinhood desk under your money rules.`
      : verdict === 'dry-run' ? 'Running as a dry run: Kronos and the desk work, the Robinhood desk records what it would do and places nothing.'
        : 'Paper only: Kronos and the paper desk run; Robinhood is not set up.';
  return {
    autopilot: state,
    verdict,
    summary,
    fixes,
    kronos: { ...k, forecasts_age_s: forecastsAge },
    desk: { found: Boolean(desk), paused: desk ? desk.paused === true : null, shift: desk ? String(shift.reason ?? (shift.on ? 'on' : 'off')) : null, halted: redLine.halted === true ? String(redLine.reason ?? 'halted') : null, practice: desk ? Number(deskSettings.practice_mode) === 1 : null, last_batch_at: lastBatch },
    jev,
    live: { mode, keys: deps.live.keys.present(), verified_age_s: v ? now - v.at : null, resume: resume.ok ? `may resume live (owner confirmed at #${resume.confirmedSeq})` : resume.why, last_note: liveDeskLastReport()?.note ?? null },
  };
}

/** The owner's CRM paper desk status, read through the CRM bridge by the tool that declares the role. */
export async function ownerDeskStatus(env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown> | null> {
  const crm = resolveRoninCrm(roninCrmOwnerTenant(env), env);
  if (!crm) return null;
  const tool = (await crm.tools()).find((t) => (t._meta as Record<string, unknown> | undefined)?.['solomon/role'] === PAPER_DESK_ROLE);
  return tool ? await crm.callTool<Record<string, unknown>>(tool.name, {}) : null;
}

let shared: { kronos: KronosSupervisor } | null = null;
export function sharedKronos(): KronosSupervisor {
  // The relay token: the env (headless/dev) or Solomon's vault; the Keychain service is passed through as is.
  return (shared ??= { kronos: new KronosSupervisor({ token: () => (process.env.RONIN_RELAY_TOKEN || '').trim() || relayTokenFromVault() }) }).kronos;
}

/** The process's own chain: the shared ledger, the vault keys, the owner's CRM desk and the shared Kronos supervisor. */
export function defaultAutopilotDeps(env: NodeJS.ProcessEnv = process.env): AutopilotDeps {
  return { live: { ledger: sharedLiveLedger(), keys: vaultKeyStore, paper: () => ownerPaperDesk(env) }, kronos: sharedKronos(), deskStatus: () => ownerDeskStatus(env) };
}

let timer: ReturnType<typeof setInterval> | null = null;
/** On boot: an autopilot that was on comes back on (Kronos restarted, the live desk as far as the owner allowed). */
export function startTradingAutopilot(deps: AutopilotDeps, env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || env.NODE_ENV === 'test' || String(env.SOLOMON_TRADING_AUTOPILOT ?? '').toLowerCase() === 'off') return false;
  // Boot: Kronos and the live desk come back as far as the owner allowed. After that the tick only keeps Kronos up.
  setTimeout(() => { if (autopilotState(deps).on) { deps.kronos.start(); void bringLiveDeskUp(deps, 'trading-autopilot').catch(() => {}); } }, 15_000).unref?.();
  timer = setInterval(() => { if (autopilotState(deps).on) deps.kronos.start(); }, 5 * 60_000);
  timer.unref?.();
  return existsSync(stateFileOf(deps));
}
export { sharedLiveLedger };
