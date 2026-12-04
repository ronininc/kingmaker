import assert from 'node:assert/strict';

// Governed build-proposal engine (handoff #1): any discovered resource → a user-gated proposal.
// Discovery may be background; build stays operator-gated. Pure + deterministic.
async function main() {
  const { buildGovernedProposal, rankProposals } = await import('../../server/src/runtime/capability-build-proposal.js');

  // ── A public open-license data source with no key → runs locally now ────────────────────────────
  const fires = buildGovernedProposal(
    { id: 'nasa-firms', name: 'NASA FIRMS', kind: 'data-source', capabilities: ['active-fire geolocation feed', 'fire radiative power'], license: 'MIT', auth: 'none', updateCadence: 'hourly', description: 'Active fire detections' },
    { registeredSkillIds: [], hasCuda: false },
  );
  assert.equal(fires.runsLocal, true, 'public + open + no key runs local');
  assert.equal(fires.build, false); assert.equal(fires.userGated, true, 'never auto-builds');
  assert.equal(fires.gaps.length, 2); assert.equal(fires.reuse.length, 0);
  assert.equal(fires.maintenanceCost, 'low');
  assert.match(fires.acceptanceProof, /live read|timestamped|never fabricated/i);
  assert.equal(fires.blockedReason, null);

  // ── A keyed data source → externally dependent until sealed ─────────────────────────────────────
  const corp = buildGovernedProposal(
    { id: 'opencorporates', name: 'OpenCorporates', kind: 'data-source', capabilities: ['business registry lookup'], license: 'Apache-2.0', auth: 'api-key', description: 'Company registry data' },
    { registeredSkillIds: [], hasCuda: false },
  );
  assert.equal(corp.runsLocal, false, 'api-key source is not local-now');
  assert.ok(corp.externalDependencies.some((d) => /credential/i.test(d)));

  // ── Model souping: CUDA-only → GATED on a non-CUDA host, AVAILABLE on CUDA ───────────────────────
  const soupResource = { id: 'model-soup', name: 'Model Soup', kind: 'model-method' as const, capabilities: ['weight-averaged model quality lift'], license: 'Apache-2.0', hardware: { requiresCuda: true }, description: 'Average fine-tuned weights into one stronger model' };
  const soupMac = buildGovernedProposal(soupResource, { registeredSkillIds: [], hasCuda: false });
  assert.equal(soupMac.runsLocal, false);
  assert.ok(soupMac.externalDependencies.some((d) => /CUDA/i.test(d)));
  assert.match(String(soupMac.blockedReason), /CUDA/i);
  const soupCuda = buildGovernedProposal(soupResource, { registeredSkillIds: [], hasCuda: true });
  assert.equal(soupCuda.runsLocal, true, 'Soup runs once CUDA is present');
  assert.equal(soupCuda.blockedReason, null);

  // ── Reuse detection: a capability matching a registered skill is NOT a gap ───────────────────────
  const reused = buildGovernedProposal(
    { id: 'searxng', name: 'SearXNG', kind: 'tool', capabilities: ['private metasearch', 'earthquake feed'], license: 'AGPL-3.0-or-later', auth: 'none', description: 'Meta search' },
    { registeredSkillIds: ['osiris-earthquake-feed'], hasCuda: false },
  );
  assert.ok(reused.reuse.includes('earthquake feed'), 'earthquake capability already covered');
  assert.ok(reused.gaps.includes('private metasearch'), 'metasearch is a real gap');

  // ── Ranking: buildable-now first, then more new capabilities ─────────────────────────────────────
  const ranked = rankProposals([soupMac, fires, corp]);
  assert.equal(ranked[0]!.resourceId, 'nasa-firms', 'local + most gaps leads');
  assert.equal(ranked[ranked.length - 1]!.resourceId, 'model-soup', 'CUDA-gated trails');

  // ── Determinism ─────────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(buildGovernedProposal(soupResource, { hasCuda: false }), buildGovernedProposal(soupResource, { hasCuda: false }));

  // ── EVERY proposal is user-gated and never self-builds ──────────────────────────────────────────
  for (const p of [fires, corp, soupMac, soupCuda, reused]) { assert.equal(p.build, false); assert.equal(p.userGated, true); }

  console.log('capability-build-proposal: local/external gating, CUDA gate, reuse-vs-gap, ranking, determinism, always user-gated — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
