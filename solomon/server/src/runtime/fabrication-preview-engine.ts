import type { FabricationType } from '../storage/fabrication-sessions.js';
import { fabricationToolchainInventory } from './fabrication-toolchain.js';
import { getLocalAvailableEngineIds } from './engine-installation.js';

export type FabricationPreviewState =
  | 'PREVIEW_NOT_AVAILABLE'
  | 'PREVIEW_TEXT_ONLY'
  | 'PREVIEW_ESTIMATED_3D'
  | 'PREVIEW_CAD_GENERATED'
  | 'PREVIEW_RENDER_GENERATED'
  | 'PREVIEW_VALIDATED'
  | 'PREVIEW_UNSUPPORTED';

export type FabricationSpatialPreviewState =
  | 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED'
  | 'SPATIAL_PREVIEW_READY'
  | 'HAND_SENSOR_UNSUPPORTED'
  | 'VOICE_LOOP_READY'
  | 'INTERACTIVE_PREVIEW_SCAFFOLD'
  | 'CAD_ENGINE_MISSING'
  | 'CAD_ENGINE_READY'
  | 'RENDER_ENGINE_MISSING'
  | 'RENDER_ENGINE_READY'
  | 'ESTIMATED_CONCEPT_ONLY';

export type FabricationPreviewAdapterStatus =
  | 'ACTIVE_LOCAL'
  | 'SLOT_ONLY'
  | 'NOT_CONFIGURED'
  | 'BLOCKED';

export interface FabricationPreviewAdapterSlot {
  id: string;
  label: string;
  status: FabricationPreviewAdapterStatus;
  enabled: boolean;
  licenseVerified: boolean;
  notes: string;
}

export interface GovernedFabricationPreview {
  state: FabricationPreviewState;
  backendId: string;
  backendLabel: string;
  artifactKind: 'STATIC_SVG_CONCEPT' | 'TEXT_ONLY' | 'NONE';
  dataUrl: string | null;
  svgMarkup: string | null;
  previewArtifactPath?: string | null;
  previewHtmlPath?: string | null;
  disclosure: string;
  precisionClaim: 'NONE';
  manufacturingReady: false;
  externalProviderUsed: false;
  validationPerformed: string[];
  validationNotPerformed: string[];
  requiredSpecsForTrueCad: string[];
  missingPreviewEngine: boolean;
  missingCadEngine: boolean;
  holographicPreviewStatus: FabricationSpatialPreviewState;
  spatialPreviewStatus: FabricationSpatialPreviewState;
  interactionStatus: FabricationSpatialPreviewState;
  voiceFeedbackStatus: FabricationSpatialPreviewState;
  voiceFeedbackDisclosure: string;
  handSensorStatus: FabricationSpatialPreviewState;
  cadEngineStatus: FabricationSpatialPreviewState;
  renderEngineStatus: FabricationSpatialPreviewState;
  readinessState: FabricationSpatialPreviewState;
  missingHardware: string[];
  missingSpecs: string[];
  nextBuildStep: string;
  futureAdapterSlots: FabricationPreviewAdapterSlot[];
}

export const REQUIRED_SPECS_FOR_TRUE_CAD = [
  'dimensions',
  'tolerances',
  'materials',
  'ports',
  'screen size',
  'mounting points',
  'electronics',
  'fasteners',
];

export function fabricationPreviewAdapterSlots(): FabricationPreviewAdapterSlot[] {
  const installed = new Map(fabricationToolchainInventory().map((entry) => [entry.id, entry]));
  const engines = new Set(getLocalAvailableEngineIds());
  const available = (id: string) => installed.get(id as 'openscad' | 'freecad' | 'blender')?.state === 'AVAILABLE';
  const holdReason = (id: string, fallback: string) => installed.get(id as 'openscad' | 'freecad' | 'blender')?.reason ?? fallback;
  return [
  {
    id: 'blender-cli',
    label: 'Blender CLI',
    status: available('blender') ? 'ACTIVE_LOCAL' : 'NOT_CONFIGURED',
    enabled: available('blender'),
    licenseVerified: available('blender'),
    notes: available('blender') ? 'Local Blender executable resolved; bounded visual render adapter available.' : 'Blender executable not resolved.',
  },
  {
    id: 'openscad',
    label: 'OpenSCAD',
    status: available('openscad') ? 'ACTIVE_LOCAL' : 'NOT_CONFIGURED',
    enabled: available('openscad'),
    licenseVerified: available('openscad'),
    notes: available('openscad') ? 'Local OpenSCAD executable resolved; explicit-dimension enclosure adapter is active.' : 'OpenSCAD executable not resolved.',
  },
  {
    id: 'freecad',
    label: 'FreeCAD',
    status: available('freecad') ? 'ACTIVE_LOCAL' : 'NOT_CONFIGURED',
    enabled: available('freecad'),
    licenseVerified: available('freecad'),
    notes: available('freecad') ? 'Local FreeCAD command runtime resolved and passed its executable probe; engineering adapter foundation available.' : `FreeCAD is not operational: ${holdReason('freecad', 'command runtime not resolved')}`,
  },
  {
    id: 'gltf-obj-stl-viewer',
    label: 'GLTF / OBJ / STL viewer',
    status: engines.has('spatial.godot') || engines.has('titan.blender') || engines.has('spatial.babylon') ? 'ACTIVE_LOCAL' : 'NOT_CONFIGURED',
    enabled: engines.has('spatial.godot') || engines.has('titan.blender') || engines.has('spatial.babylon'),
    licenseVerified: engines.has('spatial.godot') || engines.has('titan.blender') || engines.has('spatial.babylon'),
    notes: 'Mesh viewing auto-routes through Godot, Blender, or Babylon according to the requested interaction.',
  },
  {
    id: 'video-world-model-provider',
    label: 'Video / world-model provider adapter',
    status: engines.has('video.ltx') || engines.has('video.cogvideox') || engines.has('video.animatediff-controlnet') ? 'ACTIVE_LOCAL' : 'NOT_CONFIGURED',
    enabled: engines.has('video.ltx') || engines.has('video.cogvideox') || engines.has('video.animatediff-controlnet'),
    licenseVerified: engines.has('video.ltx') || engines.has('video.cogvideox') || engines.has('video.animatediff-controlnet'),
    notes: 'Open-weights adapter source is installed; model acquisition and inference remain task/worker capability checks.',
  },
  ];
}

export const FABRICATION_PREVIEW_ADAPTER_SLOTS: FabricationPreviewAdapterSlot[] = fabricationPreviewAdapterSlots();

const MISSING_SPATIAL_HARDWARE = [
  'holographic projection chamber',
  'hand sensor/controller',
  'CAD engine',
  'measured render engine',
];

const NEXT_TRUE_CAD_BUILD_STEP =
  'Provide dimensions, tolerances, materials, ports, screen size, mounting points, electronics, and fasteners before CAD/render validation.';

const VOICE_FEEDBACK_DISCLOSURE =
  'Voice input can start a governed fabrication prompt; no continuous spatial voice feedback loop or machine-control loop is active.';

export function generateGovernedFabricationPreview(params: {
  concept: string;
  fabricationType: FabricationType;
  typeLabel: string;
  missingLabels: string[];
}): GovernedFabricationPreview {
  const concept = params.concept.trim();
  const slots = fabricationPreviewAdapterSlots();
  const cadReady = slots.some((slot) => (slot.id === 'openscad' || slot.id === 'freecad') && slot.enabled);
  const renderReady = slots.some((slot) => (slot.id === 'blender-cli' || slot.id === 'gltf-obj-stl-viewer') && slot.enabled);
  const runtimeMissingHardware = MISSING_SPATIAL_HARDWARE.filter((entry) => (
    !(entry === 'CAD engine' && cadReady) && !(entry === 'measured render engine' && renderReady)
  ));
  if (!concept) {
    return {
      state: 'PREVIEW_NOT_AVAILABLE',
      backendId: 'none',
      backendLabel: 'No preview backend',
      artifactKind: 'NONE',
      dataUrl: null,
      svgMarkup: null,
      previewArtifactPath: null,
      previewHtmlPath: null,
      disclosure: 'Preview not generated yet. Provide a fabrication concept to create an estimated visual concept.',
      precisionClaim: 'NONE',
      manufacturingReady: false,
      externalProviderUsed: false,
      validationPerformed: [],
      validationNotPerformed: [
        'estimated concept preview',
        'CAD generation',
        '3D render generation',
        'dimensional validation',
        'manufacturing readiness validation',
      ],
      requiredSpecsForTrueCad: REQUIRED_SPECS_FOR_TRUE_CAD,
      missingPreviewEngine: true,
      missingCadEngine: !cadReady,
      holographicPreviewStatus: 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED',
      spatialPreviewStatus: 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED',
      interactionStatus: 'INTERACTIVE_PREVIEW_SCAFFOLD',
      voiceFeedbackStatus: 'VOICE_LOOP_READY',
      voiceFeedbackDisclosure: VOICE_FEEDBACK_DISCLOSURE,
      handSensorStatus: 'HAND_SENSOR_UNSUPPORTED',
      cadEngineStatus: cadReady ? 'CAD_ENGINE_READY' : 'CAD_ENGINE_MISSING',
      renderEngineStatus: renderReady ? 'RENDER_ENGINE_READY' : 'RENDER_ENGINE_MISSING',
      readinessState: 'ESTIMATED_CONCEPT_ONLY',
      missingHardware: runtimeMissingHardware,
      missingSpecs: REQUIRED_SPECS_FOR_TRUE_CAD,
      nextBuildStep: NEXT_TRUE_CAD_BUILD_STEP,
      futureAdapterSlots: slots,
    };
  }

  const svgMarkup = buildStaticConceptSvg({
    concept,
    typeLabel: params.typeLabel,
    fabricationType: params.fabricationType,
    missingLabels: params.missingLabels,
  });

  return {
    state: 'PREVIEW_ESTIMATED_3D',
    backendId: 'static-svg-isometric-v1',
    backendLabel: 'Local static SVG concept preview',
    artifactKind: 'STATIC_SVG_CONCEPT',
    dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`,
    svgMarkup,
    previewArtifactPath: null,
    previewHtmlPath: null,
    disclosure: 'Estimated concept preview only. Not CAD. Not manufacturing-ready.',
    precisionClaim: 'NONE',
    manufacturingReady: false,
    externalProviderUsed: false,
    validationPerformed: [
      'local static SVG concept preview generated',
      'preview labeled as estimated visual concept only',
      'CAD precision and manufacturing-readiness claims withheld',
    ],
    validationNotPerformed: [
      'CAD model generation',
      '3D render generation',
      'dimensional validation',
      'tolerance validation',
      'material validation',
      'manufacturing readiness validation',
    ],
    requiredSpecsForTrueCad: REQUIRED_SPECS_FOR_TRUE_CAD,
    missingPreviewEngine: false,
    missingCadEngine: !cadReady,
    holographicPreviewStatus: 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED',
    spatialPreviewStatus: 'SPATIAL_PREVIEW_READY',
    interactionStatus: 'INTERACTIVE_PREVIEW_SCAFFOLD',
    voiceFeedbackStatus: 'VOICE_LOOP_READY',
    voiceFeedbackDisclosure: VOICE_FEEDBACK_DISCLOSURE,
    handSensorStatus: 'HAND_SENSOR_UNSUPPORTED',
    cadEngineStatus: cadReady ? 'CAD_ENGINE_READY' : 'CAD_ENGINE_MISSING',
    renderEngineStatus: renderReady ? 'RENDER_ENGINE_READY' : 'RENDER_ENGINE_MISSING',
    readinessState: 'ESTIMATED_CONCEPT_ONLY',
    missingHardware: runtimeMissingHardware,
    missingSpecs: params.missingLabels.length > 0 ? params.missingLabels : REQUIRED_SPECS_FOR_TRUE_CAD,
    nextBuildStep: NEXT_TRUE_CAD_BUILD_STEP,
    futureAdapterSlots: slots,
  };
}

function buildStaticConceptSvg(params: {
  concept: string;
  typeLabel: string;
  fabricationType: FabricationType;
  missingLabels: string[];
}): string {
  const title = escapeXml(shorten(params.concept, 64));
  const typeLabel = escapeXml(params.typeLabel || String(params.fabricationType || 'Fabrication concept'));
  const missing = params.missingLabels.length > 0
    ? escapeXml(`Missing specs: ${params.missingLabels.slice(0, 3).join(', ')}`)
    : 'Specs still need validation before CAD';
  const accent = colorForType(params.fabricationType);
  const textLines = wrapText(params.concept, 34, 3).map(escapeXml);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540" role="img" aria-label="Estimated fabrication concept preview">
  <rect width="960" height="540" fill="#0b0d13"/>
  <rect x="44" y="42" width="872" height="456" rx="18" fill="#10141f" stroke="#283044"/>
  <text x="74" y="86" fill="#f4efe6" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="26" font-weight="700">${title}</text>
  <text x="74" y="116" fill="#9da8ba" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14">${typeLabel}</text>
  <g transform="translate(240 290)">
    <polygon points="-128,-36 0,-104 128,-36 0,32" fill="${accent.top}" stroke="#d8dce8" stroke-opacity="0.18"/>
    <polygon points="-128,-36 0,32 0,140 -128,68" fill="${accent.left}" stroke="#d8dce8" stroke-opacity="0.14"/>
    <polygon points="128,-36 0,32 0,140 128,68" fill="${accent.right}" stroke="#d8dce8" stroke-opacity="0.14"/>
    <rect x="-50" y="-24" width="100" height="42" rx="10" fill="#111827" stroke="#f4efe6" stroke-opacity="0.22"/>
    <circle cx="-82" cy="52" r="12" fill="#0b0d13" stroke="#f4efe6" stroke-opacity="0.34"/>
    <circle cx="82" cy="52" r="12" fill="#0b0d13" stroke="#f4efe6" stroke-opacity="0.34"/>
    <line x1="-98" y1="84" x2="-42" y2="112" stroke="#f4efe6" stroke-opacity="0.22" stroke-width="4"/>
    <line x1="98" y1="84" x2="42" y2="112" stroke="#f4efe6" stroke-opacity="0.22" stroke-width="4"/>
  </g>
  <g transform="translate(520 184)">
    <rect x="0" y="0" width="320" height="176" rx="14" fill="#0c1018" stroke="#273149"/>
    <text x="22" y="36" fill="#f0c468" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700">Estimated Visual Concept Only</text>
    ${textLines.map((line, index) => `<text x="22" y="${72 + index * 25}" fill="#d7deeb" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="18">${line}</text>`).join('\n    ')}
  </g>
  <g transform="translate(520 392)">
    <rect x="0" y="0" width="320" height="66" rx="12" fill="#12141b" stroke="#463629"/>
    <text x="20" y="28" fill="#f4efe6" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="13">Not CAD. Not a measured render.</text>
    <text x="20" y="50" fill="#b7c0cf" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12">${missing}</text>
  </g>
</svg>`;
}

function colorForType(type: FabricationType): { top: string; left: string; right: string } {
  if (type === 'PCB_ELECTRONICS') return { top: '#224e43', left: '#18372f', right: '#2f6d5d' };
  if (type === 'MECHANICAL_PART') return { top: '#46566d', left: '#303c4d', right: '#5c718e' };
  if (type === 'TEXTILE_GARMENT') return { top: '#60446b', left: '#47324f', right: '#795686' };
  if (type === 'STRUCTURAL_FABRICATION') return { top: '#6a4c32', left: '#493622', right: '#876342' };
  return { top: '#4f5f78', left: '#343f52', right: '#71839f' };
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function shorten(value: unknown, maxLength: number): string {
  const normalized = String(value ?? '');
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3).trim()}...`;
}

function wrapText(value: unknown, maxChars: number, maxLines: number): string[] {
  const words = String(value ?? '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    } else {
      current = candidate;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === 0) lines.push('Concept preview');
  return lines;
}
