import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const upstreamRoot = path.join(root, '.solomon-upstreams');
const proofPath = path.join(root, '.test-runtime', 'proofs', 'upstream-graph-intake.json');

const tools = [
  { id: 'FLUID_AUDIO', dir: 'fluid-audio', license: 'MIT', decision: 'ADOPT_LOCAL_ASR_ADAPTER', seams: ['LICENSE', 'Package.swift', 'Sources/FluidAudioCLI/Commands/ASR/Parakeet/SlidingWindow/TranscribeCommand.swift'], reason: 'Apple-silicon Parakeet ASR receives Solomon-owned bounded WAVs; it never owns the microphone or command authority.' },
  { id: 'GOOSE', dir: 'goose', license: 'APACHE-2.0', decision: 'ADOPT_HEADLESS_CODEGEN_ADAPTER', seams: ['LICENSE', 'crates/goose-cli/Cargo.toml', 'crates/goose/src/acp'], reason: 'Headless coding and ACP event mechanics sit behind the existing CodeGen bundle, sandbox and authorization contracts.' },
  { id: 'DOCLING', dir: 'docling', license: 'MIT', decision: 'ADOPT_DOCUMENT_EXTRACTION_WORKER', seams: ['LICENSE', 'pyproject.toml', 'docling'], reason: 'Local document structure extraction improves evidence ingestion; extracted claims remain source-bound and untrusted until verified.' },
  { id: 'SEARXNG', dir: 'searxng', license: 'AGPL-3.0', decision: 'LOCAL_SERVICE_BOUNDARY', seams: ['LICENSE', 'searx', 'container'], reason: 'A loopback-only metasearch service feeds the existing narrow local-search lane without becoming a Solomon control plane.' },
  { id: 'ARCHIVEBOX', dir: 'archivebox', license: 'MIT', decision: 'ADOPT_STATIC_RECEIPT_WORKER', seams: ['LICENSE', 'docker-compose.yml', 'archivebox'], reason: 'Creates durable source receipts after retrieval; archived pages never self-promote to trusted evidence.' },
  { id: 'ACTIVEPIECES', dir: 'activepieces', license: 'MIT-CODE', decision: 'ADOPT_COMPONENT_CATALOG_ONLY', seams: ['LICENSE', 'packages/pieces/core', 'packages/pieces/community'], reason: 'Connector component metadata expands Solomon adapters while execution remains under the canonical proposal, approval and audit runtime.' },
  { id: 'RIVER', dir: 'river', license: 'BSD-3-Clause', decision: 'ADOPT_OBSERVATION_ONLY_ROUTER', seams: ['LICENSE', 'pyproject.toml', 'river'], reason: 'Online learning can rank already-allowed routes from verified outcomes; it cannot change policy, authorization or truth status.' },
  { id: 'DSPY', dir: 'dspy', license: 'MIT', decision: 'ADOPT_OFFLINE_PROMPT_EVALUATION', seams: ['LICENSE', 'pyproject.toml', 'dspy'], reason: 'Optimizes answer programs from approved evaluation data offline; runtime prompts remain versioned and reversible.' },
  { id: 'TEN', dir: 'ten-framework', license: 'SOURCE_AVAILABLE_WITH_ADDITIONAL_RESTRICTIONS', decision: 'REFERENCE_ONLY', seams: ['LICENSE', 'core', 'ai_agents'], reason: 'Root license prohibits hosting on end-user devices and restricts competing deployment; incompatible with embedding in Solomon Desktop.' },
  { id: 'PIPECAT', dir: 'pipecat', license: 'BSD-2-Clause', decision: 'ADOPT_STREAMING_PATTERNS', seams: ['LICENSE', 'src/pipecat/pipeline', 'src/pipecat/processors'], reason: 'Compatible reference for frame pipelines, cancellation and local transports; Solomon keeps its native runtime rather than adding a second authority graph.' },
  { id: 'LIVEKIT_AGENTS', dir: 'livekit-agents', license: 'Apache-2.0', decision: 'ADOPT_INTERRUPTION_PATTERNS_OPTIONAL_TRANSPORT', seams: ['LICENSE', 'livekit-agents/livekit/agents/voice/audio_recognition.py', 'livekit-agents/livekit/agents/voice/speech_handle.py'], reason: 'Adaptive interruption and speech-handle cancellation are useful; WebRTC is optional because a single-device loopback runtime does not require an RTC server.' },
  { id: 'LANGGRAPH', dir: 'langgraph', license: 'MIT', decision: 'REFERENCE_ONLY_EXISTING_GRAPH_AUTHORITY', seams: ['LICENSE', 'libs/langgraph/langgraph/graph', 'libs/langgraph/langgraph/pregel'], reason: 'StateGraph/interrupt mechanics are compatible, but Solomon already owns a typed TypeScript graph and must not split authority across runtimes.' },
  { id: 'GEODOT', dir: 'geodot-plugin', license: 'GPL-3.0', decision: 'PROCESS_OR_OPEN_FORMAT_BOUNDARY_ONLY', seams: ['LICENSE.md', 'src/geodata.h', 'src'], reason: 'Useful GDAL/Godot source reference; copyleft plugin is not embedded in the proprietary desktop bundle.' },
  { id: 'GEOPANDAS', dir: 'geopandas', license: 'BSD-3-Clause', decision: 'PYTHON_WORKER_CANDIDATE', seams: ['LICENSE.txt', 'geopandas/array.py', 'geopandas/geodataframe.py'], reason: 'Projected CRS and vector normalization fit the governed GIS worker.' },
  { id: 'SHAPELY', dir: 'shapely', license: 'BSD-3-Clause', decision: 'PYTHON_WORKER_CANDIDATE', seams: ['LICENSE.txt', 'shapely/geometry', 'shapely/ops.py'], reason: 'Geometry validation/manipulation fits the governed GIS worker.' },
  { id: 'LASPY', dir: 'laspy', license: 'BSD-3-Clause', decision: 'PYTHON_WORKER_CANDIDATE', seams: ['LICENSE.txt', 'laspy/header.py', 'laspy/lasdata.py'], reason: 'LAS/LAZ metadata and CRS parsing fit bounded LiDAR intake.' },
  { id: 'AUTOGEN', dir: 'autogen', license: 'MIT-CODE', decision: 'NO_RUNTIME_AUTHORITY', seams: ['LICENSE-CODE', 'python'], reason: 'General ReAct loops duplicate Solomon governance; bounded tool-worker ideas may be referenced but generated code never self-authorizes.' },
  { id: 'CREWAI', dir: 'crewai', license: 'MIT', decision: 'NO_RUNTIME_AUTHORITY', seams: ['LICENSE', 'lib/crewai/src/crewai'], reason: 'Multi-agent delegation is not a substitute for deterministic engine handoffs.' },
  { id: 'PIPER', dir: 'piper1-gpl', license: 'GPL-3.0', decision: 'NOT_EMBEDDED', seams: ['COPYING', 'src'], reason: 'Current upstream is GPL-3.0; Kokoro remains the embedded local voice.' },
  { id: 'ESPEAK_NG', dir: 'espeak-ng', license: 'GPL-3.0', decision: 'SEPARATE_PROCESS_FALLBACK_ONLY', seams: ['COPYING', 'src'], reason: 'Deterministic formant fallback is possible only across a reviewed process/license boundary.' },
  { id: 'THE_WELL', dir: 'the-well', license: 'BSD-3-Clause', decision: 'KNOWLEDGE_AND_PHYSICS_PRIOR', seams: ['LICENSE', 'the_well/data/datasets.py', 'datasets'], reason: 'Physics trajectories inform twins and questions but never prove a design-specific result.' },
  { id: 'QGIS', dir: 'QGIS', license: 'GPL-2.0', decision: 'PROCESS_AND_OPEN_FORMAT_BOUNDARY', seams: ['COPYING', 'src/core/providers/qgsproviderregistry.h', 'src/core/processing/qgsprocessingregistry.h'], reason: 'Full provider/processing source is available; Solomon invokes a separate installation or exchanges open formats.' },
];

function revision(dir) {
  try {
    const head = readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim();
    if (/^[a-f0-9]{40}$/i.test(head)) return head;
    const ref = /^ref:\s+(.+)$/.exec(head)?.[1];
    if (ref) return readFileSync(path.join(dir, '.git', ref), 'utf8').trim();
    const packed = readFileSync(path.join(dir, '.git', 'packed-refs'), 'utf8');
    return packed.split(/\r?\n/).find((line) => !line.startsWith('#') && !line.startsWith('^'))?.split(' ')[0] ?? null;
  } catch { return null; }
}

const inspections = tools.map((tool) => {
  const dir = path.join(upstreamRoot, tool.dir);
  const seams = tool.seams.map((seam) => ({ path: seam, present: existsSync(path.join(dir, seam)) }));
  return { ...tool, sourcePresent: existsSync(dir), revision: revision(dir), seams };
});
const failures = inspections.flatMap((entry) => [
  ...(!entry.sourcePresent ? [`${entry.id}:SOURCE_MISSING`] : []),
  ...entry.seams.filter((seam) => !seam.present).map((seam) => `${entry.id}:SEAM_MISSING:${seam.path}`),
  ...(!entry.revision ? [`${entry.id}:REVISION_MISSING`] : []),
]);
const report = {
  status: failures.length === 0 ? 'UPSTREAM_GRAPH_INTAKE_PASS' : 'UPSTREAM_GRAPH_INTAKE_BLOCKED',
  generatedAt: new Date().toISOString(), inspections, failures,
  graphPolicy: 'Upstream code can contribute bounded mechanics, never governance or execution authority.',
  digest: createHash('sha256').update(JSON.stringify(inspections)).digest('hex'),
};
mkdirSync(path.dirname(proofPath), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`${report.status} · ${inspections.length} source trees · ${failures.length} failures`);
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
