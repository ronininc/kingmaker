// registerActuators() — WP3's one boot hook. Registers, through the shared cs-v2 registry:
//   - tool provider 'mac' (generic macOS control: ghost-os first, osascript/AX fallback);
//   - tool provider 'browser' (generic web actuator);
//   - tool provider 'live-web' (read/act inside the live view on screen in Solomon's window, through the desktop
//     shell's loopback live-web control stream; LIVE only while that shell is connected);
//   - CS_KEYS.appDirectory (installed-app resolution);
//   - the broker continuation 'mac-control' (the legacy cockpit lane's commit path) when the broker is
//     registered; if it is not yet, the route registers it lazily on first use (fail closed meanwhile).
// Both providers stay DISABLED until a tenant enables them in cs_mac_settings (typed settings route).
// Tests and the WP5 end-to-end suite may inject a fake mac backend / app directory.
import { CS_KEYS, getControlService, registerControlService, registerToolProvider, type ActionBroker, type AppDirectory } from '../contracts.js';
import { MacToolProvider } from './mac/mac-provider.js';
import { FsAppDirectory } from './mac/app-directory.js';
import { OsascriptMacBackend } from './mac/osascript-backend.js';
import { ensureMacControlContinuation } from './mac/mac-control-continuation.js';
import { BrowserToolProvider, type BrowserProviderOptions } from './browser/browser-provider.js';
import { LiveWebToolProvider, type LiveWebProviderOptions } from './live-web/live-web-provider.js';
import type { MacBackend } from './mac/backend.js';
import type { MacExec } from './mac/exec.js';
import { platform as osPlatform } from 'node:os';

export interface RegisterActuatorsOptions {
  macBackend?: MacBackend;
  macExec?: MacExec;
  appDirectory?: AppDirectory;
  platform?: NodeJS.Platform;
  browser?: BrowserProviderOptions;
  liveWeb?: LiveWebProviderOptions;
}

export function registerActuators(opts: RegisterActuatorsOptions = {}): { mac: MacToolProvider; browser: BrowserToolProvider; liveWeb: LiveWebToolProvider; appDirectory: AppDirectory; continuationRegistered: boolean } {
  const platform = opts.platform ?? osPlatform();
  const appDirectory = opts.appDirectory ?? new FsAppDirectory({
    platform,
    runningApps: platform === 'darwin' ? () => new OsascriptMacBackend({ exec: opts.macExec, platform }).listApps() : undefined,
  });
  registerControlService<AppDirectory>(CS_KEYS.appDirectory, appDirectory);
  const mac = new MacToolProvider({ backend: opts.macBackend, exec: opts.macExec, platform, appDirectory });
  const browser = new BrowserToolProvider(opts.browser ?? {});
  registerToolProvider(mac);
  registerToolProvider(browser);
  const liveWeb = new LiveWebToolProvider(opts.liveWeb ?? {});
  registerToolProvider(liveWeb);
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  if (broker) ensureMacControlContinuation(broker);
  return { mac, browser, liveWeb, appDirectory, continuationRegistered: !!broker };
}
