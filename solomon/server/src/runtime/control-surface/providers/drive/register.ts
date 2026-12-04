// registerFilesIntoDrive(): the 'drive-files' tool provider (the owner's own files into his Google Drive, by voice) and
// its broker continuation 'files-into-drive'. SOLOMON_FILES_INTO_DRIVE=off leaves it unregistered (the interceptor then
// never claims, and a Drive request reaches the connector lane, which says honestly that it cannot upload).
import { CS_KEYS, getControlService, registerToolProvider, type ActionBroker } from '../../contracts.js';
import { ensureFilesIntoDriveContinuation } from './drive-turn.js';
import { createDriveProvider, type DriveProviderOptions, type DriveToolProvider } from './drive-provider.js';

export function registerFilesIntoDrive(opts: DriveProviderOptions & { env?: NodeJS.ProcessEnv } = {}): DriveToolProvider | null {
  const env = opts.env ?? process.env;
  if (/^(?:off|0|false|no)$/i.test(String(env.SOLOMON_FILES_INTO_DRIVE ?? '').trim())) return null;
  const provider = createDriveProvider(opts);
  registerToolProvider(provider);
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  if (broker) ensureFilesIntoDriveContinuation(broker);
  return provider;
}
