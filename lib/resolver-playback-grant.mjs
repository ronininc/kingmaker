import { scopedVideo } from './named-source-resolver.mjs';

export const playbackBodyLimit = 16 * 1024;
const delivery = /^[a-z0-9-]+\.googlevideo\.com$/;
const mediaType = /^(?:video|audio)\/(?:mp4|webm)(?:;|$)/i;
const sabrType = /^(?:application\/vnd\.yt-ump|application\/octet-stream)(?:;|$)/i;
const scriptType = /^(?:(?:application|text)\/(?:javascript|ecmascript))(?:;|$)/i;

export function playbackGrant(source, html) {
  const video = scopedVideo(source);
  const page = new URL(source);
  const scripts = new Set();
  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*(["'])([^"']+)\1/gi)) {
    const url = URL.parse(match[2].replaceAll('&amp;', '&'), page);
    if (url?.origin === page.origin && /^\/s\/player\/[a-z0-9_.\/-]+\.js$/i.test(url.pathname) &&
        !url.username && !url.password && !url.hash) scripts.add(url.href);
  }
  const prefix = /\bytInitialPlayerResponse\s*=\s*(?=\{)/.exec(html);
  if (!prefix) return null;
  const start = prefix.index + prefix[0].length;
  let end = start, depth = 0, quoted = false, escaped = false;
  for (; end < html.length; end++) {
    const ch = html[end];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) break;
  }
  let player;
  try { player = JSON.parse(html.slice(start, end + 1)); } catch { return null; }
  if (player.videoDetails?.videoId !== video || player.playabilityStatus?.status !== 'OK') return null;
  const stream = player.streamingData;
  const endpoints = new Map();
  const remember = (raw, mode) => {
    const url = typeof raw === 'string' ? URL.parse(raw) : null;
    if (url?.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
        !delivery.test(url.hostname) || url.pathname !== '/videoplayback') return;
    const entries = endpoints.get(url.host) ?? [];
    entries.push({ url, mode });
    endpoints.set(url.host, entries);
  };
  remember(stream?.serverAbrStreamingUrl, 'sabr');
  for (const f of [...(Array.isArray(stream?.formats) ? stream.formats : []),
    ...(Array.isArray(stream?.adaptiveFormats) ? stream.adaptiveFormats : [])]) {
    if (mediaType.test(f?.mimeType ?? '')) remember(f.url, 'media');
  }
  const bounded = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : null;
  const detail = player.videoDetails;
  const microformat = player.microformat?.playerMicroformatRenderer;
  const panels = Array.isArray(player.engagementPanels) ? player.engagementPanels : [];
  const captions = player.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  const metadata = {
    page: source, videoId: video, title: bounded(detail.title, 500),
    description: bounded(detail.shortDescription ?? microformat?.description?.simpleText, 16000),
    durationSeconds: Number(detail.lengthSeconds) || null,
    chapters: panels.flatMap(panel => {
      const entries = panel?.engagementPanelSectionListRenderer?.content?.macroMarkersListRenderer?.contents;
      return Array.isArray(entries) ? entries : [];
    }).slice(0, 150).map(entry => ({
      title: bounded(entry?.macroMarkersListItemRenderer?.title?.simpleText, 350),
      time: bounded(entry?.macroMarkersListItemRenderer?.timeDescription?.simpleText, 40),
    })).filter(entry => entry.title),
    captions: (Array.isArray(captions) ? captions : []).slice(0, 80).map(entry => ({
      language: bounded(entry.languageCode, 40),
      name: bounded(entry.name?.simpleText ?? entry.name?.runs?.[0]?.text, 150),
      kind: bounded(entry.kind, 40),
    })),
    transcript: null,
    facts: { author: bounded(detail.author, 300), viewCount: bounded(detail.viewCount, 40),
      publishDate: bounded(microformat?.publishDate, 60) },
  };
  return { scripts, endpoints, metadata };
}

export function classifyPlayback(grant, method, url, range) {
  if (!grant || !url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return;
  if (method === 'GET' && !range && grant.scripts.has(url.href)) return 'script';
  if (url.pathname !== '/videoplayback') return;
  if (range && (method !== 'GET' || !/^bytes=\d{1,12}-\d{0,12}$/.test(range))) return;
  for (const endpoint of grant.endpoints.get(url.host) ?? []) {
    if (endpoint.mode === 'media' && method === 'GET' && endpoint.url.href === url.href) return 'media';
    if (endpoint.mode !== 'sabr' || method !== 'POST') continue;
    const query = url.searchParams;
    if ([...new Set(query.keys())].length !== [...query.keys()].length) continue;
    const runtimeFields = {
      cpn: /^[A-Za-z0-9_-]{16}$/,
      cver: /^[0-9.]{1,30}$/,
      rn: /^\d{1,12}$/,
      alr: /^(?:[01]|yes|no)$/,
      n: /^[A-Za-z0-9_-]{1,256}$/,
    };
    const original = endpoint.url.searchParams;
    const runtime = key => Object.hasOwn(runtimeFields, key);
    if ([...original].every(([key, value]) => query.get(key) === value ||
          (key === 'n' && runtimeFields.n.test(query.get(key) ?? ''))) &&
        [...query].every(([key, value]) => runtime(key) ? runtimeFields[key].test(value) : original.has(key))) {
      return 'sabr';
    }
  }
}

export function playbackResponseAllowed(kind, type, status, range) {
  if (kind === 'script') return status === 200 && scriptType.test(type);
  if (kind === 'sabr') return status === 200 && sabrType.test(type);
  return (status === 200 || (status === 206 && range)) && mediaType.test(type);
}
