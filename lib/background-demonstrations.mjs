// Public discovery metadata is kept apart from admitted methods. Nothing from
// the feed grants execution, becomes a prompt, or runs the replication checker.
import { appendFileSync, readFileSync } from 'node:fs';

export const DEMONSTRATION_FEED =
  'https://www.youtube.com/feeds/videos.xml?channel_id=UCSMOQeBJ2RAnuFungnQOxLg';
const videoId = /^[a-zA-Z0-9_-]{11}$/;
const LIMIT = 128 * 1024;
const PERIOD = 60 * 60_000;
const STOP = new Set(['find', 'show', 'learn', 'tutorial', 'tutorials', 'video', 'videos', 'demonstration', 'demo', 'about', 'please', 'want', 'with', 'blender']);

function terms(text) {
  return new Set((String(text).toLowerCase().match(/\b[a-z0-9]{3,}\b/g) ?? []).filter(word => !STOP.has(word)));
}

function parseEntries(xml, at) {
  const findings = [];
  for (const match of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)) {
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(match[1])?.[1];
    const title = /<title>([^<]+)<\/title>/.exec(match[1])?.[1]
      ?.replace(/&(?:amp|quot|apos|lt|gt);/g, code => ({ '&amp;':'&', '&quot;':'"', '&apos;':"'", '&lt;':'<', '&gt;':'>' })[code])
      .replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    if (!id || !videoId.test(id) || !title) continue;
    findings.push({ event: 'found', id, at, source: DEMONSTRATION_FEED, title: title.slice(0, 240),
      checker: 'replicate-and-compare-demonstrated-end-state', verification: 'unverified' });
    if (findings.length >= 15) break;
  }
  return findings;
}

export function createBackgroundDemonstrations({ journal, busy, enabled = () => true, now = Date.now, fetchImpl = fetch }) {
  const findings = new Map(), offered = new Set(), pending = new Map();
  let lastScan = 0;
  let running = false;
  let history = '';
  try { history = readFileSync(journal, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const line of history.split('\n').filter(Boolean)) {
    const event = JSON.parse(line);
    if (event.event === 'found' && videoId.test(event.id)) findings.set(event.id, event);
    if (event.event === 'offered') offered.add(event.id);
    if (event.event === 'cycle') lastScan = Date.parse(event.at) || lastScan;
  }
  const record = event => appendFileSync(journal, JSON.stringify(event) + '\n', { mode: 0o600 });

  async function tick() {
    const time = now();
    if (running || !enabled() || busy() || (lastScan && time - lastScan < PERIOD)) return false;
    running = true;
    lastScan = time;
    const at = new Date(time).toISOString();
    try {
      const r = await fetchImpl(DEMONSTRATION_FEED, { redirect: 'error', signal: AbortSignal.timeout(12000) });
      if (!r.ok || !r.body) throw Error(`feed-http-${r.status}`);
      let length = 0;
      const chunks = [];
      for await (const chunk of r.body) {
        length += chunk.byteLength;
        if (length > LIMIT) throw Error('feed-too-large');
        chunks.push(Buffer.from(chunk));
      }
      const xml = Buffer.concat(chunks).toString('utf8');
      if (!/<feed\b/.test(xml)) throw Error('unexpected-feed-format');
      let added = 0;
      for (const finding of parseEntries(xml, at)) {
        if (findings.has(finding.id)) continue;
        record(finding);
        findings.set(finding.id, finding);
        added++;
      }
      record({ event: 'cycle', at, source: DEMONSTRATION_FEED, status: 'ok', added });
      return true;
    } catch (error) {
      record({ event: 'cycle', at, source: DEMONSTRATION_FEED, status: 'failed',
        reason: error.message.slice(0, 160) });
      return false;
    } finally { running = false; }
  }

  function offer(text, conversation) {
    if (pending.has(conversation) || !/\b(?:find|show|learn|looking for)\b/i.test(text) ||
        !/\b(?:tutorial|video|demo|demonstration)\b/i.test(text) || !/\bblender\b/i.test(text)) return null;
    const want = terms(text);
    const matches = [...findings.values()].filter(row => !offered.has(row.id))
      .map(row => ({ row, score: [...terms(row.title)].filter(word => want.has(word)).length }))
      .filter(match => match.score > 0)
      .sort((a, b) => b.score - a.score);
    const finding = matches[0]?.row;
    if (!finding) return null;
    record({ event: 'offered', id: finding.id, at: new Date(now()).toISOString() });
    offered.add(finding.id);
    pending.set(conversation, finding);
    return finding;
  }

  function decide(conversation, kind) {
    const finding = pending.get(conversation);
    if (!finding) return null;
    if (kind !== 'yes' && kind !== 'no') { pending.delete(conversation); return null; }
    record({ event: kind === 'yes' ? 'headless-intake-approved' : 'declined', id: finding.id,
      at: new Date(now()).toISOString(), verification: finding.verification });
    pending.delete(conversation);
    return { ...finding, approved: kind === 'yes', url: `https://www.youtube.com/watch?v=${finding.id}` };
  }

  return { tick, offer, decide };
}
