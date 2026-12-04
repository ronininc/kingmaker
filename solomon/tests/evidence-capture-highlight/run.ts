import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// EVIDENCE CAPTURE HIGHLIGHT: a grounded region [x,y,w,h] rides from the turn event into the answer
// store and is drawn as a highlight box over the captured page image. The capture <img> uses
// objectFit:contain (letterboxed), so the alignment MATH is the risk — proven pure here without a
// DOM; the region plumbing through mergeSourcePreview is proven against the real store.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const hl: any = await import(join(root, 'app/src/dashboard/evidence-renderers/CaptureHighlight.tsx'));
  const store: any = await import(join(root, 'app/src/dashboard/decisionAnswerStore.ts'));
  const { containRect, overlayRectFor } = hl;
  const { setDecisionAnswer, getDecisionAnswer, mergeSourcePreview } = store;

  // ── 1. containRect: a TALL image in a square box letterboxes left/right ──
  assert.deepEqual(containRect(100, 200, 100, 100), { left: 25, top: 0, width: 50, height: 100 });
  // ── a WIDE image letterboxes top/bottom ──
  assert.deepEqual(containRect(200, 100, 100, 100), { left: 0, top: 25, width: 100, height: 50 });
  // ── a same-aspect image fills exactly ──
  assert.deepEqual(containRect(100, 100, 300, 300), { left: 0, top: 0, width: 300, height: 300 });
  // ── zero/invalid dims => zero rect (no overlay drawn) ──
  assert.deepEqual(containRect(0, 200, 100, 100), { left: 0, top: 0, width: 0, height: 0 });

  // ── 2. overlayRectFor maps a normalized region INTO the displayed content rect (not the box) ──
  const content = containRect(100, 200, 100, 100); // {left:25,top:0,width:50,height:100}
  assert.deepEqual(overlayRectFor([0.5, 0.5, 0.25, 0.25], content), { left: 50, top: 50, width: 12.5, height: 25 },
    'region is placed inside the letterboxed image, so left is offset by the 25px bar');
  // a full-frame region covers exactly the image content rect
  assert.deepEqual(overlayRectFor([0, 0, 1, 1], content), { left: 25, top: 0, width: 50, height: 100 });

  // ── 3. mergeSourcePreview carries the region onto the matched source ──
  const baseAnswer = {
    status: 'answered', query: 'q', text: 'a', at: new Date().toISOString(),
    evidence: {
      sufficiency: 'grounded',
      sources: [
        { provenance: 'online', label: 'S1', value: 'v', state: 'ONLINE_PROVEN', url: 'https://x.test/a', proofId: 'p1' },
        { provenance: 'online', label: 'S2', value: 'v', state: 'ONLINE_PROVEN', url: 'https://x.test/b' },
      ],
    },
  };
  setDecisionAnswer(JSON.parse(JSON.stringify(baseAnswer)));
  mergeSourcePreview('p1', '/evidence/shot1.png', 'https://x.test/a', [0.1, 0.2, 0.3, 0.4]);
  let s = getDecisionAnswer().evidence.sources;
  assert.equal(s[0].previewUrl, '/evidence/shot1.png');
  assert.deepEqual(s[0].region, [0.1, 0.2, 0.3, 0.4], 'grounded region stored on the source');

  // ── 4. matches by URL when there is no proofId; no region => previewUrl only ──
  mergeSourcePreview(undefined, '/evidence/shot2.png', 'https://x.test/b');
  s = getDecisionAnswer().evidence.sources;
  assert.equal(s[1].previewUrl, '/evidence/shot2.png');
  assert.equal(s[1].region, undefined, 'no region supplied => none stored');

  // ── 5. no-op once a source already has a preview (never clobbers, never re-regions) ──
  mergeSourcePreview('p1', '/evidence/OTHER.png', 'https://x.test/a', [0.9, 0.9, 0.05, 0.05]);
  s = getDecisionAnswer().evidence.sources;
  assert.equal(s[0].previewUrl, '/evidence/shot1.png', 'existing preview is not overwritten');
  assert.deepEqual(s[0].region, [0.1, 0.2, 0.3, 0.4], 'existing region is not overwritten');

  setDecisionAnswer(null); // clean global state

  console.log('PASS evidence-capture-highlight — objectFit:contain alignment math (letterbox left/right + top/bottom, zero-guard) places the grounded region on the real pixels; region plumbs through mergeSourcePreview onto the matched source (by proofId or url), stays absent when not supplied, and never clobbers an existing capture/region.');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
