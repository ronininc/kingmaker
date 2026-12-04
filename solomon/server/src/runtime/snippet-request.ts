// Pure request grammar: classification never loads a coder or its process dependencies.
export type SnippetLanguage = 'javascript' | 'typescript' | 'python' | 'bash' | 'sql' | 'regex' | 'other';

export interface SnippetRequest { language: SnippetLanguage; task: string }

const LANG: Array<[RegExp, SnippetLanguage]> = [
  [/\b(?:javascript|js|node(?:\.?js)?)\b/i, 'javascript'],
  [/\b(?:typescript|ts)\b/i, 'typescript'],
  [/\bpython\b/i, 'python'],
  [/\b(?:bash|shell|zsh)\b/i, 'bash'],
  [/\bsql\b/i, 'sql'],
  [/\b(?:regex|regular\s+expression)\b/i, 'regex'],
];
const CODE_NOUN = /\b(?:function|method|class|regex|regular\s+expression|snippet|one-?liner|helper|algorithm|query)\b/i;
const LANG_SCRIPT = /\b(?:javascript|js|typescript|ts|python|bash|shell|node(?:\.?js)?)\s+(?:script|program|code)\b/i;
const VERB = /^\s*(?:solomon,?\s+)?(?:(?:please|can\s+you|could\s+you)\s+)?(?:make\s+)?(?:write|create|generate|make|code|give\s+me|build)\s+(?:me\s+)?(?:a|an|the|some)?\s*/i;
/** Whole programs belong to the full codegen engine — sites, apps, CLIs, dashboards. */
const PROJECT_NOUN = /\b(?:web\s*site|website|web\s*app|app|application|dashboard|cli|command[- ]line|landing\s*page|page|store|shop|portal|api|server|game)\b/i;

/** A single function/regex/snippet (not a whole program), or null. */
export function parseSnippetRequest(text: string): SnippetRequest | null {
  const t = String(text || '').trim();
  if (!VERB.test(t)) return null;
  const head = t.replace(VERB, '').split(/\b(?:that|which|to|for)\b/i)[0] ?? '';
  if (!(CODE_NOUN.test(head) || LANG_SCRIPT.test(head))) return null;
  if (PROJECT_NOUN.test(head)) return null;
  const language = LANG.find(([re]) => re.test(t))?.[1] ?? (/\bregex|regular\s+expression\b/i.test(t) ? 'regex' : 'javascript');
  return { language, task: t.replace(/^\s*make\s+(?=write|create|generate)/i, '') };
}

export function isSnippetRequest(text: string): boolean { return parseSnippetRequest(text) !== null; }
