export const namedSourceTool = 'resolve_named_source';

export function scopedVideo(source) {
  const url = URL.parse(source);
  if (!url || url.origin !== 'https://www.youtube.com' || url.pathname !== '/watch' ||
      url.hash || url.username || url.password || !/^\?v=[A-Za-z0-9_-]{11}$/.test(url.search)) {
    throw Error('MEDIA_SINGLE_WATCH_URL_REQUIRED');
  }
  return url.searchParams.get('v');
}

function playerResponse(html) {
  const match = html.match(/(?:var\s+)?ytInitialPlayerResponse\s*=\s*(\{)/);
  if (!match) throw Error('MEDIA_PLAYER_RESPONSE_UNAVAILABLE');
  const start = match.index + match[0].length - 1;
  let depth = 0, quoted = false, escaped = false;
  for (let index = start; index < html.length; index++) {
    const ch = html[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(html.slice(start, index + 1));
  }
  throw Error('MEDIA_PLAYER_RESPONSE_INVALID');
}

export function describeWatchFormats({ source, html }) {
  const id = scopedVideo(source);
  const player = playerResponse(html);
  if (player.videoDetails?.videoId !== id) throw Error('MEDIA_VIDEO_SCOPE_MISMATCH');
  return ['formats', 'adaptiveFormats'].flatMap(group =>
    (Array.isArray(player.streamingData?.[group]) ? player.streamingData[group] : []).slice(0, 128)
      .map(item => ({
        group, itag: Number.isSafeInteger(item?.itag) ? item.itag : null,
        mimeType: typeof item?.mimeType === 'string' && /^[a-z0-9/;,."= _-]{1,120}$/i.test(item.mimeType) ? item.mimeType : null,
        direct: typeof item?.url === 'string', ciphered: typeof item?.signatureCipher === 'string' || typeof item?.cipher === 'string',
      })),
  );
}

export function resolveWatchStream({ source, html }) {
  const id = scopedVideo(source);
  const player = playerResponse(html);
  if (player.videoDetails?.videoId !== id) throw Error('MEDIA_VIDEO_SCOPE_MISMATCH');
  if (player.playabilityStatus?.status !== 'OK') throw Error('MEDIA_PUBLIC_PLAYBACK_UNAVAILABLE');
  const formats = [player.streamingData?.formats, player.streamingData?.adaptiveFormats]
    .flatMap(group => Array.isArray(group) ? group : []);
  const format = formats.find(item =>
    /^video\/mp4;\s*codecs="av01(?:\.|")/i.test(item?.mimeType ?? '') && typeof item.url === 'string');
  if (!format) {
    if (formats.some(item => /^video\/mp4;\s*codecs="av01(?:\.|")/i.test(item?.mimeType ?? '') &&
        (typeof item.signatureCipher === 'string' || typeof item.cipher === 'string'))) {
      throw Error('MEDIA_AV1_PLAYER_RESOLUTION_REQUIRED');
    }
    if (typeof player.streamingData?.serverAbrStreamingUrl === 'string') {
      // The listed formats contain metadata only. There is no per-format
      // cipher to decipher into a playable media URL.
      throw Error('MEDIA_SERVER_ABR_PLAYBACK_REQUIRED');
    }
    throw Error('MEDIA_DIRECT_AV1_STREAM_UNAVAILABLE');
  }
  const url = URL.parse(format.url);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !/^[a-z0-9-]+\.googlevideo\.com$/.test(url.hostname) || url.pathname !== '/videoplayback') {
    throw Error('MEDIA_STREAM_DESTINATION_REFUSED');
  }
  return url;
}

export function resolveNamedSource(name, { source, kind, content }) {
  if (name !== namedSourceTool) throw Error('MEDIA_RESOLVER_TOOL_UNKNOWN');
  if (kind === 'video') return resolveWatchStream({ source, html: content });
  if (kind !== 'article' && kind !== 'theory') throw Error('SOURCE_CHECKER_REQUIRED');
  if (typeof content !== 'string' || !content.trim()) throw Error('SOURCE_TEXT_EMPTY');
  // Keep only verbatim text from prose blocks. Links and page instructions
  // remain inert data. A later practical checker is required for promotion.
  const prose = content.replace(/<(script|style|template)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, '');
  const text = [...prose.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi)]
    .map(match => match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!text.length) throw Error('SOURCE_READABLE_TEXT_UNAVAILABLE');
  return { source, kind, excerpts: text.slice(0, 40), verification: 'unverified', capabilityAdmitted: false };
}
