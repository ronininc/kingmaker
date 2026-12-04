// Code Exploration — the DimOS loop applied to a CODEBASE, proving the loop is
// environment-agnostic: the same perceive → resolve-focus → skill → delta contract that
// reshapes a building refactors a code symbol. "Point at this component, rename it / add a
// field," and Solomon applies a DETERMINISTIC AST refactor (via the local-coding-runtime —
// previously orphaned, now wired) and returns the changed source as a compact delta.
import {
  renameSymbolInSource,
  addInterfaceFieldInSource,
  removeInterfaceFieldInSource,
  addImportInSource,
  addEnumMemberInSource,
  type RefactorOutcome,
} from '../runtime/coding/local-coding-runtime.js';

export type CodeSymbolKind = 'function' | 'class' | 'interface' | 'enum' | 'type' | 'const';
export interface CodeSymbol { name: string; kind: CodeSymbolKind; line: number }

export interface CodeScene {
  environmentId: string;
  fileName: string;
  source: string;
  symbols: CodeSymbol[];
}

// Perceive: a lightweight, deterministic symbol scan so the "scene" shows the code's shape.
const SYMBOL_PATTERNS: ReadonlyArray<readonly [RegExp, CodeSymbolKind]> = [
  [/\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g, 'function'],
  [/\b(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g, 'class'],
  [/\b(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/g, 'interface'],
  [/\b(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/g, 'enum'],
  [/\b(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/g, 'type'],
  [/\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]/g, 'const'],
];

export function extractSymbols(source: string): CodeSymbol[] {
  const lines = String(source ?? '').split('\n');
  const seen = new Set<string>();
  const out: CodeSymbol[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    for (const [re, kind] of SYMBOL_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(lines[i]))) {
        const key = `${m[1]}:${kind}`;
        if (!seen.has(key)) { seen.add(key); out.push({ name: m[1], kind, line: i + 1 }); }
      }
    }
  }
  return out;
}

export interface CodeFocus { symbol?: string; line?: number }
export function resolveCodeFocus(scene: CodeScene, focus: CodeFocus): CodeSymbol | null {
  if (focus.symbol) return scene.symbols.find((s) => s.name === focus.symbol) ?? scene.symbols.find((s) => s.name.toLowerCase() === focus.symbol!.toLowerCase()) ?? null;
  if (typeof focus.line === 'number') {
    let best: CodeSymbol | null = null;
    for (const s of scene.symbols) if (s.line <= focus.line && (!best || s.line > best.line)) best = s;
    return best;
  }
  return null;
}

// Deterministic intent → refactor plan. Unmatched intents escalate to the LLM (never guess).
export interface CodeCommand { intent: string; focus: CodeFocus; args?: Record<string, unknown> }
export interface CodeTurnResult {
  ok: boolean;
  reason?: string;
  resolvedSymbol?: string;
  delta?: { op: string; symbol: string; edits: number; newSource: string };
  usedDeterministicPlanner?: boolean;
}

function planRefactor(intent: string, target: CodeSymbol, source: string, args: Record<string, unknown>): { op: string; outcome: RefactorOutcome } | 'ESCALATE' {
  const t = String(intent || '');
  let m: RegExpMatchArray | null;

  // Explicit LLM/route-provided args take precedence.
  if (typeof args.rename === 'string') return { op: 'rename', outcome: renameSymbolInSource(source, target.name, args.rename) };

  if ((m = t.match(/\brename\b[^]*?\bto\s+([A-Za-z_$][\w$]*)/i))) {
    return { op: 'rename', outcome: renameSymbolInSource(source, target.name, m[1]) };
  }
  if ((m = t.match(/\bremove\b[^]*?\bfield\s+([A-Za-z_$][\w$]*)/i))) {
    return { op: 'remove-field', outcome: removeInterfaceFieldInSource(source, target.name, m[1]) };
  }
  if ((m = t.match(/\badd\b[^]*?\bfield\s+([A-Za-z_$][\w$]*)(?:\s*(?::|of|as|type)?\s*([A-Za-z_$][\w$<>\[\] |]*))?/i))) {
    return { op: 'add-field', outcome: addInterfaceFieldInSource(source, target.name, m[1], (m[2] || 'string').trim()) };
  }
  if ((m = t.match(/\badd\b[^]*?\bimport\s+([A-Za-z_$][\w$]*)\s+from\s+['"]?([@\w./-]+)/i))) {
    return { op: 'add-import', outcome: addImportInSource(source, m[1], m[2]) };
  }
  if ((m = t.match(/\badd\b[^]*?\b(?:enum\s+)?member\s+([A-Za-z_$][\w$]*)/i))) {
    return { op: 'add-enum-member', outcome: addEnumMemberInSource(source, target.name, m[1]) };
  }
  return 'ESCALATE';
}

export function runCodeTurn(scene: CodeScene, command: CodeCommand): CodeTurnResult {
  const target = resolveCodeFocus(scene, command.focus);
  if (!target) return { ok: false, reason: 'FOCUS_UNRESOLVED' };
  const plan = planRefactor(command.intent, target, scene.source, command.args ?? {});
  if (plan === 'ESCALATE') return { ok: false, reason: 'INTENT_NEEDS_LLM', resolvedSymbol: target.name, usedDeterministicPlanner: false };
  if (!plan.outcome.ok) return { ok: false, reason: plan.outcome.reason || 'REFACTOR_FAILED', resolvedSymbol: target.name, usedDeterministicPlanner: true };
  // Apply to the live scene (source + re-perceived symbols) and return a compact delta.
  scene.source = plan.outcome.text;
  scene.symbols = extractSymbols(scene.source);
  return {
    ok: true,
    resolvedSymbol: target.name,
    delta: { op: plan.op, symbol: target.name, edits: plan.outcome.edits, newSource: plan.outcome.text },
    usedDeterministicPlanner: true,
  };
}
