#!/usr/bin/env tsx
// Deterministic proof of the pure-TS STL topology checker — no Blender, no model.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeStlTopology, parseStlTriangles, qualifyStlTopologyLocally } from '../../server/src/runtime/fabrication-stl-topology.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const fixture = resolve('tests/fixtures/fabrication/simple-tetrahedron.stl');
const buf = readFileSync(fixture);

check('STL-01 parses the ASCII tetrahedron to 4 triangles', parseStlTriangles(buf).length === 4, `tris=${parseStlTriangles(buf).length}`);

const topo = analyzeStlTopology(buf);
check('STL-02 tetrahedron topology: 4 tris / 4 verts / 6 edges',
  topo.triangles === 4 && topo.vertices === 4 && topo.edges === 6, JSON.stringify({ t: topo.triangles, v: topo.vertices, e: topo.edges }));
check('STL-03 closed tetrahedron is watertight/manifold (0 boundary, 0 non-manifold)',
  topo.boundaryEdges === 0 && topo.nonManifoldEdges === 0 && topo.manifold === true, JSON.stringify({ b: topo.boundaryEdges, nm: topo.nonManifoldEdges, manifold: topo.manifold }));
check('STL-04 has positive volume and real bounds',
  (topo.volumeCubicUnits ?? 0) > 0 && topo.bounds.dimensions.every((d) => d > 0), `vol=${topo.volumeCubicUnits} dims=${topo.bounds.dimensions}`);

// Remove one facet → an open surface that MUST read as non-manifold with boundary edges.
const open = buf.toString('utf8').replace(/facet normal[\s\S]*?endfacet\s*/i, '');
const openTopo = analyzeStlTopology(Buffer.from(open, 'utf8'));
check('STL-05 an open mesh is detected as non-manifold with boundary edges',
  openTopo.triangles === 3 && openTopo.manifold === false && openTopo.boundaryEdges > 0, JSON.stringify({ t: openTopo.triangles, manifold: openTopo.manifold, b: openTopo.boundaryEdges }));

const q = qualifyStlTopologyLocally(fixture);
check('STL-06 qualifyStlTopologyLocally returns TOPOLOGY_ONLY with metrics',
  q.ok === true && q.state === 'TOPOLOGY_ONLY' && q.topology.triangles === 4, JSON.stringify({ ok: q.ok, state: q.state }));
const bad = qualifyStlTopologyLocally(resolve('package.json'));
check('STL-07 a non-STL file is rejected', bad.ok === false && bad.state === 'INVALID_SOURCE', JSON.stringify(bad));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `stl topology checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('STL_TOPOLOGY_PASS\n');
