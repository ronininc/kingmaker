import type { FlagshipBuildIntent, FlagshipBuildPackage } from '../../../contracts/flagship.js';

function geometryVolume(dimensions: { length: number; width: number; height: number }): number {
  return dimensions.length * dimensions.width * dimensions.height;
}

function allowedMaterials(preferred: string): string[] {
  const upper = preferred.toUpperCase();
  if (upper.includes('ALUMINUM')) return ['Aluminum', 'Steel', 'PETG'];
  if (upper.includes('ABS')) return ['ABS', 'PETG', 'Nylon'];
  return ['PETG', 'ABS', 'Nylon'];
}

function allowedProcesses(preferred: string): string[] {
  if (preferred.toLowerCase().includes('cnc')) return ['cnc', 'polymer_fabrication'];
  return ['polymer_fabrication', 'cnc'];
}

export function createBuildPackage(intent: FlagshipBuildIntent): FlagshipBuildPackage {
  const dimensions = intent.dimensionsMm!;
  const uploaded = intent.uploadedDesigns ?? [];
  const source = uploaded.length > 0 ? 'uploaded' : 'parametric';

  return {
    object_name: intent.objectName,
    object_class: intent.objectClass,
    version: 'green-dev-v1',
    design_files: uploaded,
    geometry_metadata: {
      source,
      dimensions_mm: dimensions,
      envelope_volume_mm3: geometryVolume(dimensions),
      thickness_band_mm: dimensions.height <= 12 ? 'thin' : dimensions.height <= 40 ? 'medium' : 'heavy',
      interface_points: intent.objectClass === 'structural_interfaces' ? 6 : intent.objectClass === 'panels' ? 8 : 4,
    },
    material_rules: {
      preferred_material: intent.materialPreference ?? 'PETG',
      allowed_materials: allowedMaterials(intent.materialPreference ?? 'PETG'),
      restrictions: [
        'Material must support governed QA checks.',
        'Any substitution must be logged and re-approved.',
      ],
    },
    process_rules: {
      preferred_process: intent.processPreference ?? 'polymer_fabrication',
      allowed_processes: allowedProcesses(intent.processPreference ?? 'polymer_fabrication'),
      fabrication_requires_execution_adapter: true,
      qa_hold_points: [
        'Pre-flight dimensions',
        'Mid-process variance check',
        'Final QA signoff',
      ],
    },
    sourcing_requirements: {
      component_groups: ['core structure', 'fasteners', 'mounting hardware'],
      hardware_candidates: intent.objectClass === 'panels'
        ? ['standoffs', 'mounting inserts']
        : ['machine screws', 'washers', 'thread-lock compound'],
      donor_optimization_enabled: intent.donorOptimization ?? false,
    },
    cost_model: {
      quantity: intent.quantity,
      baseline_hours: intent.objectClass === 'structural_interfaces' ? 3.6 : intent.objectClass === 'panels' ? 2.2 : 1.8,
      estimated_material_grams: Math.max(40, Math.round((geometryVolume(dimensions) / 1800) * intent.quantity)),
      baseline_currency: 'USD',
    },
    qa_rules: {
      dimensional_checks: [
        'Critical mounting points within +/- 0.25 mm',
        'Outer envelope within +/- 0.5 mm',
      ],
      quality_checks: [
        'No warping at load points',
        'No incomplete toolpath segments',
        'No exposed unsupported interface edges',
      ],
      acceptance_threshold: 'All critical checks must pass before release.',
    },
    audit_history: [
      {
        step: 'build_package_created',
        note: 'Build package created inside the green flagship overlay.',
        timestamp: new Date().toISOString(),
      },
    ],
    approval_state: 'PENDING_AUTHORITY',
  };
}

