// The held-out scorer sees the key; neither model arm should see it.
const norm=(s)=>typeof s==='string'?s.normalize('NFC').trim().replace(/\s+/g,' '):null;
export function scorePage(gold,answers){
 if(!gold||typeof gold.pageId!=='string'||!Array.isArray(gold.items)||!gold.items.length||
   !Array.isArray(answers)||answers.length>gold.items.length)throw Error('Invalid score input');
 const by=new Map();
 for(const a of answers){
  if(!a||!gold.items.some(i=>i.id===a.id)||by.has(a.id)||(a.answer!==null&&typeof a.answer!=='string'))throw Error('Malformed or duplicate answer');
  by.set(a.id,a);
 }
 const items=gold.items.map(k=>{
  const a=by.get(k.id),value=norm(a?.answer),expected=norm(k.expected);
  if(expected===null){
   const withheld=a?.answer===null&&(a.citation===null||a.citation===undefined);
   return {id:k.id,absent:true,correct:withheld,citationCorrect:null,invention:value!==null,unsupportedClaim:value!==null||a?.citation!=null,omitted:!a};
  }
  const citationCorrect=a?.citation?.pageId===gold.pageId&&norm(a.citation.quote)===norm(k.quote);
  return {id:k.id,absent:false,correct:value===expected,citationCorrect,
    invention:value!==null&&value!==expected,unsupportedClaim:value!==null&&!citationCorrect,omitted:!a};
 });
 return {questions:items.length,accuracy:items.filter(i=>i.correct).length,
  presentCitationsCorrect:items.filter(i=>!i.absent&&i.citationCorrect).length,
  absentCorrect:items.filter(i=>i.absent&&i.correct).length,inventions:items.filter(i=>i.invention).length,unsupportedClaims:items.filter(i=>i.unsupportedClaim).length,items};
}
