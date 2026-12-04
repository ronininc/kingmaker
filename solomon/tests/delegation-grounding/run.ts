// Proof of delegation GROUNDING — a brain output through Solomon's evidence + answer-contract spine.
// Hermetic, pure. Also proves the SOURCE-VERIFICATION step: a delegated source stays UNVERIFIED until
// Solomon INDEPENDENTLY corroborates it, at which point it is promoted to ONLINE_PROVEN with a raised
// confidence (the injected corroborator means no socket is opened here).
import { createResultsHarness } from '../meta-governance/setup.js';
import { extractSourcesFromOutput, groundDelegatedOutput, verifyDelegatedSources, type SourceCorroboration } from '../../server/src/runtime/delegation-grounding.js';
import { corroborateDelegatedSources, corroborationFromFetch, type SourceCorroborator } from '../../server/src/runtime/delegation-verification.js';

const h = createResultsHarness('DELEGATION GROUNDING (police brain output)');
h.start();

// DG-01 source extraction
const withUrls = 'Top picks: Acme (https://acme.com) and Globex — see https://www.globex.io/about for details.';
const found = extractSourcesFromOutput(withUrls);
h.check('DG-01 extracts both URLs', found.length === 2 && found.some((f) => f.url.includes('acme.com')) && found.some((f) => f.url.includes('globex.io')), JSON.stringify(found.map((f) => f.url)));
h.check('DG-01b a URL label is the host', found.some((f) => f.label === 'acme.com'), JSON.stringify(found.map((f) => f.label)));
h.check('DG-01c a plain output has zero sources', extractSourcesFromOutput('just some prose, no links').length === 0, '');
h.check('DG-01d trailing punctuation is trimmed off the url', extractSourcesFromOutput('see https://x.com/page).').every((f) => !/[).]$/.test(f.url)), '');

// DG-02 grounding gives the delegated answer the governed treatment
const g = groundDelegatedOutput({ query: 'best coffee near me', output: withUrls, brain: 'claude' });
h.check('DG-02 grounded result has 2 sources', g.sources.length === 2, `${g.sources.length}`);
h.check('DG-02b sources are marked UNVERIFIED (model-cited, not proven)', g.sources.every((s) => s.state === 'UNVERIFIED' && /not yet source-verified/i.test(s.acceptedBecause ?? '')), '');
h.check('DG-02c a confidence + band are present and LOW (unverified)', typeof g.confidence === 'number' && g.band === 'LOW', `${g.confidence}/${g.band}`);
h.check('DG-02d a non-empty simpleLine (the terse governed line)', typeof g.simpleLine === 'string' && g.simpleLine.trim().length > 0, g.simpleLine);
h.check('DG-02e fullText is the original brain output (the details lane)', g.fullText === withUrls, '');
h.check('DG-02f surfaceTarget routes the sources to a surface', g.surfaceTarget === 'wall' || g.surfaceTarget === 'globe', g.surfaceTarget);

// DG-03 a no-source answer is honest, never invents grounding
const g0 = groundDelegatedOutput({ query: 'write a haiku', output: 'quiet morning light', brain: 'openai' });
h.check('DG-03 no-source answer → zero sources, still a simpleLine', g0.sources.length === 0 && g0.simpleLine.trim().length > 0, JSON.stringify({ s: g0.sources.length, line: g0.simpleLine }));
h.check('DG-03b confidence stays low for an ungrounded delegated answer', (g0.confidence ?? 100) <= 35, `${g0.confidence}`);

const acmeUrl = g.sources.find((s) => (s.url ?? '').includes('acme.com'))!.url!;
const globexUrl = g.sources.find((s) => (s.url ?? '').includes('globex.io'))!.url!;
const lowConfidence = typeof g.confidence === 'number' ? g.confidence : 0; // the UNVERIFIED baseline (35)

// DG-04 the VERIFICATION step: only sources Solomon actually corroborated are promoted
// DG-04a no corroboration at all → the answer is returned UNCHANGED (still UNVERIFIED / LOW)
const vNone = verifyDelegatedSources(g, { query: 'best coffee near me', brain: 'claude' }, []);
h.check('DG-04a nothing corroborated → sources stay UNVERIFIED, confidence unchanged', vNone.sources.every((s) => s.state === 'UNVERIFIED') && vNone.confidence === g.confidence, `${vNone.confidence}`);

// DG-04b an UNFETCHED verdict (corroborated:false) never promotes a source
const vUnfetched = verifyDelegatedSources(g, { query: 'q', brain: 'claude' }, [{ url: acmeUrl, corroborated: false, reason: 'HTTP_ERROR: 404' }]);
h.check('DG-04b an uncorroborated source stays UNVERIFIED', vUnfetched.sources.every((s) => s.state === 'UNVERIFIED'), JSON.stringify(vUnfetched.sources.map((s) => s.state)));

// DG-04c one corroborated source → that ONE becomes ONLINE_PROVEN, the other stays UNVERIFIED, confidence rises
const vOne = verifyDelegatedSources(g, { query: 'q', brain: 'claude' }, [{ url: acmeUrl, corroborated: true, finalUrl: acmeUrl }]);
const acme = vOne.sources.find((s) => (s.url ?? '').includes('acme.com'))!;
const globex = vOne.sources.find((s) => (s.url ?? '').includes('globex.io'))!;
h.check('DG-04c corroborated source is promoted UNVERIFIED → ONLINE_PROVEN', acme.state === 'ONLINE_PROVEN' && /independently fetched and corroborated/i.test(acme.acceptedBecause ?? ''), `${acme.state}`);
h.check('DG-04c-ii the uncorroborated source is left UNVERIFIED', globex.state === 'UNVERIFIED', `${globex.state}`);
h.check('DG-04c-iii confidence RISES above the unverified baseline', typeof vOne.confidence === 'number' && vOne.confidence > lowConfidence && vOne.band !== 'LOW', `${vOne.confidence}/${vOne.band} vs baseline ${lowConfidence}`);

// DG-04d ALL corroborated → both ONLINE_PROVEN, confidence higher still (grounded band)
const vAll = verifyDelegatedSources(g, { query: 'q', brain: 'claude' }, [
  { url: acmeUrl, corroborated: true, finalUrl: acmeUrl },
  { url: globexUrl, corroborated: true, finalUrl: globexUrl },
]);
h.check('DG-04d all corroborated → every source ONLINE_PROVEN', vAll.sources.every((s) => s.state === 'ONLINE_PROVEN'), JSON.stringify(vAll.sources.map((s) => s.state)));
h.check('DG-04d-ii fully-corroborated confidence beats the one-source case', typeof vAll.confidence === 'number' && vAll.confidence > (vOne.confidence ?? 0), `${vAll.confidence} > ${vOne.confidence}`);

// DG-05 corroborationFromFetch maps a real native-web-fetch outcome to a verdict (pure)
h.check('DG-05 an ok fetch outcome → corroborated', corroborationFromFetch(acmeUrl, { ok: true, url: acmeUrl, requestedUrl: acmeUrl, status: 200, contentType: 'text/html', body: '', truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: 0 }).corroborated === true, '');
h.check('DG-05b a blocked fetch outcome → NOT corroborated, reason carried', (() => { const c = corroborationFromFetch(acmeUrl, { ok: false, code: 'PRIVATE_ADDRESS', reason: 'points at loopback', url: acmeUrl }); return c.corroborated === false && /PRIVATE_ADDRESS/.test(c.reason ?? ''); })(), '');

async function main(): Promise<void> {
  // DG-06 the WIRING: corroborateDelegatedSources drives the promotion through an INJECTED corroborator
  // (no socket) — proving the native-web-fetch lane is composed WITH, not bypassed. Corroborates acme only.
  const checked: string[] = [];
  const stub: SourceCorroborator = async (url) => {
    checked.push(url);
    return { url, corroborated: url.includes('acme.com') } satisfies SourceCorroboration;
  };
  const wired = await corroborateDelegatedSources(g, { query: 'q', brain: 'claude' }, { corroborator: stub });
  const wAcme = wired.sources.find((s) => (s.url ?? '').includes('acme.com'))!;
  const wGlobex = wired.sources.find((s) => (s.url ?? '').includes('globex.io'))!;
  h.check('DG-06 the corroborator was called for each http(s) source', checked.length === 2 && checked.every((u) => /^https?:\/\//.test(u)), JSON.stringify(checked));
  h.check('DG-06b corroborated source promoted to ONLINE_PROVEN, other left UNVERIFIED', wAcme.state === 'ONLINE_PROVEN' && wGlobex.state === 'UNVERIFIED', `${wAcme.state}/${wGlobex.state}`);
  h.check('DG-06c wiring raises confidence above the unverified baseline', typeof wired.confidence === 'number' && wired.confidence > lowConfidence, `${wired.confidence} vs ${lowConfidence}`);

  // DG-06d a corroborator that throws never promotes and never crashes the pass (fail-safe)
  const throwing: SourceCorroborator = async () => { throw new Error('boom'); };
  const safe = await corroborateDelegatedSources(g, { query: 'q', brain: 'claude' }, { corroborator: throwing });
  h.check('DG-06d a throwing corroborator leaves every source UNVERIFIED', safe.sources.every((s) => s.state === 'UNVERIFIED'), JSON.stringify(safe.sources.map((s) => s.state)));

  h.finish();
}
void main();
