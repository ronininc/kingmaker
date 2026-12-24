// Website P0 proof: the prerequisites a page must meet before anyone reviews its
// looks. Reads local files only, and reports what it did not check.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { sha256 } from './owner-gate.mjs';

const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3]) : null; };
export function proveSiteP0({ root, page = 'index.html', orderHosts = [] }) {
  const html = readFileSync(join(root, page), 'utf8'), live = html.replace(/<!--[\s\S]*?-->/g, ''), problems = [];
  const tags = name => live.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
  const need = (ok, code) => { if (!ok) problems.push(code); };
  need(/^\s*<!doctype html>/i.test(live), 'DOCTYPE'); need(attr(tags('html')[0] ?? '', 'lang'), 'LANGUAGE');
  need(/<title>\s*[^<\s][^<]*<\/title>/i.test(live), 'TITLE'); need(tags('h1').length === 1, 'ONE_H1');
  need(tags('meta').some(t => /viewport/i.test(attr(t, 'name') ?? '') && /width=device-width/i.test(attr(t, 'content') ?? '')), 'VIEWPORT');
  need(tags('meta').some(t => /^description$/i.test(attr(t, 'name') ?? '') && (attr(t, 'content') ?? '').trim()), 'DESCRIPTION');
  need(!/lorem ipsum|TODO:|REPLACE_ME|example\.com/i.test(live), 'PLACEHOLDER_TEXT');
  for (const t of tags('img')) if (attr(t, 'alt') === null) problems.push(`IMAGE_ALT ${attr(t, 'src') ?? '?'}`);
  const ids = new Set([...live.matchAll(/\sid\s*=\s*["']?([^"'\s>]+)/gi)].map(m => m[1]));
  const orders = [];
  for (const t of [...tags('a'), ...tags('img'), ...tags('script'), ...tags('link'), ...tags('source'), ...tags('video')]) {
    const link = attr(t, 'href') ?? attr(t, 'src');
    if (link === null) continue;
    if (link === '' || link === '#') { problems.push('EMPTY_LINK'); continue; }
    if (link.startsWith('#')) { need(ids.has(decodeURIComponent(link.slice(1))), `BROKEN_ANCHOR ${link}`); continue; }
    if (/^(tel:|mailto:|data:)/i.test(link)) continue;
    if (/^(https?:)?\/\//i.test(link)) { const url = new URL(link, 'https://x.invalid'); need(url.protocol === 'https:', `INSECURE_LINK ${link}`); if (orderHosts.includes(url.hostname)) orders.push(link); continue; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(link)) { problems.push(`UNSAFE_LINK ${link.slice(0, 40)}`); continue; }
    const file = normalize(decodeURIComponent(link.split(/[?#]/)[0]).replace(/^\/+/, ''));
    if (file.startsWith('..')) { problems.push(`UNSAFE_LINK ${link}`); continue; }
    const full = join(root, file), hit = existsSync(full) && (statSync(full).isFile() || existsSync(join(full, 'index.html')));
    need(hit, `MISSING_FILE ${link}`);
  }
  if (orderHosts.length) need(orders.length, 'ORDER_LINK');
  return { schema: 'kingmaker.site-p0/1', page, pageSha256: sha256(html), ok: !problems.length, problems: [...new Set(problems)],
    notChecked: ['rendered appearance', 'remote links respond', 'ordering completes'] };
}
