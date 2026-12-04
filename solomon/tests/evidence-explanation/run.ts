import { strict as assert } from 'node:assert';
import { explainEvidenceSource } from '../../server/src/intelligence/evidence-explanation.js';
import type { ConfidenceReport, EvidenceSource } from '../../contracts/types.js';

// reasoning-as-inspectable-source: selecting a box must yield a SPECIFIC spoken explanation of THAT
// box's evidence (and its confidence), never a generic blurb — including Solomon's own reasoning.

// 1 + 3. A proven web/news source names its OWN label, its domain, and the exact passage it rests on.
{
  const webSource: EvidenceSource = {
    provenance: 'news',
    label: 'Reuters — Fed holds rates',
    value: 'The Federal Reserve held rates steady',
    detail: 'reuters.com',
    url: 'https://www.reuters.com/markets/us/fed-holds',
    excerpt: 'The Federal Reserve held its benchmark rate steady on Wednesday, citing cooling inflation.',
    acceptedBecause: 'Accepted: news reporting (reuters.com) — fetched this turn; corroborate before acting on it alone.',
    state: 'ONLINE_PROVEN',
  };
  const out = explainEvidenceSource(webSource);
  assert.ok(out.spoken.includes('Reuters — Fed holds rates'), 'spoken names the source label');
  assert.ok(/reuters\.com/.test(out.spoken), 'spoken names the domain');
  assert.ok(/held its benchmark rate steady/.test(out.spoken), 'spoken quotes the passage');
  assert.ok(/news report/i.test(out.spoken), 'spoken names the provenance kind');
  assert.ok(!/^this source/i.test(out.spoken), 'not the generic fallback');
  assert.ok(out.detail.includes('reuters.com') && out.detail.includes('cooling inflation'), 'detail carries domain + full passage');
}

// 2. Solomon's OWN reasoning box is explained AS advisory inference (never certified proof) and carries
//    the spoken confidence phrase.
{
  const report: ConfidenceReport = {
    percent: 55,
    corroboratingSources: 0,
    sufficiency: 'partial',
    band: 'MODERATE',
    isGuess: false,
    suggestions: [],
  };
  const reasoningSource: EvidenceSource = {
    provenance: 'reasoning',
    label: 'Solomon inference',
    value: 'Likely a stale cache',
    excerpt: 'Likely the cause is a stale cache given the timing of the last deploy.',
    acceptedBecause: 'Accepted as REASONING only: no external source backs this line — it is Solomon’s own inference, not proof.',
    state: 'UNVERIFIED',
  };
  const out = explainEvidenceSource(reasoningSource, report);
  assert.ok(/advisory inference/i.test(out.spoken), 'explained as advisory inference');
  assert.ok(/not certified proof/i.test(out.spoken), 'explicitly never certified proof');
  assert.ok(/stale cache/.test(out.spoken), 'names its own inferred line, not a generic blurb');
  assert.ok(out.spoken.includes('55%'), 'carries the spoken confidence score');
  assert.ok(/moderate/i.test(out.spoken), 'confidence phrase names the band');
}

// Specificity: two different sources yield two different spoken lines (never one shared blurb).
{
  const a: EvidenceSource = { provenance: 'web', label: 'Alpha', value: 'a', url: 'https://alpha.example', excerpt: 'Alpha passage.', state: 'ONLINE_PROVEN' };
  const b: EvidenceSource = { provenance: 'web', label: 'Beta', value: 'b', url: 'https://beta.example', excerpt: 'Beta passage.', state: 'ONLINE_PROVEN' };
  assert.notEqual(explainEvidenceSource(a).spoken, explainEvidenceSource(b).spoken, 'distinct sources → distinct explanations');
}

// A deterministic tool box names the computed value rather than a fetched passage.
{
  const clock: EvidenceSource = {
    provenance: 'deterministic_tool',
    label: 'System clock',
    value: '2:14 PM',
    acceptedBecause: 'Accepted: answered by a deterministic local tool, so the value is computed rather than claimed.',
    state: 'LOCAL_PROVEN',
  };
  const out = explainEvidenceSource(clock);
  assert.ok(/deterministic local tool/i.test(out.spoken), 'names the deterministic tool');
  assert.ok(out.spoken.includes('2:14 PM'), 'names the computed reading');
}

console.log('evidence-explanation proof passed: a proven source names its label/domain/passage; the reasoning box is advisory-only + carries the spoken confidence; distinct sources → distinct spoken lines; deterministic tool names its computed value.');
