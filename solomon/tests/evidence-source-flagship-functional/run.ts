import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read=(p:string)=>readFileSync(p,'utf8');
const s=read('app/src/dashboard/evidenceSourceFlagshipWorkflow.ts'); for (const m of ['localEvidence:true','uploadedContextDisclosure:true','nativeInternetRetrievalStatus','SOURCE_EXTRACTED'.replace('SOURCE_EXTRACTED','sourceExtractedEvidence'), 'unsupportedClaimsRejected:true','CONFIG_HELD','sourceTriageMetadataStatus','rejectionReasonsStatus','Native internet retrieval is not external provider reasoning']) assert(s.includes(m), m); console.log('Evidence source closure PASS');
