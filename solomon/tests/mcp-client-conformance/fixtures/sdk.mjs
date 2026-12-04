// Resolve the REAL official MCP SDK (@modelcontextprotocol/server 2.x) from server/package.json, exactly as
// the package spec requires. Returns null when the SDK is absent so a suite can SKIP honestly (exit 2).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const SERVER_PACKAGE_JSON = resolve(here, '../../../server/package.json');

export function loadSdk() {
  const requireFromServer = createRequire(SERVER_PACKAGE_JSON);
  try {
    const entry = requireFromServer.resolve('@modelcontextprotocol/server');
    const sdk = requireFromServer('@modelcontextprotocol/server');
    const stdio = requireFromServer('@modelcontextprotocol/server/stdio');
    const { z } = requireFromServer('zod');
    const version = JSON.parse(readFileSync(resolve(dirname(entry), '..', 'package.json'), 'utf8')).version;
    return { sdk, stdio, z, version };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
