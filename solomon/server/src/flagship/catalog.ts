import type { FlagshipDemoScenario, FlagshipObjectClass, FlagshipSourceOption } from '../../../contracts/flagship.js';

export const SUPPORTED_OBJECT_CLASSES: FlagshipObjectClass[] = [
  'enclosures',
  'brackets',
  'mounts',
  'panels',
  'structural_interfaces',
  'fixtures_assembly_aids',
];

export const DEFAULT_DIMENSIONS: Record<FlagshipObjectClass, { length: number; width: number; height: number }> = {
  enclosures: { length: 180, width: 120, height: 60 },
  brackets: { length: 90, width: 55, height: 35 },
  mounts: { length: 120, width: 80, height: 45 },
  panels: { length: 220, width: 160, height: 8 },
  structural_interfaces: { length: 160, width: 110, height: 40 },
  fixtures_assembly_aids: { length: 150, width: 100, height: 50 },
};

export const SOURCE_OPTIONS: FlagshipSourceOption[] = [
  { supplier: 'McMaster-Carr', partLabel: 'Stainless fastener kit', category: 'hardware', priceUsd: 18, availability: 'in_stock', confidence: 0.94, compatible: true },
  { supplier: 'SendCutSend', partLabel: 'Laser cut aluminum panel blank', category: 'sheet', priceUsd: 42, availability: 'limited', confidence: 0.82, compatible: true },
  { supplier: 'DigiKey', partLabel: 'Connector housing set', category: 'electrical', priceUsd: 13, availability: 'in_stock', confidence: 0.89, compatible: true },
  { supplier: 'Local donor stock', partLabel: 'Recovered bracket stock', category: 'donor', priceUsd: 7, availability: 'limited', confidence: 0.68, compatible: true },
  { supplier: 'Machine node future slot', partLabel: 'Metal fixture stock', category: 'fixture', priceUsd: 31, availability: 'backorder', confidence: 0.55, compatible: false },
];

export const FLAGSHIP_DEMOS: FlagshipDemoScenario[] = [
  {
    id: 'enclosure',
    title: 'Simple Enclosure',
    description: 'Shows a clean planning pass for a printable electronics enclosure.',
    request: {
      tenantId: 'primary',
      userId: 'flagship-demo',
      runtimeVariant: 'consumer_mode',
      objectName: 'Sensor enclosure',
      objectClass: 'enclosures',
      intent: 'Create a clean enclosure for a small sensor and cable gland.',
      quantity: 2,
      materialPreference: 'PETG',
      processPreference: 'polymer_fabrication',
      maxBudget: 180,
    },
  },
  {
    id: 'bracket_mount',
    title: 'Bracket And Mount Assembly',
    description: 'Shows mixed fabrication and sourcing with cost governance.',
    request: {
      tenantId: 'primary',
      userId: 'flagship-demo',
      runtimeVariant: 'operator_mode',
      objectName: 'Wall mount bracket',
      objectClass: 'brackets',
      intent: 'Build a bracket and mating mount for a wall-mounted control box.',
      quantity: 4,
      materialPreference: 'Aluminum',
      processPreference: 'cnc',
      donorOptimization: true,
      maxBudget: 420,
    },
  },
  {
    id: 'vehicle_component',
    title: 'Vehicle Interface Component',
    description: 'Shows a complex system component staying safely in plan mode when no governed fabrication execution adapter is active.',
    request: {
      tenantId: 'primary',
      userId: 'flagship-demo',
      runtimeVariant: 'operator_mode',
      objectName: 'Dash harness panel',
      objectClass: 'structural_interfaces',
      intent: 'Create a vehicle dash harness interface panel with mounting points and service access.',
      quantity: 1,
      materialPreference: 'ABS',
      processPreference: 'polymer_fabrication',
      maxBudget: 650,
    },
  },
];

export function inferObjectClass(intent: string): FlagshipObjectClass {
  const value = intent.toLowerCase();
  if (value.includes('enclosure') || value.includes('box')) return 'enclosures';
  if (value.includes('bracket')) return 'brackets';
  if (value.includes('mount')) return 'mounts';
  if (value.includes('panel')) return 'panels';
  if (value.includes('fixture') || value.includes('assembly aid')) return 'fixtures_assembly_aids';
  return 'structural_interfaces';
}

