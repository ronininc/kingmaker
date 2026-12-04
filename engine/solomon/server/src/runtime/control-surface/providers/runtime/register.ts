// registerRuntimeControls(): the 'runtime' tool provider (memory mode: "go lean", "go full", "what mode are you in").
import { registerToolProvider } from '../../contracts.js';
import { createRuntimeProvider, type RuntimeProviderOptions } from './runtime-provider.js';

export function registerRuntimeControls(opts: RuntimeProviderOptions = {}): void {
  registerToolProvider(createRuntimeProvider(opts));
}
