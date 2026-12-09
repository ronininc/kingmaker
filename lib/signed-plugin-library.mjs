import {createHash, createPublicKey, verify} from 'node:crypto';

const LIBRARIES = ['ronin-skill-library', 'kingmaker-brain-library'];
const DOMAIN = Buffer.from('ronin.plugin-catalog/1\0');
const MAX_BYTES = 256 * 1024;
const MAX_VALIDITY_MS = 24 * 60 * 60 * 1000;
const recordKey = ({id, version}) => JSON.stringify([id, version]);

// Each configured adapter reads one immutable feed. Trust roots come from the host,
// never the feed, a package, or the UI. A complete quote is read fresh for selection.
export function createSignedPluginLibraries({sources, now = Date.now} = {}) {
 const adapters = LIBRARIES.map(library => {
  const source = sources?.[library];
  if (typeof source?.read !== 'function' || typeof source.publicKeyPem !== 'string' ||
      !Array.isArray(source.repositories)) throw Error('both pinned plugin libraries required');
  const key = createPublicKey(source.publicKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Ed25519 catalog key required');
  return {library, key, read:source.read, repositories:new Set(source.repositories), checkpoint:source.checkpoint, last:null};
 });
 if (adapters[0].key.equals(adapters[1].key)) throw Error('independent library keys required');

 async function readOne(adapter) {
  const envelope = await adapter.read();
  if (!Buffer.isBuffer(envelope?.payload) || envelope.payload.length > MAX_BYTES ||
      !Buffer.isBuffer(envelope.signature) || envelope.signature.length !== 64) throw Error('invalid plugin catalog envelope');
  const payload = Buffer.from(envelope.payload);
  if (!verify(null, Buffer.concat([DOMAIN,payload]), adapter.key, envelope.signature)) throw Error('plugin catalog signature rejected');
  const data = JSON.parse(payload.toString('utf8'));
  const clock = now();
  if (data?.schema !== 'ronin.plugin-catalog/1' || data.library !== adapter.library ||
      !Number.isSafeInteger(data.sequence) || data.sequence < 1 ||
      !Number.isSafeInteger(data.issuedAtMs) || !Number.isSafeInteger(data.expiresAtMs) ||
      data.issuedAtMs > clock || data.expiresAtMs <= clock || data.expiresAtMs - data.issuedAtMs > MAX_VALIDITY_MS ||
      !Array.isArray(data.entries) || data.entries.length > 250) throw Error('invalid plugin catalog metadata');
  const hash = createHash('sha256').update(payload).digest('hex');
  if (adapter.last && (data.sequence < adapter.last.sequence ||
      (data.sequence === adapter.last.sequence && hash !== adapter.last.hash))) throw Error('plugin catalog rollback or equivocation');
  const keys = new Set();
  for (const row of data.entries) {
   if (row?.library !== adapter.library || typeof row.id !== 'string' ||
       typeof row.version !== 'string' || keys.has(recordKey(row))) throw Error('invalid or duplicate plugin record');
   keys.add(recordKey(row));
  }
  // In-process high-water mark only. A native adapter must persist it across restarts.
  const mark = {sequence:data.sequence,hash};
  if (adapter.checkpoint) await adapter.checkpoint(mark);
  adapter.last = mark;
  return data.entries.filter(row => adapter.repositories.has(row.repository));
 }

 async function readVerifiedCatalog() {
  // Drain both reads even when one feed fails so local checkpoints are
  // no longer being written when the caller receives an unavailable view.
  const results=await Promise.allSettled(adapters.map(readOne));
  const refused=results.find(x=>x.status==='rejected');
  if(refused) throw refused.reason;
  return results.flatMap(x=>x.value);
 }
 async function resolveVerifiedCatalogEntry({id, version, library}) {
  const adapter = adapters.find(source => source.library === library);
  if (!adapter) return null;
  const rows = await readOne(adapter);
  return rows.find(row => row.id === id && row.version === version) ?? null;
 }
 function isConnectedRepo(repository, library) {
  return adapters.some(source => source.library === library && source.repositories.has(repository));
 }
 return {readVerifiedCatalog,resolveVerifiedCatalogEntry,isConnectedRepo};
}

export function toLauncherAssetRows(rows) {
 return rows.map(({id,name,description,version,sourceLibrary,approved,verified}) =>
  ({id,name,description,version,sourceLibrary,approved,verified}));
}
