// A connector reads source. It does not install dependencies, run a workflow,
// register a skill, or grant a skill credentials.
import { createHash } from 'node:crypto';
const repoPattern=/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})$/;
const commitPattern=/^[a-f0-9]{40}$/;
const yamlPattern=/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const digest=(bytes)=>createHash('sha256').update(bytes).digest('hex');

async function jsonBounded(response,limit) {
  if(response.status===429 || (response.status===403&&response.headers.get('x-ratelimit-remaining')==='0'))
    throw Error('GitHub rate limit reached; stopped without retry.');
  if(!response.ok) throw Error('GitHub did not return the requested source ('+response.status+').');
  const reader=response.body?.getReader();
  if(!reader)throw Error('GitHub returned an empty response.');
  const parts=[];let size=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>limit)throw Error('GitHub source response exceeds the intake limit.');
      parts.push(value);
    }
  } finally {await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(parts));
}

export function createGitHubWorkflowConnector({fetchImpl=fetch}={}) {
  // A host may supply its existing authorized, read-only GitHub transport.
  // The default transport uses anonymous HTTPS; credentials are not accepted as arguments.
  async function get(repo,path,commit) {
    const url=new URL('https://api.github.com/repos/'+repo+'/contents/'+path.split('/').map(encodeURIComponent).join('/'));
    url.searchParams.set('ref',commit);
    return fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{accept:'application/vnd.github+json','user-agent':'Kingmaker-workflow-intake'}});
  }
  return Object.freeze({
    id:'github',
    async list({repo,commit}) {
      const r=await get(repo,'.github/workflows',commit);
      if(r.status===404) throw Error('Workflow folder not found at this commit, or the repository needs authorized read access.');
      const list=await jsonBounded(r,512*1024);
      if(!Array.isArray(list))throw Error('Expected a workflow directory.');
      return list.filter(x=>x.type==='file' && yamlPattern.test(x.path)).map(x=>x.path);
    },
    async read({repo,commit,path}) {
      const file=await jsonBounded(await get(repo,path,commit),192*1024);
      if(file.type!=='file'||file.path!==path||file.encoding!=='base64'||typeof file.content!=='string')
        throw Error('GitHub did not return the exact workflow file.');
      const bytes=Buffer.from(file.content,'base64');
      if(bytes.length!==file.size||bytes.length>128*1024)throw Error('Workflow size mismatch or limit exceeded.');
      return bytes;
    }
  });
}

export async function workflowIntake(connector,{repo,commit,select=[]}) {
  if(!repoPattern.test(repo??'')||repo.endsWith('/.')||repo.endsWith('/..')||!commitPattern.test(commit??'')||
     !Array.isArray(select)||select.length>8||select.some(x=>!yamlPattern.test(x)))
    throw Error('Use owner/repo, an exact 40-character commit, and up to eight workflow paths.');
  const paths=[...new Set(await connector.list({repo,commit}))].sort();
  const workflows=[];
  for(const path of [...new Set(select)]) {
    if(!paths.includes(path))throw Error('Selected workflow is absent at that commit.');
    const bytes=await connector.read({repo,commit,path});
    if(!Buffer.isBuffer(bytes)||bytes.length>128*1024)throw Error('Invalid workflow bytes.');
    const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    workflows.push({path,sha256:digest(bytes),source});
  }
  return {schema:'kingmaker.workflow-intake/1',connector:connector.id,repo,commit,paths,
    workflows,executed:false,registered:false};
}

// The caller is the existing approved MCP connector host. No credentials,
// server setup or unreviewed tool calls live here. Only get_file_contents is used.
export function createRegisteredGitHubWorkflowConnector({ tool, call } = {}) {
  const fields = tool?.inputSchema?.properties;
  if (tool?.name !== 'get_file_contents' || tool.inputSchema?.type !== 'object' ||
      !['owner', 'repo', 'sha', 'path'].every(k => fields?.[k]?.type === 'string') ||
      fields?.fields?.type !== 'array' || typeof call !== 'function') {
    throw Error('An admitted GitHub get_file_contents tool with its actual schema is required.');
  }
  async function get(repo, commit, path, extra = {}) {
    if (!repoPattern.test(repo) || repo.endsWith('/.') || repo.endsWith('/..') ||
        !commitPattern.test(commit) || (path !== '.github/workflows' && !yamlPattern.test(path)))
      throw Error('Exact GitHub workflow source required.');
    const [owner, name] = repo.split('/');
    const result = await call({owner, repo:name, sha:commit, path, ...extra});
    if (!result || result.isError || result.inputRequests)
      throw Error('The registered GitHub connector could not read that source.');
    return result;
  }
  const listed = new Map();
  return Object.freeze({
    id:'github-mcp',
    async list({repo, commit}) {
      listed.clear();
      const res = await get(repo,commit,'.github/workflows',{fields:['path','sha','size','type']});
      let rows = res.structuredContent?.directory;
      if (!rows) {
        const only = res.content?.length === 1 ? res.content[0] : null;
        if (only?.type !== 'text' || typeof only.text !== 'string' || Buffer.byteLength(only.text)>512*1024)
          throw Error('GitHub MCP did not return a workflow directory.');
        rows = JSON.parse(only.text);
      }
      if (!Array.isArray(rows) || rows.length>1000) throw Error('GitHub MCP workflow directory exceeds its bounds.');
      const names = [];
      for (const row of rows) {
        if (row?.type !== 'file' || !yamlPattern.test(row.path)) continue;
        if (!commitPattern.test(row.sha) || !Number.isSafeInteger(row.size) || row.size<0 || names.includes(row.path))
          throw Error('GitHub MCP returned malformed or duplicate file identity.');
        listed.set(JSON.stringify([repo,commit,row.path]), {sha:row.sha,size:row.size});
        names.push(row.path);
      }
      return names;
    },
    async read({repo, commit, path}) {
      const pin = listed.get(JSON.stringify([repo,commit,path]));
      if (!pin || pin.size>128*1024) throw Error('GitHub workflow is not in the bounded commit listing.');
      const res = await get(repo,commit,path);
      const matched = Array.isArray(res.content) ? res.content.filter(entry => entry?.type === 'resource') : [];
      const resource = matched.length === 1 ? matched[0].resource : null;
      const expected = 'repo://'+repo+'/sha/'+commit+'/contents/'+path;
      if (resource?.uri !== expected || typeof resource.text !== 'string' ||
          Buffer.byteLength(resource.text)>128*1024) throw Error('GitHub MCP did not bind exact workflow text to that commit.');
      const bytes = Buffer.from(resource.text,'utf8');
      const git = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
      if (bytes.length !== pin.size || git !== pin.sha) throw Error('GitHub workflow did not match its listed Git blob.');
      return bytes;
    }
  });
}
