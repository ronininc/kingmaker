// A request to ask before acting is not a step in an executable chain.
const chatId=/^[a-z0-9-]{1,80}$/i;
const before=/\bbefore\s+(?:you\s+)?(?:build|make|create|write|change|start|do)(?:\s+(?:it|anything))?\s*,?\s+ask\s+me\s+([^.!?]{3,190})([.!?]|$)/i;
const startsNew=/^(?:please\s+)?(?:build|make|create|write|change|run|start|find|search|research|open|convert|turn|use|show)\b/i;
const unclear=/^(?:yes|no|ok|okay|sure|go ahead|continue)[.!?]?$/i;

export function createDesktopClarification({now=()=>Date.now()}={}) {
  const pending=new Map();
  return ({text,conversation,source})=>{
    if(source!=='typed'||!chatId.test(conversation??'')||typeof text!=='string')return null;
    const phrasing=text.trim();
    const time=now();
    for(const [id,row] of pending) if(row.expires<=time)pending.delete(id);
    const request=before.exec(phrasing);
    if(request){
      const question=request[1].trim();
      const rest=(phrasing.slice(0,request.index)+' '+phrasing.slice(request.index+request[0].length)).replace(/\s+/g,' ').trim();
      if(!rest)return null;
      if(pending.size>=32)pending.delete(pending.keys().next().value);
      pending.set(conversation,{rest,question,expires:time+15*60_000});
      return {kind:'ask',message:'Before I start, '+question.replace(/^./,c=>c.toLowerCase())+'?'};
    }
    const row=pending.get(conversation);
    if(!row)return null;
    if(/^(?:cancel|stop|never mind|nevermind)(?:\s+(?:that|it|this))?[.!?]?$/i.test(phrasing)){
      pending.delete(conversation);
      return {kind:'cancel',message:'I cancelled the request before taking action.'};
    }
    const labeled=/^(?:answer|my answer)\s*:\s*/i.test(phrasing);
    const answer=phrasing.replace(/^(?:answer|my answer)\s*:\s*/i,'').trim();
    if(startsNew.test(answer)&&!labeled){
      return {kind:'ask',message:'I still need your answer before I start. Reply with your preference, or say “cancel” to start over.'};
    }
    if(!answer||answer.length>300||unclear.test(answer)){
      return {kind:'ask',message:'What would you prefer? Before I start, '+row.question.replace(/^./,c=>c.toLowerCase())+'?'};
    }
    pending.delete(conversation);
    return {kind:'resume',text:row.rest+'\nOwner’s answer to “'+row.question+'”: '+answer};
  };
}
