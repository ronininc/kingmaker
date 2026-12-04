import { assertOutboundChannelAllowed } from '../runtime/network-policy.js';
import { assertResearchEgressClean } from '../runtime/egress-firewall.js';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

async function searchTavily(query: string, apiKey: string): Promise<SearchResponse> {
  assertOutboundChannelAllowed('search', 'https://api.tavily.com/search');
  assertResearchEgressClean('search', query, { reason: 'tavily search query' });
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey, query, max_results: 5 }),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return {
    query,
    results: (data.results ?? []).map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      snippet: r.content ?? '',
    })),
  };
}

async function searchSerper(query: string, apiKey: string): Promise<SearchResponse> {
  assertOutboundChannelAllowed('search', 'https://google.serper.dev/search');
  assertResearchEgressClean('search', query, { reason: 'serper search query' });
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({ q: query, num: 5 }),
  });
  if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
  const data = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return {
    query,
    results: (data.organic ?? []).map((r) => ({
      title: r.title ?? '',
      url: r.link ?? '',
      snippet: r.snippet ?? '',
    })),
  };
}

export async function webSearch(query: string): Promise<SearchResponse> {
  const provider = process.env.SEARCH_API_PROVIDER ?? 'tavily';
  const apiKey = process.env.SEARCH_API_KEY ?? '';
  if (!apiKey) {
    return { query, results: [] };
  }
  if (provider === 'serper') {
    return searchSerper(query, apiKey);
  }
  return searchTavily(query, apiKey);
}

export function formatSearchResults(response: SearchResponse): string {
  if (!response.results.length) return '';
  const lines = [`=== WEB SEARCH: "${response.query}" ===`];
  for (const r of response.results) {
    lines.push(`[${r.title}](${r.url})\n${r.snippet}`);
  }
  lines.push('=== END WEB SEARCH ===');
  return lines.join('\n');
}

