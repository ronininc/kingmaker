// Resolve the Electron *development* userData directory Solomon's desktop shell uses, from plain Node
// (no Electron import), so install/provision scripts write per-user runtime assets exactly where the
// desktop backend reads them (contract C4).
//
// Electron's app.getPath('userData') is <appData>/<app name>. For `npm run desktop:run` (dev, unpackaged)
// the app name is the root package.json "name" ("solomon-desktop" — there is no top-level productName),
// and appData is:
//   darwin  ~/Library/Application Support
//   linux   ${XDG_CONFIG_HOME:-~/.config}
//   win32   %APPDATA%  (…\AppData\Roaming)
// desktop/main.mjs honours SOLOMON_USER_DATA_DIR (app.setPath('userData', …)) and
// SOLOMON_DESKTOP_RUNTIME_HOME (the backend runtime home, default <userData>/runtime); so does this helper.
//
// Paths derived from it (the SAME joins desktop/main.mjs performs):
//   runtime home        <userData>/runtime                       (SOLOMON_RUNTIME_ROOT for the backend)
//   runtime data        <userData>/runtime/data                  (the backend's getDataRoot())
//   static embeddings   <userData>/runtime/data/models/static-embedding
//   Playwright browsers <userData>/runtimes/playwright-browsers   (PLAYWRIGHT_BROWSERS_PATH for the backend)
import { homedir } from 'node:os';
import path from 'node:path';

export const SOLOMON_DESKTOP_APP_NAME = 'solomon-desktop';

function pathApi(platform) { return platform === 'win32' ? path.win32 : path.posix; }
function trimmed(value) { return String(value ?? '').trim(); }

/** Electron's app.getPath('appData') for the given platform. */
export function electronAppDataDir({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const p = pathApi(platform);
  if (platform === 'darwin') return p.join(home, 'Library', 'Application Support');
  if (platform === 'win32') return trimmed(env.APPDATA) || p.join(home, 'AppData', 'Roaming');
  return trimmed(env.XDG_CONFIG_HOME) || p.join(home, '.config');
}

/** The desktop shell's userData dir (SOLOMON_USER_DATA_DIR overrides, exactly as desktop/main.mjs does). */
export function resolveSolomonUserDataDir(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const override = trimmed(env.SOLOMON_USER_DATA_DIR);
  if (override) return p.resolve(override);
  return p.join(electronAppDataDir(options), SOLOMON_DESKTOP_APP_NAME);
}

/** Machine-level managed runtimes (dimos-venv, …) — the SAME root desktop/main.mjs managedMachineRuntimeRoot() reads:
 *  <appData>/solomon-desktop/runtimes, SOLOMON_MANAGED_RUNTIME_ROOT honoured, NOT moved by SOLOMON_USER_DATA_DIR.
 *  (<userData>/runtimes only coincides with it when neither override is set.) */
export function resolveSolomonMachineRuntimesDir(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const override = trimmed(env.SOLOMON_MANAGED_RUNTIME_ROOT);
  if (override) return p.resolve(override);
  return p.join(electronAppDataDir(options), SOLOMON_DESKTOP_APP_NAME, 'runtimes');
}

/** The desktop backend's runtime home (SOLOMON_DESKTOP_RUNTIME_HOME overrides, else <userData>/runtime). */
export function resolveSolomonRuntimeHome(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const override = trimmed(env.SOLOMON_DESKTOP_RUNTIME_HOME);
  if (override) return p.resolve(override);
  return p.join(resolveSolomonUserDataDir(options), 'runtime');
}

/** Ollama weights provisioned by Solomon are runtime assets, not a shared user-level install.
 *  OLLAMA_MODELS remains an explicit escape hatch for operators with an existing managed server. */
export function resolveSolomonOllamaModelsDir(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const explicit = trimmed(env.SOLOMON_OLLAMA_MODELS_DIR) || trimmed(env.OLLAMA_MODELS);
  if (explicit) return p.resolve(explicit);
  return p.join(resolveSolomonRuntimeHome(options), 'models', 'ollama');
}

/** Where the desktop backend reads the static-embedding weights (getDataRoot()/models/static-embedding). */
export function resolveSolomonStaticEmbeddingDir(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const explicit = trimmed(env.SOLOMON_STATIC_EMBEDDING_DIR);
  if (explicit) return p.resolve(explicit);
  return p.join(resolveSolomonRuntimeHome(options), 'data', 'models', 'static-embedding');
}

/** Where the desktop backend points PLAYWRIGHT_BROWSERS_PATH in a dev (unpackaged) run. desktop/main.mjs
 *  passes an operator-set PLAYWRIGHT_BROWSERS_PATH through unchanged, so an explicit value wins here too. */
export function resolveSolomonPlaywrightBrowsersDir(options = {}) {
  const { env = process.env, platform = process.platform } = options;
  const p = pathApi(platform);
  const explicit = trimmed(env.PLAYWRIGHT_BROWSERS_PATH);
  if (explicit && explicit !== '0') return p.resolve(explicit);
  return p.join(resolveSolomonUserDataDir(options), 'runtimes', 'playwright-browsers');
}
