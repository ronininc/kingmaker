import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const THE_WELL_PROVIDER_SCHEMA_VERSION = 'solomon-the-well-provider-v1' as const;

export type WellEvidenceAuthority = 'REFERENCE_SIMULATION_DATA';

export interface WellDatasetDescriptor {
  datasetId: string;
  manifestPath: string;
  statsPath: string | null;
  visualizationPath: string | null;
  authority: WellEvidenceAuthority;
  validatesCurrentDesign: false;
}

export interface WellProviderInspection {
  schemaVersion: typeof THE_WELL_PROVIDER_SCHEMA_VERSION;
  available: boolean;
  root: string | null;
  revision: string | null;
  sourceLicense: 'BSD-3-Clause' | 'UNKNOWN';
  datasets: WellDatasetDescriptor[];
  capabilities: string[];
  roles: Array<'DIGITAL_TWIN_PRIOR' | 'PHYSICS_KNOWLEDGE_BASE' | 'SIMULATION_BENCHMARK' | 'GAME_PHYSICS_PRIOR' | 'CODEGEN_PHYSICS_CONTEXT'>;
  externalVerification: {
    requiredForAppliedAnswers: true;
    mode: 'NARROW_CLAIM_AND_PARAMETER_CHECK';
    maxQueries: 3;
    preferredSources: string[];
  };
  truthBoundary: string;
  catalogDigest: string;
}

function candidateRoots(explicit?: string): string[] {
  const configured = String(explicit || process.env.SOLOMON_THE_WELL_ROOT || '').trim();
  const roots = configured ? [configured] : [];
  roots.push(join(process.cwd(), '.solomon-upstreams', 'the-well'));
  roots.push(join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'the_well'));
  return [...new Set(roots.map((root) => resolve(root)))];
}

function revisionAt(root: string): string | null {
  try {
    const git = join(root, '.git');
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim();
    if (/^[a-f0-9]{40}$/i.test(head)) return head;
    const ref = /^ref:\s+(.+)$/.exec(head)?.[1];
    return ref ? readFileSync(join(git, ref), 'utf8').trim() : null;
  } catch { return null; }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Inspect the actual downloaded checkout. No dataset bytes are fetched here. */
export function inspectTheWellProvider(explicitRoot?: string): WellProviderInspection {
  const root = candidateRoots(explicitRoot).find((candidate) => existsSync(join(candidate, 'the_well', 'data', 'datasets.py')) && existsSync(join(candidate, 'datasets')));
  const truthBoundary = 'The Well is an active Digital Twin prior and physics knowledge source. Applicable answers must externally verify the specific claim, equation, boundary condition, or parameter with a narrow authoritative check. A design-specific pass claim still requires a governed simulation of that design.';
  const roles = ['DIGITAL_TWIN_PRIOR', 'PHYSICS_KNOWLEDGE_BASE', 'SIMULATION_BENCHMARK', 'GAME_PHYSICS_PRIOR', 'CODEGEN_PHYSICS_CONTEXT'] as const;
  const externalVerification = { requiredForAppliedAnswers: true as const, mode: 'NARROW_CLAIM_AND_PARAMETER_CHECK' as const, maxQueries: 3 as const, preferredSources: ['dataset citation/DOI', 'primary paper', 'official scientific documentation'] };
  if (!root) return {
    schemaVersion: THE_WELL_PROVIDER_SCHEMA_VERSION, available: false, root: null, revision: null,
    sourceLicense: 'UNKNOWN', datasets: [], capabilities: [], roles: [...roles], externalVerification, truthBoundary, catalogDigest: digest([]),
  };
  const datasetRoot = join(root, 'datasets');
  const datasets = readdirSync(datasetRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'dummy_placeholder')
    .map((entry): WellDatasetDescriptor | null => {
      const dir = join(datasetRoot, entry.name);
      const manifest = join(dir, `${entry.name}.yaml`);
      if (!existsSync(manifest)) return null;
      const visualization = readdirSync(dir).find((name) => /^visualization_.+\.ipynb$/.test(name));
      return {
        datasetId: entry.name, manifestPath: manifest,
        statsPath: existsSync(join(dir, 'stats.yaml')) ? join(dir, 'stats.yaml') : null,
        visualizationPath: visualization ? join(dir, visualization) : null,
        authority: 'REFERENCE_SIMULATION_DATA', validatesCurrentDesign: false,
      };
    })
    .filter((entry): entry is WellDatasetDescriptor => entry !== null)
    .sort((a, b) => a.datasetId.localeCompare(b.datasetId));
  const license = readFileSync(join(root, 'LICENSE'), 'utf8');
  return {
    schemaVersion: THE_WELL_PROVIDER_SCHEMA_VERSION, available: true, root, revision: revisionAt(root),
    sourceLicense: /BSD 3-Clause License/.test(license) ? 'BSD-3-Clause' : 'UNKNOWN', datasets,
    capabilities: ['Digital Twin physics priors', 'physics question context', 'HDF5 spatiotemporal trajectories', 'selective dataset registry', 'MiniWell downsampling', 'field normalization', 'augmentation', 'temporal metrics', 'spatial metrics', 'spectral metrics', 'rollout visualization'],
    roles: [...roles], externalVerification,
    truthBoundary, catalogDigest: digest(datasets.map((entry) => [entry.datasetId, entry.authority])),
  };
}

export interface WellExternalVerificationPlan {
  mode: 'NARROW_CLAIM_AND_PARAMETER_CHECK';
  maxQueries: 3;
  queries: string[];
  requiredEvidence: string[];
}

/** Build a bounded retrieval request instead of launching a full-scope search. */
export function buildWellExternalVerificationPlan(question: string, datasets: WellDatasetDescriptor[]): WellExternalVerificationPlan {
  const clean = String(question || '').trim().replace(/\s+/g, ' ');
  const ids = datasets.slice(0, 2).map((dataset) => dataset.datasetId.replaceAll('_', ' '));
  const subject = ids.length ? ids.join(' OR ') : 'spatiotemporal physics simulation';
  return {
    mode: 'NARROW_CLAIM_AND_PARAMETER_CHECK', maxQueries: 3,
    queries: [
      `${clean} ${subject} primary paper`,
      `${clean} governing equation boundary conditions`,
      `${subject} dataset citation DOI`,
    ].slice(0, 3),
    requiredEvidence: ['the applied claim or parameter', 'the relevant governing equation or boundary condition', 'dataset provenance/citation'],
  };
}

/** Deterministic intent-to-reference selection; this never claims a simulation ran. */
export function recommendWellDatasets(intent: string, inspection = inspectTheWellProvider(), limit = 4): WellDatasetDescriptor[] {
  const text = String(intent || '').toLowerCase();
  const terms = text.includes('acoustic') || text.includes('sound')
    ? ['acoustic_scattering']
    : text.includes('thermal') || text.includes('heat') || text.includes('cool')
      ? ['rayleigh_benard', 'turbulent_radiative', 'convective']
      : text.includes('fluid') || text.includes('flow') || text.includes('turb')
        ? ['shear_flow', 'rayleigh_taylor', 'turbulence', 'MHD']
        : text.includes('space') || text.includes('star') || text.includes('explosion')
          ? ['supernova', 'neutron_star', 'convective_envelope']
          : ['euler_multi', 'gray_scott', 'active_matter'];
  return inspection.datasets.filter((dataset) => terms.some((term) => dataset.datasetId.toLowerCase().includes(term.toLowerCase()))).slice(0, Math.max(1, limit));
}
