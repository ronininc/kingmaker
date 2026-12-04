import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { validateMediaDirection, type MediaDirectionManifest } from './media-direction-control.js';
import { getGeneratedMediaDir } from '../utils/runtime-paths.js';
import { humanCreativeDirectionBrief } from './human-creative-direction.js';

function resolveOpenArt(): string | null {
  const explicit = String(process.env.SOLOMON_OPENART_BIN ?? '').trim();
  const candidates = [explicit, join(homedir(), '.local', 'bin', 'openart'), ...String(process.env.PATH ?? '').split(delimiter).map((folder)=>join(folder, 'openart'))].filter(Boolean);
  return candidates.find((candidate)=>existsSync(candidate)) ?? null;
}

function run(binary:string,args:string[],timeoutMs:number):Promise<{code:number|null;stdout:string;stderr:string}> {
  return new Promise((done)=>execFile(binary,args,{timeout:timeoutMs,maxBuffer:2*1024*1024,windowsHide:true},(error,stdout,stderr)=>done({code:typeof (error as any)?.code==='number'?Number((error as any).code):error?1:0,stdout:String(stdout),stderr:String(stderr)})));
}

type OpenArtModel = { id?:string; displayName?:string; description?:string; modes?:Record<string,Array<{mode?:string}>> };

async function selectOpenArtModel(binary:string, kind:'image'|'video', prompt:string, requested?:string):Promise<{model:string;reason:string}> {
  const requestedModel=String(requested ?? '').trim();
  if (requestedModel) return { model:requestedModel, reason:'operator-specified-model' };
  const catalog = await run(binary, ['model','list','--json','--compact'], 30_000);
  if (catalog.code !== 0) throw new Error(`OPENART_MODEL_DISCOVERY_FAILED: ${catalog.stderr.trim().slice(0,500)}`);
  let models:OpenArtModel[]=[];
  try { models=JSON.parse(catalog.stdout) as OpenArtModel[]; } catch { throw new Error('OPENART_MODEL_DISCOVERY_INVALID'); }
  const desiredMode = kind === 'image' ? 'text2image' : 'text2video';
  const eligible = models.filter((entry) => entry.id && (entry.modes?.[kind] ?? []).some((mode) => mode.mode === desiredMode));
  if (!eligible.length) throw new Error(`OPENART_NO_${kind.toUpperCase()}_MODEL_AVAILABLE`);
  const needsTextLayout = /\b(?:ad|advert|poster|logo|label|caption|headline|typography|text|menu|flyer|banner)\b/i.test(prompt);
  const score = (entry:OpenArtModel):number => {
    const haystack=`${entry.id ?? ''} ${entry.displayName ?? ''} ${entry.description ?? ''}`.toLowerCase();
    let value=0;
    if (/flagship|highest-quality|best overall|top-tier/.test(haystack)) value+=5;
    if (needsTextLayout && /accurate text|in-image text|layout|poster|logo/.test(haystack)) value+=7;
    if (kind === 'video' && /consistent|cinematic|camera|motion|video/.test(haystack)) value+=4;
    if (/lite|fast|cost-efficient|budget/.test(haystack)) value-=2;
    return value;
  };
  const selected=[...eligible].sort((left,right)=>score(right)-score(left) || String(left.id).localeCompare(String(right.id)))[0]!;
  return { model:String(selected.id), reason:`task-selected-${kind}${needsTextLayout ? '-text-layout' : '-quality'}` };
}

export function openArtMembershipStatus() {
  const binary = resolveOpenArt();
  const credentialPath = join(homedir(), '.openart', 'cli-credentials.json');
  return {
    provider:'OpenArt', role:'CLOUD_SUPPLEMENT', binaryInstalled:Boolean(binary), binaryPath:binary,
    oauthCredentialPresent:existsSync(credentialPath), apiKeyRequired:false,
    loginCommand:binary ? `${binary} login` : 'Install the official OpenArt CLI, then run `openart login`.',
    authority:'Generated media remains a candidate until Solomon verifies the downloaded artifact locally.',
  };
}

export function compileOpenArtDirection(manifest: MediaDirectionManifest): string {
  const shots = (manifest.shots ?? []).map((shot,index)=>`${index + 1}. ${shot.description}; camera ${shot.camera.shotSize}, ${shot.camera.angle}, ${shot.camera.movement}; performance ${shot.performance}; lighting ${shot.lighting}`).join(' ');
  return [manifest.title, manifest.humanDirection ? humanCreativeDirectionBrief(manifest.humanDirection) : '', shots, `Continuity: ${[...(manifest.continuity?.subjects ?? []), ...(manifest.continuity?.wardrobe ?? []), ...(manifest.continuity?.props ?? []), ...(manifest.continuity?.locations ?? [])].join(', ') || 'preserve all supplied references'}.`, manifest.negativeConstraints?.length ? `Avoid: ${manifest.negativeConstraints.join(', ')}.` : ''].filter(Boolean).join(' ');
}

export async function runOpenArtMembershipGeneration(input:{ manifest:MediaDirectionManifest; model?:string; operatorConfirmed:boolean; dryRun?:boolean }) {
  const validation=validateMediaDirection(input.manifest);
  if (validation.blockers.includes('HUMAN_CREATIVE_DIRECTION_REQUIRED')) throw new Error('HUMAN_CREATIVE_DIRECTION_REQUIRED');
  const status = openArtMembershipStatus();
  if (!status.binaryPath) throw new Error('OPENART_CLI_NOT_INSTALLED');
  if (!status.oauthCredentialPresent) throw new Error(`OPENART_LOGIN_REQUIRED: ${status.loginCommand}`);
  const kind = input.manifest.output.kind === 'video' ? 'video' : input.manifest.output.kind === 'image' ? 'image' : null;
  if (!kind) throw new Error('OPENART_SUPPORTS_IMAGE_OR_VIDEO_ONLY');
  const prompt = compileOpenArtDirection(input.manifest);
  const selected = await selectOpenArtModel(status.binaryPath, kind, prompt, String(input.model ?? ''));
  const model = selected.model;
  const mode = kind === 'image' ? 'text2image' : 'text2video';
  const quoteRun = await run(status.binaryPath, ['model','cost','--model',model,'--mode',mode,'--json','--compact'], 30_000);
  if (quoteRun.code !== 0) throw new Error(`OPENART_CREDIT_QUOTE_FAILED: ${quoteRun.stderr.trim().slice(0,500)}`);
  let creditQuote:unknown=quoteRun.stdout.trim();
  try { creditQuote=JSON.parse(quoteRun.stdout); } catch { /* retain bounded provider text */ }
  const dryRun = input.dryRun !== false || input.operatorConfirmed !== true;
  const outDir = join(getGeneratedMediaDir(), 'openart', createHash('sha256').update(`${prompt}|${model}|${Date.now()}`).digest('hex').slice(0,16));
  mkdirSync(outDir,{recursive:true});
  const args = ['generate',kind,prompt,'--model',model,'--json',...(dryRun?['--dry-run']:['--timeout','600','-o',outDir])];
  const result = await run(status.binaryPath,args,dryRun?30_000:620_000);
  if (result.code !== 0) throw new Error(`OPENART_${dryRun?'PLAN':'GENERATION'}_FAILED: ${result.stderr.trim().slice(0,500)}`);
  let providerResult:unknown=result.stdout.trim();
  try { providerResult=JSON.parse(result.stdout); } catch { /* retain bounded provider text */ }
  if (dryRun) return { planned:true, executed:false, creditsSpent:false, providerResult, creditQuote, prompt, model, modelSelectionReason:selected.reason, directionContract:'solomon-media-direction-v1' };
  const artifactPath = readdirSync(outDir).map((name)=>join(outDir,name)).filter((path)=>statSync(path).isFile() && /\.(png|jpe?g|webp|mp4|mov)$/i.test(path)).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0] ?? null;
  if (!artifactPath) throw new Error('OPENART_RETURNED_NO_DOWNLOADED_ARTIFACT');
  const bytes=readFileSync(artifactPath);
  return { planned:true, executed:true, creditsSpent:true, providerResult, creditQuote, prompt, model, modelSelectionReason:selected.reason, artifact:{path:resolve(artifactPath),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}, directionContract:'solomon-media-direction-v1', localVerification:'FILE_PRESENT_SIZE_AND_SHA256' };
}
