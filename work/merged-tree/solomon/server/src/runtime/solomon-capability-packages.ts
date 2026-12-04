export type SolomonCapabilityPackageId = 'BUSINESS' | 'FABRICATION' | 'SECURITY' | 'MEDIA' | 'SPATIAL' | 'GENERAL_SOFTWARE';

export interface SolomonCapabilityPackage {
  packageId: SolomonCapabilityPackageId;
  label: string;
  purposes: string[];
  capabilityIds: string[];
  domainEntityTypes: string[];
  /** Packages participate after path selection; none may replace the canonical runtime. */
  orchestrationRole: 'DOMAIN_ADAPTER';
}

export const SOLOMON_CAPABILITY_PACKAGES: readonly SolomonCapabilityPackage[] = Object.freeze([
  { packageId: 'BUSINESS', label: 'Solomon Business', purposes: ['business','merchant','crm','storefront','marketing','forecasting','operations'], capabilityIds: ['business-twin','crm','merchant-connectors','storefront','business-projection'], domainEntityTypes: ['MERCHANT','CUSTOMER','CAMPAIGN','BUSINESS_SCENARIO'], orchestrationRole: 'DOMAIN_ADAPTER' },
  { packageId: 'FABRICATION', label: 'Solomon Fabrication', purposes: ['fabrication','manufacturing','cad','cnc','physical product'], capabilityIds: ['fabrication-planning','mesh-qualification','manufacturing-simulation'], domainEntityTypes: ['PART','ASSEMBLY','MATERIAL','MANUFACTURING_SCENARIO'], orchestrationRole: 'DOMAIN_ADAPTER' },
  { packageId: 'SECURITY', label: 'Solomon Security', purposes: ['security','attack','threat','hardening','containment','osint'], capabilityIds: ['security-analysis','attack-sandbox','security-twin','investigative-intelligence'], domainEntityTypes: ['SYSTEM','TRUST_BOUNDARY','ATTACK_PATH','DEFENSE','ENTITY','RELATIONSHIP'], orchestrationRole: 'DOMAIN_ADAPTER' },
  { packageId: 'MEDIA', label: 'Solomon Media', purposes: ['media','showcase','video','image','animation'], capabilityIds: ['animation','media-production'], domainEntityTypes: ['SCENE','SHOT','ASSET','TIMELINE'], orchestrationRole: 'DOMAIN_ADAPTER' },
  { packageId: 'SPATIAL', label: 'Solomon Spatial', purposes: ['spatial','spatially','visualize','gis','environment','telemetry','world'], capabilityIds: ['interactive-runtime','spatial-twin','telemetry-visualization'], domainEntityTypes: ['ENVIRONMENT','LOCATION','SENSOR','SPATIAL_SCENARIO'], orchestrationRole: 'DOMAIN_ADAPTER' },
  { packageId: 'GENERAL_SOFTWARE', label: 'Solomon Software', purposes: ['software','application','website','automation','connector'], capabilityIds: ['codegen','application-runtime','automation'], domainEntityTypes: ['APPLICATION','SERVICE','WORKFLOW','CONNECTOR'], orchestrationRole: 'DOMAIN_ADAPTER' },
]);

export function selectCapabilityPackages(objective: string): SolomonCapabilityPackage[] {
  const words = new Set(objective.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean));
  return SOLOMON_CAPABILITY_PACKAGES.filter((entry) => entry.purposes.some((purpose) => purpose.split(' ').some((word) => words.has(word))));
}
