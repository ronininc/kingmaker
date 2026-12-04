// FABRICATION RESOURCE CATALOG — discovery metadata for the selector spine.
//
// This is intentionally not an execution adapter. A provider is never treated
// as callable merely because it has a website. The fabrication route keeps the
// local deterministic CAD kernel first; cloud services can become execution
// candidates only after their API, credentials, policy and output checks exist.

export type FabricationResourceState =
  | 'ACTIVE_LOCAL'
  | 'LOCAL_ADD_ON_AVAILABLE'
  | 'CLOUD_ADAPTER_CANDIDATE'
  | 'MANUAL_BROWSER_ONLY';

export interface FabricationResource {
  id: 'solomon-build123d' | 'text-to-cad-skills' | 'zoo-cad-api' | 'cortexcad-browser';
  label: string;
  priority: number;
  state: FabricationResourceState;
  local: boolean;
  automaticSelectionAllowed: boolean;
  formats: string[];
  bestFor: string[];
  limits: string[];
  references: Array<{ title:string; url:string; authority:'official' }>;
}

export const FABRICATION_RESOURCE_POLICY =
  'Use Solomon build123d/CadQuery/OpenCASCADE first. Use external CAD only when measured local capability is insufficient and the provider has a governed adapter, credentials, and verified output. Browser-only services are references, never automatic execution engines.';

export function fabricationResourceCatalog(): FabricationResource[] {
  return [
    {
      id:'solomon-build123d', label:'Solomon local parametric CAD', priority:1,
      state:'ACTIVE_LOCAL', local:true, automaticSelectionAllowed:true,
      formats:['STEP','STL'],
      bestFor:['editable parametric mechanical parts','offline generation','deterministic rebuilds','local validation'],
      limits:['complex assemblies and drawings still require additional validation','manufacturing readiness is never inferred from geometry alone'],
      references:[
        {title:'build123d documentation',url:'https://build123d.readthedocs.io/',authority:'official'},
        {title:'CadQuery documentation',url:'https://cadquery.readthedocs.io/',authority:'official'},
      ],
    },
    {
      id:'text-to-cad-skills', label:'Open text-to-CAD agent skills', priority:2,
      state:'LOCAL_ADD_ON_AVAILABLE', local:true, automaticSelectionAllowed:false,
      formats:['STEP','STL','3MF','GLB','DXF','G-code'],
      bestFor:['CAD inspection','browser previews','DfAM checks','slicing and fabrication handoff'],
      limits:['must be installed and qualified before Solomon may execute it','machine actions remain separately governed'],
      references:[{title:'text-to-cad agent skills',url:'https://github.com/earthtojake/text-to-cad',authority:'official'}],
    },
    {
      id:'zoo-cad-api', label:'Zoo CAD API', priority:3,
      state:'CLOUD_ADAPTER_CANDIDATE', local:false, automaticSelectionAllowed:false,
      formats:['STEP','STL','OBJ','GLB','KCL'],
      bestFor:['programmable cloud CAD','text-to-CAD','file conversion','typed API and MCP integration'],
      limits:['requires a Zoo token','generation endpoints may be billed','Solomon execution adapter and result qualification are not installed yet'],
      references:[{title:'Zoo API overview',url:'https://zoo.dev/docs/developer-tools/api',authority:'official'}],
    },
    {
      id:'cortexcad-browser', label:'CortexCAD browser studio', priority:4,
      state:'MANUAL_BROWSER_ONLY', local:false, automaticSelectionAllowed:false,
      formats:['STL','STEP','OBJ','GLB'],
      bestFor:['manual concept exploration','visual comparison against locally generated geometry'],
      limits:['no documented public API was found','free tier is limited','website claims require independent geometry and manufacturability checks'],
      references:[{title:'CortexCAD AI CAD design',url:'https://cortexcad.com/ai-cad-design',authority:'official'}],
    },
  ];
}

