import {execFile} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {minimalEnv} from './child-env.mjs';
const exec=promisify(execFile);
const slug=/^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/;
const commit=/^[0-9a-f]{40}$/;
const roles=Object.freeze(['kingmaker','hermes','openbot','solomon']);
const fail=code=>{throw Error(code);};
const valid=(pattern,value)=>typeof value==='string'&&pattern.test(value);

async function ownerDir(path,uid) {
  if (typeof path!=='string'||!isAbsolute(path)||await realpath(path)!==path) fail('PLAN_PATH_CANONICAL_REQUIRED');
  const s=await lstat(path);
  if (!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o022)) fail('PLAN_PATH_OWNER_REQUIRED');
}
async function missing(path) {
  try {await lstat(path);fail('PLAN_PATH_COLLISION');}
  catch (e){if(e?.code!=='ENOENT')throw e;}
}

// A source/identity check and deterministic plan, not a reservation or action.
// verifyReviewedScope is an existing caller's trust boundary, not self-approval.
export async function planReviewedWorktree({repository,workspaceRoot,owner,repo,project,tenant,order,
  baseBranch,reviewedParent,verifyReviewedScope}) {
  if (![owner,repo,project,tenant,order,baseBranch].every(v=>valid(slug,v)) ||
      !valid(commit,reviewedParent)||typeof verifyReviewedScope!=='function') fail('PLAN_SCOPE_REQUIRED');
  const branch=`km/${tenant}/${project}/${order}`;
  const uid=process.geteuid();
  await ownerDir(repository,uid); await ownerDir(workspaceRoot,uid);
  if (repository===workspaceRoot||workspaceRoot.startsWith(repository+'/')||repository.startsWith(workspaceRoot+'/'))
    fail('PLAN_ROOTS_MUST_BE_SEPARATE');
  const scope=Object.freeze({owner,repo,project,tenant,order,baseBranch,reviewedParent,branch,repository,workspaceRoot});
  if (verifyReviewedScope(scope)!==true) fail('PLAN_REVIEW_REQUIRED');
  const git=async args=>(await exec('/usr/bin/git',['--no-optional-locks','-C',repository,...args],{
    env:minimalEnv({}),timeout:5000,maxBuffer:128*1024,
  })).stdout.trim();
  if (await git(['rev-parse','--show-toplevel'])!==repository) fail('PLAN_CHECKOUT_ROOT_MISMATCH');
  if (await git(['config','--local','--get-all','remote.origin.url'])!==`https://github.com/${owner}/${repo}.git`)
    fail('PLAN_ORIGIN_MISMATCH');
  if (await git(['symbolic-ref','--quiet','HEAD'])!==`refs/heads/${baseBranch}` ||
      await git(['rev-parse','--verify','HEAD'])!==reviewedParent) fail('PLAN_REVIEWED_PARENT_OR_BRANCH_MISMATCH');
  const refs=await git(['for-each-ref','--format=%(refname)',`refs/heads/${branch}`]);
  if (refs) fail('PLAN_BRANCH_COLLISION');
  const ancestors=await git(['for-each-ref','--format=%(refname)', 'refs/heads/km']);
  if (ancestors.split('\n').filter(Boolean).some(ref=>('refs/heads/'+branch).startsWith(ref+'/'))) fail('PLAN_BRANCH_COLLISION');
  // Tuple path matches branch namespace without ambiguity between hyphens.
  // Only one top-level order store is used; no role writes to another role's path.
  const orderRoot=join(workspaceRoot,'tenants',tenant,project,order);
  for (const segment of [join(workspaceRoot,'tenants'),join(workspaceRoot,'tenants',tenant),join(workspaceRoot,'tenants',tenant,project)]) {
    try {await ownerDir(segment,uid);} catch(e){if(e?.code!=='ENOENT')throw e;}
  }
  await missing(orderRoot);
  return {scope,worktree:join(orderRoot,'worktree'),artifacts:Object.freeze(Object.fromEntries(
    roles.map(role=>[role,join(orderRoot,'artifacts',role,'artifact.json')]))),
    reservation:false,executed:false,pushed:false};
}
