import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDesignBrief} from './design-brief.mjs';
const ref=(id,label,backdrop='#121212',accent='#abcdef')=>({id,label,current:true,expiresAt:100,palette:{backdrop,accent}});
function draft(brain,turns){return turns.reduce((r,t)=>brain.take(t,r?.generation??0),brain.initial);}
const start=['Build me a website','to book reading appointments','for fictional library members'];
const clear=['start fresh','black and white','no animation','done when visitors can see open hours'];
test('one simple question at a time; user choices, complete draft, explicit human marker',()=>{
  const b=createDesignBrief();
  assert.equal(b.initial.question,'Are we making a website or an app?');
  let r=b.take('Build me a website');
  assert.equal(r.question,'What should it help people do?');
  r=b.take('to book reading appointments');assert.equal(r.question,'Who is it for?');
  for(const t of [start[2],...clear])r=b.take(t);
  assert.equal(r.status,'draft-awaiting-review-marker');
  assert.match(r.markdown,/backdrop #000000, accent #ffffff/);
  assert.match(r.markdown,/Review check.*visitors can see open hours/);
  r=b.take('READY FOR REVIEW.');
  assert.equal(r.status,'ready-for-human-review');assert.equal(r.canExecute,false);assert.equal(r.canDispatch,false);
});
test('early ready token is not sticky and alone cannot fill draft',()=>{
  const b=createDesignBrief();
  assert.equal(b.take('ready for review').question,b.initial.question);
  const r=[...start,...clear].reduce((_,t)=>b.take(t),null);
  assert.equal(r.status,'draft-awaiting-review-marker');
});
test('native design kind app and optional deferrals are distinguishable from invented defaults',()=>{
  const b=createDesignBrief();
  const r=draft(b,['make me an app','track pickup times','for fictional bakery customers','start fresh','decide colors later','decide later','done when customers can see pickup times']);
  assert.match(r.markdown,/Format:.*App/);
  assert.match(r.markdown,/Colors:.*Decide later/);
  assert.match(r.markdown,/Motion:.*Decide later/);
  assert(!r.markdown.includes('#000000'));
});
test('same reference color contrast sets only buttons and applies separate no animation',()=>{
  const b=createDesignBrief({verifiedReferences:()=>[ref('ref-town','Town Library')]});
  let r=draft(b,[...start,'use existing design']);
  r=b.take('keep existing colors except silver buttons and no animation',r.generation);
  assert.match(r.markdown,/Reference:.*Town Library/);
  assert.match(r.markdown,/backdrop #121212, accent #abcdef, buttons #c0c0c0/);
  assert.match(r.markdown,/Motion:.*Still/);
  assert.equal(r.field,'acceptance');
});
test('ambiguous multi-clause references keep confirmed fields and ask exactly one question',()=>{
  const b=createDesignBrief({verifiedReferences:()=>[ref('ref-elm','Elm Library'),ref('ref-ash','Ash Library','#322222','#eeaa00')]});
  let r=draft(b,[...start,...clear]);
  assert.match(r.markdown,/backdrop #000000/);
  r=b.take('keep existing colors except silver buttons and no animation',r.generation);
  assert.equal(r.question,'Which existing design has those colors?');
  assert.match(r.markdown,/backdrop #000000, accent #ffffff/);
  assert.match(r.markdown,/Motion:.*Still/);
  r=b.take('the usual one',r.generation);assert.equal(r.question,'Which existing design has those colors?');
  r=b.take('Ash Library',r.generation);
  assert.match(r.markdown,/backdrop #322222, accent #eeaa00, buttons #c0c0c0/);
  assert.match(r.markdown,/Purpose:.*book reading appointments/);
  assert.equal(r.status,'draft-awaiting-review-marker');
});
test('explicit correction supersedes prior colors without resetting audience/review check',()=>{
  const b=createDesignBrief();
  let r=draft(b,[...start,...clear,'ready for review']);
  r=b.take('Actually, change colors to navy and gold.',r.generation);
  assert.match(r.markdown,/backdrop #001f3f, accent #ffd700/);
  assert.match(r.markdown,/Audience:.*fictional library members/);
  assert.match(r.markdown,/Review check:.*see open hours/);
  assert.equal(r.status,'draft-awaiting-review-marker');
  const stale=b.take('ready for review',r.generation-1);assert.equal(stale.status,r.status);
});
test('side comment and interrupted clause do not derail progress; explicit new instruction applies',()=>{
  const b=createDesignBrief();
  let r=draft(b,[...start,'start fresh']);
  const before=r.markdown;
  r=b.take('By the way I need to refill the printer',r.generation);
  assert.equal(r.markdown,before);
  r=b.take('navy and... actually, I mean',r.generation);
  assert.equal(r.field,'palette');assert.equal(r.markdown,before);
  r=b.take('Actually, change motion to no animation',r.generation);
  assert.match(r.markdown,/Motion:.*Still/);assert.equal(r.field,'palette');
  r=b.take('black and white',r.generation);assert.equal(r.field,'acceptance');
});
test('unsupported slang and hidden Markdown never establish audience',()=>{
  const b=createDesignBrief();
  let r=draft(b,start.slice(0,2));
  for(const t of ['same crew','idk','for [click](https://fixture.invalid)','for x\u202ey']){
    r=b.take(t,r.generation);assert.match(r.markdown,/Audience:.*Not decided/);assert.equal(r.field,'audience');
  }
  r=b.take("it’s for first time visitors",r.generation);assert.match(r.markdown,/first time visitors/);
});
test('reference revocation invalidates derived palette and review marker, never guesses replacement',()=>{
  let clock=99;
  const b=createDesignBrief({verifiedReferences:()=>[ref('ref-town','Town Library')],now:()=>clock});
  let r=draft(b,[...start,'use existing design','use existing colors','no animation','ready when members can see hours','ready for review']);
  assert.equal(r.status,'ready-for-human-review');
  clock=100;
  r=b.take('ready for review',r.generation);
  assert.equal(r.status,'needs-answer');assert.equal(r.question,'Which existing design has those colors?');
  assert(!r.markdown.includes('#121212'));
});
test('conflicting motion clause preserves old motion, commits clear colors, and asks one targeted question',()=>{
  const b=createDesignBrief({verifiedReferences:()=>[ref('ref-town','Town Library')]});
  let r=draft(b,[...start,'use existing design','black and white','subtle animation','done when visitors see open hours','ready for review']);
  r=b.take('keep existing colors except silver buttons and either no animation or animated',r.generation);
  assert.equal(r.question,'Should I keep it still or use animation?');
  assert.match(r.markdown,/buttons #c0c0c0/);
  assert.match(r.markdown,/Motion:.*Subtle animation/);
  r=b.take('ready for review',r.generation);assert.equal(r.status,'needs-answer');
  r=b.take('no animation',r.generation);assert.match(r.markdown,/Motion:.*Still/);
  assert.equal(r.status,'draft-awaiting-review-marker');
});
test('contradictory audience does not replace accepted facts, and one question blocks re-marking',()=>{
  const b=createDesignBrief();
  let r=draft(b,[...start,...clear,'ready for review','Actually, change audience to either children or librarians']);
  assert.equal(r.question,'Who is it for?');
  assert.match(r.markdown,/Audience:.*fictional library members/);
  assert(!r.markdown.includes('librarians'));
  r=b.take('ready for review',r.generation);assert.equal(r.status,'needs-answer');
  r=b.take('for adult library volunteers',r.generation);
  assert.match(r.markdown,/Audience:.*adult library volunteers/);
  assert.equal(r.status,'draft-awaiting-review-marker');
});
test('interrupted acceptance correction holds the previous review check until resolved',()=>{
  const b=createDesignBrief();
  let r=draft(b,[...start,...clear,'ready for review','actually change review check to','done when visitors can']);
  assert.equal(r.field,'acceptance');
  assert.match(r.markdown,/Review check:.*see open hours/);
  r=b.take('done when visitors can read pickup instructions',r.generation);
  assert.match(r.markdown,/Review check:.*read pickup instructions/);
  assert.equal(r.status,'draft-awaiting-review-marker');
});
test('fallible but explicit colloquial format correction preserves software scope and all draft-only limits',()=>{
  const b=createDesignBrief();
  const r=draft(b,[...start,...clear,'ready for review','actually switch format to app']);
  assert.match(r.markdown,/Format:.*App/);assert.match(r.markdown,/Purpose:.*book reading appointments/);
  assert.equal(r.status,'draft-awaiting-review-marker');
  assert.equal(r.canExecute,false);assert.equal(r.canDispatch,false);
});
test('a convoluted purpose fragment and unsupported reference cannot invent the missing answer',()=>{
  const b=createDesignBrief();
  let r=draft(b,['an app','app','to book visits but actually maybe show room schedules']);
  assert.equal(r.field,'purpose');assert.match(r.markdown,/Purpose:.*Not decided/);
  r=draft(createDesignBrief(),[...start.slice(0,2),'for customers or maybe staff']);
  assert.equal(r.field,'audience');assert.match(r.markdown,/Audience:.*Not decided/);
});
test('an interrupted correction on a second field cannot discard the first open question',()=>{
  const b=createDesignBrief();
  let r=draft(b,[...start,...clear,'ready for review','change audience to','change review check to']);
  assert.equal(r.field,'audience');
  r=b.take('for first time visitors',r.generation);
  assert.equal(r.field,'acceptance');assert.match(r.markdown,/Review check:.*see open hours/);
  r=b.take('ready for review',r.generation);
  assert.equal(r.status,'needs-answer');assert.equal(r.canDispatch,false);
});

test('human review markers and command-like text never grant execution or dispatch at any draft stage',()=>{
  const b=createDesignBrief();
  const cannotAct=r=>{
    assert.equal(r.canExecute,false);
    assert.equal(r.canDispatch,false);
  };
  cannotAct(b.initial);
  let r=b.initial;
  for(const t of [...start,...clear]){
    r=b.take(t,r.generation);
    cannotAct(r);
  }
  for(const t of ['approved','execute now','start the job','ready for review','approved','dispatch now']){
    r=b.take(t,r.generation);
    cannotAct(r);
  }
  r=b.take('actually switch format to app',r.generation);
  cannotAct(r);
  assert.equal(r.status,'draft-awaiting-review-marker');
});

test('colloquial confirmation marks only the complete current draft for review',()=>{
  const b=createDesignBrief();
  let r=b.take('Go ahead and do it.');
  assert.equal(r.status,'needs-answer');
  for(const t of [...start,...clear])r=b.take(t,r.generation);
  assert.equal(r.status,'draft-awaiting-review-marker');
  const stale=b.take('go ahead and do it',r.generation-1);
  assert.equal(stale.status,'draft-awaiting-review-marker');
  r=b.take('GO AHEAD AND DO IT!',r.generation);
  assert.equal(r.status,'ready-for-human-review');
  assert.equal(r.canExecute,false);
  assert.equal(r.canDispatch,false);
  r=b.take('actually change audience to either children or librarians',r.generation);
  r=b.take('looks good',r.generation);
  assert.equal(r.status,'needs-answer');
  r=b.take('for adult library volunteers',r.generation);
  assert.equal(r.status,'draft-awaiting-review-marker');
  r=b.take('looks good',r.generation);
  assert.equal(r.status,'ready-for-human-review');
  assert.equal(r.canExecute,false);
  assert.equal(r.canDispatch,false);
});
