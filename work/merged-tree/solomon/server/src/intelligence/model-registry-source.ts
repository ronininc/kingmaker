// MODEL REGISTRY SOURCE — a question about a named open-weight model is answered from its registry
// record, not from SEO pages about it.
//
// Measured 2026-09-25 (sbench sb-muhg1sxt-7pkg): "look at qwen 3.5 9b abliterated … who publishes it,
// license, size, would it run on my 8GB M3" searched the web, got three guide/listicle pages
// ("setup guide", "can I run", "best LLM for"), judged none of them on point, and answered with one
// search-result fragment. The facts asked for — publisher, licence, parameter count, file sizes — are
// not prose on a blog; they are STRUCTURED fields in the model's official registry record.
//
// For open weights that record is Hugging Face: a keyless public API gives the publisher (the repo
// owner), the licence (card metadata), the parameter count (safetensors total), the base model and the
// task, and a quantized repo's file listing gives the real GGUF sizes. This module recognises a named
// open-weight model, reads those records through the grounded-answer fetcher (governed, inbound-only)
// and returns them as plain factual passages attributed to the model's huggingface.co page.
//
// LITERAL ONLY. Every passage restates a field the registry returned; nothing is estimated or inferred
// (no "it will run on X" verdict — the file sizes are stated and the synthesis reasons from them). A
// question that names no open-weight family is left entirely to the ordinary search lane.

import type { FetchOutcome } from '../runtime/native-web-fetch.js';

const HF = 'https://huggingface.co';

// Families whose weights are published on Hugging Face. A bare family word is not enough (see detect).
const FAMILY = /\b(qwen|llama|gemma|mistral|mixtral|phi|deepseek|granite|falcon|olmo|smollm|glm|yi|nemotron|starcoder|codellama|kimi|command[- ]r)\s*[-v]?\s*(\d+(?:\.\d+)?)?/i;
const SIZE = /\b(\d+(?:\.\d+)?)\s?(b|m)\b/i;
const VARIANT = /\b(abliterated|uncensored|instruct|coder|gguf|mlx|chat|vl|thinking|base)\b/i;
const MODEL_CONTEXT = /\b(hugging\s?face|model\s+card|weights|open[- ]weights?|checkpoint|quanti[sz](?:ed|ation))\b/i;
const QUANTIZED_REPO = /gguf|mlx|awq|gptq|exl2|bnb|4bit|8bit/i;

export interface ModelRegistryQuestion {
  family: string;
  version: string | null;
  size: string | null;
  variant: string | null;
  /** Hugging Face search strings, most specific first. */
  searches: string[];
}

/** Recognise a question about a named open-weight model; null when there is none. */
export function detectModelRegistryQuestion(text: string): ModelRegistryQuestion | null {
  const t = String(text ?? '');
  const fam = FAMILY.exec(t);
  if (!fam) return null;
  const size = SIZE.exec(t);
  const variant = VARIANT.exec(t);
  // A family word alone ("llama farm", "yi" in a sentence) is not a model question: require a size,
  // a model variant, or explicit model context.
  if (!size && !variant && !MODEL_CONTEXT.test(t)) return null;
  const family = fam[1].toLowerCase().replace(/\s+/g, '-');
  const version = fam[2] ?? null;
  const sizeToken = size ? `${size[1]}${size[2].toLowerCase()}` : null;
  const variantToken = variant ? variant[1].toLowerCase() : null;
  const base = `${family}${version ?? ''}`;
  const searches = [
    sizeToken && variantToken ? `${base}-${sizeToken}-${variantToken}` : null,
    sizeToken ? `${base}-${sizeToken}` : null,
    variantToken ? `${base} ${variantToken}` : null,
    base,
  ].filter((s, i, all): s is string => Boolean(s) && all.indexOf(s) === i);
  return { family, version, size: sizeToken, variant: variantToken, searches };
}

export interface RegistryPassage { text: string; url: string; title: string }

type Fetcher = (url: string) => Promise<FetchOutcome>;

async function getJson(fetcher: Fetcher, url: string): Promise<unknown | null> {
  try {
    const page = await fetcher(url);
    if (!page.ok) return null;
    return JSON.parse(page.body);
  } catch {
    return null;
  }
}

interface HfListing { id: string; likes?: number; downloads?: number }
interface HfModel {
  id: string;
  author?: string;
  likes?: number;
  downloads?: number;
  lastModified?: string;
  pipeline_tag?: string;
  cardData?: { license?: string; base_model?: string | string[] };
  safetensors?: { total?: number };
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`;
const billions = (n: number) => `${(n / 1e9).toFixed(2)} billion`;
const plainId = (id: string) => id.split('/').pop()!.toLowerCase().replace(/[-_.]?(gguf|mlx|i1|awq|gptq)\b.*$/i, '');

/**
 * Read the registry records for the model a question names. Returns [] when nothing matches — the
 * ordinary search lane then answers on its own. Bounded: at most one search that finds candidates,
 * one model record and one file listing.
 */
export async function fetchModelRegistryPassages(question: ModelRegistryQuestion, fetcher: Fetcher): Promise<RegistryPassage[]> {
  let listings: HfListing[] = [];
  for (const search of question.searches) {
    const found = await getJson(fetcher, `${HF}/api/models?search=${encodeURIComponent(search)}&sort=downloads&direction=-1&limit=12`);
    if (Array.isArray(found) && found.length > 0) { listings = found as HfListing[]; break; }
  }
  const valid = listings.filter((m) => typeof m?.id === 'string' && /^[\w.-]+\/[\w.-]+$/.test(m.id));
  if (valid.length === 0) return [];

  // The ORIGINAL weights are the primary record (quantized repos are re-packagings of it); among
  // originals the most-liked is the one the community treats as canonical.
  const originals = valid.filter((m) => !QUANTIZED_REPO.test(m.id));
  const primaryListing = [...(originals.length ? originals : valid)].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))[0];
  const record = await getJson(fetcher, `${HF}/api/models/${primaryListing.id}`) as HfModel | null;
  if (!record || typeof record.id !== 'string') return [];

  const url = `${HF}/${record.id}`;
  const title = `Hugging Face model card — ${record.id}`;
  const passages: RegistryPassage[] = [];
  const author = record.author || record.id.split('/')[0];
  const updated = record.lastModified ? `, last updated ${record.lastModified.slice(0, 10)}` : '';
  const popularity = [record.downloads != null ? `${record.downloads.toLocaleString('en-US')} downloads` : null, record.likes != null ? `${record.likes} likes` : null].filter(Boolean).join(', ');
  passages.push({ url, title, text: `${record.id} is published on Hugging Face by ${author}${popularity ? ` (${popularity}${updated})` : updated}.` });
  if (record.cardData?.license) passages.push({ url, title, text: `The license of ${record.id} is ${record.cardData.license}.` });
  const bases = [record.cardData?.base_model].flat().filter((b): b is string => typeof b === 'string' && b.length > 0);
  const params = record.safetensors?.total;
  const facts = [
    params ? `has ${billions(params)} parameters` : null,
    record.pipeline_tag ? `is ${/^[aeiou]/i.test(record.pipeline_tag) ? 'an' : 'a'} ${record.pipeline_tag.replace(/-/g, ' ')} model` : null,
    bases.length ? `is derived from ${bases.join(', ')}` : null,
  ].filter(Boolean);
  if (facts.length) passages.push({ url, title, text: `${record.id} ${facts.join(', ')}.` });

  // File sizes come from the most-downloaded quantized (GGUF) repo of the SAME model.
  const target = plainId(record.id);
  const ggufRepo = valid
    .filter((m) => /gguf/i.test(m.id) && plainId(m.id).includes(target.replace(/^huihui-/, '')))
    .sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0))[0];
  if (ggufRepo) {
    const tree = await getJson(fetcher, `${HF}/api/models/${ggufRepo.id}/tree/main`);
    if (Array.isArray(tree)) {
      const sizes = (tree as Array<{ path?: string; size?: number }>)
        .filter((f) => typeof f.path === 'string' && /\.gguf$/i.test(f.path) && !/mmproj/i.test(f.path) && Number.isFinite(f.size))
        .map((f) => ({ quant: (/\.(Q\d[\w]*|IQ\d[\w]*|f16|bf16)\.gguf$/i.exec(f.path!)?.[1] ?? f.path!), size: f.size as number }))
        .filter((f) => /^(Q3_K_M|Q4_K_M|Q5_K_M|Q6_K|Q8_0|f16)$/i.test(f.quant))
        .sort((a, b) => a.size - b.size);
      if (sizes.length) {
        passages.push({
          url: `${HF}/${ggufRepo.id}`,
          title: `Hugging Face GGUF files — ${ggufRepo.id}`,
          text: `Quantized GGUF files of this model (${ggufRepo.id}) are ${sizes.map((s) => `${s.quant} ${gb(s.size)}`).join(', ')}; the file size is the minimum memory the weights need before context.`,
        });
      }
    }
  }
  return passages;
}
