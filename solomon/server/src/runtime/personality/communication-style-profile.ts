import { getGovernanceStorage } from '../../storage/db.js';

export interface CommunicationStyleProfile {
  tenantId:string;
  userId:string;
  turnCount:number;
  averageWords:number;
  directness:number;
  contractionUse:number;
  casualLanguage:number;
  questionRate:number;
  updatedAt:string;
}

function init():void {
  getGovernanceStorage().write('communicationStyle.init',(db)=>db.exec(`
    CREATE TABLE IF NOT EXISTS solomon_communication_style_profiles (
      tenantId TEXT NOT NULL,userId TEXT NOT NULL,turnCount INTEGER NOT NULL,totalWords INTEGER NOT NULL,
      directTurns INTEGER NOT NULL,contractionTurns INTEGER NOT NULL,casualTurns INTEGER NOT NULL,
      questionTurns INTEGER NOT NULL,updatedAt TEXT NOT NULL,PRIMARY KEY(tenantId,userId)
    )
  `));
}

const bounded=(value:string,max=200)=>String(value||'').trim().slice(0,max);
export function observeCommunicationStyle(input:{tenantId:string;userId:string;text:string}):CommunicationStyleProfile {
  init();
  const tenantId=bounded(input.tenantId); const userId=bounded(input.userId); const text=bounded(input.text,2_000);
  if(!tenantId||!userId||!text) return {tenantId,userId,turnCount:0,averageWords:0,directness:0,contractionUse:0,casualLanguage:0,questionRate:0,updatedAt:''};
  const words=text.match(/[A-Za-z0-9']+/g)?.length??0;
  const direct=/^(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:add|build|check|create|do|find|fix|get|give|go|look|make|open|run|show|stop|tell|update|use)\b/i.test(text)||words<=8;
  const contractions=/\b(?:ain't|can't|couldn't|didn't|doesn't|don't|haven't|i'm|i've|isn't|it's|let's|shouldn't|that's|they're|wasn't|we're|won't|wouldn't|you're)\b/i.test(text);
  const casual=/\b(?:bro|damn|hell|shit|fuck|fucking|gimme|gonna|gotta|wanna|yeah|yep|nah|wtf)\b/i.test(text);
  const question=/\?|^(?:can|could|do|does|how|is|should|what|when|where|who|why|will|would)\b/i.test(text);
  const updatedAt=new Date().toISOString();
  getGovernanceStorage().write('communicationStyle.observe',(db)=>db.prepare(`
    INSERT INTO solomon_communication_style_profiles VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tenantId,userId) DO UPDATE SET
      turnCount=turnCount+1,totalWords=totalWords+excluded.totalWords,
      directTurns=directTurns+excluded.directTurns,contractionTurns=contractionTurns+excluded.contractionTurns,
      casualTurns=casualTurns+excluded.casualTurns,questionTurns=questionTurns+excluded.questionTurns,
      updatedAt=excluded.updatedAt
  `).run(tenantId,userId,1,words,direct?1:0,contractions?1:0,casual?1:0,question?1:0,updatedAt));
  return getCommunicationStyleProfile(tenantId,userId);
}

export function getCommunicationStyleProfile(tenantId:string,userId:string):CommunicationStyleProfile {
  init();
  const row=getGovernanceStorage().read('communicationStyle.get',(db)=>db.prepare('SELECT * FROM solomon_communication_style_profiles WHERE tenantId=? AND userId=?').get(tenantId,userId) as Record<string,unknown>|undefined);
  const turns=Math.max(0,Number(row?.turnCount??0));
  const ratio=(key:string)=>turns?Number((Number(row?.[key]??0)/turns).toFixed(3)):0;
  return {tenantId,userId,turnCount:turns,averageWords:turns?Number((Number(row?.totalWords??0)/turns).toFixed(1)):0,directness:ratio('directTurns'),contractionUse:ratio('contractionTurns'),casualLanguage:ratio('casualTurns'),questionRate:ratio('questionTurns'),updatedAt:String(row?.updatedAt??'')};
}

/** Delivery-only cadence. It shortens formality but never removes numbers or sentences. */
export function applyCommunicationCadence(text:string,profile:CommunicationStyleProfile):string {
  let value=String(text||'').trim();
  if(!value||profile.turnCount<2) return value;
  if(profile.directness>=0.55||profile.averageWords<=12) {
    // Canned scene-setting is what made correct answers sound synthetic. Remove
    // only known delivery tags; the canonical answer itself remains intact.
    value=value.replace(/^(?:Straight answer|That is the useful part|No ceremony needed|Noted|Clean enough|No drama required)\.\s*/i,'');
  }
  if(profile.contractionUse>=0.2||profile.casualLanguage>=0.2) {
    const replacements:Array<[RegExp,string]>=[
      [/\bI am\b/g,"I'm"],[/\bI will\b/g,"I'll"],[/\bI cannot\b/g,"I can't"],[/\bI could not\b/g,"I couldn't"],
      [/\bIt is\b/g,"It's"],[/\bThat is\b/g,"That's"],[/\bThere is\b/g,"There's"],[/\bWe are\b/g,"We're"],[/\bdo not\b/g,"don't"],
    ];
    for(const [pattern,replacement] of replacements)value=value.replace(pattern,replacement);
  }
  return value.replace(/\s+/g,' ').trim();
}
