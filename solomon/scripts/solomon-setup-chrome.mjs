import { fileURLToPath } from 'node:url';
import { chromeConnectorSupportDir, setupChromeConnector } from '../desktop/chrome-connector-setup.mjs';
import { rollbackInstalledExtension } from '../desktop/chrome-extension-update.mjs';
const source = fileURLToPath(new URL('../extensions/solomon-google-browser', import.meta.url));
const nativeSource = fileURLToPath(new URL('../desktop/chrome-native-host.mjs', import.meta.url));
// --rollback puts back the connector version an app update replaced (kept beside the loaded folder).
if (process.argv.includes('--rollback')) console.log(JSON.stringify(rollbackInstalledExtension({ supportDir: chromeConnectorSupportDir() }), null, 2));
else console.log(JSON.stringify(setupChromeConnector({ source, nativeSource }), null, 2));
