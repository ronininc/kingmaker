import type { CapabilitySkillManifest } from './capability-skill-registry.js';

export const OSIRIS_LIVE_SKILL = 'osiris-live-intelligence';

/**
 * Public, read-only OSIRIS routes that Solomon has inspected and bounded.
 * SDK ingest and proxy routes are deliberately absent: this skill is an
 * evidence reader, never a way to publish data or fetch an arbitrary URL.
 */
export function osirisLiveIntelligenceManifest(tenantId: string): CapabilitySkillManifest {
  return {
    schemaVersion: 'solomon-capability-skill-v1',
    name: OSIRIS_LIVE_SKILL,
    version: '1.2.0',
    description: 'On-demand global situation observations and bounded news discovery from OSIRIS. Read-only, cached, and source-labeled; no background polling or SDK ingestion.',
    provider: 'osiris', protocol: 'rest', environment: 'production', baseUrl: 'https://osirisai.live',
    auth: { type: 'none', credentialReference: `sealed:connector/${tenantId}/osiris:unused`, tokenRefreshRequired: false },
    operations: [
      { operationId: 'earthquakes', method: 'GET', pathTemplate: '/api/earthquakes', mode: 'read', requiredScopes: [] },
      { operationId: 'global-incidents', method: 'GET', pathTemplate: '/api/gdelt', mode: 'read', requiredScopes: [] },
      { operationId: 'maritime', method: 'GET', pathTemplate: '/api/maritime', mode: 'read', requiredScopes: [] },
      { operationId: 'submarine-cables', method: 'GET', pathTemplate: '/data/submarine-cables.json', mode: 'read', requiredScopes: [] },
      { operationId: 'news', method: 'GET', pathTemplate: '/api/news', mode: 'read', requiredScopes: [] },
      { operationId: 'live-news-directory', method: 'GET', pathTemplate: '/api/live-news', mode: 'read', requiredScopes: [] },
      { operationId: 'regional-cctv-directory', method: 'GET', pathTemplate: '/api/cctv', mode: 'read', requiredScopes: [] },
      { operationId: 'fires', method: 'GET', pathTemplate: '/api/fires', mode: 'read', requiredScopes: [] },
      { operationId: 'flights', method: 'GET', pathTemplate: '/api/flights', mode: 'read', requiredScopes: [] },
      { operationId: 'satellites', method: 'GET', pathTemplate: '/api/satellites', mode: 'read', requiredScopes: [] },
      { operationId: 'infrastructure', method: 'GET', pathTemplate: '/api/infrastructure', mode: 'read', requiredScopes: [] },
      { operationId: 'malware', method: 'GET', pathTemplate: '/api/malware', mode: 'read', requiredScopes: [] },
      { operationId: 'cyber-attacks', method: 'GET', pathTemplate: '/api/cyber-attacks', mode: 'read', requiredScopes: [] },
    ],
    references: [
      { title: 'OSIRIS API documentation', url: 'https://osirisai.live/docs', authority: 'official' },
      { title: 'OSIRIS source repository', url: 'https://github.com/simplifaisoul/osiris', authority: 'official' },
    ],
  };
}
