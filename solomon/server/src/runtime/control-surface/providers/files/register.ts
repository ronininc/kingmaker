// registerFileCleanup(): the 'files' tool provider (deleting by voice through the To Delete folder) and its broker
// continuation 'file-cleanup'. SOLOMON_FILE_CLEANUP=off leaves it unregistered (the interceptor then never claims).
import { CS_KEYS, getControlService, registerToolProvider, type ActionBroker } from '../../contracts.js';
import { ensureFileCleanupContinuation } from './cleanup-turn.js';
import { createFilesProvider, type FilesProviderOptions, type FilesToolProvider } from './files-provider.js';

export function registerFileCleanup(opts: FilesProviderOptions & { env?: NodeJS.ProcessEnv } = {}): FilesToolProvider | null {
  const env = opts.env ?? process.env;
  if (/^(?:off|0|false|no)$/i.test(String(env.SOLOMON_FILE_CLEANUP ?? '').trim())) return null;
  const provider = createFilesProvider(opts);
  registerToolProvider(provider);
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  if (broker) ensureFileCleanupContinuation(broker);
  return provider;
}
