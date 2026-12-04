import assert from 'node:assert/strict';

// Hugging Face Datasets Server: keyless access to public open-dataset rows. Read-only, honest-empty,
// no fabrication. Pure parse testable offline with a stubbed transport.
async function main() {
  const { buildHfRowsUrl, queryHfDataset, summarizeHfDataset } = await import('../../server/src/runtime/hf-datasets-source.js');

  // ── URL shape: clamps length, defaults config/split ──────────────────────────────────────────────
  const url = buildHfRowsUrl({ dataset: 'stanfordnlp/imdb', config: 'plain_text', split: 'train', offset: 0, length: 999 });
  assert.match(url, /datasets-server\.huggingface\.co\/rows/);
  assert.match(url, /dataset=stanfordnlp%2Fimdb/);
  assert.match(url, /length=100/, 'length clamped to 100');
  assert.match(buildHfRowsUrl({ dataset: 'x' }), /config=default&?/);

  // ── Parse real-shaped response ───────────────────────────────────────────────────────────────────
  const sample = {
    features: [{ name: 'text' }, { name: 'label' }],
    rows: [
      { row_idx: 0, row: { text: 'A movie review', label: 1 } },
      { row_idx: 1, row: { text: 'Another', label: 0 } },
    ],
    num_rows_total: 25000,
  };
  const res = await queryHfDataset({ dataset: 'stanfordnlp/imdb', config: 'plain_text' }, async () => sample);
  assert.equal(res.ok, true);
  assert.deepEqual(res.features, ['text', 'label']);
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[0].row.text, 'A movie review');
  assert.equal(res.numRowsTotal, 25000);
  assert.match(summarizeHfDataset(res), /25,000/);
  assert.match(summarizeHfDataset(res), /Read-only public dataset/);

  // ── Honest empty + no fabrication ────────────────────────────────────────────────────────────────
  const empty = await queryHfDataset({ dataset: 'x' }, async () => ({ features: [], rows: [] }));
  assert.equal(empty.ok, false); assert.equal(empty.rows.length, 0);
  const blocked = await queryHfDataset({ dataset: 'x' }, async () => null);
  assert.equal(blocked.ok, false); assert.match(String(blocked.failure), /unavailable|blocked/i);
  const threw = await queryHfDataset({ dataset: 'x' }, async () => { throw new Error('EGRESS_BLOCKED'); });
  assert.equal(threw.ok, false); assert.match(String(threw.failure), /EGRESS_BLOCKED/);
  assert.match(summarizeHfDataset(blocked), /No rows were invented/);

  // ── Determinism ─────────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(await queryHfDataset({ dataset: 'x' }, async () => sample), await queryHfDataset({ dataset: 'x' }, async () => sample));

  console.log('hf-datasets-source: URL clamp/defaults, row+feature parse, honest-empty, no-fabrication on block/throw, summary, determinism — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
