import {createCapabilityAcquisition} from './capability-acquisition-flow.mjs';
// The desktop may search for a missing capability, but discovery is never execution approval.
const formats = Object.freeze({docx: 'Word document', pptx: 'PowerPoint deck'});

export function documentCapability(text, attachments) {
  if (typeof text !== 'string' || text.length > 350 || attachments?.length !== 1 ||
      typeof attachments[0] !== 'string' || !/\.md$/i.test(attachments[0])) return null;
  const words = text.trim();
  if (!/^(?:please\s+)?(?:convert|turn|make|export|transform|save)\b/i.test(words) ||
      !/\b(?:this|attached|markdown|file|brief)\b/i.test(words)) return null;
  const docx = /\b(?:word(?: document)?|docx)\b/i.test(words);
  const pptx = /\b(?:powerpoint|pptx)\b/i.test(words);
  return docx === pptx ? null : docx ? 'docx' : 'pptx';
}

export function createDesktopAcquisitionEntry({document, discover, say, deliver, record=()=>{}}) {
  const display = new Map();
  const workflow = {
    async use(id,{request,workDir:attachment}) {
      return document.withInput(attachment,async workDir=>{
        const run=await document.api.use(id,{request,workDir});
        await deliver([run.output]);
        return run;
      });
    },
    enqueueInstall: receipt=>document.api.enqueueInstall(receipt),
  };
  const engine=createCapabilityAcquisition({
    identifyNeed:async ({request:format})=>({missing:true,publicTerms:['markdown',format]}),
    async discover({terms,limit}) {
      // MIT and Apache are the default. Also show a reviewed local GPL option by name and license;
      // the owner has to explicitly choose it and nothing may be shared by this path.
      return discover({terms,limit,exactPhrase:false,licenses:['mit','apache-2.0','gpl-2.0']});
    },
    reviewCandidate: async row => document.supported && row.repository==='jgm/pandoc' &&
      row.license==='GPL-2.0' ? {...row,tool:'pandoc',
        bestFor:'Makes a local Word file or PowerPoint deck from Markdown',
        tradeoff:'GPL-2.0. Downloads a verified 44 MB Apple silicon release. Keeping it retains a private copy after review'} : null,
    workflow,
  });
  return async function handle({text,attachments,conversation,source}) {
    if (source !== 'typed' || typeof conversation !== 'string' ||
        !/^[A-Za-z0-9-]{1,80}$/.test(conversation)) return false;
    const cmd=/^use (?:option )?(\d+|pandoc)( and keep it)?[.!]?$/i.exec(text.trim());
    const offer=display.get(conversation);
    if (cmd && offer && !attachments?.length) {
      const option=/^pandoc$/i.test(cmd[1])?offer.options.find(x=>x.tool==='pandoc'):offer.options[Number(cmd[1])-1];
      if (!option) {await say('Choose an option shown in this chat.');return true;}
      display.delete(conversation);
      try {
        const result=await engine.choose({conversation,offerId:offer.offerId,optionId:option.id,owner:true,keep:Boolean(cmd[2])});
        let bindingSaved=false;
        if(result.saved?.state==='queued'){
          try{await document.saveBinding(conversation,offer.format,result.saved.id);bindingSaved=true;}
          catch{record('binding-not-saved',{});}
        }
        record('completed',{tool:option.tool,sha256:result.receipt.outputSha256,save:result.saved?.state??null});
        await say('I verified the file format and attached the result.'+
          (bindingSaved ? ' The skill is queued for review. Ask “skill status” to check it.' :
          result.saved?.state==='queued' ? ' Skill review was queued, but I couldn’t attach it to this chat.' :
          result.saved ? ' The skill could not be queued.' : ' I didn’t save a skill.'));
      } catch(error) {
        record('execution-stopped',{reason:error?.name??'Error'});
        await say('I couldn’t produce and verify the file. Nothing new was saved as a skill.');
      }
      return true;
    }
    const statusRequest=/^skill status[.!]?$/i.test(text.trim());
    const replay=/^use (?:my|the) saved (?:document )?skill to (.+)$/i.exec(text.trim());
    if(statusRequest){
      const lines=[];
      for(const [format,name] of Object.entries(formats)){
        const id=await document.readBinding(conversation,format);
        if(!id)continue;
        const job=await document.api.status(id).catch(()=>null);
        lines.push(name+': '+(job?.state==='ready'?'passed review and is ready':
          job?.state==='held'?'review did not pass':job?'waiting for review':'saved review record unavailable'));
      }
      await say(lines.length?lines.join('\n'):'There is no saved document skill for this chat.');
      return true;
    }
    const format=documentCapability(replay?.[1]??text,attachments);
    if(!format){
      if(!replay)return false;
      await say('Attach one Markdown file and say whether you want a Word document or a PowerPoint deck.');
      return true;
    }
    const saved=await document.readBinding(conversation,format);
    if(replay&&!saved) {await say('There is no saved '+formats[format]+' skill for this chat. I did not search or download a tool.');return true;}
    if(saved) {
      display.delete(conversation);
      const job=await document.api.status(saved).catch(()=>null);
      if(job?.state!=='ready'){
        await say(job?.state==='held'?'The saved '+formats[format]+' skill did not pass review. Nothing was downloaded.':
          job?'The saved '+formats[format]+' skill is still waiting for review. Nothing was downloaded.':
          'The saved '+formats[format]+' skill has no review record. Nothing was downloaded.');
        return true;
      }
      try{
        await document.withInput(attachments[0],async workDir=>{
          const run=await document.api.replay(saved,{request:format,workDir});
          await deliver([run.output]);
          record('replayed',{tool:run.receipt.tool,sha256:run.receipt.outputSha256});
        });
        await say('I reused the reviewed skill and verified the new file.');
      }catch{await say('The saved skill couldn’t verify a new file. No replacement was downloaded.');}
      return true;
    }
    display.delete(conversation);
    const result=await engine.start({conversation,request:format,workDir:attachments[0],allowPublicSearch:true});
    if(result.state==='awaiting-choice'){
      if(display.size>=16) display.delete(display.keys().next().value);
      display.set(conversation,{...result,format});
      await say('I need a tool for this '+formats[format]+'. I found and reviewed this option for your Mac:\n'+
        result.options.map((x,i)=>(i+1)+'. '+x.tool+' ('+x.repository+'): '+x.bestFor+'. '+x.tradeoff+'.').join('\n')+
        '\nReply “Use Pandoc” or “Use Pandoc and keep it”. I haven’t downloaded or run anything yet.');
    }else{
      await say('GitHub discovery didn’t produce a reviewed '+formats[format]+' tool that can run on this device. Nothing was downloaded.');
    }
    return true;
  };
}
