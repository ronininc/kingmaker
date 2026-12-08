// Read-only GitHub repository discovery. A result is research, not execution authority.
const choices = Object.freeze({
  mit: 'MIT', 'apache-2.0': 'Apache-2.0', 'bsd-3-clause': 'BSD-3-Clause',
  'bsd-2-clause': 'BSD-2-Clause', 'mpl-2.0': 'MPL-2.0',
  'gpl-2.0': 'GPL-2.0', 'gpl-3.0': 'GPL-3.0', 'lgpl-3.0': 'LGPL-3.0',
});
const key = /^[A-Za-z0-9_.-]{1,100}$/;
const word = /^[a-zA-Z0-9][a-zA-Z0-9+.-]{0,31}$/;

async function jsonWithin(response, max) {
  if (Number(response.headers.get('content-length')) > max) throw Error('GitHub response exceeds limit');
  const chunks = [];
  let size = 0;
  try {
    for await (const block of response.body) {
      size += block.byteLength;
      if (size > max) throw Error('GitHub response exceeds limit');
      chunks.push(Buffer.from(block));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    try { await response.body?.cancel(); } catch {}
  }
}

export function createGithubToolDiscovery({fetchImpl=fetch}={}) {
  return async function discover({terms,licenses=['mit','apache-2.0'],limit=8,exactPhrase=false}={}) {
    if (typeof exactPhrase!=='boolean'||!Array.isArray(terms)||!terms.length||terms.length>6||
      terms.some(t=>typeof t!=='string'||!word.test(t)||/^(?:token|secret|password|apikey|credentials)$/i.test(t))) throw Error('Provide bounded public search terms, not a raw task or GitHub query');
    if (!Array.isArray(licenses)||!licenses.length||licenses.length>4||
      licenses.some(x=>!Object.hasOwn(choices,x))||!Number.isInteger(limit)||limit<1||limit>12) throw Error('Unsupported license filter or limit');
    const selected=[...new Set(licenses)];
    const hits=await Promise.all(selected.map(async license=>{
      const url=new URL('https://api.github.com/search/repositories');
      const keywords=exactPhrase?'"'+terms.join(' ')+'" in:name,description':terms.join(' ')+' in:name,description,readme';
      url.searchParams.set('q',keywords+' is:public archived:false fork:false license:'+license);
      url.searchParams.set('per_page',String(limit));
      try {
        const response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(8000),
          headers:{Accept:'application/vnd.github+json','User-Agent':'Kingmaker-public-discovery'}});
        if(!response.ok) return {license,result:'http-'+response.status,items:[]};
        const data=await jsonWithin(response,1024*1024);
        if(!Array.isArray(data.items)) return {license,result:'invalid-response',items:[]};
        const items=data.items.slice(0,limit).flatMap(row=>{
          const [owner,name,extra]=String(row?.full_name??'').split('/');
          if(!owner||!name||extra!==undefined||!key.test(owner)||!key.test(name)||
             [owner,name].some(x=>x==='.'||x==='..')||
             row.private!==false||row.archived!==false||row.fork!==false||
             row.license?.spdx_id!==choices[license]) return [];
          return [{
            repository:owner+'/'+name,url:'https://github.com/'+owner+'/'+name,
            description:typeof row.description==='string'?row.description.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,300):'',
            license:row.license.spdx_id,status:'discovered-not-verified',
          }];
        });
        return {license,result:data.incomplete_results===true?'incomplete':'ok',items};
      } catch {return {license,result:'request-failed',items:[]};}
    }));
    const seen=new Set();
    const candidates=[];
    // Each license keeps GitHub's relevance order; round-robin avoids grouping one license first.
    for(let rank=0;rank<limit&&candidates.length<limit;rank++) {
      for(const h of hits) {
        const row=h.items[rank];
        if(!row||seen.has(row.repository.toLowerCase()))continue;
        seen.add(row.repository.toLowerCase());candidates.push(row);
        if(candidates.length>=limit)break;
      }
    }
    return {candidates,checks:hits.map(({license,result})=>({license,result}))};
  };
}

/** Only explicit public discovery requests; no local paths, attachments, or raw briefs leave the machine. */
export function parseGithubToolSearch(text) {
  if (typeof text!=='string'||text.length>200) return null;
  const m=/^(?:(?:find|search for|look for)(?: me)? (?:an? )?(?:open.source )?(?:github (?:tool|repo(?:sitory)?)|(?:tool|repo(?:sitory)?) on github) (?:for|that|to) |\/use github )(.+)$/i.exec(text.trim());
  if (!m) return null;
  const normalized=m[1].trim().replace(/[?.!]$/,'').replace(/^(converts?|convert|turns?|turn)\s+/i,'').replace(/\bMicrosoft Word\b/ig,'docx').replace(/\bWord\b/ig,'docx').replace(/\bPowerPoint\b/ig,'pptx');
  const terms=normalized.split(/\s+/);
  if (!terms.length||terms.length>6||terms.some(t=>!word.test(t))) return null;
  return {terms,exactPhrase:terms.length>1,licenses:['mit','apache-2.0'],limit:6};
}
