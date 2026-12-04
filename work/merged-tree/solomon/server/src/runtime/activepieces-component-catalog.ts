import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export interface ConnectorComponentDescriptor {
  id:string; name:string; version:string; path:string;
  executionAuthority:'SOLOMON_CONNECTOR_ORCHESTRATOR';
  source:'ACTIVEPIECES_COMPONENT_CATALOG';
}

function rootCandidates(): string[] {
  const resources = String(process.env.SOLOMON_RESOURCE_ROOT || '').trim();
  return [process.env.SOLOMON_ACTIVEPIECES_ROOT, resources ? join(resources,'activepieces-components') : '', resolve(process.cwd(),'.solomon-upstreams/activepieces/packages/pieces')]
    .map((value) => String(value || '').trim()).filter(Boolean);
}

function packagedCatalogCandidates(): string[] {
  const resources = String(process.env.SOLOMON_RESOURCE_ROOT || '').trim();
  return [process.env.SOLOMON_ACTIVEPIECES_CATALOG, resources ? join(resources,'knowledge-runtime','activepieces-components.json') : '', resolve(process.cwd(),'desktop/build/knowledge-runtime/activepieces-components.json')]
    .map((value) => String(value || '').trim()).filter(Boolean);
}

function walk(root:string, depth=0): string[] {
  if (depth > 5 || !existsSync(root)) return [];
  const result:string[] = [];
  for (const name of readdirSync(root)) {
    const path = join(root,name); let stat; try { stat=statSync(path); } catch { continue; }
    if (stat.isDirectory()) result.push(...walk(path,depth+1));
    else if (name === 'package.json') result.push(path);
  }
  return result;
}

let cached: ConnectorComponentDescriptor[] | null = null;
export function activepiecesComponentCatalog(): ConnectorComponentDescriptor[] {
  if (cached) return cached;
  const packaged = packagedCatalogCandidates().find(existsSync);
  if (packaged) {
    try {
      const parsed=JSON.parse(readFileSync(packaged,'utf8')) as {components?:Array<{id?:string;name?:string;version?:string}>};
      cached=(parsed.components??[]).flatMap((item)=>item.id&&item.name?[{id:item.id,name:item.name,version:String(item.version||'source'),path:`catalog:${item.id}`,executionAuthority:'SOLOMON_CONNECTOR_ORCHESTRATOR' as const,source:'ACTIVEPIECES_COMPONENT_CATALOG' as const}]:[]);
      if(cached.length) return cached;
    } catch { /* source-tree discovery remains the development fallback */ }
  }
  const root = rootCandidates().find(existsSync);
  if (!root) return [];
  cached = walk(root).flatMap((path) => {
    try {
      const pkg = JSON.parse(readFileSync(path,'utf8')) as {name?:string;version?:string};
      const name=String(pkg.name || basename(resolve(path,'..'))).trim();
      if (!name) return [];
      return [{ id:name.replace(/^@activepieces\/piece-/,'').replace(/^@activepieces\/piece_/,'').toLowerCase(), name, version:String(pkg.version || 'source'), path, executionAuthority:'SOLOMON_CONNECTOR_ORCHESTRATOR' as const, source:'ACTIVEPIECES_COMPONENT_CATALOG' as const }];
    } catch { return []; }
  }).sort((a,b)=>a.id.localeCompare(b.id));
  return cached;
}

export function suggestConnectorComponents(task:string, limit=12): ConnectorComponentDescriptor[] {
  const terms = new Set(String(task || '').toLowerCase().match(/[a-z0-9]+/g) ?? []);
  return activepiecesComponentCatalog().map((item) => ({ item, score:[...terms].reduce((score,term)=>score+(item.id.includes(term)||item.name.toLowerCase().includes(term)?1:0),0) }))
    .filter((entry)=>entry.score>0).sort((a,b)=>b.score-a.score||a.item.id.localeCompare(b.item.id)).slice(0,Math.max(1,Math.min(50,limit))).map((entry)=>entry.item);
}
