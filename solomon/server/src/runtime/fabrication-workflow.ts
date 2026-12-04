/**
 * Fabrication Beta Workflow — state machine, type classification, and output generation.
 *
 * Two fabrication intents are supported:
 *   PLAN_ONLY   — proceed to planning even without CAD/material files. Text, specs,
 *                 partial zips, and schematics are sufficient. Build-only artifacts
 *                 (machine programs, purchase-ready BOMs) stay gated.
 *   BUILD_READY — strict: requires every REQUIRED file type before planning advances.
 *                 Existing governed behaviour — used when the user is preparing to
 *                 manufacture, not to explore options.
 *
 * Safety-critical concepts (vehicles, aircraft, medical implants, pressure vessels,
 * structural load-bearing work) are forced to PLAN_ONLY until validated — build-ready
 * artifacts for these domains are always gated regardless of requested intent.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  FabricationExecutionBoundaryStatus,
  FabricationType,
  RequiredFile,
  FabricationOutput,
  FabricationIntent,
} from '../storage/fabrication-sessions.js';
import type { FileCatalogEntry } from '../storage/file-catalog.js';
import { getFabricationPreviewDir, safeTenantSegment } from '../utils/runtime-paths.js';
import {
  FABRICATION_PREVIEW_ADAPTER_SLOTS,
  generateGovernedFabricationPreview,
  REQUIRED_SPECS_FOR_TRUE_CAD,
} from './fabrication-preview-engine.js';
import { normalizeTenantId } from './tenant-context.js';

// ── Type classification ────────────────────────────────────────────────────────

const TYPE_KEYWORDS: Record<Exclude<FabricationType, 'GENERAL_MANUFACTURING'>, string[]> = {
  MECHANICAL_PART: [
    'cnc', 'machining', 'milling', 'turning', 'lathe', '3d print', 'fdm', 'sla',
    'stl', 'casting', 'forging', 'stamping', 'sheet metal', 'tolerance', 'drill',
    'bore', 'thread', 'part', 'component', 'billet', 'tool path',
  ],
  PCB_ELECTRONICS: [
    'pcb', 'circuit board', 'gerber', 'schematic', 'smd', 'brd', 'kicad', 'eagle',
    'altium', 'trace', 'via', 'reflow', 'solder', 'electronic', 'firmware', 'layer',
    'eda', 'bom', 'pick and place',
  ],
  TEXTILE_GARMENT: [
    'fabric', 'garment', 'sewing', 'textile', 'pattern', 'cut and sew', 'woven',
    'knit', 'stitch', 'apparel', 'clothing', 'shirt', 'jacket', 'pants', 'seam',
    'thread', 'trim', 'notions', 'gsm', 'grading',
  ],
  STRUCTURAL_FABRICATION: [
    'structural', 'steel', 'weld', 'beam', 'column', 'truss', 'frame', 'construction',
    'rebar', 'concrete', 'load bearing', 'section', 'i-beam', 'angle iron', 'fabricate',
    'erect', 'bolt', 'connection', 'baseplate',
  ],
};

/**
 * Keyword hit on WHOLE WORDS.
 *
 * This was `lower.includes(kw)`, and the word that names the whole engine is the
 * word that broke it: "fabricate" contains "fabric", so every spoken fabrication
 * request scored a point for TEXTILE. Measured — "fabricate an enclosure for the
 * sensor" classified as Textile / Garment Manufacturing and asked the operator
 * for a pattern file and a fabric BOM, while the same concept written as
 * "enclosure" classified as General Manufacturing. The single word an operator is
 * most likely to say was the one that misrouted them.
 *
 * Multi-word keywords ("cut and sew") are matched the same way; \b at each end
 * only requires the phrase to start and end on a word boundary.
 */
const keywordHit = (haystack: string, keyword: string): boolean => {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(haystack);
};

export function classifyFabricationType(concept: string): FabricationType {
  const lower = concept.toLowerCase();
  let bestType: FabricationType = 'GENERAL_MANUFACTURING';
  let bestScore = 0;

  for (const [type, keywords] of Object.entries(TYPE_KEYWORDS) as [FabricationType, string[]][]) {
    const score = keywords.filter((kw) => keywordHit(lower, kw)).length;
    if (score > bestScore) {
      bestScore = score;
      bestType  = type;
    }
  }

  return bestType;
}

export function getFabricationTypeLabel(type: FabricationType): string {
  const labels: Record<FabricationType, string> = {
    MECHANICAL_PART:          'Mechanical Part / Precision Machining',
    PCB_ELECTRONICS:          'PCB / Electronics Assembly',
    TEXTILE_GARMENT:          'Textile / Garment Manufacturing',
    STRUCTURAL_FABRICATION:   'Structural Fabrication / Metalwork',
    GENERAL_MANUFACTURING:    'General Manufacturing',
  };
  return labels[type];
}

// ── Required file definitions ──────────────────────────────────────────────────

const REQUIRED_FILES_MAP: Record<FabricationType, RequiredFile[]> = {
  MECHANICAL_PART: [
    {
      label:       'CAD / Geometry file',
      description: '3D model or 2D drawing defining the part geometry and tolerances',
      examples:    'STL, DXF, STEP, OBJ, STP, IGS',
      priority:    'REQUIRED',
    },
    {
      label:       'Material specification',
      description: 'Material grade, hardness, surface finish, and tolerance requirements',
      examples:    'PDF, DOCX, TXT',
      priority:    'REQUIRED',
    },
    {
      label:       'Production requirements',
      description: 'Quantity, delivery timeline, and quality/inspection standards',
      examples:    'CSV, XLSX, TXT, PDF',
      priority:    'RECOMMENDED',
    },
  ],
  PCB_ELECTRONICS: [
    {
      label:       'Gerber / PCB design file',
      description: 'Board layers, drill holes, copper pour, and solder mask definitions',
      examples:    'GBR, BRD, KiCad project (.kicad_pcb), Altium, ZIP of Gerbers',
      priority:    'REQUIRED',
    },
    {
      label:       'Bill of materials',
      description: 'Component list with manufacturer part numbers and designators',
      examples:    'CSV, XLSX',
      priority:    'REQUIRED',
    },
    {
      label:       'Schematic or netlist',
      description: 'Circuit diagram and net connectivity for verification',
      examples:    'PDF, SVG, SCH',
      priority:    'RECOMMENDED',
    },
  ],
  TEXTILE_GARMENT: [
    {
      label:       'Pattern or design file',
      description: 'Cut patterns, dimensions, seam allowances, and grain lines',
      examples:    'PDF, DXF, AI, SVG',
      priority:    'REQUIRED',
    },
    {
      label:       'Material and BOM',
      description: 'Fabric type, weight (GSM), care requirements, trim, and hardware',
      examples:    'CSV, XLSX, TXT, PDF',
      priority:    'REQUIRED',
    },
    {
      label:       'Size and quantity spec',
      description: 'Size run, colorway breakdown, and production quantities per SKU',
      examples:    'CSV, XLSX, TXT',
      priority:    'RECOMMENDED',
    },
  ],
  STRUCTURAL_FABRICATION: [
    {
      label:       'Structural drawing',
      description: 'Elevation, plan, and detail views with dimensions and weld callouts',
      examples:    'DXF, PDF, DWG',
      priority:    'REQUIRED',
    },
    {
      label:       'Material and section specification',
      description: 'Steel grade, section profiles, and weld procedure requirements',
      examples:    'PDF, XLSX, TXT',
      priority:    'REQUIRED',
    },
    {
      label:       'Load and compliance requirements',
      description: 'Design loads, applicable codes, and any required certifications',
      examples:    'PDF, TXT',
      priority:    'RECOMMENDED',
    },
  ],
  GENERAL_MANUFACTURING: [
    {
      label:       'Product design or specification',
      description: 'Primary design file or spec document defining what is to be manufactured',
      examples:    'PDF, DOCX, DXF, STL, CSV',
      priority:    'REQUIRED',
    },
    {
      label:       'Material requirements',
      description: 'Material types, grades, and any sourcing constraints',
      examples:    'CSV, XLSX, TXT, PDF',
      priority:    'REQUIRED',
    },
    {
      label:       'Production quantity and timeline',
      description: 'Production volume, delivery schedule, and quality standards',
      examples:    'TXT, XLSX, CSV',
      priority:    'RECOMMENDED',
    },
  ],
};

export function getRequiredFiles(type: FabricationType): RequiredFile[] {
  return REQUIRED_FILES_MAP[type];
}

// ── Intent + safety-critical classification ───────────────────────────────────

const PLAN_ONLY_SIGNALS = [
  'plan', 'planning', 'feasibility', 'explore', 'exploration', 'concept',
  'how would', 'how do i', 'how should', 'what would', 'would it take',
  'walk me through', 'advise', 'options for', 'approach to',
  'evaluate', 'assess', 'think about', 'help me design', 'help me plan',
  'scope out', 'back of the envelope', 'rough order', 'order of magnitude',
  'can we', 'should we', 'is it possible',
];

const BUILD_READY_SIGNALS = [
  'manufacture', 'produce', 'fabricate now', 'build now', 'run the job',
  'cut the parts', 'machine the parts', 'order the parts', 'purchase order',
  'release to production', 'release for manufacture', 'production run',
  'approved for build', 'ready to build', 'ready for production',
];

const SAFETY_CRITICAL_CATEGORIES: Record<string, string[]> = {
  VEHICLE: [
    'car', 'auto', 'automobile', 'truck', 'suv', 'van', 'motorcycle', 'motorbike',
    'bicycle frame', 'bike frame', 'scooter', 'e-bike', 'ebike',
    'trailer hitch', 'tow hitch', 'tow bar', 'roof rack', 'bull bar',
    'drivetrain', 'suspension', 'steering', 'brake', 'chassis', 'crumple',
    'seatbelt', 'airbag', 'rollcage', 'roll cage', 'crash',
  ],
  AIRCRAFT: [
    'aircraft', 'airplane', 'aeroplane', 'plane', 'helicopter', 'rotorcraft',
    'fuselage', 'wing spar', 'propeller', 'rotor blade', 'landing gear',
    'drone airframe', 'uav airframe', 'pressurised cabin', 'pressurized cabin',
  ],
  MEDICAL: [
    'implant', 'prosthetic', 'surgical', 'medical device', 'orthopedic',
    'orthopaedic', 'pacemaker', 'stent', 'catheter', 'dental implant',
    'in-vivo', 'biocompatible',
  ],
  PRESSURE: [
    'pressure vessel', 'boiler', 'gas cylinder', 'high-pressure', 'high pressure',
    'hydraulic cylinder', 'scuba tank', 'air tank',
  ],
  STRUCTURAL_LOAD: [
    'load-bearing', 'load bearing', 'structural beam', 'structural column',
    'bridge', 'scaffold', 'scaffolding', 'crane', 'hoist', 'lifting lug',
    'elevator shaft', 'load-rated',
  ],
  FIREARM: [
    'firearm', 'gun barrel', 'receiver', 'breech', 'chamber', 'silencer',
    'suppressor',
  ],
};

export interface SafetyClassification {
  safetyCritical: boolean;
  category:       string | null;
  matchedTerms:   string[];
}

export function detectSafetyCritical(concept: string): SafetyClassification {
  const lower = concept.toLowerCase();
  for (const [category, terms] of Object.entries(SAFETY_CRITICAL_CATEGORIES)) {
    const matched = terms.filter((term) => lower.includes(term));
    if (matched.length > 0) {
      return { safetyCritical: true, category, matchedTerms: matched };
    }
  }
  return { safetyCritical: false, category: null, matchedTerms: [] };
}

/**
 * Determine the fabrication intent.
 *   - If `explicitIntent` is provided by the caller, it is respected — except for
 *     safety-critical concepts, which are always forced to PLAN_ONLY.
 *   - Otherwise classify from concept language: BUILD signals → BUILD_READY,
 *     PLAN signals → PLAN_ONLY, default → BUILD_READY (preserves prior behaviour
 *     and governance posture — don't build without files).
 */
export function classifyFabricationIntent(
  concept: string,
  explicitIntent?: FabricationIntent,
): { intent: FabricationIntent; reason: string } {
  const safety = detectSafetyCritical(concept);
  if (safety.safetyCritical) {
    return {
      intent: 'PLAN_ONLY',
      reason: `Safety-critical domain (${safety.category}: ${safety.matchedTerms.join(', ')}) — build-ready artifacts require validation`,
    };
  }

  if (explicitIntent === 'PLAN_ONLY' || explicitIntent === 'BUILD_READY') {
    return { intent: explicitIntent, reason: `Explicit intent=${explicitIntent}` };
  }

  const lower = concept.toLowerCase();
  const hasBuildSignal = BUILD_READY_SIGNALS.some((s) => lower.includes(s));
  if (hasBuildSignal) {
    return { intent: 'BUILD_READY', reason: 'Build-signal language detected in concept' };
  }
  const hasPlanSignal = PLAN_ONLY_SIGNALS.some((s) => lower.includes(s));
  if (hasPlanSignal) {
    return { intent: 'PLAN_ONLY', reason: 'Plan-signal language detected in concept' };
  }

  return { intent: 'BUILD_READY', reason: 'Default — no explicit planning language; strict file requirements apply' };
}

// ── File sufficiency check ─────────────────────────────────────────────────────

export interface FileSufficiencyResult {
  sufficient:        boolean;
  missingLabels:     string[];
  presentCount:      number;
  requiredCount:     number;
  planningPossible:  boolean;
  buildReady:        boolean;
}

interface RequirementMatchRule {
  extensions: string[];
  keywords: string[];
  allowFabricationGeometry?: boolean;
}

const REQUIREMENT_RULES: Partial<Record<RequiredFile['label'], RequirementMatchRule>> = {
  'CAD / Geometry file': {
    extensions: ['stl', 'step', 'stp', 'obj', 'dxf', 'igs', 'iges'],
    keywords: ['cad', 'geometry', 'model', 'drawing', 'part'],
    allowFabricationGeometry: true,
  },
  'Material specification': {
    extensions: ['pdf', 'docx', 'txt', 'md', 'json', 'yaml', 'yml'],
    keywords: ['material', 'spec', 'finish', 'tolerance', 'hardness'],
  },
  'Production requirements': {
    extensions: ['csv', 'xlsx', 'xls', 'txt', 'pdf', 'json', 'md'],
    keywords: ['production', 'quantity', 'timeline', 'inspection', 'requirements'],
  },
  'Gerber / PCB design file': {
    extensions: ['gbr', 'brd', 'kicad_pcb', 'zip'],
    keywords: ['gerber', 'pcb', 'board', 'kicad', 'altium'],
  },
  'Bill of materials': {
    extensions: ['csv', 'xlsx', 'xls', 'json'],
    keywords: ['bom', 'bill', 'materials', 'components', 'parts'],
  },
  'Schematic or netlist': {
    extensions: ['pdf', 'svg', 'sch', 'net'],
    keywords: ['schematic', 'netlist', 'circuit'],
  },
  'Pattern or design file': {
    extensions: ['pdf', 'dxf', 'ai', 'svg'],
    keywords: ['pattern', 'garment', 'design', 'cut'],
  },
  'Material and BOM': {
    extensions: ['csv', 'xlsx', 'xls', 'txt', 'pdf', 'json'],
    keywords: ['bom', 'material', 'trim', 'fabric', 'hardware'],
  },
  'Size and quantity spec': {
    extensions: ['csv', 'xlsx', 'xls', 'txt', 'json'],
    keywords: ['size', 'quantity', 'qty', 'sku', 'colorway'],
  },
  'Structural drawing': {
    extensions: ['dxf', 'pdf', 'dwg'],
    keywords: ['structural', 'drawing', 'elevation', 'plan', 'detail'],
    allowFabricationGeometry: true,
  },
  'Material and section specification': {
    extensions: ['pdf', 'xlsx', 'xls', 'txt', 'json'],
    keywords: ['material', 'section', 'spec', 'weld', 'grade'],
  },
  'Load and compliance requirements': {
    extensions: ['pdf', 'txt', 'docx', 'md'],
    keywords: ['load', 'compliance', 'code', 'certification', 'requirement'],
  },
  'Product design or specification': {
    extensions: ['pdf', 'docx', 'dxf', 'stl', 'csv', 'txt', 'md', 'json'],
    keywords: ['design', 'spec', 'product'],
    allowFabricationGeometry: true,
  },
  'Material requirements': {
    extensions: ['csv', 'xlsx', 'xls', 'txt', 'pdf', 'json'],
    keywords: ['material', 'requirements', 'constraint'],
  },
  'Production quantity and timeline': {
    extensions: ['txt', 'xlsx', 'xls', 'csv', 'json'],
    keywords: ['quantity', 'timeline', 'schedule', 'delivery', 'volume'],
  },
};

function fallbackKeywords(label: string): string[] {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 4);
}

function matchesRequiredFile(req: RequiredFile, file: FileCatalogEntry): boolean {
  const rule = REQUIREMENT_RULES[req.label] ?? {
    extensions: req.examples.toLowerCase().split(',').map((value) => value.trim().replace(/[^a-z0-9_.-]/g, '')).filter(Boolean),
    keywords: fallbackKeywords(req.label),
  };
  const ext = file.extension.toLowerCase().replace(/^\./, '');
  const lowerFilename = file.filename.toLowerCase();
  const byExtension = rule.extensions.some((candidate) => {
    const clean = candidate.replace(/^\./, '');
    return clean.length > 0 && (ext === clean || lowerFilename.includes(clean));
  });
  const byKeyword = rule.keywords.some((keyword) => lowerFilename.includes(keyword));
  const byGeometry = rule.allowFabricationGeometry === true && file.structuredMetadata?.['fabricationRelevant'] === true;
  return byExtension || byKeyword || byGeometry;
}

/**
 * Checks whether the uploaded files are sufficient to begin planning.
 *
 * BUILD_READY:
 *   - 0 usable files → FILES_AWAITED (ask for all required files)
 *   - missing any REQUIRED file → FILES_AWAITED
 *   - all REQUIRED present → PLANNING_READY
 *
 * PLAN_ONLY:
 *   - any usable text/spec/schematic/partial zip is enough to plan
 *   - missing REQUIRED files are recorded as gaps but do not block planning
 *   - zero usable files still blocks (nothing at all to plan from — caller
 *     must provide at least a concept, which routes through this with empty
 *     uploads — note planningPossible stays true so the route can still
 *     proceed on concept text alone)
 *
 * "Usable" = EXTRACTED or PARTIALLY_EXTRACTED.
 */
export function checkFileSufficiency(
  requiredFiles:  RequiredFile[],
  uploadedFiles:  FileCatalogEntry[],
  intent:         FabricationIntent = 'BUILD_READY',
): FileSufficiencyResult {
  const required  = requiredFiles.filter((f) => f.priority === 'REQUIRED');
  const usable    = uploadedFiles.filter(
    (f) => f.ingestionStatus === 'EXTRACTED' || f.ingestionStatus === 'PARTIALLY_EXTRACTED',
  );

  const missingLabels: string[] = [];

  for (const req of required) {
    const hasMatch = usable.some((uf) => matchesRequiredFile(req, uf));
    if (!hasMatch) missingLabels.push(req.label);
  }

  const buildReady       = usable.length >= 1 && missingLabels.length === 0;
  const planningPossible = intent === 'PLAN_ONLY' ? true : buildReady;
  const sufficient       = intent === 'PLAN_ONLY' ? planningPossible : buildReady;

  return {
    sufficient,
    missingLabels,
    presentCount:     usable.length,
    requiredCount:    required.length,
    planningPossible,
    buildReady,
  };
}

// ── Assessment notes ───────────────────────────────────────────────────────────

export function buildAssessmentNotes(
  concept:        string,
  type:           FabricationType,
  uploadedFiles:  FileCatalogEntry[],
  sufficiency:    FileSufficiencyResult,
  intent:         FabricationIntent = 'BUILD_READY',
  safety?:        SafetyClassification,
): string {
  const lines: string[] = [];
  lines.push(`Fabrication type classified as: ${getFabricationTypeLabel(type)}`);
  lines.push(`Session intent: ${intent}`);
  if (safety?.safetyCritical) {
    lines.push(`Safety-critical domain detected: ${safety.category} (${safety.matchedTerms.join(', ')}) — build artifacts gated`);
  }
  lines.push(`Files provided: ${uploadedFiles.length} (${sufficiency.presentCount} usable for analysis)`);

  if (sufficiency.missingLabels.length > 0) {
    const posture = intent === 'PLAN_ONLY'
      ? 'Planning proceeds without them; build artifacts stay gated.'
      : 'Outputs will note gaps where source data is absent.';
    lines.push(`Missing required file types: ${sufficiency.missingLabels.join(', ')}`);
    lines.push(posture);
  } else {
    lines.push('All required file types present — full plan generation enabled.');
  }

  const hasGeometry = uploadedFiles.some((f) => f.structuredMetadata?.['fabricationRelevant'] === true);
  if (hasGeometry) lines.push('Fabrication geometry file(s) detected — dimensional metadata available.');

  return lines.join('\n');
}

// ── Output generation ──────────────────────────────────────────────────────────

interface OutputContext {
  concept:          string;
  type:             FabricationType;
  typeLabel:        string;
  uploadedFiles:    FileCatalogEntry[];
  missingLabels:    string[];
  marketApproved:   boolean | null;
  sessionId:        string;
  intent:           FabricationIntent;
  safetyCritical:   boolean;
  safetyCategory:   string | null;
}

function buildGatedStub(ctx: OutputContext, artifactName: string): string {
  const reasons: string[] = [];
  if (ctx.intent === 'PLAN_ONLY') reasons.push('session intent is PLAN_ONLY — execution artifacts are withheld until BUILD_READY validation');
  if (ctx.safetyCritical) reasons.push(`concept is safety-critical (${ctx.safetyCategory}) — build-ready artifacts require engineering sign-off`);
  if (ctx.missingLabels.length > 0) reasons.push(`required inputs still missing: ${ctx.missingLabels.join(', ')}`);

  return [
    '; Solomon Fabrication Edition — BUILD-GATED ARTIFACT',
    `; Session: ${ctx.sessionId}`,
    `; Artifact: ${artifactName}`,
    `; Type: ${ctx.typeLabel}`,
    `; Generated: ${new Date().toISOString()}`,
    ';',
    '; This artifact is intentionally not generated. Reasons:',
    ...reasons.map((r) => `;   - ${r}`),
    ';',
    '; To unlock, re-submit the session with intent=BUILD_READY, upload the',
    '; missing required files, and (for safety-critical domains) obtain',
    '; engineering validation before re-running execution.',
  ].join('\n');
}

function fileList(files: FileCatalogEntry[]): string {
  if (files.length === 0) return '_No files provided._';
  return files.map((f) => `- **${f.filename}** (${f.ingestionStatus})`).join('\n');
}

function missingNote(label: string): string {
  return `_[DATA MISSING: No ${label} provided — value cannot be determined from available files]_`;
}

function extractTextFragment(files: FileCatalogEntry[]): string {
  const extracted = files.filter((f) => f.ingestionStatus === 'EXTRACTED' && f.extractedText);
  if (extracted.length === 0) return '';
  const first = extracted[0]!;
  const snippet = first.extractedText!.slice(0, 800).trim();
  return `\n\n**Excerpt from ${first.filename}:**\n\`\`\`\n${snippet}${first.extractedText!.length > 800 ? '\n...(truncated)' : ''}\n\`\`\``;
}

function generateFabricationPlan(ctx: OutputContext): string {
  const { concept, typeLabel, uploadedFiles, missingLabels, sessionId } = ctx;
  const textExtract = extractTextFragment(uploadedFiles);
  const geomFiles   = uploadedFiles.filter((f) => f.structuredMetadata?.['fabricationRelevant'] === true);

  const geomSection = geomFiles.length > 0
    ? geomFiles.map((f) => {
        const m = f.structuredMetadata ?? {};
        const dims: string[] = [];
        if (typeof m['triangleCount'] === 'number') dims.push(`${(m['triangleCount'] as number).toLocaleString()} triangles`);
        if (typeof m['vertexCount']   === 'number') dims.push(`${(m['vertexCount']   as number).toLocaleString()} vertices`);
        if (typeof m['faceCount']     === 'number') dims.push(`${(m['faceCount']     as number).toLocaleString()} faces`);
        if (typeof m['entityCount']   === 'number') dims.push(`${(m['entityCount']   as number).toLocaleString()} DXF entities`);
        return `- **${f.filename}**: ${dims.join(', ') || 'geometry file (metadata extracted)'}`;
      }).join('\n')
    : '_No geometry files provided._';

  return `# Fabrication Plan
> **[BETA FEATURE]** This plan is generated from uploaded files. Where source data is absent, gaps are explicitly marked.

**Session ID:** \`${sessionId}\`
**Generated:** ${new Date().toISOString()}

---

## 1. Concept Summary
${concept}

## 2. Fabrication Classification
**Type:** ${typeLabel}

## 3. Source Files
${fileList(uploadedFiles)}
${textExtract}

## 4. Geometry / Design Data
${geomSection}

## 5. Missing Information
${missingLabels.length > 0
    ? missingLabels.map((l) => `- ${missingNote(l)}`).join('\n')
    : '_No critical information gaps identified._'}

## 6. Recommended Process Steps
1. Confirm all required files are present and reviewed
2. Validate geometry/design files against production requirements
3. Source materials per the sourcing matrix
4. Identify qualified fabrication vendors or in-house capabilities
5. Create and approve the production run schedule
6. Execute quality inspection against specification
7. Record outcomes and close the fabrication record

## 7. Open Questions
${missingLabels.length > 0
    ? missingLabels.map((l) => `- What is the ${l}?`).join('\n')
    : '_All primary planning inputs accounted for._'}

---
_This document was generated by Solomon Fabrication Beta (BETA). Review all outputs before operational use._
`;
}

function generateBOM(ctx: OutputContext): string {
  const { typeLabel, uploadedFiles, missingLabels } = ctx;

  const csvFiles = uploadedFiles.filter(
    (f) => (f.extension === '.csv' || f.extension === '.xlsx') && f.ingestionStatus === 'EXTRACTED',
  );
  const hasBOMFile = csvFiles.length > 0 || missingLabels.every((l) => !l.toLowerCase().includes('bom') && !l.toLowerCase().includes('material'));

  const bomContent = hasBOMFile && csvFiles.length > 0
    ? csvFiles[0]!.extractedText?.slice(0, 2000) ?? '_Extracted content unavailable_'
    : missingNote('Bill of Materials — no CSV/XLSX file with component or material data was extracted');

  return `# Bill of Materials (BOM)
> **[BETA FEATURE]** Derived from uploaded files. ${csvFiles.length > 0 ? `Source: ${csvFiles[0]!.filename}` : 'No BOM source file detected.'}

**Fabrication Type:** ${typeLabel}
**Generated:** ${new Date().toISOString()}

---

## BOM Data
${hasBOMFile && csvFiles.length > 0
    ? `\`\`\`csv\n${bomContent}\n\`\`\``
    : bomContent}

## Notes
- Review quantities against production run size
- Confirm material grades match specification
- Verify all part numbers against supplier catalogs before ordering
${missingLabels.includes('Bill of materials') || missingLabels.includes('Material and BOM')
    ? '\n> **Gap:** No BOM file was uploaded. Upload a CSV or XLSX with component/material data to populate this section.'
    : ''}

---
_Solomon Fabrication Beta (BETA)_
`;
}

function generateSourcingMatrix(ctx: OutputContext): string {
  const { typeLabel, missingLabels } = ctx;

  return `# Sourcing Matrix
> **[BETA FEATURE]** Template — populate with actual supplier data.

**Fabrication Type:** ${typeLabel}
**Generated:** ${new Date().toISOString()}

---

| Item | Specification | Quantity | Preferred Supplier | Lead Time | Unit Cost | Total Cost | Notes |
|------|--------------|----------|--------------------|-----------|-----------|------------|-------|
${missingLabels.includes('Material specification') || missingLabels.includes('Material and BOM')
    ? '| _[Material spec missing]_ | — | — | — | — | — | — | Upload material spec to populate |'
    : '| _(Derived from BOM — see bom.md)_ | — | — | — | — | — | — | Complete from supplier quotes |'}

## Instructions
1. Populate each row from BOM and material specification
2. Obtain 2–3 quotes per item where cost is significant
3. Confirm lead times fit production schedule
4. Flag any single-source items as procurement risks

${missingLabels.length > 0 ? `## Missing Data Required\n${missingLabels.map((l) => `- ${l}`).join('\n')}` : ''}

---
_Solomon Fabrication Beta (BETA) — do not use for purchase orders without operator review_
`;
}

function generateRiskRegister(ctx: OutputContext): string {
  const { typeLabel, missingLabels, uploadedFiles } = ctx;

  const fileRisks = missingLabels.map((l) => ({
    risk:     `Missing ${l}`,
    severity: 'HIGH',
    impact:   'Plan may be incomplete or incorrect without this input',
    control:  `Upload ${l} and regenerate`,
  }));

  const standardRisks: { risk: string; severity: string; impact: string; control: string }[] = [
    { risk: 'Supplier lead time overrun',   severity: 'MEDIUM', impact: 'Delivery delay',             control: 'Qualify 2+ suppliers per critical item' },
    { risk: 'Specification change',         severity: 'MEDIUM', impact: 'Rework and scrap cost',       control: 'Lock design revision before production start' },
    { risk: 'Quality non-conformance',      severity: 'HIGH',   impact: 'Reject and re-make cost',     control: 'Inspection plan at incoming and in-process stages' },
    { risk: 'Material unavailability',      severity: 'MEDIUM', impact: 'Production stoppage',         control: 'Safety stock or approved substitutes pre-qualified' },
    { risk: 'Capacity / scheduling risk',   severity: 'LOW',    impact: 'Delay if demand spike',       control: 'Confirm vendor capacity allocation in advance' },
  ];

  const allRisks = [...fileRisks, ...standardRisks];

  const rows = allRisks.map((r) =>
    `| ${r.risk} | ${r.severity} | ${r.impact} | ${r.control} |`,
  ).join('\n');

  return `# Risk Register
> **[BETA FEATURE]** Pre-populated with known planning risks. Add project-specific risks before use.

**Fabrication Type:** ${typeLabel}
**Files Analysed:** ${uploadedFiles.length}
**Generated:** ${new Date().toISOString()}

---

| Risk | Severity | Impact | Control |
|------|----------|--------|---------|
${rows}

## Risk Summary
- **HIGH** risks require action before production commences
- **MEDIUM** risks require mitigation plan documented
- **LOW** risks require monitoring only

---
_Solomon Fabrication Beta (BETA)_
`;
}

function generateReadinessReport(ctx: OutputContext): string {
  const { concept, typeLabel, uploadedFiles, missingLabels, marketApproved, sessionId } = ctx;

  const fileScore   = Math.min(uploadedFiles.length / 2, 1.0);
  const missingPct  = missingLabels.length === 0 ? 1.0 : 1.0 - (missingLabels.length * 0.3);
  const overallPct  = Math.max(0, Math.round((fileScore * 0.5 + missingPct * 0.5) * 100));

  const rag = overallPct >= 70 ? '🟢 GREEN' : overallPct >= 40 ? '🟡 AMBER' : '🔴 RED';

  const checks = [
    { item: 'Files uploaded',                  pass: uploadedFiles.length >= 1,      note: `${uploadedFiles.length} file(s)` },
    { item: 'Required files present',          pass: missingLabels.length === 0,     note: missingLabels.length > 0 ? `Missing: ${missingLabels.join(', ')}` : 'All present' },
    { item: 'Market data decision made',       pass: marketApproved !== null,        note: marketApproved === true ? 'Approved' : marketApproved === false ? 'Skipped' : 'Pending' },
    { item: 'Geometry/design data present',   pass: uploadedFiles.some((f) => f.structuredMetadata?.['fabricationRelevant'] === true), note: '' },
    { item: 'Text specification available',   pass: uploadedFiles.some((f) => f.ingestionStatus === 'EXTRACTED'), note: '' },
  ];

  const checkRows = checks.map((c) => `| ${c.pass ? '✅' : '❌'} | ${c.item} | ${c.note} |`).join('\n');

  return `# Readiness Report
> **[BETA FEATURE]** Automated readiness scoring from available inputs.

**Session:** \`${sessionId}\`
**Fabrication Type:** ${typeLabel}
**Generated:** ${new Date().toISOString()}

---

## Overall Readiness: ${rag} (${overallPct}%)

## Concept
${concept}

## Readiness Checks
| Status | Check | Notes |
|--------|-------|-------|
${checkRows}

## Interpretation
- **GREEN (70%+):** Sufficient information to proceed to vendor quoting or production planning
- **AMBER (40–69%):** Key gaps exist — review missing inputs before committing resources
- **RED (<40%):** Critical information missing — do not proceed without operator review

## Recommended Next Steps
${missingLabels.length > 0
    ? `1. Upload missing files: ${missingLabels.join(', ')}\n2. Re-run fabrication session after uploads\n3. Obtain vendor quotes once readiness reaches GREEN`
    : `1. Review fabrication_plan.md and BOM\n2. Complete sourcing_matrix with supplier data\n3. Obtain vendor quotes\n4. Schedule production run`}

---
_Solomon Fabrication Beta (BETA) — this report does not substitute for professional engineering review_
`;
}

function generateFabricationProgramStub(ctx: OutputContext): string {
  if (ctx.intent === 'PLAN_ONLY' || ctx.safetyCritical || ctx.missingLabels.length > 0) {
    return buildGatedStub(ctx, 'fabrication_program_stub');
  }
  const header = [
    '; Solomon Fabrication Edition',
    '; Governed fabrication program stub',
    `; Session: ${ctx.sessionId}`,
    `; Type: ${ctx.typeLabel}`,
    `; Generated: ${new Date().toISOString()}`,
    '; Review geometry, tooling, and safety gates before machine execution.',
  ];

  if (ctx.type === 'MECHANICAL_PART') {
    return [
      ...header,
      'G21 ; metric units',
      'G90 ; absolute positioning',
      'M03 S12000 ; spindle on',
      'G00 X0 Y0 Z5',
      '; HOLD: import verified toolpath from approved geometry before release',
      'M05',
      'M30',
    ].join('\n');
  }

  if (ctx.type === 'PCB_ELECTRONICS') {
    return [
      ...header,
      '; PICK_AND_PLACE_PROGRAM',
      'UNITS=MM',
      'PANEL_ORIGIN=0,0',
      '; HOLD: populate component placements from approved BOM and board files before release',
      'END_PROGRAM',
    ].join('\n');
  }

  if (ctx.type === 'TEXTILE_GARMENT') {
    return [
      ...header,
      '# Solomon governed cut/sew stub',
      'LAYOUT_MODE=ROLL',
      'UNITS=MM',
      'CUT_SEQUENCE=VERIFY_PATTERN_THEN_CUT',
      '# HOLD: inject graded marker coordinates from approved pattern files before release',
      'END_LAYOUT',
    ].join('\n');
  }

  if (ctx.type === 'STRUCTURAL_FABRICATION') {
    return [
      ...header,
      '# Solomon governed fabrication sequence stub',
      'STEP 1: VERIFY_SECTION_STOCK',
      'STEP 2: VERIFY_CUT_LENGTHS',
      'STEP 3: VERIFY_WELD_PROCEDURE',
      'STEP 4: HOLD_FOR_INSPECTION',
      '# HOLD: attach approved cut list and weld map before release',
      'END_SEQUENCE',
    ].join('\n');
  }

  return [
    ...header,
    '# Solomon governed manufacturing stub',
    'STEP 1: VERIFY_APPROVED_INPUTS',
    'STEP 2: LOAD_TOOLING_AND_FIXTURES',
    'STEP 3: EXECUTE_OPERATOR_REVIEWED_SEQUENCE',
    'STEP 4: HOLD_FOR_QA',
    'END_SEQUENCE',
  ].join('\n');
}

function generateMissingInputs(missingLabels: string[], concept: string): string | null {
  if (missingLabels.length === 0) return null;

  return `# Missing Inputs
> This document lists information that could not be derived from uploaded files.
> Upload the items below and re-run the fabrication session to improve plan quality.

**Concept:** ${concept}
**Generated:** ${new Date().toISOString()}

---

## Required — Must Be Provided
${missingLabels.map((l) => `### ${l}\n- Upload file(s) containing this information\n- Accepted formats noted in the required files list\n`).join('\n')}

## Impact of Missing Inputs
Each missing input above reduces plan accuracy. BOM, sourcing matrix, and risk register
entries related to these items are marked as gaps and cannot be populated until files are provided.

---
_Solomon Fabrication Beta (BETA)_
`;
}

function saveEstimatedPreviewArtifacts(params: {
  tenantId: string;
  sessionId: string;
  svgMarkup: string | null;
}): { saved: boolean; svgPath: string | null; htmlPath: string | null } {
  if (!params.svgMarkup) {
    return { saved: false, svgPath: null, htmlPath: null };
  }

  const safeTenant = safeTenantSegment(normalizeTenantId(params.tenantId), 'default', 80);
  const safeSession = safeTenantSegment(params.sessionId, 'session', 120);
  const previewDir = join(getFabricationPreviewDir(), safeTenant, safeSession);
  mkdirSync(previewDir, { recursive: true });

  const svgPath = join(previewDir, 'estimated-concept-preview.svg');
  const htmlPath = join(previewDir, 'estimated-concept-preview.html');
  writeFileSync(svgPath, params.svgMarkup, 'utf8');
  writeFileSync(
    htmlPath,
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Solomon Estimated Fabrication Preview</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0d13; }
    .notice { max-width: 960px; color: #f4efe6; font-family: Segoe UI, Arial, sans-serif; padding: 16px 24px; }
    .notice strong { color: #f0c468; }
    img { max-width: min(960px, calc(100vw - 32px)); width: 100%; height: auto; display: block; }
  </style>
</head>
<body>
  <main>
    <div class="notice"><strong>Estimated visual concept only.</strong> Not CAD. Not rendered. Not manufacturing-ready.</div>
    <img src="./estimated-concept-preview.svg" alt="Estimated fabrication concept preview" />
  </main>
</body>
</html>
`,
    'utf8',
  );

  return {
    saved: existsSync(svgPath) && existsSync(htmlPath),
    svgPath,
    htmlPath,
  };
}

function buildExecutionBoundary(ctx: OutputContext): FabricationOutput['executionBoundary'] {
  const missingMachines = [
    'verified fabrication machine profile',
    'CAD/CAM adapter proof',
    'machine/toolpath validation',
    'operator safety interlock proof',
  ];
  const missingResources = [
    ...ctx.missingLabels,
    ...(ctx.safetyCritical ? ['engineering validation for safety-critical domain'] : []),
  ];
  const status: FabricationExecutionBoundaryStatus =
    ctx.intent === 'PLAN_ONLY' || ctx.safetyCritical
      ? 'PLANNING_ONLY'
      : 'EXECUTION_BLOCKED';

  return {
    status,
    physicalExecutionClaimed: false,
    uploadedContextIngested: ctx.uploadedFiles.length > 0,
    bomReported: true,
    resourceRequirementsReported: true,
    machineRequirementsReported: true,
    missingResources,
    missingMachines,
    requiredProofForExecution: [
      'verified CAD or manufacturing artifact hash',
      'validated BOM with quantities, material grades, and supplier assumptions',
      'machine profile with permitted process, safety envelope, and operator approval',
      'toolpath or fabrication-program validation proof',
      'explicit high-risk execution approval for any physical action',
    ],
    disclosure: status === 'PLANNING_ONLY'
      ? 'Fabrication output is planning-only. Solomon did not claim physical execution readiness or machine control.'
      : 'Fabrication execution is blocked because no verified CAD/CAM artifact, machine profile, or toolpath validation proof exists.',
  };
}

// ── Public output generator ────────────────────────────────────────────────────

export function generateFabricationOutputs(params: {
  tenantId?:       string;
  concept:        string;
  type:           FabricationType;
  uploadedFiles:  FileCatalogEntry[];
  missingLabels:  string[];
  marketApproved: boolean | null;
  sessionId:      string;
  intent?:        FabricationIntent;
  safetyCritical?: boolean;
  safetyCategory?: string | null;
}): FabricationOutput {
  const ctx: OutputContext = {
    ...params,
    typeLabel: getFabricationTypeLabel(params.type),
    intent:         params.intent ?? 'BUILD_READY',
    safetyCritical: params.safetyCritical ?? false,
    safetyCategory: params.safetyCategory ?? null,
  };
  const conceptPreview = generateGovernedFabricationPreview({
    concept: params.concept,
    fabricationType: params.type,
    typeLabel: ctx.typeLabel,
    missingLabels: params.missingLabels,
  });
  const previewArtifacts = saveEstimatedPreviewArtifacts({
    tenantId: normalizeTenantId(params.tenantId),
    sessionId: params.sessionId,
    svgMarkup: conceptPreview.svgMarkup,
  });
  const executionBoundary = buildExecutionBoundary(ctx);
  const conceptPreviewWithArtifacts = {
    ...conceptPreview,
    previewArtifactPath: previewArtifacts.svgPath,
    previewHtmlPath: previewArtifacts.htmlPath,
  };

  return {
    fabrication_plan: generateFabricationPlan(ctx),
    bom:              generateBOM(ctx),
    sourcing_matrix:  generateSourcingMatrix(ctx),
    risk_register:    generateRiskRegister(ctx),
    readiness_report: generateReadinessReport(ctx),
    fabrication_program_stub: generateFabricationProgramStub(ctx),
    previewStatus:    conceptPreview.state,
    conceptPreview:   conceptPreviewWithArtifacts,
    cadStatus:        'MISSING_CAD_ENGINE',
    renderStatus:     'NOT_GENERATED',
    holographicPreviewStatus: conceptPreviewWithArtifacts.holographicPreviewStatus,
    spatialPreviewStatus: conceptPreviewWithArtifacts.spatialPreviewStatus,
    interactionStatus: conceptPreviewWithArtifacts.interactionStatus,
    voiceFeedbackStatus: conceptPreviewWithArtifacts.voiceFeedbackStatus,
    voiceFeedbackDisclosure: conceptPreviewWithArtifacts.voiceFeedbackDisclosure,
    handSensorStatus: conceptPreviewWithArtifacts.handSensorStatus,
    cadEngineStatus: conceptPreviewWithArtifacts.cadEngineStatus,
    renderEngineStatus: conceptPreviewWithArtifacts.renderEngineStatus,
    readinessState: conceptPreviewWithArtifacts.readinessState,
    missingHardware: conceptPreviewWithArtifacts.missingHardware,
    missingSpecs: conceptPreviewWithArtifacts.missingSpecs,
    nextBuildStep: conceptPreviewWithArtifacts.nextBuildStep,
    artifactProof: {
      verifiedArtifactExists: false,
      artifactPaths: [],
      validationPerformed: [
        'planning documents generated',
        'missing inputs recorded',
        'safety and intent gates applied',
        ...(previewArtifacts.saved
          ? [`estimated preview artifact saved: ${previewArtifacts.svgPath}`, `estimated preview HTML saved: ${previewArtifacts.htmlPath}`]
          : ['estimated preview artifact was not saved because no SVG preview was generated']),
        ...conceptPreviewWithArtifacts.validationPerformed,
        `fabrication execution boundary: ${executionBoundary.status}`,
      ],
      validationNotPerformed: [
        'CAD model generation',
        '3D render generation',
        'dimensional validation',
        'machine/toolpath validation',
        ...conceptPreviewWithArtifacts.validationNotPerformed.filter((item) => ![
          'CAD model generation',
          '3D render generation',
          'dimensional validation',
        ].includes(item)),
      ],
    },
    executionBoundary,
    validationStatus: conceptPreviewWithArtifacts.state === 'PREVIEW_ESTIMATED_3D'
      ? 'ESTIMATED_VISUAL_ONLY'
      : 'PLANNING_ONLY',
    missingCapabilities: [
      'CAD generation engine',
      ...(conceptPreviewWithArtifacts.missingPreviewEngine ? ['3D preview engine'] : []),
      'measured 3D render engine',
      'artifact validation pipeline',
    ],
    requiredSpecsForTrueCad: REQUIRED_SPECS_FOR_TRUE_CAD,
    futureAdapterSlots: FABRICATION_PREVIEW_ADAPTER_SLOTS,
    missing_inputs:   generateMissingInputs(params.missingLabels, params.concept),
    generatedAt:      new Date().toISOString(),
  };
}

