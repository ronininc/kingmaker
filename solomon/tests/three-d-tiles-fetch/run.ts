#!/usr/bin/env tsx
// 3D TILES LIVE FETCH PROOF — the parser wired to the governed egress lane. Deterministic, no network:
// the binary lane (fetchPublicBytes) is exercised with an injected transport + resolver (proving it
// returns raw bytes for a non-textual content type that the TEXT lane refuses, and that SSRF screening
// still applies in binary mode); and streamTilesForBbox is driven by an in-memory tileset graph
// (nested external tileset, region pruning, an unsupported-content error) with no socket opened.

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

const DEG = Math.PI / 180;
const region = (w: number, s: number, e: number, nth: number): number[] => [w * DEG, s * DEG, e * DEG, nth * DEG, 0, 40];

function minimalGlb(): Buffer {
  const json = JSON.stringify({ accessors: [{ min: [-1, -2, -3], max: [1, 4, 3] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  let jb = Buffer.from(json, 'utf8');
  while (jb.length % 4 !== 0) jb = Buffer.concat([jb, Buffer.from(' ')]);
  const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + jb.length, 8);
  const ch = Buffer.alloc(8); ch.writeUInt32LE(jb.length, 0); ch.writeUInt32LE(0x4e4f534a, 4);
  return Buffer.concat([h, ch, jb]);
}
function wrapB3dm(glb: Buffer): Buffer {
  const ft = Buffer.from(JSON.stringify({ BATCH_LENGTH: 0 }), 'utf8');
  const hd = Buffer.alloc(28); hd.write('b3dm', 0, 'ascii'); hd.writeUInt32LE(1, 4); hd.writeUInt32LE(28 + ft.length + glb.length, 8); hd.writeUInt32LE(ft.length, 12);
  return Buffer.concat([hd, ft, glb]);
}

async function main(): Promise<void> {
  const nwf = await import('../../server/src/runtime/native-web-fetch.js');
  const tf = await import('../../server/src/runtime/three-d-tiles-fetch.js');

  const glb = minimalGlb();
  const b3dm = wrapB3dm(glb);

  // ── A. BINARY LANE GOVERNANCE (fetchPublicBytes) ─────────────────────────────
  const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
  const binaryTransport = async () => ({ status: 200, headers: { 'content-type': 'application/octet-stream' }, body: b3dm.toString('utf8'), bodyBuffer: b3dm, truncated: false, byteLength: b3dm.length });
  const bytesOut = await nwf.fetchPublicBytes('https://tiles.example/x.b3dm', { resolver: publicResolver, transport: binaryTransport as never, skipPermissionCheck: true });
  check('BINARY-01', bytesOut.ok === true && !!bytesOut.bytes && Buffer.from(bytesOut.bytes).equals(b3dm), 'the binary lane returns raw bytes for a non-textual content type');
  const textOut = await nwf.fetchPublicPage('https://tiles.example/x.b3dm', { resolver: publicResolver, transport: binaryTransport as never, skipPermissionCheck: true });
  check('BINARY-02', textOut.ok === false && textOut.code === 'CONTENT_TYPE_REJECTED', 'the TEXT lane still refuses the same binary body — binary is the only difference');
  const privateResolver = async () => [{ address: '127.0.0.1', family: 4 }];
  const blocked = await nwf.fetchPublicBytes('https://tiles.example/x.b3dm', { resolver: privateResolver, transport: binaryTransport as never, skipPermissionCheck: true });
  check('BINARY-03', blocked.ok === false, 'SSRF screening still applies in binary mode (a private-IP resolve is blocked)');

  // ── B. resolveContentUrl ─────────────────────────────────────────────────────
  check('RESOLVE-01', tf.resolveContentUrl('https://ex.test/a/tileset.json', 'sub/x.b3dm') === 'https://ex.test/a/sub/x.b3dm' && tf.resolveContentUrl('https://ex.test/a/tileset.json', 'https://cdn.test/y.b3dm') === 'https://cdn.test/y.b3dm', 'relative content resolves against the tileset URL; absolute is kept');

  // ── C. streamTilesForBbox over an in-memory tileset graph ────────────────────
  const rootTileset = JSON.stringify({
    asset: { version: '1.0' }, geometricError: 500,
    root: {
      boundingVolume: { region: region(-1, -1, 1, 1) }, geometricError: 500, refine: 'REPLACE',
      children: [
        { boundingVolume: { region: region(-0.5, -0.5, 0.5, 0.5) }, geometricError: 1, content: { uri: 'near.b3dm' } },
        { boundingVolume: { region: region(-0.5, -0.5, 0.5, 0.5) }, geometricError: 1, content: { uri: 'sub/tileset.json' } },
        { boundingVolume: { region: region(10, 10, 11, 11) }, geometricError: 1, content: { uri: 'far.b3dm' } },
        { boundingVolume: { region: region(-0.5, -0.5, 0.5, 0.5) }, geometricError: 1, content: { uri: 'points.pnts' } },
      ],
    },
  });
  const subTileset = JSON.stringify({ asset: { version: '1.0' }, geometricError: 5, root: { boundingVolume: { region: region(-0.4, -0.4, 0.4, 0.4) }, geometricError: 1, content: { uri: 'deep.b3dm' } } });
  const pnts = Buffer.concat([Buffer.from('pnts', 'ascii'), Buffer.alloc(24)]);
  const texts: Record<string, string> = { 'https://ex.test/tileset.json': rootTileset, 'https://ex.test/sub/tileset.json': subTileset };
  const bins: Record<string, Buffer> = { 'https://ex.test/near.b3dm': b3dm, 'https://ex.test/sub/deep.b3dm': b3dm, 'https://ex.test/far.b3dm': b3dm, 'https://ex.test/points.pnts': pnts };
  const fetched: string[] = [];
  const transport = {
    async getText(url: string) { return url in texts ? { ok: true, status: 200, text: texts[url] } : { ok: false, status: 404, reason: 'not found' }; },
    async getBytes(url: string) { fetched.push(url); return url in bins ? { ok: true, status: 200, bytes: new Uint8Array(bins[url]), truncated: false } : { ok: false, status: 404, reason: 'not found' }; },
  };

  const res = await tf.streamTilesForBbox('https://ex.test/tileset.json', { west: -1, south: -1, east: 1, north: 1 }, { maxGeometricError: 50, transport });
  const meshUrls = res.meshes.map((m) => m.url).sort();
  check('STREAM-01', res.ok && res.meshes.length === 2 && meshUrls[0] === 'https://ex.test/near.b3dm' && meshUrls[1] === 'https://ex.test/sub/deep.b3dm', `streams the in-bbox b3dm AND the nested tileset's b3dm, got ${JSON.stringify(meshUrls)}`);
  check('STREAM-02', res.meshes.every((m) => String.fromCharCode(m.glb[0], m.glb[1], m.glb[2], m.glb[3]) === 'glTF'), 'every streamed mesh is a real glTF payload (b3dm unwrapped)');
  check('STREAM-03', !fetched.includes('https://ex.test/far.b3dm'), 'the out-of-bbox tile is region-pruned — never fetched (streaming saves the egress)');
  check('STREAM-04', res.errors.some((e) => /unsupported/.test(e.reason) && e.url.endsWith('points.pnts')), 'an unsupported (pnts) content tile is recorded as an honest error, not a mesh');

  console.log(`\n3D TILES LIVE FETCH: ${n}/${n} passed — parser wired to the governed egress lane (binary + JSON), region-pruned streaming, honest per-tile errors.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
