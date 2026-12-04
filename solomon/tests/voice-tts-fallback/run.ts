#!/usr/bin/env tsx
// A SLOW OR UNHEALTHY BACKEND MUST NOT SILENCE THE VOICE LOOP.
//
// desktop/voice-tts-bridge.mjs returned 'speech_configuration_unavailable' whenever
// GET /api/voice-tts/configuration failed or named an unexpected engine — without
// falling back to the local base engine (macOS AVSpeech / say). warmAll then threw,
// voiceWarmReady stayed false, and every wake was rejected. Now a failing or odd
// configuration uses the base engine (local only), and the engine choice is resolved
// once per arm instead of costing a /configuration + /engines round-trip per cue.
//
// The backend HTTP is faked at the fetch boundary; the base engine is a recording fake.

import assert from 'node:assert/strict';

process.exitCode = 1; // only a completed run passes
let finished = false;
process.on('beforeExit', () => { if (!finished) console.error('voice-tts-fallback: did not finish — FAIL'); });

type Route = (url: string, init: any) => Promise<Response> | Response;

async function main(): Promise<void> {
  delete process.env.SOLOMON_VOICE_ALLOW_NIM; // the shipped default: NIM (cloud) voice off
  const { createVoiceEngineDispatcher } = await import(new URL('../../desktop/voice-tts-bridge.mjs', import.meta.url).href) as any;
  const originalFetch = globalThis.fetch;
  let passed = 0;
  const pass = (m: string) => { passed += 1; console.log(`PASS ${m}`); };

  function harness(route: Route, now?: () => number) {
    const hits: string[] = [];
    globalThis.fetch = (async (url: any, init: any) => { const u = String(url); hits.push(new URL(u).pathname); return route(u, init); }) as any;
    const base = {
      warms: 0, synths: 0,
      warm: async () => { base.warms += 1; return { ok: true, runtime: 'base-avspeech' }; },
      synthesize: async (input: any) => { base.synths += 1; return { ok: true, result: { cueId: input.request?.cueId, runtimeVersion: 'base-avspeech', durationMs: 900 } }; },
      cancel: () => {}, dispose: () => {},
    };
    const runner = createVoiceEngineDispatcher({ base, backendUrl: 'http://127.0.0.1:3999', ...(now ? { now } : {}) });
    return { hits, base, runner };
  }

  try {
    // VTF-01 (FAILING-FIRST): the configuration endpoint is DOWN → base audio anyway.
    {
      const h = harness(() => { throw new TypeError('fetch failed'); });
      const warm = await h.runner.warm();
      assert.equal(warm.ok, true, `warm must fall back to the base engine, got ${JSON.stringify(warm)}`);
      const said = await h.runner.synthesize({ request: { cueId: 'c1', text: 'Condition green.' } });
      assert.equal(said.ok, true, `synthesis must fall back to the base engine, got ${JSON.stringify(said)}`);
      assert.equal(said.result.runtimeVersion, 'base-avspeech');
      assert.equal(h.base.warms, 1); assert.equal(h.base.synths, 1);
      h.runner.dispose();
      pass('VTF-01 a failing /api/voice-tts/configuration still produces base (local) audio for warm and synthesis');
    }

    // VTF-02: HTTP 500 and an unexpected engine name also fall back.
    for (const [label, route] of [
      ['http 500', () => Response.json({ ok: false }, { status: 500 })],
      ['unexpected engine', (u: string) => (u.endsWith('/configuration') ? Response.json({ data: { preferredEngine: 'cloud-x', voice: 'v' } }) : Response.json({ data: { engines: [] } }))],
      ['malformed body', () => new Response('not json', { status: 200 })],
    ] as const) {
      const h = harness(route as Route);
      assert.equal((await h.runner.warm()).ok, true, `${label}: warm`);
      const said = await h.runner.synthesize({ request: { cueId: 'c', text: 'x' } });
      assert.equal(said.ok, true, `${label}: synthesize ${JSON.stringify(said)}`);
      assert.equal(h.base.synths, 1, `${label}: the base engine spoke`);
      h.runner.dispose();
    }
    pass('VTF-02 HTTP 500, an unexpected engine and a malformed body all fall back to the base engine');

    // VTF-03: the engine choice is cached per arm (one dispatcher per arm).
    {
      const h = harness((u) => (u.endsWith('/configuration')
        ? Response.json({ data: { preferredEngine: 'local', voice: 'v' } })
        : Response.json({ data: { engines: [{ id: 'chatterbox', available: false }] } })));
      await h.runner.warm();
      for (let i = 0; i < 5; i += 1) assert.equal((await h.runner.synthesize({ request: { cueId: `c${i}`, text: 'x' } })).ok, true);
      const config = h.hits.filter((p) => p.endsWith('/configuration')).length;
      const engines = h.hits.filter((p) => p.endsWith('/engines')).length;
      assert.equal(config, 1, `configuration fetched once per arm (got ${config})`);
      assert.ok(engines <= 1, `engines probed at most once per arm (got ${engines})`);
      assert.equal(h.base.synths, 5);
      h.runner.dispose();
      pass(`VTF-03 the engine choice is resolved once per arm (${config} configuration + ${engines} engines request for 5 cues)`);
    }

    // VTF-04: a device that HAS the local chatterbox profile still uses it; its failure falls back to base.
    {
      const wav = Buffer.alloc(244); wav.write('RIFF'); wav.write('WAVE', 8);
      let speakOk = true;
      const h = harness((u) => {
        if (u.endsWith('/configuration')) return Response.json({ data: { preferredEngine: 'local', voice: 'v' } });
        if (u.endsWith('/engines')) return Response.json({ data: { engines: [{ id: 'chatterbox', available: true }] } });
        return speakOk
          ? Response.json({ data: { ok: true, engine: 'chatterbox', audioBase64: wav.toString('base64'), sampleRate: 24000, durationMs: 5 } })
          : Response.json({ data: { ok: false } }, { status: 500 });
      });
      const a = await h.runner.synthesize({ request: { cueId: 'a', text: 'x' } });
      assert.equal(a.ok, true); assert.equal(a.result.runtimeVersion, 'voice-tts-chatterbox');
      speakOk = false;
      const b = await h.runner.synthesize({ request: { cueId: 'b', text: 'x' } });
      assert.equal(b.ok, true); assert.equal(b.result.runtimeVersion, 'base-avspeech', 'a failed local profile falls back to base');
      h.runner.dispose();
      pass('VTF-04 the local chatterbox profile is still used when available, and falls back to base when it fails');
    }

    // VTF-05: the fallback never reaches the cloud voice (NIM stays off by default).
    {
      const h = harness((u) => (u.endsWith('/configuration')
        ? Response.json({ data: { preferredEngine: 'nim', configured: true, voice: 'v' } })
        : Response.json({ data: { engines: [] } })));
      assert.equal((await h.runner.synthesize({ request: { cueId: 'n', text: 'x' } })).ok, true);
      assert.ok(!h.hits.some((p) => p.endsWith('/speak')), 'no cloud synthesis request without SOLOMON_VOICE_ALLOW_NIM=1');
      assert.equal(h.base.synths, 1);
      h.runner.dispose();
      pass('VTF-05 a NIM configuration without SOLOMON_VOICE_ALLOW_NIM=1 speaks through the base engine, never the cloud');
    }

    // VTF-06: a TRANSIENT failure (backend still warming) is not cached for the whole arm.
    // The first cue speaks base; once the backend is healthy a later cue in the SAME arm
    // re-resolves and uses the local chatterbox profile. A healthy choice stays cached.
    {
      const { TRANSIENT_ENGINE_RETRY_MS } = await import(new URL('../../desktop/voice-tts-bridge.mjs', import.meta.url).href) as any;
      const wav = Buffer.alloc(244); wav.write('RIFF'); wav.write('WAVE', 8);
      let clock = 50_000;
      let healthy = false; let enginesUp = true;
      const h = harness((u) => {
        if (!healthy) throw new TypeError('fetch failed');
        if (u.endsWith('/configuration')) return Response.json({ data: { preferredEngine: 'local', voice: 'v' } });
        if (u.endsWith('/engines')) { if (!enginesUp) throw new TypeError('fetch failed'); return Response.json({ data: { engines: [{ id: 'chatterbox', available: true }] } }); }
        return Response.json({ data: { ok: true, engine: 'chatterbox', audioBase64: wav.toString('base64'), sampleRate: 24000, durationMs: 5 } });
      }, () => clock);
      const first = await h.runner.synthesize({ request: { cueId: 'w1', text: 'x' } });
      assert.equal(first.result.runtimeVersion, 'base-avspeech', 'backend warming → base speaks');
      healthy = true;
      clock += 1000;
      const soon = await h.runner.synthesize({ request: { cueId: 'w2', text: 'x' } });
      assert.equal(soon.result.runtimeVersion, 'base-avspeech', 'within the retry window the transient choice is reused (no per-cue hammering)');
      clock += TRANSIENT_ENGINE_RETRY_MS;
      const later = await h.runner.synthesize({ request: { cueId: 'w3', text: 'x' } });
      assert.equal(later.result.runtimeVersion, 'voice-tts-chatterbox', 'after the retry window a now-healthy backend is re-resolved within the same arm');
      const configHits = h.hits.filter((p) => p.endsWith('/configuration')).length;
      clock += 10 * TRANSIENT_ENGINE_RETRY_MS;
      await h.runner.synthesize({ request: { cueId: 'w4', text: 'x' } });
      assert.equal(h.hits.filter((p) => p.endsWith('/configuration')).length, configHits, 'a healthy choice stays cached for the arm');
      h.runner.dispose();
      // An unreachable /engines probe is transient too.
      clock = 0; healthy = true; enginesUp = false;
      const g = harness(((u: string) => {
        if (u.endsWith('/configuration')) return Response.json({ data: { preferredEngine: 'local', voice: 'v' } });
        if (u.endsWith('/engines')) { if (!enginesUp) throw new TypeError('fetch failed'); return Response.json({ data: { engines: [{ id: 'chatterbox', available: true }] } }); }
        return Response.json({ data: { ok: true, engine: 'chatterbox', audioBase64: wav.toString('base64'), sampleRate: 24000, durationMs: 5 } });
      }) as Route, () => clock);
      assert.equal((await g.runner.synthesize({ request: { cueId: 'e1', text: 'x' } })).result.runtimeVersion, 'base-avspeech');
      enginesUp = true; clock += TRANSIENT_ENGINE_RETRY_MS;
      assert.equal((await g.runner.synthesize({ request: { cueId: 'e2', text: 'x' } })).result.runtimeVersion, 'voice-tts-chatterbox', 'an engines-probe outage is retried too');
      g.runner.dispose();
      pass('VTF-06 a transient configuration/engines failure is retried after TRANSIENT_ENGINE_RETRY_MS in the same arm; a healthy choice stays cached');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log(`\nvoice-tts-fallback ${passed}/6`);
  finished = true;
  process.exitCode = passed === 6 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; finished = true; });
