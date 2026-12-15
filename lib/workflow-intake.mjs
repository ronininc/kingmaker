// A connector reads source. It does not install dependencies, run a workflow,
// register a skill, or grant a skill credentials.
import { createHash } from 'node:crypto';
const repoPattern=/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})$/;
const commitPattern=/^[a-f0-9]{40}$/;
const yamlPattern=/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const digest=(bytes)=>createHash('sha256').update(bytes).digest('hex');
const admittedConnectors=new WeakSet();

export async function workflowIntake(connector,{repo,commit,select=[]}) {
  if(!admittedConnectors.has(connector))throw Error('Workflow intake requires a connector supplied by the approved MCP host.');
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
  const connector=Object.freeze({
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
  admittedConnectors.add(connector);
  return connector;
}

// Bind an already-enrolled GitHub connector to the owner-selected repository
// and revision through the native hub catalog. The hub's admitted invocation
// comes from the owner runtime, not an arbitrary tool endpoint or token.
export async function bindOwnerGitHubWorkflowIntake({ ownerRead, invokeRegistered,
  tenantId, serverId, repository, revision }={}) {
  if(typeof ownerRead!=='function'||typeof invokeRegistered!=='function'||
     ![tenantId,serverId].every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(x))||
     !repoPattern.test(repository??'')||repository.endsWith('/.')||repository.endsWith('/..')||
     !commitPattern.test(revision??''))throw Error('Exact owner-bound GitHub intake scope required.');
  const tenant='?tenantId='+encodeURIComponent(tenantId);
  const list=await ownerRead('/api/mcp/servers'+tenant);
  const candidates=Array.isArray(list?.json?.servers)?list.json.servers.filter(s=>s?.serverId===serverId):[];
  if(!list?.ok||candidates.length!==1)throw Error('GitHub server must be enrolled in this owner tenant first.');
  const entry=candidates[0];
  const url=entry.config?.url??entry.url;
  if(!['https://api.githubcopilot.com/mcp/','https://api.githubcopilot.com/mcp'].includes(url))
    throw Error('Owner-selected server is not the pinned GitHub MCP origin.');
  const t=await ownerRead('/api/mcp/servers/'+encodeURIComponent(serverId)+'/tools'+tenant);
  const tools=Array.isArray(t?.json?.tools)?t.json.tools.filter(x=>x?.name==='get_file_contents'):[];
  if(!t?.ok||tools.length!==1)throw Error('Required only GitHub source-reader schema is unavailable.');
  const connector=createRegisteredGitHubWorkflowConnector({tool:tools[0],call:args=>
    invokeRegistered({tenantId,serverId,toolName:'get_file_contents',args})});
  // Reject parallel list/read on one transport because listings carry per-call blob pins.
  let active=false;
  return async ({select=[]}={})=>{
    if(active)throw Error('GitHub workflow intake already in progress.');
    active=true;
    try{return await workflowIntake(connector,{repo:repository,commit:revision,select});}
    finally{active=false;}
  };
}
