// FREE-TIER API CATALOG — the free APIs Solomon's own lanes already read a key for, and where the owner gets one.
//
// Data, not branches: each row says which env var Solomon's code reads (the lane that uses it is named), where the
// provider's signup and API-key pages are, what a real key looks like (checked before anything is stored), and, when
// the provider has one, a READ-ONLY endpoint that proves the key works. Only providers with a genuinely free tier (no
// card) are listed, and only ones a Solomon lane reads today:
//   tavily       runtime/factual-retrieval-providers.ts (SOLOMON_TAVILY_API_KEY), enrichment/search-api.ts (SEARCH_API_KEY)
//   groq         runtime/coding/external-coding-agent.ts, runtime/local-key-discovery.ts (GROQ_API_KEY)
//   gemini       providers/config-store.ts (GEMINI_API_KEY, else GOOGLE_API_KEY), runtime/coding/coding-model-provider.ts
//   openrouter   runtime/coding/external-coding-agent.ts (OPENROUTER_API_KEY)
//   mistral      runtime/coding/external-coding-agent.ts (MISTRAL_API_KEY)
//   huggingface  runtime/coding/external-coding-agent.ts (HF_TOKEN)
//   nvidia       runtime/inference/nim-provider.ts (NVIDIA_API_KEY / SOLOMON_NVIDIA_API_KEY)
//   ollama       runtime/inference/kimi-provider.ts (OLLAMA_API_KEY: Kimi through Ollama's cloud)
//   github       connectors/api-key-handoff-catalog.ts (its own vault row and live probe)
//
// Getting a key is the owner's own act: Sol Ghost opens the page in his visible Chrome and a hidden paste box; it
// never signs up, accepts terms, types a password or passes a bot check. The value goes only to the vault.

export type KeyCharset = 'base62' | 'base62-dash' | 'base64url' | 'printable';

export interface KeyShapeSpec {
  /** The literal start every real key has (checked case-sensitively), when the provider uses one. */
  prefix?: string;
  minLength: number;
  maxLength: number;
  charset: KeyCharset;
}

export interface KeyProbeSpec {
  /** A GET that only reads (lists models, says who the key belongs to). */
  url: string;
  auth: 'bearer' | 'header';
  header?: string;
}

export interface FreeTierApi {
  /** The vault provider id (and the key-handoff catalog id when `handoff` is set). */
  id: string;
  label: string;
  /** The env var Solomon's lane reads first; `envAliases` are read by other lanes for the same key. */
  envName: string;
  envAliases?: readonly string[];
  /** What it powers in Solomon, in the owner's words. */
  lane: string;
  freeTier: string;
  signupUrl: string;
  keyPageUrl: string;
  /** Spoken while the page is open. */
  steps: string;
  shape: KeyShapeSpec;
  probe: KeyProbeSpec | null;
  /** Sealed through the key-handoff catalog's own row (its connector + live probe) instead of a device-key row. */
  handoff?: 'github';
}

export const FREE_TIER_API_CATALOG: readonly FreeTierApi[] = Object.freeze([
  {
    id: 'tavily', label: 'Tavily', envName: 'SOLOMON_TAVILY_API_KEY', envAliases: ['SEARCH_API_KEY'],
    lane: 'factual web search for research answers', freeTier: '1,000 searches a month free, no card',
    signupUrl: 'https://app.tavily.com/sign-in', keyPageUrl: 'https://app.tavily.com/home',
    steps: 'Sign in or sign up, then copy the API key shown on your dashboard.',
    shape: { prefix: 'tvly-', minLength: 20, maxLength: 120, charset: 'base62-dash' }, probe: null,
  },
  {
    id: 'groq', label: 'Groq', envName: 'GROQ_API_KEY',
    lane: 'fast cloud models for coding overflow', freeTier: 'free tier with rate limits, no card',
    signupUrl: 'https://console.groq.com/login', keyPageUrl: 'https://console.groq.com/keys',
    steps: 'Sign in, press Create API Key, name it Solomon, and copy it.',
    shape: { prefix: 'gsk_', minLength: 40, maxLength: 100, charset: 'base62-dash' },
    probe: { url: 'https://api.groq.com/openai/v1/models', auth: 'bearer' },
  },
  {
    id: 'gemini', label: 'Google Gemini', envName: 'GEMINI_API_KEY', envAliases: ['GOOGLE_API_KEY'],
    lane: 'Gemini models (cloud overflow, coding)', freeTier: 'Google AI Studio free tier, no card',
    signupUrl: 'https://aistudio.google.com/app/apikey', keyPageUrl: 'https://aistudio.google.com/app/apikey',
    steps: 'Sign in with your Google account, press Create API key, and copy it.',
    shape: { prefix: 'AIza', minLength: 39, maxLength: 39, charset: 'base64url' },
    probe: { url: 'https://generativelanguage.googleapis.com/v1beta/models', auth: 'header', header: 'x-goog-api-key' },
  },
  {
    id: 'openrouter', label: 'OpenRouter', envName: 'OPENROUTER_API_KEY',
    lane: 'one key for many cloud models, including free ones', freeTier: 'free models with daily limits, no card',
    signupUrl: 'https://openrouter.ai/settings/keys', keyPageUrl: 'https://openrouter.ai/settings/keys',
    steps: 'Sign in, press Create Key, name it Solomon, and copy it.',
    shape: { prefix: 'sk-or-', minLength: 40, maxLength: 140, charset: 'base62-dash' },
    probe: { url: 'https://openrouter.ai/api/v1/key', auth: 'bearer' },
  },
  {
    id: 'mistral', label: 'Mistral', envName: 'MISTRAL_API_KEY',
    lane: 'Mistral models (coding overflow)', freeTier: 'free Experiment plan, no card',
    signupUrl: 'https://console.mistral.ai/api-keys', keyPageUrl: 'https://console.mistral.ai/api-keys',
    steps: 'Sign in, choose the free Experiment plan if it asks, press Create new key, and copy it.',
    shape: { minLength: 32, maxLength: 64, charset: 'base62' },
    probe: { url: 'https://api.mistral.ai/v1/models', auth: 'bearer' },
  },
  {
    id: 'huggingface', label: 'Hugging Face', envName: 'HF_TOKEN',
    lane: 'model downloads and Hugging Face inference', freeTier: 'free account, no card',
    signupUrl: 'https://huggingface.co/join', keyPageUrl: 'https://huggingface.co/settings/tokens',
    steps: 'Sign in, press Create new token, pick Read, and copy it.',
    shape: { prefix: 'hf_', minLength: 30, maxLength: 80, charset: 'base62' },
    probe: { url: 'https://huggingface.co/api/whoami-v2', auth: 'bearer' },
  },
  {
    id: 'nvidia', label: 'NVIDIA NIM', envName: 'NVIDIA_API_KEY', envAliases: ['SOLOMON_NVIDIA_API_KEY'],
    lane: 'NVIDIA-hosted models (inference overflow)', freeTier: 'free developer access, no card',
    signupUrl: 'https://build.nvidia.com/settings/api-keys', keyPageUrl: 'https://build.nvidia.com/settings/api-keys',
    steps: 'Sign in with your NVIDIA account, press Generate API Key, and copy it.',
    shape: { prefix: 'nvapi-', minLength: 40, maxLength: 140, charset: 'base62-dash' }, probe: null,
  },
  {
    id: 'ollama', label: 'Ollama Cloud', envName: 'OLLAMA_API_KEY', envAliases: ['SOLOMON_KIMI_API_KEY'],
    lane: 'Kimi and other cloud models through Ollama', freeTier: 'free cloud usage with hourly and daily limits',
    signupUrl: 'https://ollama.com/signup', keyPageUrl: 'https://ollama.com/settings/keys',
    steps: 'Sign in, press Add API Key, name it Solomon, and copy it.',
    shape: { minLength: 20, maxLength: 200, charset: 'printable' }, probe: null,
  },
  {
    id: 'github', label: 'GitHub', envName: 'GITHUB_TOKEN', envAliases: ['GH_TOKEN'], handoff: 'github',
    lane: 'GitHub reads and the capability search', freeTier: 'free account, no card',
    signupUrl: 'https://github.com/signup', keyPageUrl: 'https://github.com/settings/personal-access-tokens/new',
    steps: 'Name it, pick the repositories and read permissions you want me to have, then generate it and copy it.',
    shape: { minLength: 20, maxLength: 255, charset: 'base62-dash' }, probe: null,
  },
]);

export function freeTierApi(id: unknown): FreeTierApi | null {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  return FREE_TIER_API_CATALOG.find((p) => p.id === key) ?? null;
}

/** The catalog row a stored env name belongs to (its own name or an alias). */
export function freeTierApiForEnv(envName: string): FreeTierApi | null {
  return FREE_TIER_API_CATALOG.find((p) => p.envName === envName || (p.envAliases ?? []).includes(envName)) ?? null;
}

const CHARSETS: Record<KeyCharset, (b: number) => boolean> = {
  base62: (b) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a),
  'base62-dash': (b) => CHARSETS.base62(b) || b === 0x2d || b === 0x5f,
  base64url: (b) => CHARSETS.base62(b) || b === 0x2d || b === 0x5f,
  printable: (b) => b > 0x20 && b < 0x7f && b !== 0x22 && b !== 0x27 && b !== 0x5c,
};

/** Pure: does this value have the provider's key shape? Checked on the bytes; nothing about the value is returned. */
export function matchesKeyShape(spec: KeyShapeSpec, value: string | Buffer): boolean {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8');
  if (bytes.length < spec.minLength || bytes.length > spec.maxLength) return false;
  if (spec.prefix && !bytes.subarray(0, spec.prefix.length).equals(Buffer.from(spec.prefix, 'utf8'))) return false;
  const ok = CHARSETS[spec.charset];
  // The prefix is literal (hf_, gsk_, sk-or-); the charset is the body's.
  for (const b of bytes.subarray(spec.prefix ? Buffer.byteLength(spec.prefix) : 0)) if (!ok(b)) return false;
  return true;
}

/** Public, key-free view (what the owner console and Ghost read). */
export function describeFreeTierApi(p: FreeTierApi) {
  return {
    id: p.id, label: p.label, envName: p.envName, envAliases: [...(p.envAliases ?? [])], lane: p.lane, freeTier: p.freeTier,
    signupUrl: p.signupUrl, keyPageUrl: p.keyPageUrl, steps: p.steps, shape: { ...p.shape }, hasProbe: Boolean(p.probe) || p.handoff === 'github',
  };
}
