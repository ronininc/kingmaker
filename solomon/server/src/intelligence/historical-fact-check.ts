// HISTORICAL PROVENANCE CHECK — compare current reporting with verified local records.
//
// Age is evidence about provenance, not a truth oracle. The earliest surviving
// primary record anchors what was recorded closest to an event; it can still be
// incomplete, biased, forged, mistranslated, or contradicted by other primary
// records. Later science and R&D may supersede an old conclusion when the newer
// source supplies reproducible evidence. This module therefore flags conflicts
// and explains the applicable rule; it never labels disagreement as deception
// from word overlap alone.

export type HistoricalFieldPolicy = 'EARLIEST_PRIMARY_RECORD' | 'REPRODUCIBLE_EVIDENCE_CAN_SUPERSEDE';

export interface HistoricalCheckSource {
  title: string;
  url: string;
  text: string;
  origin: 'CURRENT' | 'KNOWLEDGE_BASE';
  publishedAt?: string;
}

export interface HistoricalOverlap {
  currentUrl: string;
  knowledgeUrl: string;
  knowledgeTitle: string;
  sharedTerms: string[];
  relation: 'CONSISTENT' | 'POTENTIAL_CONFLICT' | 'POSSIBLE_RESEARCH_SUPERSESSION';
}

export interface HistoricalFactCheck {
  policy: HistoricalFieldPolicy;
  status: 'NO_OVERLAP' | 'ALIGNED' | 'POTENTIAL_CONFLICT';
  overlaps: HistoricalOverlap[];
  earliestRecord: { title:string; url:string; publishedAt:string; primary:boolean } | null;
  undatedKnowledgeRecords: number;
  summary: string;
}

const STOP = new Set(['about','after','again','against','also','and','are','been','before','being','between','but','can','current','did','does','during','for','from','had','has','have','into','latest','news','not','now','over','said','says','that','the','their','there','these','they','this','through','today','was','were','what','when','where','which','while','who','will','with','would']);
const PROGRESSIVE = /\b(science|scientific|physics|mathematics?|math|chemistry|biology|medicine|medical|engineering|technology|computer science|research|r\s*&\s*d|experiment|clinical|astronomy|geology)\b/i;
const NEGATION = /\b(no|not|never|none|cannot|can'?t|did not|didn'?t|false|incorrect|inaccurate|denied|disputed|refuted|debunked|misleading|contradicts?|overturned)\b/i;
const SUPERSESSION = /\b(replicat(?:ed|ion|ions)?|reproduc(?:ed|ible|ibility)|experiment(?:al|s)?|measured|dataset|peer.reviewed|proof|proved|demonstrated|validated|new evidence|supersed(?:e|ed|es)|overturn(?:ed|s)?)\b/i;
const PRIMARY = /(?:\.gov\b|\.mil\b|archives?\b|court\b|statute\b|treaty\b|official\b|transcript\b|minutes\b|primary.documents?\b|original.record\b)/i;

function tokens(text:string): string[] {
  return [...new Set(String(text).toLowerCase().match(/[a-z0-9]+/g) ?? [])]
    .filter(word=>word.length>2&&!STOP.has(word)&&!/^(?:18|19|20)\d\d$/.test(word));
}

function overlap(left:string,right:string): string[] {
  const a=tokens(left), b=new Set(tokens(right));
  return a.filter(term=>b.has(term)).slice(0,12);
}

function escapeRegex(value:string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}

function termNegated(text:string,term:string): boolean {
  const target=escapeRegex(term);
  // Bind the negative word to the shared claim term. A fixed character window
  // made "hardware does not support quantum-safe algorithms" look as though it
  // denied every nearby mention of quantum computing.
  const negative='(?:no|not|never|none|cannot|can\\\'t|did\\s+not|didn\\\'t|false|incorrect|inaccurate|denied|disputed|refuted|debunked|misleading|overturned)';
  const before=new RegExp(`\\b${negative}\\b(?:\\W+(?:yet|ever|actually|previously))?\\W+${target}\\b`,'i');
  const after=new RegExp(`\\b${target}\\b\\W+(?:is|are|was|were|does|do|did|has|have|had|can|could|will|would)\\W+${negative}\\b`,'i');
  return before.test(text)||after.test(text);
}

function sourceDate(source:HistoricalCheckSource): string | null {
  const explicit=Date.parse(String(source.publishedAt??''));
  if(Number.isFinite(explicit)) return new Date(explicit).toISOString();
  // Only citation metadata is considered. A year mentioned inside the body is
  // an event date, not proof of when the record itself was created.
  const year=/\b(18\d\d|19\d\d|20\d\d)\b/.exec(`${source.title} ${source.url}`)?.[1];
  return year?`${year}-01-01T00:00:00.000Z`:null;
}

function isPrimary(source:HistoricalCheckSource): boolean {
  return PRIMARY.test(`${source.title} ${source.url}`);
}

export function compareCurrentClaimsToHistory(input:{query:string; current:HistoricalCheckSource[]; knowledge:HistoricalCheckSource[]}): HistoricalFactCheck {
  const policy:HistoricalFieldPolicy=PROGRESSIVE.test(input.query)?'REPRODUCIBLE_EVIDENCE_CAN_SUPERSEDE':'EARLIEST_PRIMARY_RECORD';
  const queryVocabulary=new Set(tokens(input.query));
  const overlaps:HistoricalOverlap[]=[];
  for(const current of input.current.slice(0,8)) for(const known of input.knowledge.slice(0,12)) {
    const shared=overlap(`${current.title} ${current.text}`,`${known.title} ${known.text}`);
    const eventTerms=shared.filter(term=>!queryVocabulary.has(term));
    const smallest=Math.min(tokens(`${current.title} ${current.text}`).length,tokens(`${known.title} ${known.text}`).length);
    // Repeating the words from a broad query proves only topical similarity.
    // At least one additional shared fact is required before two passages are
    // treated as descriptions of the same event or claim.
    if(eventTerms.length===0||(shared.length<2&&!(smallest<=3&&shared.length>=1))) continue;
    // A stray "not" elsewhere in either passage is not a contradiction. The
    // opposite polarity must apply near the SAME shared claim term. This keeps
    // "commercial use is not established" from contradicting an older page
    // merely because both pages mention quantum computing.
    const polarityDiff=eventTerms.some(term=>termNegated(current.text,term)!==termNegated(known.text,term));
    const explicitDispute=/(?:\b(?:false|incorrect|inaccurate|misleading|disputed|refuted|debunked)\b(?:\W+\w+){0,3}\W+\b(?:claim|account|record|report)\b|\b(?:claim|account|record|report)\b(?:\W+\w+){0,3}\W+\b(?:false|incorrect|inaccurate|misleading|disputed|refuted|debunked)\b)/i.test(current.text);
    let relation:HistoricalOverlap['relation']=polarityDiff||explicitDispute?'POTENTIAL_CONFLICT':'CONSISTENT';
    if(relation==='POTENTIAL_CONFLICT'&&policy==='REPRODUCIBLE_EVIDENCE_CAN_SUPERSEDE'&&SUPERSESSION.test(current.text)) relation='POSSIBLE_RESEARCH_SUPERSESSION';
    overlaps.push({currentUrl:current.url,knowledgeUrl:known.url,knowledgeTitle:known.title,sharedTerms:shared,relation});
    if(overlaps.length>=12) break;
  }
  // Only records that actually overlap the current evidence may compete for the
  // provenance anchor. Picking the oldest document in the whole retrieval set
  // would attach an unrelated old record to the current claim.
  const matchedKnowledgeUrls=new Set(overlaps.map(item=>item.knowledgeUrl));
  const matchedKnowledge=input.knowledge.filter(source=>matchedKnowledgeUrls.has(source.url));
  // "Oldest record" is meaningful for a contested/superseded event claim. A
  // broad topical match alone (two pages both mention quantum computing) does
  // not identify the same event and must not manufacture a canonical anchor.
  const contestedUrls=new Set(overlaps.filter(item=>item.relation!=='CONSISTENT').map(item=>item.knowledgeUrl));
  const dated=matchedKnowledge.filter(source=>contestedUrls.has(source.url)).map(source=>({source,date:sourceDate(source),primary:isPrimary(source)})).filter((row):row is {source:HistoricalCheckSource;date:string;primary:boolean}=>Boolean(row.date));
  const primary=dated.filter(row=>row.primary);
  const earliestPool=primary.length?primary:dated;
  earliestPool.sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
  const first=earliestPool[0];
  const earliestRecord=first?{title:first.source.title,url:first.source.url,publishedAt:first.date,primary:first.primary}:null;
  const conflicts=overlaps.filter(item=>item.relation==='POTENTIAL_CONFLICT');
  const supersessions=overlaps.filter(item=>item.relation==='POSSIBLE_RESEARCH_SUPERSESSION');
  const status=overlaps.length===0?'NO_OVERLAP':conflicts.length||supersessions.length?'POTENTIAL_CONFLICT':'ALIGNED';
  const undatedKnowledgeRecords=matchedKnowledge.filter(source=>!sourceDate(source)).length;
  const anchor=earliestRecord?` Earliest ${earliestRecord.primary?'primary ':''}record with usable citation dating: ${earliestRecord.title} (${earliestRecord.publishedAt.slice(0,10)}).`:'';
  const dating=undatedKnowledgeRecords?` ${undatedKnowledgeRecords} matching local record(s) lack source-date metadata and cannot compete for "oldest record" status.`:'';
  const summary=status==='NO_OVERLAP'
    ? `No verified local record overlapped closely enough to fact-check this reporting.${dating}`
    : status==='ALIGNED'
      ? `${overlaps.length} current/local evidence pair(s) overlap; no direct contradiction signal was found.${anchor}${dating}`
      : `${conflicts.length} potential historical conflict(s) and ${supersessions.length} possible evidence-based supersession(s) were found. These are review flags, not proof of deliberate misrepresentation.${anchor}${dating}`;
  return {policy,status,overlaps,earliestRecord,undatedKnowledgeRecords,summary};
}
