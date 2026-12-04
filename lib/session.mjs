// The owner session: the one place that holds the launch nonce. It is Sol Ghost's equivalent of the
// desktop's authoritative window — a terminal you are sitting at. Typed lines from THIS terminal carry the
// nonce (operator_typed); `sol-ghost say` from other shells and MCP clients never do, so they can only
// propose.
//
// VOICE: SOL_GHOST_VOICE_AUTHORITY (or `sol-ghost voice`), Sol Ghost's own rule; Solomon's verified-owner
// rule is Solomon's.
//   owner (default)  What Sol Ghost hears while AWAKE is the owner's word, the same as typing it here: text +
//                    the nonce. It runs GREEN commands, proposals wait for a spoken or typed yes, and RED still
//                    needs its two challenge words ("confirm <words>"). Waking it ("ghost, wake up") is the only
//                    gate, so anything audible while it is awake has that authority.
//   verified         Opt-in, with a voiceprint enrolled (sol-ghost enroll): a spoken turn goes as voice with only
//                    its own solvox2 attestation (minted for its exact text), never the nonce. Solomon makes it
//                    owner_voice only when the enrolled owner said it live; anyone else can ask but not act.
//   propose          Spoken turns are a local program's (text, no nonce): propose-only; approvals typed.

import { cancelProposal, confirmProposal, pendingProposals, streamControlEvents, turn } from './client.mjs';
import { DESKTOP_NONCE_HEADER, VOICE_ATTESTATION_HEADER } from './profile.mjs';
import { evidenceTargets, openEvidence } from './evidence.mjs';
import { speak } from './voice.mjs';

const YES = /^(y|yes|yeah|yep|yup|go|go ahead|yes,? go ahead|do it|confirm|approve|approved|ok|okay)[.!]?$/i;
const NO = /^(n|no|nope|cancel|stop|don'?t|never mind|nevermind)[.!]?$/i;

/** Pure: what a typed console line is. */
export function classifyLine(line) {
  const t = String(line ?? '').trim();
  if (!t) return 'empty';
  if (/^:(q|quit|exit)$/i.test(t)) return 'quit';
  if (/^:(help|h|\?)$/i.test(t)) return 'help';
  if (/^:(pending|p)$/i.test(t)) return 'pending';
  if (YES.test(t)) return 'yes';
  if (NO.test(t)) return 'no';
  return 'text';
}

/** Pure: the newest pending proposal (the one a bare yes/no refers to). */
export function newestPending(proposals) {
  return [...(proposals ?? [])].filter((p) => p && p.status === 'PENDING').sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

/** The voice authorities, default first. */
export const VOICE_AUTHORITIES = Object.freeze(['owner', 'verified', 'propose']);

/**
 * Pure: how a turn goes over the wire. Typed here → text + the nonce. Spoken: 'owner' → text + the nonce;
 * 'propose' → text with no nonce (a local program); 'verified' → mode 'voice' with only its own attestation,
 * so Solomon decides from the voiceprint (owner_voice, or unverified voice that can ask but not act).
 */
export function turnWire({ owner = false, mode = 'text', voiceAuthority = 'owner' } = {}) {
  if (mode === 'voice') {
    return voiceAuthority === 'verified'
      ? { mode: 'voice', owner: false, spoken: true, attested: true }
      : { mode: 'text', owner: voiceAuthority === 'owner', spoken: true };
  }
  return { mode, owner: owner === true, spoken: false };
}

/** SOL_GHOST_VOICE_AUTHORITY wins, then the saved choice (`sol-ghost voice`), then 'owner'. Pure. */
export function resolveVoiceAuthority(env = process.env, saved = '') {
  const pick = (v) => { const t = String(v ?? '').trim().toLowerCase(); return VOICE_AUTHORITIES.includes(t) ? t : null; };
  return pick(env.SOL_GHOST_VOICE_AUTHORITY) ?? pick(saved) ?? 'owner';
}

/**
 * Pure: the headers of one turn. The console nonce, or a solvox2 attestation, never both: an attestation on
 * a text turn would make Solomon judge it as voice (principal-verifier rule a), not as typed.
 */
export function turnHeaders({ owner, attestation, nonce }) {
  if (owner) return { [DESKTOP_NONCE_HEADER]: nonce };
  return typeof attestation === 'string' && attestation.startsWith('solvox2.') ? { [VOICE_ATTESTATION_HEADER]: attestation } : {};
}

export function createOwnerSession({ port, secrets, runtimeHome, onState = () => {}, out = (line) => process.stdout.write(`${line}\n`), voiceOut = true, log = () => {}, voiceAuthority = resolveVoiceAuthority(), turnImpl = turn }) {
  const ownerHeaders = { [DESKTOP_NONCE_HEADER]: secrets.nonce };
  let conversationId = null;
  let pending = [];
  let speakingDepth = 0;
  let current = null;
  let lastAwaitingTurn = false;

  async function say(text) {
    const line = String(text ?? '').trim();
    if (!line) return;
    out(`  ◆ ${line}`);
    if (!voiceOut) return;
    speakingDepth += 1;
    onState('speaking', { line: line.slice(0, 200) });
    const handle = speak(line);
    current = handle;
    try { await handle.done; } finally { speakingDepth -= 1; if (current === handle) current = null; }
  }

  async function refreshPending() {
    const r = await pendingProposals(port, { headers: ownerHeaders }).catch(() => null);
    const list = r?.json?.data?.proposals ?? r?.json?.data ?? [];
    pending = Array.isArray(list) ? list : [];
    return pending;
  }

  function describe(p) {
    const who = p.requester?.kind && p.requester.kind !== 'operator_typed' ? ` (asked by ${p.requester.kind.replace(/_/g, ' ')})` : '';
    return `[${p.riskTier ?? '?'}] ${p.summary ?? p.origin}${who}${p.challenge ? ` — type the words: ${p.challenge}` : ''}`;
  }

  /** A governed turn. `owner` = typed at this terminal (nonce); mode 'voice' = heard while awake (turnWire).
   *  `attestation` (a solvox2 token for exactly `text`) is sent only under the 'verified' voice authority. */
  async function runTurn(text, { owner, mode = 'text', attestation = null }) {
    const wire = turnWire({ owner, mode, voiceAuthority });
    const headers = turnHeaders({ owner: wire.owner, attestation: wire.attested ? attestation : null, nonce: secrets.nonce });
    const r = await turnImpl(port, { text, conversationId, mode: wire.mode, headers });
    if (r.conversationId) conversationId = r.conversationId;
    lastAwaitingTurn = r.confirmationRequired;
    const d = r.raw?.data ?? {};
    log('turn', { spoken: wire.spoken, asOwner: wire.owner, route: r.route, disposition: d.conversationResult?.disposition, controlSurface: d.controlSurface, output: d.output ? JSON.stringify(d.output).slice(0, 1500) : null });
    if (!r.ok) { await say(r.spoken || `That turn failed (HTTP ${r.status}).`); return { followUp: false }; }
    // Evidence opens as native windows (Preview, QuickTime, the browser) while Solomon says the line.
    if (runtimeHome && process.env.SOL_GHOST_OPEN_EVIDENCE !== '0') openEvidence(evidenceTargets(r.raw, { port, runtimeHome }), { log });
    await say(r.spoken);
    if (r.confirmationRequired) {
      await refreshPending();
      if (newestPending(pending)) {
        const how = wire.spoken && wire.owner ? '  ↳ say or type yes to approve, no to cancel'
          : wire.attested ? '  ↳ say "yes, go ahead" (your enrolled voice) or type y to approve; n to cancel'
            : '  ↳ type y to approve, n to cancel';
        out(how);
      }
    }
    return { followUp: r.confirmationRequired || /\?\s*$/.test(r.spoken) };
  }

  /** Approve/cancel the newest pending proposal, bound to its id (never a grammar guess). */
  async function decide(kind, readChallenge) {
    await refreshPending();
    const p = newestPending(pending);
    if (!p) {
      // A legacy confirmation that lives only in the conversation (no broker proposal): answer it there.
      if (lastAwaitingTurn && conversationId) return runTurn(kind === 'yes' ? 'yes, go ahead' : 'cancel', { owner: true });
      return say('Nothing is waiting for a yes.');
    }
    if (kind === 'no') {
      const r = await cancelProposal(port, p.proposalId, { headers: ownerHeaders });
      return say(r.json?.data?.spoken || (r.ok ? 'Cancelled. Nothing was changed.' : `Cancel failed (HTTP ${r.status}).`));
    }
    const typedChallenge = p.challenge ? await readChallenge(p.challenge) : undefined;
    const r = await confirmProposal(port, p.proposalId, { typedChallenge, headers: ownerHeaders });
    const data = r.json?.data ?? {};
    return say(data.spoken || data.message || (r.ok ? 'Approved.' : `Not approved: ${data.outcome || r.json?.error || r.status}.`));
  }

  /** Server-pushed control events: new proposals from voice / MCP / other programs show up here. */
  function watchControlEvents(signal) {
    const seen = new Set();
    const loop = async () => {
      while (!signal.aborted) {
        try {
          await streamControlEvents(port, {
            headers: ownerHeaders,
            signal,
            onEvent: async ({ type, data }) => {
              log('control_event', { type });
              if (type === 'snapshot' && Array.isArray(data?.proposals)) pending = data.proposals;
              else await refreshPending();
              onState(pending.some((p) => p.status === 'PENDING') ? 'waiting' : 'clear', { pending: pending.filter((p) => p.status === 'PENDING').length });
              for (const p of pending) {
                if (p.status !== 'PENDING' || seen.has(p.proposalId)) continue;
                seen.add(p.proposalId);
                out(`  ⧗ waiting for you: ${describe(p)}`);
              }
              if (typeof data?.spoken === 'string' && type !== 'snapshot') await say(data.spoken);
            },
          });
        } catch (error) {
          if (signal.aborted) return;
          log('control_events_dropped', { message: String(error?.message || error).slice(0, 160) });
        }
        // The stream ended (server restart): reconnect after a short pause.
        await new Promise((r) => setTimeout(r, 2_000));
      }
    };
    void loop();
  }

  return {
    say,
    isSpeaking: () => speakingDepth > 0,
    interrupt: () => { current?.stop(); },
    runTurn,
    decide,
    refreshPending,
    describe,
    watchControlEvents,
    voiceAuthority,
    get conversationId() { return conversationId; },
    get pending() { return pending; },
  };
}
