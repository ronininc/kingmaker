import assert from 'node:assert/strict';

async function main() {
  const { listToolIntegrations, getToolIntegration, proposeToolIntegration } = await import(
    '../../server/src/runtime/capability-tool-integrations.js'
  );

  // ── 1. The scouted, Solomon-improving tools are all present ────────────────────
  const all = listToolIntegrations();
  const ids = all.map((t) => t.id).sort();
  // prowlarr + torlink joined with the governed Ronin intelligence tools (ba837dde); this suite was not in
  // run-all, so the exact-list assertion went stale unnoticed. Every invariant below still applies to them.
  assert.deepEqual(ids, ['docling', 'dspy', 'mempalace', 'promptfoo', 'prowlarr', 'searxng', 'torlink'], 'exactly the seven Solomon-improving tools');

  // Mirror the scout's CORE_CAPABILITY_TARGETS repository/engine strings so the two descriptions agree.
  const byId = new Map(all.map((t) => [t.id, t]));
  assert.equal(byId.get('dspy')!.repository, 'stanfordnlp/dspy');
  assert.equal(byId.get('dspy')!.engine, 'answer-quality');
  assert.equal(byId.get('promptfoo')!.repository, 'promptfoo/promptfoo');
  assert.equal(byId.get('promptfoo')!.engine, 'answer-quality');
  assert.equal(byId.get('docling')!.repository, 'docling-project/docling');
  assert.equal(byId.get('docling')!.engine, 'evidence');
  assert.equal(byId.get('searxng')!.repository, 'searxng/searxng');
  assert.equal(byId.get('searxng')!.engine, 'evidence-search');
  assert.equal(byId.get('searxng')!.license, 'AGPL-3.0', 'searxng carries its AGPL posture');
  assert.equal(byId.get('mempalace')!.repository, 'MemPalace/mempalace');
  assert.equal(byId.get('mempalace')!.engine, 'memory-retrieval');

  // ── 2. Every descriptor is well-formed ────────────────────────────────────────
  for (const t of all) {
    assert.equal(typeof t.id, 'string');
    assert.ok(t.id.length > 0, `${t.id}: id non-empty`);
    assert.match(t.repository, /^[^/]+\/[^/]+$/, `${t.id}: owner/name repository`);
    assert.ok(t.engine.length > 0, `${t.id}: engine set`);
    assert.ok(typeof t.whatItImproves === 'string' && t.whatItImproves.length > 20, `${t.id}: whatItImproves is a real sentence`);
    assert.equal(t.localRunnable, true, `${t.id}: localRunnable is literally true`);
    assert.ok(typeof t.license === 'string' && t.license.length > 0, `${t.id}: license set`);
    assert.ok(Array.isArray(t.integrationPlan) && t.integrationPlan.length >= 3, `${t.id}: integrationPlan is a real plan`);
    assert.ok(t.integrationPlan.every((s) => typeof s === 'string' && s.length > 0), `${t.id}: plan steps are non-empty strings`);
    assert.ok(Array.isArray(t.dataDependencies) && t.dataDependencies.length >= 1, `${t.id}: dataDependencies listed`);
    assert.ok(typeof t.acceptanceProof === 'string' && t.acceptanceProof.length > 20, `${t.id}: acceptanceProof is concrete`);
    assert.ok(Array.isArray(t.risks) && t.risks.length >= 2, `${t.id}: risks are honest, not empty`);
    // Prove-before-speak: the license is flagged as re-verified live by the scout, never asserted here.
    assert.ok(t.risks.some((r) => /re-confirms the real license live/i.test(r)), `${t.id}: license re-verification noted in risks`);
  }

  // ── 3. Each tool yields a well-formed governed proposal ────────────────────────
  for (const t of all) {
    const p = proposeToolIntegration(t.id);
    assert.equal(p.id, t.id);
    assert.equal(p.repository, t.repository);
    assert.equal(p.engine, t.engine);
    assert.ok(p.headline.includes(t.id) && p.headline.includes(t.repository), `${t.id}: headline states what Solomon found`);
    assert.equal(p.whyItMatters, t.whatItImproves, `${t.id}: proposal carries why it matters`);
    assert.ok(Array.isArray(p.runsLocally) && p.runsLocally.length >= 1, `${t.id}: runsLocally listed`);
    assert.ok(Array.isArray(p.runsExternal) && p.runsExternal.length >= 1, `${t.id}: runsExternal listed`);
    assert.equal(p.license, t.license, `${t.id}: proposal license matches descriptor`);
    assert.deepEqual(p.dataDependencies, t.dataDependencies, `${t.id}: data deps carried through`);
    assert.equal(p.acceptanceProof, t.acceptanceProof, `${t.id}: exact acceptance proof carried through`);
    assert.deepEqual(p.risks, t.risks, `${t.id}: risks carried through`);
    // Governance invariants: user-gated, nothing self-activates.
    assert.equal(p.activationAuthority, 'USER_REQUIRED', `${t.id}: activation requires the operator`);
    assert.equal(p.build, false, `${t.id}: build flag defaults FALSE — nothing self-activates`);
    assert.ok(/your authority/i.test(p.vocalDisclosure), `${t.id}: vocal disclosure states the operator decides`);
  }

  // ── 4. Local-vs-external split is honest per tool ──────────────────────────────
  const docling = proposeToolIntegration('docling');
  assert.ok(docling.runsExternal.every((s) => /^None/.test(s)), 'docling is fully offline (no external)');
  const searxng = proposeToolIntegration('searxng');
  assert.ok(searxng.runsExternal.some((s) => /meta-search|search engines/i.test(s)), 'searxng external = meta-search egress');
  assert.ok(
    searxng.risks.some((r) => /loopback|process boundary|never (?:linked|folded)/i.test(r)),
    'searxng AGPL boundary risk is stated',
  );
  assert.ok(/governed egress lane/i.test(searxng.vocalDisclosure), 'searxng discloses governed egress');

  // ── 5. proposeToolIntegration is deterministic ────────────────────────────────
  for (const t of all) {
    assert.deepEqual(proposeToolIntegration(t.id), proposeToolIntegration(t.id), `${t.id}: proposal is deterministic`);
  }

  // ── 6. Purity — callers get independent copies, the source is not mutated ──────
  const first = listToolIntegrations();
  first[0].integrationPlan.push('MUTATION ATTEMPT');
  (first[0] as { license: string }).license = 'TAINTED';
  const second = listToolIntegrations();
  assert.ok(!second[0].integrationPlan.includes('MUTATION ATTEMPT'), 'listToolIntegrations returns a fresh copy');
  assert.notEqual(second[0].license, 'TAINTED', 'source descriptors are immutable to callers');
  const g1 = getToolIntegration('dspy')!;
  g1.risks.push('MUTATION ATTEMPT');
  assert.ok(!getToolIntegration('dspy')!.risks.includes('MUTATION ATTEMPT'), 'getToolIntegration returns a fresh copy');

  // ── 7. Unknown id fails loud + deterministically ──────────────────────────────
  assert.equal(getToolIntegration('does-not-exist'), undefined, 'unknown id → undefined lookup');
  assert.throws(() => proposeToolIntegration('does-not-exist'), /Unknown capability-tool integration/, 'unknown id → clear throw');

  console.log(
    `capability-tool-integrations: ${all.length} governed tool proposals (${ids.join(', ')}) are well-formed, ` +
      'each yields a user-gated proposal with build=false, proposeToolIntegration is deterministic, license is scout-reverified, ' +
      'local-vs-external split is honest (searxng AGPL/loopback + governed egress), copies are immutable, unknown ids throw. PASS',
  );
}

void main();
