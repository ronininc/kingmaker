// Intake records for connectors, including MCPorter. A record says exactly what
// was looked at. It installs nothing, starts nothing and grants no credential.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { exactKeys, subjectDigest } from './owner-gate.mjs';

const name = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value);
export function connectorRecord({ id, kind, version, integrity, tools, inspection }) {
  if (!name(id) || !['cli', 'mcp'].includes(kind) || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity ?? '') ||
      !Array.isArray(tools) || !tools.length || tools.length > 128 || new Set(tools.map(t => t?.name)).size !== tools.length ||
      tools.some(t => !exactKeys(t, ['name', 'inputSchema']) || !name(t.name) || t.inputSchema?.type !== 'object')) throw Error('CONNECTOR_RECORD_INVALID');
  if (!['clean', 'sandboxed'].includes(inspection?.verdict) || !(inspection.scanned > 0)) throw Error('CONNECTOR_NEEDS_REAL_INSPECTION');
  const record = { schema: 'kingmaker.connector-intake/1', id, kind, version, integrity, tools: tools.map(t => ({ name: t.name, schemaSha256: subjectDigest(t.inputSchema) })), inspection: { verdict: inspection.verdict, scanned: inspection.scanned } };
  return { ...record, recordSha256: subjectDigest(record), state: 'reviewed-not-registered' };
}
export const matchesIntegrity = (bytes, integrity) => `sha512-${createHash('sha512').update(bytes).digest('base64')}` === integrity;
/** MCPorter adapter: only servers and tools on the reviewed list, arguments as one JSON value, never a shell. */
export function createMcporterAdapter({ node, cli, config, allowed, run = execFile, timeoutMs = 30_000 }) {
  if (![node, cli, config].every(p => typeof p === 'string' && p.startsWith('/')) || !allowed || typeof allowed !== 'object') throw Error('MCPORTER_BINDING_REQUIRED');
  return (server, tool, args = {}) => new Promise((done, no) => {
    if (!name(server) || !name(tool) || !Object.hasOwn(allowed, server) || !allowed[server].includes(tool)) return no(Error('MCPORTER_TOOL_NOT_ADMITTED'));
    run(node, [cli, '--config', config, 'call', `${server}.${tool}`, '--args', JSON.stringify(args), '--output', 'json'],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, shell: false, env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', NO_COLOR: '1' } }, (error, stdout) => {
        if (error) return no(Error('MCPORTER_CALL_FAILED'));
        try { done(JSON.parse(stdout)); } catch { no(Error('MCPORTER_OUTPUT_NOT_JSON')); }
      });
  });
}
