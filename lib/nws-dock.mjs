import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scanLearningMethod } from './learning-armor-scan.mjs';

const origin = 'https://api.weather.gov';
const sourcePin = 'ae478b69cdac6449e3b834dca636300f830dde552ac6abc180b1d5e82e2f1d35';
const releaseRegistration = new URL('../catalog/docks/nws-release-registration.json', import.meta.url);
const releaseRegistrationPin = '037051124c45417eeb0046e2849d69fe5540aee906c7c5938d3a0e2ab1d3e6e4';
const points = '/points/{latitude},{longitude}';
const forecast = '/gridpoints/{wfo}/{x},{y}/forecast';
const locations = { phoenix: ['33.4484', '-112.0740'] };
const examples = {
  area: 'AZ', region: 'land', zoneId: 'AZZ543', wfo: 'TOP', x: '31', y: '80', stationId: 'KTOP',
  officeId: 'TOP', latitude: '39.7456', longitude: '-97.0892', type: 'forecast',
  typeId: 'AFD', locationId: 'TOP', cwsuId: 'ZAB', set: 'land', timeOfDay: 'day', first: 'skc', second: 'few',
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pathPattern = /^\/[a-zA-Z0-9_/{}.,-]+$/;
const params = template => [...template.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)].map(match => match[1]);
function materialize(template, values) {
  if (!pathPattern.test(template) || template.includes('//') || template.split('/').includes('..')) throw Error('Invalid declared route');
  const names = params(template);
  if (Object.keys(values).sort().join() !== [...new Set(names)].sort().join() ||
      names.some(name => !/^[a-zA-Z0-9.-]{1,40}$/.test(values[name])) ||
      names.some(name => ['.', '..'].includes(values[name]))) throw Error('Request does not match the dock parameters');
  return template.replace(/\{([^}]+)\}/g, (_, name) => encodeURIComponent(values[name]));
}

async function probe(action, values) {
  const start = performance.now();
  const base = { id: randomUUID(), action: action.path, method: 'GET', beganAt: new Date().toISOString() };
  try {
    const path = materialize(action.path, values);
    if (path.includes('{') || path.includes('}')) throw Error('Unresolved route parameters');
    const response = await fetch(origin + path, {
      method: 'GET', redirect: 'error',
      headers: { 'user-agent': 'Kingmaker NWS Dock (ronininc.org)', accept: action.accept.join(', ') },
      signal: AbortSignal.timeout(12_000),
    });
    const media = response.headers.get('content-type')?.split(';')[0].trim();
    base.path = path;
    base.http = response.status;
    base.media = media ?? null;
    if (response.status !== 200 || !action.accept.includes(media) || !response.body) {
      await response.body?.cancel();
      throw Error('Live response did not match the documented 200 status and media type');
    }
    const chunks = [];
    let bytes = 0;
    for await (const part of response.body) {
      bytes += part.byteLength;
      if (bytes > 4_000_000) throw Error('Response exceeded the bounded GET budget');
      chunks.push(part);
    }
    const body = Buffer.concat(chunks);
    if (!body.length) throw Error('Empty live response');
    const data = media.endsWith('json') ? JSON.parse(body) : null;
    if (action.path === points && !/^https:\/\/api\.weather\.gov\/gridpoints\/[A-Z]{3}\/\d+,\d+\/forecast$/.test(data?.properties?.forecast ?? '')) {
      throw Error('Points response did not provide a scoped forecast route');
    }
    if (action.path === forecast && !data?.properties?.periods?.some(period =>
      typeof period.name === 'string' && typeof period.shortForecast === 'string')) throw Error('Forecast response contained no usable periods');
    return { receipt: { ...base, state: 'verified', bytes, responseSha256: sha(body), productionMs: Math.round(performance.now() - start) }, data };
  } catch (error) {
    return { receipt: { ...base, state: 'failed', reason: error.message.slice(0, 200), productionMs: Math.round(performance.now() - start) } };
  }
}

function durable(state, name) { return join(state, 'nws-dock', name); }
async function save(state, name, value) {
  const path = durable(state, name);
  await mkdir(join(state, 'nws-dock'), { recursive: true, mode: 0o700 });
  const next = path + '.' + randomUUID();
  await writeFile(next, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(next, path);
  return path;
}

export async function verifyNwsDraft({ state, draftFile, specFile, importPacket }) {
  const draft = JSON.parse(await readFile(draftFile, 'utf8'));
  const bytes = await readFile(specFile);
  if (sha(bytes) !== sourcePin || draft.sourceSha256 !== sourcePin || draft.sourceKind !== 'connector' ||
      draft.declaration?.actions?.length !== 64 ||
      new Set(draft.declaration.actions.map(action => action.path)).size !== 64) throw Error('NWS draft or OpenAPI source pin mismatch');
  const doc = JSON.parse(bytes);
  const actions = draft.declaration.actions.map(action => {
    if (action.method !== 'GET' || !pathPattern.test(action.path) || !doc.paths?.[action.path]?.get) throw Error('Draft action is outside the pinned GET specification');
    const response = doc.paths[action.path].get.responses?.['200'];
    const reference = /^#\/components\/responses\/([a-zA-Z0-9]+)$/.exec(response?.$ref ?? '');
    const documented = (reference ? doc.components?.responses?.[reference[1]] : response)?.content ?? {};
    return { path: action.path, accept: Object.keys(documented).filter(media => /^(?:application\/(?:[a-z.+-]*json)|image\/(?:png|jpeg))$/.test(media)) };
  });
  let allowed = null;
  if (importPacket) {
    const { declaration, declarationSha256, verification } = importPacket;
    if (importPacket.schema !== 'kingmaker.nws-local-share/1' || importPacket.optIn !== true ||
        importPacket.intakeSha256 !== declarationSha256 || sha(JSON.stringify(declaration)) !== declarationSha256 ||
        declaration.id !== 'nws' || declaration.sourceSha256 !== sourcePin || declaration.endpoint.origin !== origin ||
        verification.id !== declaration.verificationId || verification.sourceSha256 !== sourcePin ||
        !Array.isArray(declaration.actions) || !Array.isArray(verification.actions)) throw Error('Local share provenance or declaration pin mismatch');
    allowed = new Set();
    for (const action of declaration.actions) {
      const expected = actions.find(item => item.path === action.path);
      if (!expected || JSON.stringify(expected.accept) !== JSON.stringify(action.accept) ||
          !verification.actions.some(e => e.action === action.path && e.id === action.receipt && e.state === 'verified')) {
        throw Error('Local share contains an action outside the verified source declaration');
      }
      allowed.add(action.path);
    }
    await scanLearningMethod(JSON.stringify(declaration));
  }
  const results = [];
  const beganAt = new Date().toISOString();
  const started = performance.now();
  for (let i = 0; i < actions.length; i += 3) {
    const batch = await Promise.all(actions.slice(i, i + 3).map(async action => {
      if (allowed && !allowed.has(action.path)) return { action: action.path, state: 'not-probed', reason: 'Not verified by the origin copy' };
      const missing = params(action.path).filter(name => !Object.hasOwn(examples, name));
      if (missing.length || !action.accept.length) return { action: action.path, state: 'not-probed', reason: missing.length
        ? 'No reviewed live example for ' + missing.join(', ') : 'No supported documented 200 media type' };
      const values = Object.fromEntries(params(action.path).map(name => [name, examples[name]]));
      return (await probe(action, values)).receipt;
    }));
    results.push(...batch);
  }
  const verified = results.filter(result => result.state === 'verified');
  const counts = { drafted: actions.length, verified: verified.length,
    failed: results.filter(r => r.state === 'failed').length, notProbed: results.filter(r => r.state === 'not-probed').length };
  const run = { id: randomUUID(), beganAt, sourceSha256: sourcePin, origin, counts, actions: results,
    productionMs: Math.round(performance.now() - started), landing: 'one native reply after verification and registration' };
  const path = await save(state, run.id + '-verification.json', run);
  if (!verified.length) return { path, counts, registered: false };
  const declaration = {
    schema: 'kingmaker.open-jev-dock/1', id: 'nws', sourceSha256: sourcePin, verificationId: run.id, counts,
    endpoint: { type: 'https-get', origin }, health: 'live-probe-on-invocation',
    scope: 'Public NWS GET requests on verified routes only. No credentials.',
    actions: actions.filter(action => verified.some(receipt => receipt.action === action.path))
      .map(action => ({ ...action, parameters: params(action.path), receipt: verified.find(receipt => receipt.action === action.path).id })),
  };
  const serialized = JSON.stringify(declaration);
  const intake = await scanLearningMethod(serialized);
  const index = await save(state, 'index.json', { declaration, sha256: sha(serialized),
    health: 'verified-at-discovery', intakeSha256: intake.sha256, verificationPath: path, importedFrom: importPacket?.declarationSha256 ?? null });
  return { path, counts, registered: true, index, productionMs: run.productionMs };
}

export function nwsForecastRequest(text) {
  const match = /\b(?:forecast|weather)\s+(?:for|in)\s+(phoenix)(?:\s*,?\s*(?:arizona|az))?\b/i.exec(text);
  return match?.[1].toLowerCase() ?? null;
}

async function readNwsIndex(state) {
  let index;
  try { index = JSON.parse(await readFile(durable(state, 'index.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const { declaration, sha256, intakeSha256 } = index;
  if (sha(JSON.stringify(declaration)) !== sha256 || intakeSha256 !== sha256 ||
      declaration.id !== 'nws' || declaration.sourceSha256 !== sourcePin || declaration.endpoint.origin !== origin) throw Error('The NWS dock pin did not verify');
  const run = JSON.parse(await readFile(durable(state, declaration.verificationId + '-verification.json'), 'utf8'));
  return { index, declaration, sha256, run };
}

export async function exportNwsDeclaration({ state, optIn }) {
  if (optIn !== true) throw Error('Sharing this declaration requires local opt-in');
  const loaded = await readNwsIndex(state);
  if (!loaded) throw Error('No verified NWS declaration');
  const { index, declaration, sha256, run } = loaded;
  const intake = await scanLearningMethod(JSON.stringify(declaration));
  const verification = {
    id: run.id, sourceSha256: run.sourceSha256,
    actions: run.actions.filter(action => action.state === 'verified')
      .map(({ id, action, state, responseSha256, productionMs, http, media }) =>
        ({ id, action, state, responseSha256, productionMs, http, media })),
  };
  return save(state, 'local-declaration-export.json', {
    schema: 'kingmaker.nws-local-share/1', optIn, declaration, declarationSha256: sha256,
    intakeSha256: intake.sha256, verification, provenance: { verificationId: declaration.verificationId, importedFrom: index.importedFrom },
  });
}

async function readReleaseRegistration() {
  const bytes = await readFile(releaseRegistration);
  if (sha(bytes) !== releaseRegistrationPin) throw Error('The NWS release registration pin did not verify');
  const { schema, declaration, declarationSha256, intakeSha256, verification } = JSON.parse(bytes);
  if (schema !== 'kingmaker.nws-local-share/1' || sha(JSON.stringify(declaration)) !== declarationSha256 ||
      intakeSha256 !== declarationSha256 || declaration.id !== 'nws' ||
      declaration.sourceSha256 !== sourcePin || declaration.endpoint.origin !== origin ||
      verification.id !== declaration.verificationId || verification.sourceSha256 !== sourcePin) {
    throw Error('The NWS release registration provenance did not verify');
  }
  return { declaration, sha256: declarationSha256, run: verification,
    index: { importedFrom: declarationSha256, verificationPath: releaseRegistration.pathname } };
}

export async function forecastFromNwsDock({ state, place }) {
  const loaded = await readNwsIndex(state) ?? await readReleaseRegistration();
  if (!loaded) return null;
  const { index, declaration, sha256, run } = loaded;
  const actionFor = path => {
    const action = declaration.actions.find(candidate => candidate.path === path);
    if (!action || !run.actions.some(e => e.state === 'verified' && e.action === path && e.id === action.receipt)) throw Error('This NWS action did not pass live verification');
    return action;
  };
  const coordinates = locations[place];
  if (!coordinates) throw Error('This forecast location is outside the declared chat scope');
  const id = randomUUID();
  const start = performance.now();
  const seen = [];
  async function call(path, values) {
    const result = await probe(actionFor(path), values);
    seen.push(result.receipt);
    if (result.receipt.state !== 'verified') {
      const journal = await save(state, id + '-forecast.json', { id, sha256, seen, status: 'unavailable' });
      throw Error('The NWS dock is unavailable for this forecast. Receipt: ' + journal);
    }
    return result.data;
  }
  const point = await call(points, { latitude: coordinates[0], longitude: coordinates[1] });
  const [, wfo, x, y] = /\/gridpoints\/([A-Z]{3})\/(\d+),(\d+)\/forecast$/.exec(point.properties.forecast);
  const data = await call(forecast, { wfo, x, y });
  const periods = data.properties.periods.filter(p => typeof p.name === 'string' && typeof p.shortForecast === 'string').slice(0, 3);
  const text = periods.map(p => `${p.name}: ${p.shortForecast}${Number.isFinite(p.temperature) && ['F', 'C'].includes(p.temperatureUnit) ? `, ${p.temperature}°${p.temperatureUnit}` : ''}.`).join(' ');
  const path = await save(state, id + '-forecast.json', { id, place, sha256, seen, status: 'answered',
    source: point.properties.forecast, productionMs: Math.round(performance.now() - start), landing: 'one native reply', periods });
  await save(state, 'first-landing.json', { ...declaration.counts, acquired: index.importedFrom ? 0 : 1, importedFrom: index.importedFrom ?? null, dock: 'nws', declarationSha256: sha256, verification: index.verificationPath, forecast: path });
  return { text, path, source: point.properties.forecast };
}
