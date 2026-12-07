// Source-directed learning followed by creation. Split the topic before the
// second means clause so library names do not become the browser search.
export function sourceLedCreation(text) {
  const match = /^(?:please\s+)?use\s+(?:https?:\/\/)?(?:www\.)?youtube\.com\s+to\s+learn\s+(.+?)\s+and\s+(?:use\s+)?(?:the\s+)?(.+?)\s+to\s+(?:create|make|produce)\s+(.+)$/is.exec(String(text ?? '').trim());
  if (!match || match[1].length > 180) return null;
  return {
    topic: match[1].trim(),
    libraries: ['skill', 'brain'].filter(name => new RegExp('\\b' + name + ' library\\b', 'i').test(match[2])),
    deliverable: /\b(?:film|video|movie)\b/i.test(match[3]) ? 'video' : 'other',
    durationSeconds: Number(/\b(\d{1,4})\s+seconds?\b/i.exec(match[3])?.[1]) || null,
    subject: /\b(?:yourself|kingmaker)\b/i.test(match[3]) ? 'Kingmaker' : null,
  };
}

// Classify the owner's utterance before contextual text or attachment paths are added.
export function requestIntent(input, tone = null) {
  const text = String(input ?? '').trim();
  const result = (kind, signal, structured = false, language = 'en', lane = kind) => ({ kind, signal, tone, structured, language, lane });
  const creation = sourceLedCreation(text);
  if (creation) return { ...result('order', 'named learning source and creation deliverable', false, 'en', 'create'), creation };
  const address = /^(?:#{1,4}\s*)?for\s*:\s*[^\n]+\n/i.test(text);
  const sections = text.split('\n').filter(line => /^\s*(?:\d+[.)]|#{1,4}\s|standing\.|acceptance\b|the work\b)/i.test(line)).length;
  const orderTitle = /^(?:#{1,4}\s*)?kingmaker\s*[—–-]\s*[^\n]+\n/i.test(text);
  if ((address || orderTitle) && sections >= 2) return result('order', 'order heading and structured instructions', true);
  const spanish = text.replace(/^(?:(?:oye|kingmaker|por favor)[,\s]+)+/iu, '');
  const es = (kind, signal) => result(kind, signal, false, 'es');
  if (/^¿?\s*(?:qué (?:es lo que )?(?:puedes|sabes) hacer|cuáles son tus (?:capacidades|funciones)|en qué (?:me )?puedes ayudar)(?:\s+(?:en|con)\s+[^\n?]+)?[?.!]*$/iu.test(spanish))
    return result('investigation', 'Spanish question about this copy’s capabilities', false, 'es', 'capabilities');
  if (/^\/(?:muse|claude|codex|grok)(?:\s|$)/i.test(text))
    return result('order', 'explicit seat invocation');
  if (/^(?:hola|gracias|buenos días|buenas (?:tardes|noches))[.! ,]*$/iu.test(spanish))
    return es('conversation', 'Spanish greeting or acknowledgment');
  if (/^(?:aprende|absorbe|incorpora|replica|añade un (?:complemento|conector))(?=\s|[.!]|$)/iu.test(spanish))
    return es('acquisition', 'Spanish learning directive');
  if (/^¿|^(?:qué|quién|cuándo|dónde|cómo|cuál|cuánto|por qué|para qué)(?=\s)/iu.test(spanish))
    return es('investigation', 'Spanish interrogative form');
  if (/^(?:haz|crea|redacta|escribe|abre|ejecuta|busca|compara|convierte|renderiza|arregla|instala|prepara|mu[eé]strame|dime)(?=\s|[.!]|$)/iu.test(spanish))
    return es('order', 'Spanish imperative form');
  if (/^(?:puedes|podrías|podr[aá]s)\s/iu.test(spanish)) {
    if (tone === 'rising' || (tone !== 'falling' && /\?$/.test(spanish)))
      return es('investigation', tone === 'rising' ? 'Spanish modal and rising pitch' : 'Spanish modal question');
    return es('order', tone === 'falling' ? 'Spanish modal and falling pitch' : 'Spanish polite directive');
  }
  if (/^(?:(?:hey|please|kingmaker)[, ]+)*(?:learn|distill|replicate|pick up|absorb|dock|add a (?:plugin|connector)|watch\b.{0,80}\blearn)\b/i.test(text))
    return result('acquisition', 'learning or hookup request');
  if (/^(?:hi|hello|hey|thanks|thank you|good (?:morning|evening))[.! ,]*$/i.test(text))
    return result('conversation', 'greeting or acknowledgment');
  const words = text.replace(/^(?:(?:hey|please|kingmaker)[, ]+)+/i, '');
  if (/^(?:who|what|why|where|when|which|how|is|are|was|were|did|does|has|have)\b/i.test(words))
    return result('investigation', 'interrogative clause');
  if (/^(?:can|could|would|will) you\b/i.test(words)) {
    if (/\b(?:explain|tell me (?:why|how|what|whether)|look into)\b/i.test(words))
      return result('investigation', 'request for evidence or explanation');
    if (tone === 'rising' || (tone !== 'falling' && /\?$/.test(words)))
      return result('investigation', tone === 'rising' ? 'modal clause and rising pitch' : 'modal question');
    if (/\byou\s+(?:build|make|write|run|render|fix|open|create|install|send|find|check)\b/i.test(words))
      return result('order', tone === 'falling' ? 'action request and falling pitch' : 'polite directive');
  }
  if (/^(?:build|make|write|run|render|fix|open|create|install|send|find|check|search|use|show|scan|convert|remove|stop|give|draft|produce|set|turn|read|compare|reconcile|help|change|update|summarize)\b/i.test(words))
    return result('order', 'imperative clause');
  if (/\?$/.test(words)) return result('investigation', 'question punctuation');
  return result('unclassified', 'no clear request shape');
}

// Short, normalized autocorrelation on the voiced tail of 16 kHz microphone PCM.
// Ignore unvoiced frames and do not keep audio or use delivery as authority.
export function voicedTailTone(samples) {
  if (!samples?.length) return null;
  const pitches = [];
  const width = 480;
  for (let start = Math.max(0, samples.length - 10400); start + width <= samples.length; start += 240) {
    let best = 0.78, period = 0;
    for (let lag = 40; lag <= 200; lag++) {
      let cross = 0, energyA = 0, energyB = 0;
      for (let offset = 2; offset < width - lag; offset += 2) {
        const i = start + offset;
        const a = samples[i] - samples[i - 2], b = samples[i + lag] - samples[i + lag - 2];
        cross += a * b;
        energyA += a * a;
        energyB += b * b;
      }
      const score = cross / Math.sqrt(energyA * energyB);
      if (energyA > 10000 && score > best + 0.025) { best = score; period = lag; }
    }
    if (period) pitches.push(16000 / period);
  }
  if (pitches.length < 8) return null;
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const ratio = median(pitches.slice(-4)) / median(pitches.slice(-8, -4));
  return ratio > 1.14 ? 'rising' : ratio < 0.87 ? 'falling' : null;
}
