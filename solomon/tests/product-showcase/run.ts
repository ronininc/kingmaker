#!/usr/bin/env tsx
// A SHOWCASE THAT NEVER SELLS FOOD THE MERCHANT DOES NOT SERVE.
//
// The temptation in this feature is obvious and it is the one thing that turns
// a showcase into a lie: a merchant has no photographs, so you fetch a lovely
// CC0 picture of "a burger" and put it on their page. A customer orders what
// they saw. CC0 permits the reuse; it does not make the picture true.
//
// So the tier is the whole design. PHOTOGRAPHIC means the operator supplied real
// imagery of the real item. TYPOGRAPHIC means only a name is known and the
// render is a designed card carrying that name. The two are labelled
// differently because they are different claims about reality.
//
// This matters concretely: CloverMenuItemSnapshot carries label, itemId and
// modifierGroups — no price and no image. A Clover-sourced showcase knows what
// the items are CALLED and nothing about what they LOOK like.

import assert from 'node:assert/strict';
import {
  planShowcase, sceneForItem, itemsFromCloverSnapshot, renderShowcase,
} from '../../server/src/runtime/product-showcase.js';

async function main(): Promise<void> {
  let passed = 0;

  // PS-01: A photograph makes it a product shot.
  const withPhoto = sceneForItem({ label: 'Sunday Roast', imagePath: '/photos/roast.jpg' });
  assert.equal(withPhoto.tier, 'PHOTOGRAPHIC');
  assert.equal(withPhoto.spec.provenance.product_image, 'SPOKEN');
  assert.ok(withPhoto.spec.parameters.some((p: never) => (p as { id: string }).id === 'product_image'));
  // And it is still NAMED. The first render of this tier came back showing the
  // food and the price with nothing saying what the dish was called.
  assert.ok(withPhoto.spec.parameters.some((p: never) => (p as { id: string }).id === 'headline'),
    'a product shot must still carry the item name');
  console.log('PASS PS-01 an item with a supplied photograph renders as the real product, named');
  passed += 1;

  // PS-02: THE ONE THAT MATTERS. No photograph means a name card — and it must
  // carry NO product imagery at all, not a substitute.
  const noPhoto = sceneForItem({ label: 'Sunday Roast' });
  assert.equal(noPhoto.tier, 'TYPOGRAPHIC');
  assert.ok(!noPhoto.spec.parameters.some((p: never) => (p as { id: string }).id === 'product_image'),
    'a name-only item must carry no product image');
  assert.ok(noPhoto.spec.parameters.some((p: never) => (p as { id: string }).id === 'headline'),
    'the name is the subject instead');
  assert.match(noPhoto.tierReason, /will NOT show a stand-in product/);
  console.log('PASS PS-02 an item with no photograph gets a name card, never a stand-in product');
  passed += 1;

  // PS-03: Nothing is invented to fill the shape. No price supplied, no price
  // rendered — Clover does not carry one, so it cannot come from nowhere.
  assert.ok(!noPhoto.spec.parameters.some((p: never) => (p as { id: string }).id === 'price'));
  assert.equal(noPhoto.spec.provenance.price, undefined);
  console.log('PASS PS-03 an absent price is absent, not invented');
  passed += 1;

  // PS-04: PROVENANCE SEPARATES THE MERCHANT'S WORDS FROM OUR STAGING. The title
  // is theirs; the lighting and camera are ours and say so.
  assert.equal(withPhoto.spec.provenance.title, 'SPOKEN');
  assert.equal(withPhoto.spec.provenance.key_intensity, 'DEFAULT');
  assert.equal(withPhoto.spec.provenance.camera_distance, 'DEFAULT');
  console.log('PASS PS-04 the merchant\'s words are marked SPOKEN, our staging DEFAULT');
  passed += 1;

  // PS-05: A supplied blurb is theirs.
  const blurbed = sceneForItem({ label: 'Roast', blurb: 'Slow-cooked every Sunday since 1998.' });
  assert.equal(blurbed.spec.logline, 'Slow-cooked every Sunday since 1998.');
  assert.equal(blurbed.spec.provenance.logline, 'SPOKEN');
  console.log('PASS PS-05 a merchant-written line is carried verbatim and marked as theirs');
  passed += 1;

  // ── THE PLAN THE OPERATOR SEES BEFORE ANY GPU TIME ────────────────────────

  // PS-06: A mixed menu reports the split honestly rather than a flattering total.
  const mixed = planShowcase({
    merchantName: 'Vito\'s',
    items: [
      { label: 'Sunday Roast', imagePath: '/photos/roast.jpg' },
      { label: 'Fish and Chips' },
      { label: 'Sticky Toffee' },
    ],
  });
  assert.equal(mixed.photographic, 1);
  assert.equal(mixed.typographic, 2);
  assert.match(mixed.summary, /1 with real photographs, 2 name-only/);
  console.log(`PASS PS-06 the split is reported plainly: "${mixed.summary}"`);
  passed += 1;

  // PS-07: An all-name-only menu says so BEFORE rendering, so the operator is
  // not surprised by a page with no products on it.
  const noneShot = planShowcase({ merchantName: 'Vito\'s', items: [{ label: 'Fish and Chips' }] });
  assert.match(noneShot.summary, /no photographs were supplied, so none will show a product/i);
  assert.ok(noneShot.toImprove.some((t) => /Supply images/i.test(t)));
  console.log('PASS PS-07 a photograph-less menu warns before the render, not after');
  passed += 1;

  // PS-08: The improvement note names the real constraint rather than nagging —
  // Clover's snapshot genuinely has no price field.
  assert.ok(noneShot.toImprove.some((t) => /does not carry price/i.test(t)));
  console.log('PASS PS-08 the missing-price note names the actual connector limitation');
  passed += 1;

  // PS-09: A long menu is capped, so a 300-item catalogue is not silently turned
  // into a 300-render GPU job.
  const many = planShowcase({
    merchantName: 'Big Menu',
    items: Array.from({ length: 300 }, (_, i) => ({ label: `Item ${i + 1}` })),
  });
  assert.ok(many.scenes.length <= 24, `capped, got ${many.scenes.length}`);
  console.log(`PASS PS-09 a 300-item menu is capped at ${many.scenes.length} scenes`);
  passed += 1;

  // PS-10: Empty input says there is nothing to show rather than producing an
  // empty-looking success.
  const empty = planShowcase({ merchantName: 'Vito\'s', items: [] });
  assert.equal(empty.scenes.length, 0);
  assert.match(empty.summary, /Nothing to show/i);
  console.log('PASS PS-10 no items produces an honest refusal, not an empty showcase');
  passed += 1;

  // ── THE CLOVER BRIDGE ─────────────────────────────────────────────────────

  // PS-11: Clover items come through as names, and the lossiness is real — the
  // snapshot has no image or price to lose.
  const items = itemsFromCloverSnapshot({
    items: [{ label: 'Sunday Roast', itemId: 'itm_1' }, { label: '', itemId: 'itm_2' }],
  });
  assert.equal(items.length, 1, 'a blank label is dropped, not rendered as an empty card');
  assert.equal(items[0]!.label, 'Sunday Roast');
  assert.equal(items[0]!.imagePath, undefined);
  assert.equal(items[0]!.priceText, undefined);
  console.log('PASS PS-11 Clover items arrive as names only, with nothing fabricated');
  passed += 1;

  // PS-12: And a Clover-only showcase is therefore entirely typographic — the
  // honest consequence of the connector's shape, surfaced rather than hidden.
  const fromClover = planShowcase({ merchantName: 'Vito\'s', items });
  assert.equal(fromClover.photographic, 0);
  assert.equal(fromClover.typographic, 1);
  console.log('PASS PS-12 a Clover-sourced showcase is name-only, and says so');
  passed += 1;

  // ── RUNNING THE PLAN ──────────────────────────────────────────────────────

  // PS-13: ONE BAD ITEM MUST NOT COST THE OTHER NINETEEN. Each render is minutes
  // of GPU; abandoning the batch on the first failure throws away real work.
  const seen: string[] = [];
  const partial = await renderShowcase(
    { merchantName: 'Vito\'s', items: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
    async ({ scene }) => {
      const label = (scene.parameters as Array<{ id: string; value: unknown }>)
        .find((p) => p.id === 'headline')?.value;
      if (label === 'B') return { productionStatus: 'FAILED', failureReason: 'the product image could not be read' };
      return { productionStatus: 'PRODUCED', artifact: { artifactPath: `/tmp/${String(label)}.mp4` } };
    },
    { onItem: (r) => seen.push(r.item.label) },
  );
  assert.equal(partial.produced, 2);
  assert.equal(partial.failed, 1);
  assert.deepEqual(seen, ['A', 'B', 'C'], 'every item is attempted and reported as it lands');
  console.log('PASS PS-13 a failed item does not abandon the rest of the batch');
  passed += 1;

  // PS-14: The renderer's own words survive to the operator. "Failed" does not
  // tell them what to fix; "the product image could not be read" does.
  assert.match(partial.summary, /2 of 3 rendered/);
  assert.match(partial.summary, /B \(the product image could not be read\)/);
  console.log('PASS PS-14 a refusal reaches the operator verbatim, not flattened to "failed"');
  passed += 1;

  // PS-15: A renderer that throws is a failed item, not a failed showcase.
  const thrown = await renderShowcase(
    { merchantName: 'Vito\'s', items: [{ label: 'A' }] },
    async () => { throw new Error('godot is not installed'); },
  );
  assert.equal(thrown.produced, 0);
  assert.match(String(thrown.renders[0]!.reason), /godot is not installed/);
  console.log('PASS PS-15 a throwing renderer is reported, not propagated');
  passed += 1;

  console.log(`\nproduct-showcase ${passed}/15`);
  if (passed !== 15) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
