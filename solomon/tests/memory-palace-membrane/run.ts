#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildMemoryPalaceMembrane, routeAllowedByPalace } from '../../server/src/runtime/memory-palace-membrane.js';

const software=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c1',query:'How should I build and debug this coding platform website?'});
assert.equal(software.domain,'SOFTWARE');
assert.equal(software.room,'domain:software');
assert.ok(software.knowledgeDrawers.includes('codegen'));
assert.ok(software.executionDrawers.includes('sandbox'),'the sandbox may test software without loading a security encyclopedia into the answer');
assert.equal(software.knowledgeDrawers.includes('sandbox'),false);
assert.equal(software.knowledgeDrawers.includes('evidence'),false,'a stable how-question gets an evidence envelope without an automatic web/corpus search');
assert.equal(software.knowledgeDrawers.includes('fabrication'),false,'a software artifact cannot read unrelated physical-domain memory');
assert.equal(software.knowledgeDrawers.includes('blender'),false,'coding cannot read 3D memory without explicit 3D intent');
assert.equal(software.retrievalTier,'FOCUSED');
assert.equal(software.retrievalBudget.maxKnowledgeDrawers,2);
assert.equal(routeAllowedByPalace('codegen',software),true);
assert.equal(routeAllowedByPalace('fabrication',software),false);

const physical=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c2',query:'Create CAD tolerances for a machined part.'});
assert.equal(physical.domain,'PHYSICAL');
assert.ok(physical.knowledgeDrawers.includes('fabrication'));
assert.equal(routeAllowedByPalace('fabrication',physical),true);

const domainSoftware=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c2b',query:'Build a manufacturing logistics coding platform and deploy the website.'});
assert.equal(domainSoftware.domain,'SOFTWARE','a surrounding industry noun cannot override the requested software artifact');
assert.ok(domainSoftware.knowledgeDrawers.includes('codegen'));
assert.equal(domainSoftware.knowledgeDrawers.includes('fabrication'),false,'domain context cannot admit a second encyclopedia without a physical deliverable');

const research=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c3',query:'Investigate the current ownership relationships and show the evidence.'});
assert.ok(research.knowledgeDrawers.includes('evidence'));
assert.ok(research.knowledgeDrawers.includes('openaleph'));
assert.equal(research.knowledgeDrawers.includes('fabrication'),false);

const activeProject=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c4',query:'change that button',context:{projectId:'merchant-web',activeSurfaceKind:'codegen-preview',activeEngineIds:['codegen']}});
assert.equal(activeProject.room,'project:merchant-web');
assert.ok(activeProject.knowledgeDrawers.includes('codegen'),'a continuation may reopen the active project drawer');
const freshQuestion=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c5',query:'What time is it?',context:{activeEngineIds:['fabrication']}});
assert.equal(freshQuestion.knowledgeDrawers.includes('fabrication'),false,'stale engine UI state cannot contaminate a fresh question');
assert.equal(freshQuestion.presentationDrawer,'titan');
assert.equal(freshQuestion.knowledgeDrawers.includes('titan'),false,'Titan can present the answer without reading unrelated visual memory');
const staleVisualSurface=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c6',query:'How should I debug this TypeScript API?',context:{activeSurfaceKind:'live-weather-map',activeEngineIds:['titan','godot','fabrication']}});
assert.equal(staleVisualSurface.domain,'SOFTWARE');
assert.equal(staleVisualSurface.knowledgeDrawers.includes('titan'),false,'a stale visual surface cannot inject Titan knowledge into a fresh software turn');
assert.equal(staleVisualSurface.knowledgeDrawers.includes('godot'),false);
assert.equal(staleVisualSurface.knowledgeDrawers.includes('fabrication'),false);
const mapContinuation=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c7',query:'zoom in there',context:{activeSurfaceKind:'live-weather-map',activeEngineIds:['evidence']}});
assert.ok(mapContinuation.executionDrawers.includes('titan'),'a referential surface command may manipulate the active evidence through Titan');
assert.equal(mapContinuation.knowledgeDrawers.includes('titan'),false,'surface manipulation does not admit Titan knowledge');
const exactMath=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c8',query:'What is 15 percent of 240?',directToolResolved:true});
assert.equal(exactMath.retrievalTier,'NONE');
assert.deepEqual(exactMath.retrievalBudget,{maxKnowledgeDrawers:0,maxHitsPerDrawer:0,maxPalaceEntries:0,semanticRecall:false});
const composed=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c9',query:'Refactor this end-to-end multi-agent TypeScript architecture and compare the migration paths.'});
assert.equal(composed.retrievalTier,'COMPOSED');
assert.ok(composed.retrievalBudget.maxKnowledgeDrawers>software.retrievalBudget.maxKnowledgeDrawers);

const binaryA=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c10',query:'Write a binary search function in TypeScript'});
const binaryB=buildMemoryPalaceMembrane({tenantId:'primary',conversationId:'c11',query:'In TypeScript, implement an algorithm for binary search'});
assert.equal(binaryA.domain,'SOFTWARE');
assert.deepEqual(binaryA.knowledgeDrawers,binaryB.knowledgeDrawers);
assert.deepEqual(binaryA.executionDrawers,binaryB.executionDrawers);
assert.deepEqual(binaryA.retrievalBudget,binaryB.retrievalBudget);

const repositoryRoot=process.cwd().endsWith('/server')?resolve(process.cwd(),'..'):process.cwd();
const conversation=readFileSync(resolve(repositoryRoot,'server/src/runtime/governed-conversation-service.ts'),'utf8');
const membraneAt=conversation.indexOf('const memoryPalace = buildMemoryPalaceMembrane');
assert.ok(membraneAt>0);
assert.ok(membraneAt<conversation.indexOf('searchKnowledge({ tenantId: input.tenantId'),'the Palace must open before broad source retrieval');
assert.ok(membraneAt<conversation.indexOf('retrieveEngineRoutingContext({ tenantId: input.tenantId'),'the Palace must open before engine-shard retrieval');
assert.match(conversation,/allowedDrawers:memoryPalace\.knowledgeDrawers/);
assert.match(conversation,/routeAllowedByPalace\(semanticPlan\.route,memoryPalace\)/);
assert.match(conversation,/rememberInPalace\(\{/,'an accepted production turn must file its exact interaction into the Palace');
assert.match(conversation,/groundedResponsePacket\?\.packetId/,'Palace filing must retain the response evidence receipt');
const route=readFileSync(resolve(repositoryRoot,'server/src/routes/conversation.ts'),'utf8');
assert.match(route,/memoryPalaceMembrane:\s*result\.memoryPalaceMembrane/,'the exact membrane must leave the server as routing evidence');
const voice=readFileSync(resolve(repositoryRoot,'desktop/packaged-speech-live-runners.mjs'),'utf8');
assert.match(voice,/projectId:\s*data\.dispatchArtifactId/,'voice continuation must carry the active artifact into its project room');
assert.match(voice,/memoryPalaceMembrane:\s*data\.memoryPalaceMembrane/,'voice presentation must retain the routed membrane');

console.log('MEMORY_PALACE_MEMBRANE PASS · every question gets tenant/project/domain/engine/evidence/truth scope before retrieval; server + voice wiring proven');
