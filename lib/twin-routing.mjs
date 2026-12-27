import { createHash } from 'node:crypto';
const sha = s => createHash('sha256').update(s).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const id = s => typeof s==='string' && /^[a-zA-Z0-9_:-]{8,96}$/.test(s);
export const traceDigest = e => sha(JSON.stringify([e.tenant,e.orderId,e.step,e.actor,e.to,e.outcome,
  e.inputSha,e.outputSha,e.parentSha,e.leaseId,e.artifactSha,e.licenseSha??null,e.remainingSha??null,e.channel??null,e.uiReceiptSha??null,e.surfaceId??null,e.evidenceBoxSha??null,e.gradeSha??null]));

export const CONTROL_SURFACES = Object.freeze(['solomon', 'kingmaker']);

/** The stack order for a request that enters at the given surface ("the top of what is installed"). */
export function stackOrderFor(entry) {
  if (entry === 'solomon') return ['solomon', 'kingmaker', 'hermes', 'openbot'];
  if (entry === 'kingmaker') return ['kingmaker', 'hermes', 'openbot'];
  throw new Error('UNKNOWN_CONTROL_SURFACE');
}

/** The designated control surface for a request: the stack order it goes down, and the finisher that presents the
 *  result back to the user at the top. Solomon entry → Solomon governs and presents (solomon-gradient); Kingmaker
 *  entry (Solomon not installed) → Kingmaker presents (kingmaker-finish). A request never presents at a surface other
 *  than the one it entered. */
export function controlSurfaceFor(entry) {
  if (entry === 'solomon') return { entry: 'solomon', designated: 'solomon', finisher: 'solomon-gradient', order: stackOrderFor('solomon') };
  if (entry === 'kingmaker') return { entry: 'kingmaker', designated: 'kingmaker', finisher: 'kingmaker-finish', order: stackOrderFor('kingmaker') };
  throw new Error('UNKNOWN_CONTROL_SURFACE');
}

export function verifyTwinRouting({events,tenant,orderId,artifactSha,mode='fixture',authenticate,approveOpenBot,openBotUiSession='fixture-openbot-ui',replySurface='fixture-external-ui',androidDirect=false,finisher='solomon-gradient',entry=null}) {
  if (!Array.isArray(events) || !id(tenant) || !id(orderId) || !hex.test(artifactSha??'') ||
      !['fixture','native-observed'].includes(mode) || typeof authenticate!=='function' || !['kingmaker-finish','solomon-gradient'].includes(finisher)) throw new Error('BAD_TRACE_SCOPE');
  if (entry !== null) {
    // The output must be presented at the designated control surface: the one the request entered at.
    if (!CONTROL_SURFACES.includes(entry) || controlSurfaceFor(entry).finisher !== finisher) throw new Error('CONTROL_SURFACE_MISMATCH');
  }
  let next='issue-hermes', parentSha=null, leaseHermes=null, leaseOpen=null, output=null, fallback=false, remaining=null, licenseSha=null, reviewApproved=false, gradeSha=null;
  const audit=[];
  const require = (truth, why) => { if (!truth) throw new Error(why); };
  for (const e of events) {
    require(e && e.tenant===tenant && e.orderId===orderId && e.artifactSha===artifactSha && e.parentSha===parentSha,'TRACE_SCOPE_OR_CHAIN');
    require(e.step===next && authenticate(e,traceDigest(e),mode)===true,'UNAUTHORIZED_OR_OUT_OF_ORDER');
    switch (next) {
      case 'issue-hermes':
        require(e.actor==='kingmaker'&&e.to==='hermes'&&id(e.leaseId)&&e.inputSha===artifactSha,'KINGMAKER_MUST_ISSUE');
        leaseHermes=e.leaseId; next='return-hermes'; break;
      case 'return-hermes':
        require(e.actor==='hermes'&&e.to==='kingmaker'&&e.leaseId===leaseHermes&&e.inputSha===artifactSha&&['complete','incomplete','failed','blocked'].includes(e.outcome),'HERMES_MUST_RETURN_TO_KINGMAKER');
        require(e.outcome!=='complete'||hex.test(e.outputSha??''),'MISSING_HERMES_OUTPUT');
        output=e.outcome==='complete'?e.outputSha:null;
        next=output?(finisher==='kingmaker-finish'?'finish-kingmaker':'issue-review'):e.outcome==='blocked'?'hold':'authorize-openbot';
        break;
      case 'authorize-openbot':
        require(e.actor==='kingmaker'&&e.to==='hands-of-horus'&&id(e.leaseId)&&e.leaseId!==leaseHermes&&e.inputSha===artifactSha&&hex.test(e.remainingSha??''),'KINGMAKER_MUST_AUTHORIZE_FALLBACK');
        require(hex.test(e.licenseSha??'')&&typeof approveOpenBot==='function'&&approveOpenBot({tenant,orderId,licenseSha:e.licenseSha,remainingSha:e.remainingSha,mode})===true,'OPENBOT_LICENSE_OR_AUTHORITY_MISSING');
        leaseOpen=e.leaseId; remaining=e.remainingSha; licenseSha=e.licenseSha;
        next='type-openbot'; break;
      case 'type-openbot':
        require(e.actor==='hands-of-horus'&&e.to==='openbot'&&e.channel==='onscreen-ui'&&e.surfaceId===openBotUiSession&&e.leaseId===leaseOpen&&e.inputSha===remaining&&e.licenseSha===licenseSha&&hex.test(e.uiReceiptSha??''),'HANDS_OF_HORUS_UI_REQUIRED');
        fallback=true; next='return-openbot'; break;
      case 'return-openbot':
        require(e.actor==='openbot'&&e.to==='kingmaker'&&e.leaseId===leaseOpen&&e.inputSha===remaining&&hex.test(e.uiReceiptSha??'')&&['complete','incomplete','failed','blocked'].includes(e.outcome),'OPENBOT_RECEIPT_MISMATCH');
        require(e.outcome!=='complete'||hex.test(e.outputSha??''),'MISSING_OPENBOT_OUTPUT');
        output=e.outcome==='complete'?e.outputSha:null; next=output?(finisher==='kingmaker-finish'?'finish-kingmaker':'issue-review'):'hold'; break;
      case 'finish-kingmaker':
        require(e.actor==='kingmaker'&&e.to==='evidence-box'&&e.inputSha===output&&hex.test(e.outputSha??''),'FINISHER_OR_ARTIFACT_MISMATCH');
        output=e.outputSha; next='present-review'; break;
      case 'issue-review':
        require(e.actor==='kingmaker'&&e.to==='solomon'&&e.inputSha===output,'REVIEW_WRONG_RESULT');
        next='return-review'; break;
      case 'return-review':
        require(e.actor==='solomon'&&e.to==='kingmaker'&&e.inputSha===output&&['approved','rejected'].includes(e.outcome),'SOLOMON_REVIEW_MISMATCH');
        require(hex.test(e.gradeSha??''),'SOLOMON_GRADE_EVIDENCE_REQUIRED');
        reviewApproved=e.outcome==='approved'; gradeSha=e.gradeSha; next='present-review'; break;
      case 'present-review':
        require(e.actor===(finisher==='kingmaker-finish'?'kingmaker':'solomon')&&e.to===(androidDirect?'ronin-os':'requesting-ui')&&e.channel==='headscale-evidence-box'&&e.surfaceId===replySurface&&e.inputSha===output&&e.outcome===(finisher==='kingmaker-finish'?'finished':reviewApproved?'approved':'rejected')&&(gradeSha===null||e.gradeSha===gradeSha)&&hex.test(e.uiReceiptSha??'')&&hex.test(e.evidenceBoxSha??''),'SOLOMON_PRESENTATION_TARGET_MISMATCH');
        next=finisher==='kingmaker-finish'?'separate-release-review':reviewApproved?'human-release-gate':'hold'; break;
      default: throw new Error('TWIN_CANNOT_RELEASE');
    }
    parentSha=traceDigest(e); audit.push(parentSha);
  }
  return {next,fallback,audit,productionWrite:false,fixture:mode==='fixture'};
}
