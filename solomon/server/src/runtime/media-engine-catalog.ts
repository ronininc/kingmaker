import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { resolveBlenderBin } from './blender-resolver.js';

export const MEDIA_ENGINE_POLICY = {
  authority:'SOLOMON_LOCAL_FIRST',
  directionContract:'solomon-media-direction-v1',
  selectionOrder:['local-deterministic-renderers','local-generative-models','membership-backed-cloud-supplements'],
  cloudRule:'A cloud engine receives only the bounded direction manifest and references selected for the job. Its result is a candidate until Solomon verifies the downloaded artifact locally.',
  liveDirection:'Every engine receives the same immutable objective plus ordered operator revisions at governed checkpoints.',
} as const;

function binaryOnPath(name: string): boolean {
  const explicit = String(process.env[`SOLOMON_${name.toUpperCase()}_BIN`] ?? '').trim();
  const candidates = [
    explicit,
    join(homedir(), '.local', 'bin', name),
    ...String(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((folder) => join(folder, name)),
  ].filter(Boolean);
  return candidates.some((candidate) => existsSync(candidate));
}

// Blender readiness comes from THE shared Blender resolver (blender-resolver.ts: SOLOMON_BLENDER_BIN, then the
// install locations, then PATH) so this catalog can never call Blender READY while the lanes that run it cannot
// find it, or the reverse. binaryOnPath stays for the OpenArt CLI only.
export function mediaEngineCatalog() {
  const comfyEndpoint = String(process.env.SOLOMON_COMFYUI_ENDPOINT ?? 'http://127.0.0.1:8188');
  const openArtInstalled = binaryOnPath('openart');
  const openArtAuthorized = existsSync(join(homedir(), '.openart', 'cli-credentials.json'));
  return [
    { id:'blender-local', role:'LOCAL_PRIMARY', status:resolveBlenderBin(process.env) ? 'READY' : 'CONFIG_HELD', capabilities:['scene3d','cinematic_still','video','glb','bake'], cost:'LOCAL_COMPUTE', authority:'EXECUTION_CANDIDATE' },
    { id:'comfyui-local', role:'LOCAL_PRIMARY', status:'PROBE_ON_DEMAND', endpoint:comfyEndpoint, capabilities:['text_to_image','image_to_image','workflow_graph'], cost:'LOCAL_COMPUTE', authority:'EXECUTION_CANDIDATE' },
    { id:'solomon-open-gen-local', role:'LOCAL_PRIMARY', status:process.env.SOLOMON_SD15_WEIGHTS ? 'CONFIGURED' : 'CONFIG_HELD', capabilities:['text_to_image'], cost:'LOCAL_COMPUTE', authority:'EXECUTION_CANDIDATE' },
    { id:'openart-membership', role:'CLOUD_SUPPLEMENT', status:openArtAuthorized ? 'READY' : openArtInstalled ? 'CLI_INSTALLED_LOGIN_REQUIRED' : 'INSTALL_AVAILABLE', transport:'official-cli-or-mcp', endpoint:'https://mcp.openart.ai/mcp', auth:'OAUTH_PKCE_NO_API_KEY', capabilities:['text_to_image','image_to_image','text_to_video','image_to_video','model_discovery','credit_quote','projects','history'], cost:'EXISTING_OPENART_CREDITS', authority:'ADVISORY_ARTIFACT_UNTIL_LOCAL_VERIFICATION' },
  ];
}
