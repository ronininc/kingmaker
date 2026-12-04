// lib/brain-library-datasets.mjs — the Kingmaker Brain Library as it appears in the Ronin Launcher's
// Data Sets section. That section already exists (GET /admin/datasets, lib/datasets.mjs) and lists what
// an installation has connected; the Brain Library is its catalog dataset: everything a person can
// stream or download from the library — models and their weights, applications, knowledge modules,
// method files — rendered from library.json exactly as the catalog states it (roles, classes, pinned
// versions, sizes, bench speeds).
//
// The end state this serves: a person downloads Kingmaker + the Launcher, opens Data Sets → Kingmaker
// Brain Library, and sees the actual list. For each item they choose DOWNLOAD (a pinned local copy,
// SHA-256-verified on arrival — heavy knowledge resident on their machine) or STREAM (fetched on demand
// through the feed — heavy knowledge never resident, which is the point for lower-end machines: the
// weight/knowledge burden is decentralized off weak hardware). Knowledge modules and method files
// stream THROUGH Kingmaker itself (the reader, lib/module-reader.mjs, is what consumes them).
//
// There is no pay gate anywhere in this surface — the library is proprietary but free. The one filter
// is exposure: items marked audience 'owner' (the manifest default for proprietary modules/methods)
// are not listed for member-facing surfaces at all, because anything streamed to an install is exposed
// to whoever runs that install.
//
// Pure functions over a parsed library.json; the datasets endpoint and the Launcher render from these.

export const BRAIN_LIBRARY_DATASET_ID = 'brain-library';

const modesFor = (item) => item.modes;
const canDownload = (item) => item.modes.includes('download');

/**
 * Pure: every streamable/downloadable item in the catalog, in surface order (models, applications,
 * modules, methods, knowledge). Audience is applied here: a 'member' surface never lists an item whose
 * audience is 'owner'. Models/applications carry no audience in the catalog and are listed for everyone;
 * modules/methods default to 'owner' when the manifest omits the field.
 */
export function brainLibraryItems(library, { audience = 'owner' } = {}) {
  const items = [];
  const exposed = (entry) => audience !== 'member' || (entry.audience ?? 'owner') === 'member';

  for (const m of library?.models ?? []) {
    if (m.status === 'retired') continue;
    const downloadable = Boolean(m.weights) && m.redistributable !== false;
    items.push({
      id: `model:${m.tag}`, kind: 'model', name: m.tag,
      detail: (m.picks ?? []).map((p) => `${p.role} · ${p.class} GB`).join('; ') || m.kind || '',
      version: null, sizeBytes: m.weights?.size ?? null, tokenCost: null,
      sha256: m.weights?.sha256 ?? null, release: m.weights?.release ?? null,
      tokS: Math.max(0, ...(m.bench ?? []).map((b) => b.tokS ?? 0)) || null,
      modes: downloadable ? ['download', 'stream'] : ['stream'],
      streamThrough: null, audience: 'member',
    });
  }
  for (const a of library?.applications ?? []) {
    items.push({
      id: `application:${a.name ?? a.tag ?? a.id}`, kind: 'application', name: a.name ?? a.tag ?? a.id,
      detail: a.commit ? `source ${String(a.commit).slice(0, 8)}` : '', version: a.version ?? null,
      sizeBytes: a.sizeBytes ?? a.size ?? null, tokenCost: null,
      sha256: a.sha256 ?? null, release: a.release ?? null, tokS: null,
      modes: a.sha256 ? ['download', 'stream'] : ['stream'],
      streamThrough: null, audience: 'member',
    });
  }
  for (const m of library?.modules ?? []) {
    if (!exposed(m)) continue;
    items.push({
      id: `module:${m.id}`, kind: 'module', name: m.id, detail: m.purpose ?? '',
      version: m.version ?? null, sizeBytes: null, tokenCost: m.tokenCost ?? null,
      sha256: m.sha256 ?? null, release: null, tokS: null,
      modes: ['download', 'stream'], streamThrough: 'kingmaker', audience: m.audience ?? 'owner',
    });
  }
  for (const m of library?.methods ?? []) {
    if (!exposed(m)) continue;
    items.push({
      id: `method:${m.id}`, kind: 'method', name: m.id,
      detail: [m.appliesTo ? `for ${m.appliesTo}` : '', m.purpose ?? ''].filter(Boolean).join(' — '),
      version: m.version ?? null, sizeBytes: null, tokenCost: m.tokenCost ?? null,
      sha256: m.sha256 ?? null, release: null, tokS: null,
      modes: ['download', 'stream'], streamThrough: 'kingmaker', audience: m.audience ?? 'owner',
    });
  }
  for (const k of library?.knowledge ?? []) {
    if (!exposed(k)) continue;
    items.push({
      id: `knowledge:${k.id}`, kind: 'knowledge', name: k.id, detail: k.purpose ?? '',
      version: k.version ?? null, sizeBytes: k.sizeBytes ?? null, tokenCost: k.tokenCost ?? null,
      sha256: k.sha256 ?? null, release: null, tokS: null,
      modes: k.sha256 ? ['download', 'stream'] : ['stream'],
      streamThrough: 'kingmaker', audience: k.audience ?? 'owner',
    });
  }
  return items;
}

/**
 * Pure: the Brain Library as one dataset entry in the exact shape GET /admin/datasets serves
 * (lib/datasets.mjs): the section's row, with the item list attached as `catalog` for the expanded
 * view. `items` counts what this audience may see; `bytes` sums the sizes the catalog states.
 */
export function brainLibraryDataset(library, { audience = 'owner' } = {}) {
  const catalog = brainLibraryItems(library, { audience });
  const bytes = catalog.reduce((sum, i) => sum + (i.sizeBytes ?? 0), 0);
  return {
    id: BRAIN_LIBRARY_DATASET_ID, name: 'Kingmaker Brain Library', source: 'brain-library', connector: 'Kingmaker',
    items: catalog.length, documents: null, bytes: bytes || null,
    lastSync: library?.updatedAt ?? null, syncStatus: 'ok', error: null,
    catalog,
  };
}

/**
 * Pure: what choosing a mode for an item means, as an action descriptor the Launcher executes through
 * the existing pinned-feed mechanics. Download = fetch the pinned artifact, verify SHA-256 on arrival,
 * keep it resident. Stream = fetch on demand when the item is used; knowledge and methods stream
 * through Kingmaker (the reader), the rest through the library feed. Throws for a mode the item
 * doesn't offer (a pointer-only model cannot be downloaded from the library).
 */
export function datasetsAction(item, mode) {
  if (!modesFor(item).includes(mode)) throw new Error(`item ${item.id} does not offer "${mode}" (offers: ${item.modes.join(', ')})`);
  if (mode === 'download') {
    return {
      action: 'download', id: item.id, kind: item.kind, verify: item.sha256 ? 'sha256' : null, pin: item.sha256 ?? null,
      dest: item.kind === 'model' ? 'weights-store' : item.kind === 'application' ? 'applications' : 'module-root',
      sizeBytes: item.sizeBytes ?? null,
    };
  }
  return {
    action: 'stream', id: item.id, kind: item.kind,
    via: item.streamThrough ?? 'library-feed', cache: 'on-demand', pin: item.sha256 ?? null,
  };
}

const fmtSize = (bytes) => (bytes == null ? '' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${bytes} B`);

/** Pure: the item list as plain text — the shape the Data Sets section renders (grouped by kind, one
 *  line per item with its version/size and the modes it offers). */
export function renderDatasetsList(items) {
  const titles = { model: 'Models & weights', application: 'Applications', module: 'Knowledge modules', method: 'Method files', knowledge: 'Knowledge base' };
  const lines = [];
  for (const kind of Object.keys(titles)) {
    const group = items.filter((i) => i.kind === kind);
    if (!group.length) continue;
    lines.push(`## ${titles[kind]}`);
    for (const i of group) {
      const bits = [i.name];
      if (i.version) bits.push(`v${i.version}`);
      if (i.sizeBytes) bits.push(fmtSize(i.sizeBytes));
      if (i.tokenCost) bits.push(`${i.tokenCost} tok`);
      if (i.detail) bits.push(`(${i.detail})`);
      bits.push(`[${i.modes.join(' / ')}${i.streamThrough ? ` via ${i.streamThrough}` : ''}]`);
      lines.push(`- ${bits.join(' ')}`);
    }
  }
  return lines.join('\n');
}

export { canDownload };
