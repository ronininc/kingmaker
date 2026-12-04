export interface OsirisLiveViewIntent {
  place: string;
}

// A live geographic view is an evidence request. Keep this deliberately narrow:
// explicit creation/3-D language still belongs to Titan and God's Eye.
const CREATION_CUE = /\b(?:create|render|generate|build|make|model|3d|three[- ]dimensional|simulation|simulate|animate|animation|video|image)\b/i;
const NON_PLACE = /\b(?:dashboard|cockpit|screen|page|website|app|workflow|task|report|evidence|results?|feed box|camera controls?)\b/i;

export function parseOsirisLiveViewIntent(text: string): OsirisLiveViewIntent | null {
  const value = String(text ?? '').trim();
  if (!value || CREATION_CUE.test(value)) return null;
  const match = /\b(?:show\s+(?:me\s+)?(?:a\s+)?|give\s+(?:me\s+)?(?:a\s+)?|open\s+(?:a\s+)?|watch\s+(?:a\s+)?|see\s+(?:a\s+)?|(?:a\s+)?)?li(?:ve|fe)\s+(?:views?|feeds?|look)\s+(?:of|in|around|from|near)\s+(?:the\s+)?([a-z][a-z .'-]{1,60}?)(?:[?.!,]|$)/i.exec(value);
  const place = match?.[1]?.replace(/\s+/g, ' ').trim();
  if (!place || NON_PLACE.test(place) || place.split(/\s+/).length > 6) return null;
  return { place: place.toLowerCase() };
}
