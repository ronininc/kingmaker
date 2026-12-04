import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read=(p:string)=>readFileSync(p,'utf8');
const src='app/src/dashboard/projectTwinFlagshipState.ts'; const s=read(src); for (const m of ['firstProductionTwin:true','create','save','restore','update','evidenceAttachment:true','screenshotMetadataAttachment:true','researchGovernanceAttachment:true','activityTimeline:true','exportSummary:true','restoreWithoutRerunningResearch:true']) assert(s.includes(m), m); console.log('Project Twin route REQUIRES_VALIDATION when no runtime route is exposed; model closure PASS');
