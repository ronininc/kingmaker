import assert from 'node:assert/strict';

async function main(){
  const {compareCurrentClaimsToHistory}=await import('../../server/src/intelligence/historical-fact-check.js');
  const base={
    query:'latest history news about the Harbor Accord',
    current:[{title:'Harbor Accord anniversary',url:'https://news.example/accord',text:'A report claims the Harbor Accord was not signed by the council.',publishedAt:'2026-09-06',origin:'CURRENT' as const}],
    knowledge:[{title:'Official Harbor Accord minutes 1894',url:'corpus:primary-documents:harbor-minutes-1894',text:'The council signed the Harbor Accord in a recorded public session.',origin:'KNOWLEDGE_BASE' as const}],
  };
  const history=compareCurrentClaimsToHistory(base);
  assert.equal(history.policy,'EARLIEST_PRIMARY_RECORD');
  assert.equal(history.status,'POTENTIAL_CONFLICT');
  assert.equal(history.earliestRecord?.primary,true);
  assert.match(history.summary,/review flags, not proof of deliberate misrepresentation/i);

  const science=compareCurrentClaimsToHistory({
    query:'latest physics research about particle stability',
    current:[{title:'Replicated particle experiment',url:'https://journal.example/new',text:'A replicated experiment demonstrated the particle is not stable under the measured conditions.',publishedAt:'2026-09-06',origin:'CURRENT'}],
    knowledge:[{title:'Particle stability study 1980',url:'corpus:science:particle-1980',text:'The earlier study reported that the particle is stable under those conditions.',origin:'KNOWLEDGE_BASE'}],
  });
  assert.equal(science.policy,'REPRODUCIBLE_EVIDENCE_CAN_SUPERSEDE');
  assert.equal(science.overlaps[0]?.relation,'POSSIBLE_RESEARCH_SUPERSESSION');

  const caveat=compareCurrentClaimsToHistory({
    query:'latest quantum computing news',
    current:[{title:'Quantum computing report',url:'https://news.example/quantum',text:'Quantum computing advanced this year, but commercial performance is not established.',publishedAt:'2026-09-06',origin:'CURRENT'}],
    knowledge:[
      {title:'Quantum computing overview 2020',url:'corpus:science:quantum-2020',text:'Quantum computing uses quantum mechanical effects for computation.',origin:'KNOWLEDGE_BASE'},
      {title:'Unrelated official statement 1890',url:'corpus:primary-documents:unrelated-1890',text:'An unrelated diplomatic record with no shared subject.',origin:'KNOWLEDGE_BASE'},
    ],
  });
  assert.equal(caveat.status,'NO_OVERLAP','Query words alone must not manufacture a historical comparison');
  assert.equal(caveat.earliestRecord,null,'A broad topical match must not manufacture an oldest-event anchor');

  const nearbyNegative=compareCurrentClaimsToHistory({
    query:'latest quantum computing news',
    current:[{title:'Quantum hardware approaches',url:'https://news.example/hardware',text:'A guide compares quantum computing hardware approaches and their challenges.',origin:'CURRENT'}],
    knowledge:[{title:'Post-quantum security guide',url:'corpus:security:pqc',text:'There are challenges in the approach. Hardware often does not yet support quantum-safe algorithms for quantum computing.',origin:'KNOWLEDGE_BASE'}],
  });
  assert.notEqual(nearbyNegative.status,'POTENTIAL_CONFLICT','A nearby negative about another predicate must not negate a shared noun');

  const undated=compareCurrentClaimsToHistory({query:'latest local history news',current:[{title:'Community record report',url:'https://news.example/community',text:'The community record describes a public meeting.',origin:'CURRENT'}],knowledge:[{title:'Community record',url:'corpus:history:community',text:'The community record describes a public meeting.',origin:'KNOWLEDGE_BASE'}]});
  assert.equal(undated.earliestRecord,null); assert.equal(undated.undatedKnowledgeRecords,1);
  console.log('PASS historical fact check: earliest primary provenance, honest conflict flags, progressive research supersession, false-conflict guard and undated-record guard');
}
void main();
