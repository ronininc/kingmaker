import { listCapabilitySkills, type CapabilitySkillManifest } from './capability-skill-registry.js';
import { invokeCapabilitySkill } from './capability-skill-executor.js';
import { canonicalJson } from '../utils/canonical-json.js';

export function githubReadManifest(tenantId: string): CapabilitySkillManifest {
  return { schemaVersion:'solomon-capability-skill-v1',name:'github-workspace-read',version:'1.0.0',
    description:'Read a named GitHub repository and bounded issue, pull-request and workflow listings. No writes or CI execution.',
    provider:'github',protocol:'rest',environment:'production',baseUrl:'https://api.github.com',
    auth:{type:'bearer',credentialReference:`sealed:connector/${tenantId}/github:credential`,tokenRefreshRequired:false},
    operations:[
      {operationId:'repository',method:'GET',pathTemplate:'/repos/{owner}/{repo}',mode:'read',requiredScopes:['metadata:read']},
      {operationId:'issues',method:'GET',pathTemplate:'/repos/{owner}/{repo}/issues',mode:'read',requiredScopes:['issues:read']},
      {operationId:'pulls',method:'GET',pathTemplate:'/repos/{owner}/{repo}/pulls',mode:'read',requiredScopes:['pull_requests:read']},
      {operationId:'workflows',method:'GET',pathTemplate:'/repos/{owner}/{repo}/actions/workflows',mode:'read',requiredScopes:['actions:read']},
    ], references:[{title:'GitHub REST API',url:'https://docs.github.com/en/rest',authority:'official'}],
  };
}
export function parseGithubRead(text: string) {
  if (!/\bgithub\b/i.test(text) || !/\b(check|read|show|summari[sz]e|brief|status|inspect)\b/i.test(text) || /\b(push|commit|merge|delete|create|edit|deploy|send|write|rerun)\b/i.test(text)) return null;
  // An explicit github.com URL wins. The old pattern took the FIRST "x/y" anywhere in the text, so
  // "https://github.com/paperclipai/paperclip" parsed as owner "com" / repo "paperclipai" (the ".com/"
  // of the domain) and the read 403'd. A bare owner/repo still works, but only when it is not a domain
  // fragment (preceded by ".") or a deeper path segment (preceded by "/" or ":").
  const OWNER = '([A-Za-z0-9][A-Za-z0-9-]{0,38})';
  const REPO = '([A-Za-z0-9_.-]{1,100})';
  const match = new RegExp(`github\\.com[/:]${OWNER}\\/${REPO}`, 'i').exec(text)
    ?? new RegExp(`(?<![\\w.:/@-])${OWNER}\\/${REPO}\\b`).exec(text);
  if (!match) return null;
  const repo = match[2].replace(/\.+$/, '').replace(/\.git$/i, '');
  if (!repo) return null;
  return {owner:match[1],repo,detailed:/\b(issues|pulls?|workflows|detailed|brief|summary|summari[sz]e)\b/i.test(text)};
}
export async function readGithubWorkspace(tenantId: string, request: {owner:string;repo:string;detailed:boolean}, invoke: typeof invokeCapabilitySkill = invokeCapabilitySkill) {
  const skill = listCapabilitySkills(tenantId).find(s => s.status === 'REGISTERED' && s.integrityValid && canonicalJson(s.manifest) === canonicalJson(githubReadManifest(tenantId)));
  if (!skill) throw new Error('GITHUB_READ_SKILL_NOT_REGISTERED');
  const operations = request.detailed ? ['repository','issues','pulls','workflows'] : ['repository'];
  const receipts: string[] = [], lines: string[] = [];
  const counts: Record<string,number> = {};
  let ok = true;
  for (const operationId of operations) {
    try {
    const result = await invoke({tenantId,skillId:skill.id,operationId,pathParams:{owner:request.owner,repo:request.repo},query:operationId==='repository'?{}:{per_page:20,...(operationId==='workflows'?{}:{state:'open'})}});
    receipts.push(result.invocationId);
    if (result.state !== 'SUCCEEDED') { ok=false; lines.push(`${operationId}: unavailable (HTTP ${result.httpStatus}).`); continue; }
    const value = result.response as any;
    if (operationId === 'repository') {
      if (typeof value?.full_name !== 'string' || value.full_name.toLowerCase() !== `${request.owner}/${request.repo}`.toLowerCase()) throw new Error('GITHUB_REPOSITORY_MISMATCH');
      lines.push(`${value.full_name}: ${value.private?'private':'public'}, default branch ${String(value.default_branch).slice(0,100)}.`);
    } else {
      const rows = operationId === 'workflows' ? value?.workflows : value;
      if (!Array.isArray(rows)) throw new Error('GITHUB_LIST_SHAPE_INVALID');
      const selected = operationId === 'issues' ? rows.filter((r:any)=>!r.pull_request) : rows;
      counts[operationId] = selected.length;
      lines.push(`${operationId}: ${selected.length} in this page (at most 20 entries; not a complete repository audit).`);
    }
    } catch (error) {
      ok=false;
      const id=(error as {invocationId?:string})?.invocationId; if(id)receipts.push(id);
      lines.push(`${operationId}: unavailable; request failed or timed out. Earlier successful reads are preserved.`);
    }
  }
  return {ok,counts,receipts,summary:`GitHub read — ${lines.join('\n')}\nSource: https://github.com/${request.owner}/${request.repo}\nReceipts: ${receipts.join(', ')}. No writes or workflow runs.`};
}
