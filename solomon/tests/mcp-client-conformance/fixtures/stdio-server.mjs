// A real SDK McpServer over the official StdioServerTransport. It reports what it RECEIVED on stderr
// ("RECV <method>" and the params of notifications/cancelled) so the client's stderr ring buffer shows
// the server-side view without any extra channel.
import { loadSdk } from './sdk.mjs';
import { buildDemoServer } from './demo-server.mjs';

const loaded = loadSdk();
if (loaded.error) { process.stderr.write(`SDK_MISSING ${loaded.error}\n`); process.exit(3); }
const { sdk, stdio, z } = loaded;
const server = buildDemoServer({ sdk, z, name: 'stdio-fixture', onEvent: (e) => process.stderr.write(`EVENT ${JSON.stringify(e)}\n`) });
const transport = new stdio.StdioServerTransport();
await server.connect(transport);
const original = transport.onmessage;
transport.onmessage = (message, extra) => {
  if (message && typeof message.method === 'string') process.stderr.write(`RECV ${message.method}${message.method === 'notifications/cancelled' ? ` ${JSON.stringify(message.params)}` : ''}\n`);
  else if (message && message.error) process.stderr.write(`RECV response error ${message.error.code}\n`);
  original?.call(transport, message, extra);
};
