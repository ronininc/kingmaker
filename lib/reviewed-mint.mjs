// Reviewed private mint policy. No network or executable skill payloads.
import {createHash,verify} from 'node:crypto';
export const sha=b=>createHash('sha256').update(b).digest('hex');
const slug=/^[a-z0-9][a-z0-9-]{2,47}$/;
const token=/^[A-Za-z0-9_.:-]{3,120}$/;
const hash=/^[a-f0-9]{64}$/;
const mdLimit=32000;
const safeSteps=Object.freeze({
 'logo-formation':'Animate only local original SVG strokes.',
 'ground-flip':'Change the foreground/background palette while preserving contrast.',
 'palette-sweep':'Reveal parameterized color swatches in order.',
 'type-specimen':'Show a local system-font specimen.',
 'pattern-field':'Repeat the local geometric SVG motif.',
 'photo-grid':'Arrange only provided cleared local images.',
 'mockup-cascade':'Reveal safe local mockup frames in order.',
 'tier-compare':'Show labels and comparison panels without publishing.',
 'bait-hook':'Introduce the approved opening words.',
 'word-sync-type':'Align words to the supplied cue times.',
 'icon-beats':'Apply a limited two-to-three-frame line boil to local icons.',
 'glow-silhouette':'Use an original local silhouette.',
 'final-word':'Hold the final word.'});
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...k].sort().join(',');
const orderedKeys=['tenant','job','sourceJob','sourceSha','draftSha','writer','reviewer','reviewSuite','reviewSha','expires'];
const receiptBytes=x=>Buffer.from(JSON.stringify(orderedKeys.map(k=>x[k])));
export {receiptBytes};
// trusted must be supplied only by the authenticated owner console,
// with signer keys and independent reports configured outside model input.
export function reviewApprovedDraft(request,trusted){
 const keys=['draft','receipt','signature'];
 if(!exact(request,keys)||!trusted||trusted.privateTwin!==true)throw Error('review envelope required');
 const {draft,receipt,signature}=request;
 if(!exact(draft,['slug','type','steps','fallback','externalScriptsOnly'])||!slug.test(draft.slug)||draft.externalScriptsOnly!==true||
   !['still','low-power-still'].includes(draft.fallback)||!['brand','kinetic'].includes(draft.type)||
   !Array.isArray(draft.steps)||new Set(draft.steps).size!==draft.steps.length)throw Error('unexpected draft shape');
 const permitted=draft.type==='brand'?Object.keys(safeSteps).slice(0,8):Object.keys(safeSteps).slice(8);
 if(draft.steps.length!==permitted.length||draft.steps.some((v,i)=>v!==permitted[i]))throw Error('unsupported site skill steps');
 if(!exact(receipt,orderedKeys)||!Buffer.isBuffer(trusted.source)||trusted.source.length>mdLimit||
   !['tenant','job','sourceJob','writer','reviewer'].every(k=>typeof receipt[k]==='string'&&token.test(receipt[k]))||
   receipt.reviewer===receipt.writer||receipt.writer===trusted.owner||receipt.reviewer===trusted.owner||
   receipt.reviewSuite!=='local-csp-motion-invariants-v1'||!hash.test(receipt.reviewSha)||
   !Number.isSafeInteger(receipt.expires)||receipt.expires<=trusted.now()||receipt.expires>trusted.now()+300000)
   throw Error('invalid independent review receipt');
 const normalized={slug:draft.slug,type:draft.type,steps:draft.steps,fallback:draft.fallback,externalScriptsOnly:true};
 const draftSha=sha(Buffer.from(JSON.stringify(normalized)));
 if(receipt.tenant!==trusted.tenant||receipt.job!==trusted.job||receipt.sourceJob!==trusted.sourceJob||
   receipt.sourceSha!==sha(trusted.source)||receipt.sourceSha!==trusted.expectedSourceSha||
   receipt.draftSha!==draftSha||receipt.reviewSha!==trusted.expectedReviewSha||receipt.writer!==trusted.writer||
   receipt.reviewer!==trusted.reviewer||typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature)||
   !verify(null,receiptBytes(receipt),trusted.reviewerKey,Buffer.from(signature,'base64')))throw Error('review binding mismatch');
 const instructions=[...normalized.steps.map((s,i)=>`${i+1}. ${safeSteps[s]}`),
   'Honor user reduced-motion settings. The browser uses same-origin external scripts only.',
   `Fallback: ${normalized.fallback}.`].join('\n');
 return Object.freeze({name:normalized.slug,description:`Reviewed private ${normalized.type} website motion skill`,
   instructions,provenance:Object.freeze({...receipt})});
}
