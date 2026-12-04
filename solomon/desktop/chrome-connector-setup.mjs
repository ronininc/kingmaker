import { cpSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { extensionIdFromKey, recordInstalledFolder } from './chrome-extension-update.mjs';

const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
export const chromeConnectorSupportDir = (home = homedir()) => join(home, 'Library', 'Application Support', 'Solomon', 'Chrome Connector');
// No Chrome preferences, policies or extension installation are changed here.
export function setupChromeConnector({ source, nativeSource, runtime = process.execPath, home = homedir(), desktop = join(home, 'Desktop'), platform = process.platform }) {
  if (platform !== 'darwin') throw new Error('Chrome connector setup currently supports macOS only.');
  const extension = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
  if (!extension.key) throw new Error('Extension public key is required.');
  const id = extensionIdFromKey(extension.key);
  const support = chromeConnectorSupportDir(home);
  const folder = join(desktop, 'Solomon Chrome Connector');
  const hosts = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
  mkdirSync(support, { recursive: true, mode: 0o700 }); mkdirSync(hosts, { recursive: true });
  cpSync(source, join(support, 'extension'), { recursive: true });
  cpSync(source, folder, { recursive: true });
  cpSync(nativeSource, join(support, 'chrome-native-host.mjs'));
  // Where the owner's "Load unpacked" folder lives, so app updates can keep it current
  // (desktop/chrome-extension-update.mjs) and the native host can report its version.
  recordInstalledFolder({ supportDir: support, folder, manifest: extension });
  const launcher = join(support, 'launch');
  writeFileSync(launcher, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quote(runtime)} ${quote(join(support, 'chrome-native-host.mjs'))} "$@"\n`, { mode: 0o700 });
  chmodSync(launcher, 0o700);
  writeFileSync(join(hosts, 'com.ronin.solomon.json'), JSON.stringify({ name: 'com.ronin.solomon', description: 'Solomon Chrome connection', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2));
  return { ok: true, folder, extensionId: id, installedInChrome: false };
}
