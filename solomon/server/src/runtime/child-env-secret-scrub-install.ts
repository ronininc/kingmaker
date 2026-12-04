// [WP7] Side-effect entry: MUST be the first import of server/src/index.ts so the child-env
// secret scrub is installed before any other module loads or any child process spawns.
// See ./child-env-secret-scrub.ts for why and for the ordering constraint.
import { installChildEnvSecretScrub } from './child-env-secret-scrub.js';

installChildEnvSecretScrub();
