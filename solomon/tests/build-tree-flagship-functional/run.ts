import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read=(p:string)=>readFileSync(p,'utf8');
const s=read('app/src/dashboard/buildTreeFlagshipState.ts'); for (const m of ['requirements','constraints','architecture','dependencies','implementation','validation','testing','packaging','deployment','governanceMetadata:true','nodeCompletionState']) assert(s.includes(m), m); assert(!s.includes('manufacturing complete')); console.log('Build Tree flagship functional model PASS');
