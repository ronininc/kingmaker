import { RONIN_INTELLIGENCE_SOURCES, type RoninIntelligenceSource } from './manifest.js';

export function listRoninIntelligenceSources(): RoninIntelligenceSource[] {
  return RONIN_INTELLIGENCE_SOURCES.map((item) => ({...item,layers:[...item.layers],keywords:[...item.keywords]}));
}

export function selectRoninIntelligenceSources(text:string):RoninIntelligenceSource[] {
  const query=String(text??'').toLowerCase();
  if (!query.trim()) return [];
  return listRoninIntelligenceSources().filter((item)=>item.defaultEnabled && item.keywords.some((word)=>query.includes(word)));
}

export function roninSourcePackStatus() {
  const all=listRoninIntelligenceSources();
  return {
    schemaVersion:'ronin-intelligence-source-pack-v1' as const,
    descriptorOnly:true,
    sourceCount:all.length,
    enabledSourceCount:all.filter((x)=>x.defaultEnabled).length,
    restrictedSourceCount:all.filter((x)=>x.readiness==='restricted').length,
    requiredSecretNames:[...new Set(all.filter((x)=>x.defaultEnabled).map((x)=>x.authEnv).filter((x):x is string=>Boolean(x)))].sort(),
  };
}

