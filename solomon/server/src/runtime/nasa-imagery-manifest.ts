import type { CapabilitySkillManifest } from './capability-skill-registry.js';

export const NASA_IMAGERY_SKILL = 'nasa-global-satellite-imagery';
export const NASA_IMAGERY_LAYER = 'VIIRS_NOAA20_CorrectedReflectance_TrueColor';

export function nasaImageryManifest(tenantId: string): CapabilitySkillManifest {
  return {
    schemaVersion: 'solomon-capability-skill-v1', name: NASA_IMAGERY_SKILL, version: '1.0.0',
    description: 'Ronin Atlas: acquire dated global satellite imagery or a bounded geographic image for the evidence box and rendering. Public NASA GIBS; no key, model, or Blender. Daily imagery may have clouds and incomplete coverage; not live video, parcel records, or traffic.',
    provider: 'nasa-gibs', protocol: 'rest', environment: 'production', baseUrl: 'https://gibs.earthdata.nasa.gov',
    auth: { type: 'none', credentialReference: `sealed:connector/${tenantId}/nasa-gibs:unused`, tokenRefreshRequired: false },
    operations: [
      { operationId: 'describe-availability', method: 'GET', pathTemplate: '/wmts/epsg3857/best/wmts.cgi', mode: 'read', requiredScopes: [] },
      { operationId: 'read-imagery', method: 'GET', pathTemplate: '/wms/epsg4326/best/wms.cgi', mode: 'read', requiredScopes: [] },
    ],
    references: [{ title: 'NASA GIBS imagery API and time dimensions', url: 'https://nasa-gibs.github.io/gibs-api-docs/access-basics/', authority: 'official' }],
  };
}

export function isSatelliteImageryRequest(text: string): boolean {
  return /\b(?:satellite|sat)\s+(?:imagery|images?|feed|view|map|photos?)\b|\bnasa\s+(?:gibs|worldview)\b/i.test(text)
    && /\b(?:show|open|display|fetch|get|use|load|pull|render|check|view|need)\b/i.test(text)
    && !/\b(?:how (?:do|can)|what is|explain|build|implement|configure|connect|register)\b/i.test(text);
}
