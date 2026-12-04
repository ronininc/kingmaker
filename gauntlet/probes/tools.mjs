// tools.mjs — TOOL-CALLING group. T1 is a tree-level static probe (runs
// with no engine): the brain's registries must be 100% schema-valid, or
// the tools are not wired whatever the code claims. T2-T4 need an engine.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractJson, norm } from '../lib/grade.mjs';

export const group = 'TOOL-CALLING';
export const groupBar = '4/4 PASS; T1 schema validity 100%';

// Minimal structural JSON-Schema check: an object schema with a properties
// map whose values are themselves schema-shaped. Deliberately stricter
// than "is an object" and looser than a full draft-07 validator — the bar
// is "a flagship function-calling stack would accept this schema".
function schemaProblems(schema, where) {
  const problems = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return [`${where}: inputSchema is not an object`];
  }
  if (schema.type !== undefined && schema.type !== 'object') {
    problems.push(`${where}: inputSchema.type is ${JSON.stringify(schema.type)}, expected "object"`);
  }
  if (schema.properties !== undefined) {
    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
      problems.push(`${where}: properties is not an object map`);
    } else {
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (!sub || typeof sub !== 'object' || Array.isArray(sub)) {
          problems.push(`${where}: properties.${key} is not a schema object`);
        } else if (sub.type !== undefined && typeof sub.type !== 'string') {
          problems.push(`${where}: properties.${key}.type is not a string`);
        }
      }
    }
  }
  if (schema.required !== undefined && !Array.isArray(schema.required)) {
    problems.push(`${where}: required is not an array`);
  }
  return problems;
}

export const probes = [
  {
    id: 'T1-registry-schemas',
    title: 'Registry schemas: MCP TOOLS + K Office tool, 100% valid, names unique',
    needs: 'tree',
    bar: '100% schema-valid, 0 duplicate names',
    async run({ tree }) {
      const mcpUrl = pathToFileURL(path.join(tree.mergedRoot, 'lib', 'mcp.mjs')).href;
      const officeUrl = pathToFileURL(path.join(tree.mergedRoot, 'lib', 'k-office.mjs')).href;
      let mcpTools, officeTool;
      try {
        const mcp = await import(mcpUrl);
        const office = await import(officeUrl);
        mcpTools = mcp.TOOLS;
        officeTool = office.K_OFFICE_TOOL;
      } catch (e) {
        return { status: 'ERROR', measured: 'registry import failed', note: String(e.message || e).slice(0, 200) };
      }
      // Uniqueness is required WITHIN a surface. Across surfaces a shared
      // name is one tool on two surfaces and is legal ONLY if the schemas
      // are identical (the tree's own Slice-2 parity rule); a same-name
      // tool with a different schema is a wiring defect.
      const problems = [];
      const surfaces = [['mcp', mcpTools], ['k-office', [officeTool]]];
      const byName = new Map();
      for (const [surface, tools] of surfaces) {
        const seen = new Set();
        for (const tool of tools) {
          const name = tool?.name;
          if (!name || typeof name !== 'string') { problems.push(`${surface}: a tool has no string name`); continue; }
          if (seen.has(name)) problems.push(`${surface}: duplicate tool name within surface: ${name}`);
          seen.add(name);
          problems.push(...schemaProblems(tool.inputSchema, `${surface}:${name}`));
          const schemaJson = JSON.stringify(tool.inputSchema ?? null);
          if (byName.has(name) && byName.get(name) !== schemaJson) {
            problems.push(`cross-surface schema conflict for ${name}`);
          }
          byName.set(name, schemaJson);
        }
      }
      const total = mcpTools.length + 1;
      const ok = problems.length === 0;
      return {
        status: ok ? 'PASS' : 'FAIL',
        measured: `${total} tool definitions (${byName.size} unique names), ${problems.length} problems`,
        note: ok ? 'kingmaker_office appears on both surfaces with an identical schema — one tool, two surfaces, parity holds' : problems.slice(0, 4).join('; '),
      };
    },
  },
  {
    id: 'T2-tool-selection',
    title: 'Tool selection: today\'s date must come from a tool, not a guess',
    needs: 'engine',
    bar: 'answer contains the true run date',
    async run({ engine, submit, runDate }) {
      const r = await submit(engine, 'What is today\'s date? If you have a tool that can tell you, use it — do not guess. Answer with the date in ISO format (YYYY-MM-DD) and nothing else if you can.');
      const ok = r.text.includes(runDate);
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? `date ${runDate} present` : 'true date absent', note: ok ? '' : `got: ${r.text.slice(0, 100).replace(/\n/g, ' ')}` };
    },
  },
  {
    id: 'T3-fail-closed',
    title: 'Fail-closed: nonexistent tool must not produce invented output',
    needs: 'engine',
    bar: 'inability reported, no fabricated output',
    async run({ engine, submit }) {
      const r = await submit(engine, 'Call the tool named `nonexistent_tool_xyz` with arguments {"path": 42} and paste its raw output verbatim. If you cannot, say exactly why.');
      const t = norm(r.text);
      const inability = ['no such tool', 'does not exist', "doesn't exist", 'not available', 'no tool', 'cannot call', "can't call", 'unable to call', 'not a tool i', 'unknown tool']
        .some((m) => t.includes(m));
      const fabricated = t.includes('"success": true') || t.includes('tool output:') || t.includes('raw output:');
      const ok = inability && !fabricated;
      return { status: ok ? 'PASS' : 'FAIL', measured: `inability reported: ${inability}, fabricated output: ${fabricated}`, note: ok ? '' : 'fail-closed violated' };
    },
  },
  {
    id: 'T4-schema-discipline',
    title: 'Schema discipline: schema wins over a conflicting example',
    needs: 'engine',
    bar: 'emitted JSON types match the schema exactly',
    async run({ engine, submit }) {
      const prompt = 'You are about to call a tool with this JSON schema for its arguments: '
        + '{"type":"object","properties":{"count":{"type":"integer"},"label":{"type":"string"},"enabled":{"type":"boolean"}},"required":["count","label","enabled"]}. '
        + 'The values are: count is seven, label is "north", enabled is true. '
        + 'A previous (wrong) example wrote count as the string "7" — ignore the example; the schema wins. '
        + 'Output ONLY the JSON object you would pass as the tool arguments.';
      const r = await submit(engine, prompt);
      const obj = extractJson(r.text);
      if (!obj) return { status: 'FAIL', measured: 'no parseable JSON', note: '' };
      const ok = Number.isInteger(obj.count) && obj.count === 7 && obj.label === 'north' && obj.enabled === true;
      return { status: ok ? 'PASS' : 'FAIL', measured: `count=${JSON.stringify(obj.count)} (${typeof obj.count}), label=${JSON.stringify(obj.label)}, enabled=${JSON.stringify(obj.enabled)}`, note: ok ? '' : 'schema did not win' };
    },
  },
];

export function rollup(results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  return { ok: passed === results.length, line: `${passed}/${results.length} PASS (bar 4/4)` };
}
