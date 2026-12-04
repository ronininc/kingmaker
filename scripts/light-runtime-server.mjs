// scripts/light-runtime-server.mjs — the documented door to the light runtime's server. The
// implementation lives in light-runtime/server.mjs so the payload carries it (lib/payload.mjs
// PAYLOAD_PARTS: the installed Kingmaker has no scripts/ folder); this file re-exports it whole, so
// `node scripts/light-runtime-server.mjs` and every import of this path behave exactly as before.
//
// Run: node scripts/light-runtime-server.mjs   (LIGHT_RUNTIME_PORT, KINGMAKER_LIGHT_DIR, KINGMAKER_STATE_DIR)
import { fileURLToPath } from 'node:url';
import { runLightRuntimeMain } from '../light-runtime/server.mjs';

export * from '../light-runtime/server.mjs';

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runLightRuntimeMain();
}
