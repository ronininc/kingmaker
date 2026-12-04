// LLM style planner — the SURGICAL model escalation for the spatial loop. The engine
// tries the DETERMINISTIC style map first (free, instant); only when that can't resolve
// the intent does the route call this, which constrains the LOCAL model to emit a JSON
// style spec (structured output — I never parse free text). Fails soft to null so
// the caller degrades gracefully when no local model is available.
import { runOllamaStructuredGeneration } from '../runtime/ollama-local-provider.js';

const STYLE_SCHEMA = {
  type: 'object',
  properties: {
    material: { type: 'string' },
    accent: { type: 'string' },
    emissive: { type: 'boolean' },
    era: { type: 'string' },
  },
  required: ['era', 'material'],
} as const;

export async function planStyleWithLlm(intent: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await runOllamaStructuredGeneration({
      prompt: `Restyle a 3D scene object per this instruction: "${String(intent).slice(0, 400)}". Emit the style spec only.`,
      system: 'You output ONLY a JSON style spec for a 3D object: material (one or two words), accent (a hex color like #5fe3ff), emissive (boolean), era (one word describing the aesthetic). No prose, no explanation.',
      schema: STYLE_SCHEMA as unknown as Record<string, unknown>,
      timeoutMs: 6000,
    });
    return (r.ok && r.value && typeof r.value === 'object') ? (r.value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
