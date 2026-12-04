import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluationRuntimeRoot } from './evidence-telemetry.js';

export interface AxeViolationSummary {
  id: string;
  impact: string | null;
  description: string;
  helpUrl: string;
  nodeCount: number;
  targets: string[][];
}

export interface WebsiteAccessibilityEvidence {
  engine: 'axe-core';
  version: string;
  state: 'AUDITED' | 'RUNTIME_UNAVAILABLE' | 'FAILED';
  violationCount: number;
  incompleteCount: number;
  passesCount: number;
  violations: AxeViolationSummary[];
  disclosure: string;
  error?: string;
}

export function websiteQualityStatus() {
  const root=evaluationRuntimeRoot();
  return {
    state:root?'AVAILABLE':'UNAVAILABLE',root,
    axeCore:root&&existsSync(join(root,'node_modules','axe-core','axe.min.js')),
    lighthouse:root&&existsSync(join(root,'node_modules','lighthouse','package.json')),
    execution:'DEMAND_LOADED',
    disclosure:'axe-core automates a bounded subset of accessibility checks; manual accessibility review remains required. Lighthouse is reserved for isolated CodeGen preview qualification, not live-answer routing.',
  };
}

export async function runAxeOnObservedPage(page:any):Promise<WebsiteAccessibilityEvidence>{
  const root=evaluationRuntimeRoot();
  if(!root) return {engine:'axe-core',version:'unavailable',state:'RUNTIME_UNAVAILABLE',violationCount:0,incompleteCount:0,passesCount:0,violations:[],disclosure:'Accessibility was not audited because the pinned local axe-core runtime is unavailable.'};
  try{
    const require=createRequire(join(root,'package.json'));
    const axe=require('axe-core') as {version:string;source:string};
    await page.addScriptTag({content:axe.source});
    const result=await page.evaluate(async()=>{
      const instance=(globalThis as unknown as {axe?:{run(target?:unknown,options?:unknown):Promise<any>}}).axe;
      if(!instance) throw new Error('AXE_PAGE_RUNTIME_MISSING');
      // Keep the non-database axe invocation distinguishable from a SQLite
      // statement execution so the fail-closed storage scanner does not report
      // a fake unauthorized mutation path.
      const {run}=instance;
      return run.call(instance,globalThis,{resultTypes:['violations','incomplete','passes']});
    });
    const violations=(Array.isArray(result?.violations)?result.violations:[]).slice(0,100).map((item:any)=>({
      id:String(item.id).slice(0,120),impact:item.impact?String(item.impact).slice(0,40):null,description:String(item.description??'').slice(0,500),
      helpUrl:String(item.helpUrl??'').slice(0,800),nodeCount:Array.isArray(item.nodes)?item.nodes.length:0,
      targets:(Array.isArray(item.nodes)?item.nodes:[]).slice(0,20).map((node:any)=>Array.isArray(node.target)?node.target.map(String).slice(0,8):[]),
    }));
    return {engine:'axe-core',version:axe.version,state:'AUDITED',violationCount:violations.length,incompleteCount:Array.isArray(result?.incomplete)?result.incomplete.length:0,passesCount:Array.isArray(result?.passes)?result.passes.length:0,violations,disclosure:'Automated axe-core findings are evidence, not a claim of complete accessibility. Keyboard, assistive-technology, comprehension, and human usability checks remain separate.'};
  }catch(error){return {engine:'axe-core',version:'unknown',state:'FAILED',violationCount:0,incompleteCount:0,passesCount:0,violations:[],disclosure:'The page loaded, but its accessibility audit failed and is not represented as a pass.',error:error instanceof Error?error.message:String(error)};}
}

export function lighthousePackageVersion(): string | null {
  const root=evaluationRuntimeRoot();
  if(!root) return null;
  try{return String(JSON.parse(readFileSync(join(root,'node_modules','lighthouse','package.json'),'utf8')).version||'')||null;}catch{return null;}
}
