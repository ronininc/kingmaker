// Fork mode: run Solomon's server straight from the imported source tree (solomon/, made by
// scripts/import-solomon.mjs — TSS with its UI stripped). No app bundle and no window code are involved.
//
// The environment is the headless launcher's own: solomon/desktop/headless-server.mjs exports
// ensureRuntimeBootstrap() and buildBackendEnv(), the same functions the packaged no-window server uses.
// Only what a build step would have produced is pointed back at the source tree here.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function forkLayout(repoRoot = REPO_ROOT) {
  const solomon = join(repoRoot, 'solomon');
  return {
    solomon,
    serverEntry: join(solomon, 'server', 'src', 'index.ts'),
    tsx: join(solomon, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    desktop: join(solomon, 'desktop'),
    sidecars: join(solomon, 'server', 'voice-sidecar'),
    extension: join(solomon, 'extensions', 'solomon-google-browser'),
    nativeHost: join(solomon, 'desktop', 'chrome-native-host.mjs'),
    knowledgeFields: join(solomon, 'contracts', 'knowledge-fields.json'),
  };
}

/** Is there an imported Solomon to run? (`installed` = its server dependencies are in place too.) */
export function forkState(repoRoot = REPO_ROOT, exists = existsSync) {
  const f = forkLayout(repoRoot);
  const present = exists(f.serverEntry);
  return { present, installed: present && exists(f.tsx), layout: f };
}

/**
 * The server's env and argv in fork mode. `resources` is where native runtimes live (voice binaries,
 * guardrails, knowledge venv): an installed Solomon.app's Resources until Ghost builds its own.
 */
export async function forkBackendLaunch({ env, runtimeHome, resources, port, searchPort = 8890, runtimeEdition = 'PAID_CORE', runtimeSurface = 'merchant', repoRoot = REPO_ROOT, exists = existsSync }) {
  const f = forkLayout(repoRoot);
  const hs = await import(pathToFileURL(join(f.desktop, 'headless-server.mjs')).href);
  const bootstrap = hs.ensureRuntimeBootstrap({ runtimeHome, env, port, searchPort, runtimeEdition, runtimeSurface });
  const layout = { packaged: false, resourceRoot: resources, runtimeBundleRoot: f.solomon, frontendDist: '', authorityBootstrapPath: '', buildStampPath: '' };
  const base = hs.buildBackendEnv({ env, layout, bootstrap, port, searchPort, runtimeEdition, runtimeSurface, exists });
  // Built artifacts the source run does not have: there is no UI to serve, no build stamp, no generated
  // knowledge foundation. Unset rather than point at files that do not exist.
  for (const key of ['SOLOMON_FRONTEND_DIST', 'SOLOMON_AUTHORITY_BOOTSTRAP_PATH', 'SOLOMON_BUILD_STAMP_PATH', 'SOLOMON_KNOWLEDGE_FOUNDATION_ROOT']) delete base[key];
  // The build copies these workers next to the bundled server; in the source tree they live in voice-sidecar/.
  const sidecar = (name) => join(f.sidecars, name);
  Object.assign(base, {
    SOLOMON_PACKAGED_RUNTIME: '0',
    SOLOMON_MEDIAPIPE_WORKER: sidecar('mediapipe_task_context.py'),
    SOLOMON_RIVER_WORKER: sidecar('river_routing_worker.py'),
    SOLOMON_DIMOS_MCP_SCRIPT: sidecar('dimos_mcp_server.py'),
    SOLOMON_DIMOS_SKILLS_SCRIPT: sidecar('dimos_skills.py'),
    SOLOMON_OPEN3D_WORKER: sidecar('open3d_spatial_worker.py'),
    ...(exists(f.knowledgeFields) ? { SOLOMON_KNOWLEDGE_FIELDS: f.knowledgeFields } : {}),
  });
  return {
    env: base,
    bootstrap,
    args: ['--experimental-sqlite', '--disable-warning=DEP0040', `--env-file=${bootstrap.envPath}`, f.tsx, f.serverEntry],
    layout: f,
  };
}
