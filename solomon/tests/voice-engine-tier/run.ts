#!/usr/bin/env tsx
// The voice-engine tier is the single capability-gated decision for which voice
// speaks. It must be deterministic and TRUTHFUL: never mark a human engine active
// unless it is installed AND fits (or reachable via mesh); Kokoro is the floor;
// a 24 GB+ host unlocks the human engines; a mesh node offloads them even on 8 GB.

import assert from 'node:assert/strict';
import { resolveVoiceEngineTier, resolveVoiceEngineTierFromHost, detectOsSpeechSynthesis, VOICE_ENGINE_TIER_VERSION } from '../../server/src/runtime/voice-engine-tier.ts';
import { kokoroEngineAvailable, systemEngineAvailable } from '../../server/src/runtime/voice-synthesis.ts';

const GB = 1024 ** 3;
let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

// 8 GB (the operator's M3) with Kokoro packaged → Kokoro floor; human engines OFF.
const eight = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { kokoro: true } });
check('VET-01 schema version', eight.schemaVersion === VOICE_ENGINE_TIER_VERSION);
check('VET-02 8GB is memory-serialized', eight.memorySerialized === true);
check('VET-03 8GB active = kokoro (floor)', eight.active === 'kokoro');
check('VET-04 8GB human engines NOT available (need 24GB)', eight.tiers.filter((t) => t.id === 'chatterbox' || t.id === 'styletts2').every((t) => t.available === false && t.fitsLocally === false));
check('VET-05 8GB upgrade hint names 24GB and never a mesh peer', /24 GB/.test(eight.upgradeHint) && !/mesh/i.test(eight.upgradeHint));

// 8 GB, Kokoro not installed → OS speech synthesis floor (never a fake human voice).
const bare = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: {} });
check('VET-06 8GB, nothing installed → speechsynthesis floor', bare.active === 'speechsynthesis');

// 24 GB, Kokoro only → human engines are CAPABLE but not ACTIVE (honest: not installed).
const twentyFour = resolveVoiceEngineTier({ totalMemoryBytes: 24 * GB, performanceCores: 8, installed: { kokoro: true } });
check('VET-07 24GB is NOT memory-serialized', twentyFour.memorySerialized === false);
check('VET-08 24GB bestLocalCapable = chatterbox', twentyFour.bestLocalCapable === 'chatterbox');
check('VET-09 24GB active still kokoro when human engine not installed', twentyFour.active === 'kokoro');
check('VET-10 24GB marks chatterbox fitsLocally but unavailable (not installed)', twentyFour.tiers.some((t) => t.id === 'chatterbox' && t.fitsLocally === true && t.available === false));

// 24 GB, Chatterbox installed → human voice ACTIVE.
const human = resolveVoiceEngineTier({ totalMemoryBytes: 32 * GB, performanceCores: 10, installed: { kokoro: true, chatterbox: true } });
check('VET-11 32GB + chatterbox installed → active chatterbox', human.active === 'chatterbox');

// Device-keyed: an 8 GB device speaks with its OWN best engine — no peer ever speaks for it.
const keyed = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { kokoro: true } });
check('VET-12 8GB speaks locally (kokoro); the decision carries no mesh/offload field', keyed.active === 'kokoro' && !('meshOffload' in keyed));

// Determinism.
const a = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { kokoro: true } });
check('VET-13 deterministic', JSON.stringify(a) === JSON.stringify(eight));

// Piper — the ultra-light ONNX floor. Installed with no Kokoro → Piper speaks (a real
// neural voice above the OS floor), and it fits even on a memory-serialized 8 GB host.
const piperOnly = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { piper: true } });
check('VET-14 8GB + piper only → active piper (ultra-light ONNX floor above OS speech)', piperOnly.active === 'piper');
check('VET-15 piper fits on 8GB, available, MIT-licensed', piperOnly.tiers.some((t) => t.id === 'piper' && t.fitsLocally === true && t.available === true && t.license === 'MIT'));
// Both installed → Kokoro outranks Piper (Piper is the lighter fallback BELOW it, not a downgrade):
// Kokoro speaks, yet Piper stays available underneath — the fallback that would win if Kokoro weren't there.
const both = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { piper: true, kokoro: true } });
check('VET-16 8GB + piper & kokoro → kokoro wins, piper still available as the lighter fallback',
  both.active === 'kokoro' && both.tiers.some((t) => t.id === 'piper' && t.available === true));

// ── The HOST resolver reports what is actually installed (it used to hard-code Kokoro and an OS
// voice on every host, so a bare Linux install claimed "Kokoro (packaged) is installed and fits"
// while /api/voice-tts/engines on the same backend said Kokoro and system speech were missing).
const onPath = (bins: string[]) => (p: string) => bins.includes(p);
const bareLinux = resolveVoiceEngineTierFromHost(undefined, { platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, kokoroAvailable: () => false, fileExists: onPath([]) });
check('VET-17 bare Linux (no Kokoro staged, no spd-say/espeak): Kokoro NOT installed', bareLinux.tiers.some((t) => t.id === 'kokoro' && t.available === false && /not installed/.test(t.reason)));
check('VET-18 bare Linux: OS speech synthesis NOT installed, and the active reason says no local voice is available',
  bareLinux.tiers.some((t) => t.id === 'speechsynthesis' && t.available === false) && /No local voice engine is available/.test(bareLinux.activeReason) && !/installed and fits/.test(bareLinux.activeReason));
const espeakLinux = resolveVoiceEngineTierFromHost(undefined, { platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, kokoroAvailable: () => false, fileExists: onPath(['/usr/bin/espeak-ng']) });
check('VET-19 Linux with espeak-ng on PATH: OS speech synthesis installed and active', espeakLinux.active === 'speechsynthesis' && espeakLinux.tiers.some((t) => t.id === 'speechsynthesis' && t.available === true));
const mac = resolveVoiceEngineTierFromHost(undefined, { platform: 'darwin', env: {}, kokoroAvailable: () => false, fileExists: onPath(['/usr/bin/say']) });
check('VET-20 macOS with /usr/bin/say: OS speech synthesis installed', mac.tiers.some((t) => t.id === 'speechsynthesis' && t.available === true));
check('VET-21 Windows: SAPI counts as OS speech synthesis', detectOsSpeechSynthesis({ platform: 'win32', env: {}, fileExists: onPath([]) }).installed === true);
const staged = resolveVoiceEngineTierFromHost(undefined, { platform: 'darwin', env: {}, kokoroAvailable: () => true, fileExists: onPath(['/usr/bin/say']) });
check('VET-22 Kokoro staged (sidecar + venv present) → active kokoro', staged.active === 'kokoro');
// On THIS host, the tier agrees with the engines route (same presence checks), whatever is installed here.
const here = resolveVoiceEngineTierFromHost();
check(`VET-23 this host: kokoro tier (${kokoroEngineAvailable().ok}) matches /api/voice-tts/engines`, here.tiers.some((t) => t.id === 'kokoro' && t.available === (kokoroEngineAvailable().ok && t.fitsLocally)));
check(`VET-24 this host (${process.platform}): OS speech tier matches detection (${detectOsSpeechSynthesis().installed})${process.platform === 'darwin' ? ` and the say engine (${systemEngineAvailable()})` : ''}`,
  here.tiers.some((t) => t.id === 'speechsynthesis' && t.available === detectOsSpeechSynthesis().installed)
  && (process.platform !== 'darwin' || detectOsSpeechSynthesis().installed === systemEngineAvailable()));
// The pure resolver: an explicitly absent OS voice is never reported available.
const noOs = resolveVoiceEngineTier({ totalMemoryBytes: 8 * GB, performanceCores: 4, installed: { speechsynthesis: false } });
check('VET-25 pure resolver: installed.speechsynthesis=false → OS voice unavailable', noOs.tiers.some((t) => t.id === 'speechsynthesis' && t.available === false));

console.log(`\nvoice-engine-tier ${passed}/${passed}`);
