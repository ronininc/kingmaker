// Ordinary design drafting only. No network, downstream actions, tool selection, or generated instructions.
const COLOR = Object.freeze({black:'#000000',white:'#ffffff',navy:'#001f3f',silver:'#c0c0c0',gold:'#ffd700',red:'#ff0000',blue:'#0000ff',green:'#008000',gray:'#808080',grey:'#808080',purple:'#800080'});
const HINTS = Object.freeze({
  kind:'Are we making a website or an app?',
  purpose:'What should it help people do?',
  audience:'Who is it for?',
  reference:'Start fresh or use an existing design?',
  palette:'What colors should it use? You can also keep the reference colors or decide later.',
  motion:'Should it be still, have subtle animation, or should we decide later?',
  acceptance:'What should be true when the design is ready to review?',
});
const FIELD_ORDER=Object.keys(HINTS);
const VISIBLE=Object.freeze({kind:'Format',purpose:'Purpose',audience:'Audience',reference:'Reference',palette:'Colors',motion:'Motion',acceptance:'Review check'});
const MAX_INPUT=300;
const slugs=/^[a-z0-9][a-z0-9_-]{2,47}$/;
function key(input){return input.trim().toLowerCase().replace(/[.!?]+$/,'').replace(/\s+/g,' ');}
function plain(text,max=120){
  // No active Markdown, URLs, hidden formatting, or executable content in brief fields.
  return typeof text==='string'&&text===text.trim()&&text.length>0&&text.length<=max&&
    /^[\p{L}\p{N}\p{M} .,'’&()-]+$/u.test(text)&&!/www\.|\b[a-z0-9-]+\.(?:com|net|org|io)\b/i.test(text)&&/[\p{L}\p{N}]/u.test(text);
}
const hex=/^#[0-9a-f]{6}$/;
function palette(text){
  const k=key(text);
  if(['leave colors undecided','decide colors later','colors later','no preference'].includes(k))return {mode:'defer'};
  if(['use existing colors','use the existing colors','use their colors','use the ones they already have','keep their colors','keep existing colors','reuse the reference colors'].includes(k))return {mode:'reuse'};
  const m=/^([a-z]+|#[0-9a-f]{6}) and ([a-z]+|#[0-9a-f]{6})$/.exec(k);
  if(!m)return null;
  const pick=x=>hex.test(x)?x:Object.hasOwn(COLOR,x)?COLOR[x]:null;
  const [backdrop,accent]=[pick(m[1]),pick(m[2])];
  return backdrop&&accent?{mode:'explicit',backdrop,accent}:null;
}
function motion(text){
  const v=key(text);
  if(['still','static','no animation','keep it still','none'].includes(v))return 'Still';
  if(['subtle','subtle animation','a little animation'].includes(v))return 'Subtle animation';
  if(['animated','use animation'].includes(v))return 'Animation requested';
  if(['later','decide later','leave animation undecided'].includes(v))return 'Decide later';
  return null;
}
function display(field,v){
  if(v==null)return 'Not decided';
  if(field==='reference')return v.mode==='fresh'?'Start fresh':v.label;
  if(field==='palette')return v.mode==='defer'?'Decide later':`${v.mode==='reuse'?'Reuse reference: ':''}backdrop ${v.backdrop}, accent ${v.accent}${v.buttonAccent?`, buttons ${v.buttonAccent}`:''}`;
  return v;
}
function markdown(fields,marked){
  return `# Design brief\n\nStatus: ${marked?'Ready for human review':'Draft only'}\n\n`+
    FIELD_ORDER.map(name=>`- **${VISIBLE[name]}:** ${display(name,fields[name])}`).join('\n')+
    '\n\nThis brief does not authorize work or handoff.\n';
}
/** verifiedReferences is an optional trusted local in-process snapshot; never user text or URL lookup. */
export function createDesignBrief({verifiedReferences=()=>[],now=()=>0}={}){
  const fields=Object.fromEntries(FIELD_ORDER.map(k=>[k,null]));
  let generation=0,marked=false,pending=null,pendingButton=null,clarifyMotion=false;
  const clarificationFields=new Set();
  function snapshot(){
    const rows=verifiedReferences();const at=now();
    if(!Number.isSafeInteger(at)||!Array.isArray(rows)||rows.length>8)return [];
    const result=rows.filter(r=>r&&slugs.test(r.id)&&plain(r.label,60)&&typeof r.current==='boolean'
      &&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>at
      &&(r.palette==null||(hex.test(r.palette.backdrop)&&hex.test(r.palette.accent))));
    return result.filter(r=>result.filter(s=>s.id===r.id).length===1)
      .map(r=>({id:r.id,label:r.label,current:r.current,expiresAt:r.expiresAt,palette:r.palette?{...r.palette}:null}));
  }
  function getRefs(){try{return snapshot();}catch{return [];}}
  function next(){
    if(pending==='reuse-color-reference')return ['reference','Which existing design has those colors?'];
    if(pending==='choose-reference')return ['reference','Which existing design should I use?'];
    if(clarifyMotion)return ['motion','Should I keep it still or use animation?'];
    const clarifyField=FIELD_ORDER.find(f=>clarificationFields.has(f));
    if(clarifyField)return [clarifyField,HINTS[clarifyField]];
    const field=FIELD_ORDER.find(f=>fields[f]===null);
    const question=field?HINTS[field]:marked?null:'Check the draft. Say “ready for review” if it reflects what you want.';
    return [field??null,question];
  }
  function output(){
    const [field,question]=next();
    return Object.freeze({generation,field,question,
      status:marked?'ready-for-human-review':field?'needs-answer':'draft-awaiting-review-marker',
      markdown:markdown(fields,marked), canExecute:false, canDispatch:false});
  }
  function set(field,value){
    clarificationFields.delete(field);
    if(JSON.stringify(fields[field])!==JSON.stringify(value)){fields[field]=value;marked=false;}
  }
  function chooseRef(value,refs){
    const normalized=key(value).replace(/^use (?:the )?/,'');
    const matches=refs.filter(r=>key(r.label)===normalized||r.id===normalized);
    return matches.length===1?matches[0]:null;
  }
  function settleRef(ref){
    if(!ref)return;
    set('reference',{mode:'existing',id:ref.id,label:ref.label});
    if(pending==='reuse-color-reference'){
      if(!ref.palette)return;
      set('palette',{mode:'reuse',...ref.palette,refId:ref.id,...(pendingButton?{buttonAccent:pendingButton}:{})});
    }else if(fields.palette?.mode==='reuse'&&fields.palette.refId!==ref.id)set('palette',null);
    pendingButton=null;pending=null;
  }
  function usePaletteFromReference(buttonAccent=null){
    const refs=getRefs();
    const eligible=fields.reference?.mode==='existing'?refs.filter(r=>r.id===fields.reference.id):refs.filter(r=>r.current);
    pending='reuse-color-reference';pendingButton=buttonAccent;marked=false;
    if(eligible.length===1&&eligible[0].palette)settleRef(eligible[0]);
  }
  function take(text,expectedGeneration=generation){
    if(expectedGeneration!==generation||typeof text!=='string'||text.length>MAX_INPUT||/[\p{Cc}\p{Cf}]/u.test(text))return output();
    generation++;
    const refs=getRefs();
    if(fields.reference?.mode==='existing'&&!refs.some(r=>r.id===fields.reference.id&&r.label===fields.reference.label)){
      if(fields.palette?.mode==='reuse'){pendingButton=fields.palette.buttonAccent??null;set('palette',null);pending='reuse-color-reference';}
      set('reference',null);
    }
    if(fields.palette?.mode==='reuse'&&!refs.some(r=>r.id===fields.palette.refId&&r.palette&&r.palette.backdrop===fields.palette.backdrop&&r.palette.accent===fields.palette.accent)){
      pendingButton=fields.palette.buttonAccent??null;set('palette',null);pending='reuse-color-reference';
    }
    const input=text.trim(), value=key(input);
    if(['ready for review','mark ready for review','go ahead','go ahead and do it','looks good'].includes(value)){
      if(FIELD_ORDER.every(f=>fields[f]!==null)&&!pending&&!clarifyMotion&&!clarificationFields.size)marked=true;
      return output();
    }
    // Deliberate exception preserves the base palette; the exception is one
    // separately named button token, not permission to change all accents.
    const contrast=/^(?:actually[, ]+)?(?:keep|use|reuse) (?:the )?existing colors except (?:make (?:the )?buttons )?([a-z]+|#[0-9a-f]{6})(?: buttons)?(?:,? and (.+))?$/iu.exec(input.replace(/[.!?]+$/u,''));
    if(contrast){
      const token=contrast[1].toLowerCase();
      const button=hex.test(token)?token:Object.hasOwn(COLOR,token)?COLOR[token]:null;
      const extra=contrast[2]?motion(contrast[2]):null;
      if(button){
        if(extra){set('motion',extra);clarifyMotion=false;}
        else if(contrast[2])clarifyMotion=true;
        usePaletteFromReference(button);
        return output();
      }
    }
    let field=next()[0], raw=input;
    const correction=/^(?:actually[, ]+)?(?:change|set|switch) (format|purpose|audience|reference|colors|palette|motion|review check) (?:to|as)(?: (.*))?$/iu.exec(input);
    if(correction){
      const f=correction[1].toLowerCase();
      field=f==='format'?'kind':f==='colors'?'palette':f==='review check'?'acceptance':f;
      raw=(correction[2]??'').trim();
      clarificationFields.add(field);marked=false;
    }
    const v=key(raw);
    if(field==='kind'){
      if(/^(?:build|make|design|draft) (?:me )?a website$|^(?:website|site)$/.test(v))set(field,'Website');
      if(/^(?:build|make|design|draft) (?:me )?an app$|^(?:app|mobile app)$/.test(v))set(field,'App');
    }
    if(['purpose','audience','acceptance'].includes(field)){
      const prefix=field==='audience'?/^(?:for|it's for|it’s for)\s+/iu:field==='purpose'?/^to\s+/iu:/^(?:done when|ready when|it should|they can)\s+/iu;
      const clean=raw.replace(prefix,'').trim();
      const purposeful=field==='purpose'&&/^(?:book|browse|sell|show|share|find|learn|order|schedule|track|read|display|present|help|let|give|explain)\s+/iu.test(clean);
      // Hold alternatives, same-turn revisions and unfinished free-text fragments;
      // the last unambiguous field remains visible while one question is asked.
      const unsettled=/\b(?:either|actually|or maybe|no wait|i mean|not sure)\b|\b(?:instead|or|and|to|for|can|should|must|will)$|\.\.\.|…/iu.test(clean);
      if(!unsettled&&(correction||prefix.test(raw)||purposeful)&&plain(clean)&&clean.split(/\s+/).length>=2&&
         !/^(?:not sure|i don't know|i don’t know|you decide|something|same as before|no idea|maybe later)\b/i.test(clean))set(field,clean);
    }
    if(field==='motion'){const parsed=motion(raw);if(parsed){set(field,parsed);clarifyMotion=false;}}
    if(field==='reference'){
      const asksReuse=['use existing design','use the existing design','use the existing site','use existing site','use the current design'].includes(v);
      const current=refs.filter(r=>r.current);
      const selected=asksReuse&&current.length===1?current[0]:chooseRef(raw,refs);
      if(selected)settleRef(selected);
      else if(['start fresh','fresh','no reference','from scratch'].includes(v)){
        set('reference',{mode:'fresh'});
        if(fields.palette?.mode==='reuse')set('palette',null);
        if(pending==='reuse-color-reference')set('palette',null);
        pending=null;pendingButton=null;
      }else if(asksReuse){clarificationFields.delete('reference');if(!pending)pending='choose-reference';}
    }
    if(field==='palette'){
      const parsed=palette(raw);
      if(parsed?.mode==='reuse'){clarificationFields.delete('palette');usePaletteFromReference();}
      else if(parsed){set('palette',parsed);pending=null;pendingButton=null;}
    }
    return output();
  }
  return Object.freeze({initial:output(),take});
}
