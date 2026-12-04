// ── GOD'S EYE VOICE ─────────────────────────────────────────────────────────────────────────────
//
// God's Eye (the Cesium live-intel console, vendored at upstream-tools/gods-eye-full) is Solomon's
// surface for the REAL planet: "show me London" flies there, "scan it" switches on what is live
// around that view (flights, cameras, satellites, quakes, traffic, vessels), and layer commands
// toggle feeds by voice. Solomon conducts God's Eye's own action runner through the Solomon bridge
// (src/solomon/bridge.js in the upstream checkout) — it never re-implements the globe.
//
// Pure + deterministic: transcript (+ the last place this conversation showed) → an intent with the
// exact bridge commands and the spoken line. Construction asks ("build / render / make a 3-D scene
// or game of X") are NOT God's Eye — they stay on the world/Titan construction lanes.

import { isToolDiscoveryRequest } from './tool-discovery.js';
import { isPlacesNearRequest } from './places-near.js';
import { subjectReferencesRealPlace } from './outcome-engine-router.js';
import { isGodsEyeInstalled } from './gods-eye-install.js';
import { ASK_HOME_PROMPT, resolveDeviceHomeLocationSync, type DeviceHomeLocation } from './device-location.js';

export interface GodsEyeCommand {
  tool: string;
  args: Record<string, unknown>;
}

export type GodsEyeIntentKind = 'show' | 'scan' | 'street' | 'layer' | 'globe' | 'stop';

export interface GodsEyeIntent {
  kind: GodsEyeIntentKind;
  /** The place the view is about (null when a scan/layer command has no place yet). */
  place: string | null;
  commands: GodsEyeCommand[];
  spoken: string;
  /** True when "scan it" had no prior place — Solomon asks where instead of guessing. */
  needsPlace?: boolean;
}

// Build / render / make … a scene, model, game, level, replica, twin → construction lanes.
const CONSTRUCTION = /\b(?:build|render|construct|model|generate|create|make|design)\b[\s\S]*\b(?:scene|3-?d|model|world|game|level|replica|twin|simulation|animation|movie|video)\b|\b(?:game|level|cut\s*scene|cutscene)\b/i;

// The program is called "Ronin Atlas" (operator decision 2026-10-07; God's Eye internally). "God's Eye"
// stays an accepted spoken alias, and the likely speech-to-text slips for "Ronin" ("Ronan", "Ronen") are
// recognised too, so every phrasing below behaves identically under either name.
export const ATLAS_NAME_SOURCE = String.raw`(?:god['’]?s?\s*eye|ron+[aeio]n[\s-]*atlas)`;
const GODS_EYE_NAME = new RegExp(String.raw`\b${ATLAS_NAME_SOURCE}\b`, 'i');

// An EXPLICIT 3-D ask about a place ("show me downtown Phoenix in 3D", "a 3-D view of Tempe") is the
// CONSTRUCTED-world lane (world-command.ts), not the live globe: the operator named the medium. The
// CONSTRUCTION cue above only catches it when a build verb is present, so "show me X in 3D" slipped
// through to God's Eye as a 'show' with the place "downtown Phoenix in 3D". Naming God's Eye outright
// still wins ("use god's eye to show me London in 3D").
const EXPLICIT_3D = /\b(?:in\s+)?(?:3-?d|three[- ]d(?:imensional)?)\b/i;

// "(no,) (use|open) ronin atlas / god's eye (and|to) show me …", "show me …", "take me to …", "fly to …".
const LEAD_IN = new RegExp(String.raw`^(?:(?:no|nah|ok(?:ay)?|hey|please|solomon)[,.!\s]+)*(?:(?:use|open|launch|pull\s+up|bring\s+up)\s+${ATLAS_NAME_SOURCE}(?:\s+(?:and|to|then))?\s+)?`, 'i');
const THING_NOT_PLACE = /\b(?:tools?|software|apps?|applications?|librar(?:y|ies)|repos?|packages?|frameworks?|models?|plugins?|extensions?|programs?|alternatives?|ideas?|ways?|examples?|options?)\b|\b(?:to|for)\s+(?:you|your|me|my|us|our|make|help|get|improve|run)\b/i;
const SHOW = /^(?:show\s+(?:me\s+)?|take\s+me\s+to\s+|fly\s+(?:me\s+)?(?:to|over)\s+|go\s+to\s+|zoom\s+(?:in\s+)?(?:to|on)\s+|pull\s+up\s+|bring\s+up\s+|look\s+at\s+|find\s+)(.+)$/i;

// Things "show me" can name that are NOT places.
const NOT_A_PLACE = /^(?:how\b|what\b|why\b|when\b|who\b|my\b|me\b|your\b|you\b|it\b|this\b|that\b|them\b|a\s|an\s|some\s|all\s|every\b|the\s+(?:weather|forecast|news|latest|results?|sources?|evidence|code|answer|report|poster|video|image|picture|logo|chart|graph|numbers?|data|leads?|deals?|contacts?|pipeline|crm|dashboard|menu|settings?|options?|difference|way)\b|(?:leads?|deals?|contacts?|pipeline|crm|dashboard|settings?|options?|sources?|evidence|code|results?)\b)/i;

const SCAN = /\bscan\b(?:\s+(.*))?$/i;
// "scan this document / my inbox / the code for bugs / for vulnerabilities" is not a place.
const SCAN_NOT_A_PLACE = /\b(?:document|doc|file|pdf|page|receipt|invoice|qr|barcode|code|repo|repository|project|folder|inbox|email|mail|messages?|network|ports?|system|computer|machine|disk|drive|image|photo|picture|screenshot|card|id|passport|text|contract)s?\b|^(?:for|my|your)\b/i;
// Picture / video / weather asks keep their own lanes even when they name a place.
const OTHER_LANE = /\b(?:image|picture|photo(?:graph)?|drawing|illustration|logo|poster|flyer|painting|sketch|movie|film|video|clip|animation|trailer|reel|weather|forecast|temperature|news|headlines?)s?\b/i;
const SCAN_SELF = /^(?:it|this|that|here|there|the\s+(?:area|city|place|view|region)|around(?:\s+(?:here|there))?|live|now|again)?[\s.!?]*$/i;

const LAYER_WORDS: Array<[RegExp, string, string]> = [
  [/\b(?:cameras?|cctv|webcams?)\b/i, 'cctv', 'cameras'],
  [/\b(?:military\s+(?:flights?|aircraft|planes?))\b/i, 'military', 'military aircraft'],
  [/\b(?:flights?|planes?|aircraft|airplanes?|air\s+traffic)\b/i, 'flights', 'flights'],
  [/\b(?:satellites?|iss|space\s+station)\b/i, 'satellites', 'satellites'],
  [/\b(?:earthquakes?|quakes?|seismic)\b/i, 'earthquakes', 'earthquakes'],
  [/\b(?:traffic|road\s+traffic|cars)\b/i, 'traffic', 'road traffic'],
  [/\b(?:ships?|vessels?|boats?|maritime|ais)\b/i, 'ais-live-vessels', 'vessels'],
  [/\b(?:rocket\s+)?launch(?:es)?\b/i, 'rocket-launches', 'launches'],
  [/\bradio\b/i, 'radio', 'radio'],
];
const LAYER_ON = /\b(?:show|turn\s+on|enable|switch\s+on|put\s+up|add|display)\b/i;
const LAYER_OFF = /\b(?:hide|turn\s+off|disable|switch\s+off|remove|clear)\b/i;
const LAYER_PLACE = /\b(?:in|from|near|around|over|above|at)\s+(.+)$/i;

// Ground-level exploration is an observation request, not a request to construct a synthetic
// 3-D scene. God's Eye can fly to the place, enable its public-camera mesh, focus the nearest
// available camera and expose the CCTV panel. The camera is fixed and coverage-bound; this never
// claims the continuous panoramic coverage of Google Street View.
const STREET_LEVEL = /\b(?:street[ -]?(?:level|view)|ground[ -]?level|camera\s+view|cctv\s+view|look\s+through\s+(?:a\s+)?camera)\b/i;
const STREET_PLACE = /\b(?:in|from|of|near|around|at)\s+(.+)$/i;
const CAMERA_CYCLE = /\b(next|previous|prev|last)\s+(?:public\s+)?(?:camera|cctv|view)\b/i;

const GLOBE = /\b(?:zoom\s+(?:all\s+the\s+way\s+)?out|globe\s+view|whole\s+(?:world|planet|earth|globe)|show\s+me\s+the\s+(?:world|planet|earth|globe))\b/i;
const STOP = /\b(?:stop\s+tracking|stop\s+following|release\s+the\s+camera)\b/i;

/** Strip the words that describe HOW to show a place, leaving the place. */
export function cleanPlace(raw: string): string {
  return String(raw || '')
    .replace(/\bphenix(?:\s*,?\s*arizona|\s*,?\s*az)?\b/gi, 'Phoenix, Arizona')
    .replace(new RegExp(String.raw`\b(?:using|through|via|with|on)\s+${ATLAS_NAME_SOURCE}(?:\s+(?:and|with)\s+osiris(?:\s+ai)?)?\b`, 'gi'), ' ')
    .replace(/\b(?:using|through|via|with|and)\s+osiris(?:\s+ai)?\b/gi, ' ')
    .replace(/\b(?:in\s+)?real[\s-]?life\b/gi, ' ')
    .replace(new RegExp(String.raw`\b(?:live|right\s+now|in\s+real\s+time|real[\s-]?time|on\s+${ATLAS_NAME_SOURCE}|with\s+${ATLAS_NAME_SOURCE}|from\s+above|from\s+space|please|for\s+me|now)\b`, 'gi'), ' ')
    .replace(/^\s*(?:the\s+city\s+of|the\s+town\s+of)\s+/i, '')
    .replace(/[.,!?;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function titleCase(place: string): string {
  return place.replace(/\b([a-z])([a-z'’]*)/g, (_m, a: string, b: string) => (['of', 'the', 'and', 'de', 'la', 'del'].includes(a + b) ? a + b : a.toUpperCase() + b));
}

function layerFor(text: string): { layerId: string; label: string } | null {
  for (const [re, layerId, label] of LAYER_WORDS) if (re.test(text)) return { layerId, label };
  return null;
}

/**
 * Parse a transcript into a God's Eye intent, or null when it is not a God's Eye command.
 * `lastPlace` is the place this conversation last showed ("scan it" resolves against it).
 */
// "cameras near me" / "scan my area" name the OPERATOR's own spot, not a place called "me" (which a
// geocoder resolves to Maine). Those resolve to THIS DEVICE's home (device-location.ts); a named
// place is never touched.
const SELF_PLACE = /^(?:me|here|us|(?:right|over)\s+here|where\s+i\s+am|(?:around|near)\s+(?:me|here|us)|my\s+(?:area|location|place|city|town|house|home|neighbou?rhood))$/i;
export function isSelfPlace(place: string | null | undefined): boolean { return SELF_PLACE.test(String(place ?? '').trim()); }

/**
 * Parse a transcript into a God's Eye intent, or null when it is not a God's Eye command.
 * A self-reference ("near me") flies to THIS DEVICE's home by coordinates; unknown home → ask.
 */
export function parseGodsEyeIntent(transcript: string, lastPlace: string | null = null, deps: { home?: () => DeviceHomeLocation } = {}): GodsEyeIntent | null {
  const intent = parseGodsEyeIntentRaw(transcript, lastPlace);
  if (!intent || !intent.place || !isSelfPlace(intent.place)) return intent;
  const home = (deps.home ?? (() => resolveDeviceHomeLocationSync()))();
  if (home.lat === null || home.lng === null) {
    return { kind: intent.kind, place: null, commands: [], needsPlace: true, spoken: home.askPrompt ?? ASK_HOME_PROMPT };
  }
  const label = home.label ?? `${home.lat.toFixed(3)}, ${home.lng.toFixed(3)}`;
  const selfWord = intent.place;
  const commands = intent.commands.map((c) => (c.tool === 'fly_to_location' && isSelfPlace(String(c.args.query ?? ''))
    ? { tool: 'fly_to_location', args: { latitude: home.lat, longitude: home.lng, rangeM: 12000 } }
    : c));
  return { ...intent, place: label, commands, spoken: intent.spoken.split(titleCase(selfWord)).join(titleCase(label)) };
}

function parseGodsEyeIntentRaw(transcript: string, lastPlace: string | null = null): GodsEyeIntent | null {
  const raw = String(transcript || '').trim();
  if (!raw) return null;
  const mentionsGodsEye = GODS_EYE_NAME.test(raw);
  // "street level" contains the word "level", but is an observation request. Only route genuine
  // scene/game/model construction to Titan; do not let that broad construction cue steal CCTV.
  if (CONSTRUCTION.test(raw) && !STREET_LEVEL.test(raw)) return null;
  if (EXPLICIT_3D.test(raw) && !mentionsGodsEye && !STREET_LEVEL.test(raw)) return null;
  // Common speech-to-text slips for "show me" ("shoe me", "sho me", "so me") are normalized first.
  const text = raw.replace(LEAD_IN, '').replace(/^(?:shoe|sho|shew|so)\s+me\b/i, 'show me').trim() || raw;

  if (STOP.test(text)) {
    return { kind: 'stop', place: lastPlace, commands: [{ tool: 'stop_tracking', args: {} }], spoken: 'Released the camera.' };
  }
  if (GLOBE.test(text)) {
    return { kind: 'globe', place: null, commands: [{ tool: 'zoom_to_globe', args: {} }], spoken: 'Here is the whole planet.' };
  }

  const cycle = CAMERA_CYCLE.exec(text);
  if (cycle && (mentionsGodsEye || lastPlace || /\bcctv\b/i.test(text))) {
    const direction = /^(?:previous|prev|last)$/i.test(cycle[1]) ? 'previous' : 'next';
    return {
      kind: 'street', place: lastPlace,
      commands: [{ tool: 'control_cctv', args: { action: direction } }],
      spoken: `${direction === 'next' ? 'Next' : 'Previous'} available public camera.`,
    };
  }

  if (STREET_LEVEL.test(text)) {
    const at = STREET_PLACE.exec(text);
    const candidate = at ? cleanPlace(at[1]) : null;
    const place = candidate && (isSelfPlace(candidate) || !NOT_A_PLACE.test(candidate)) ? candidate : lastPlace;
    if (!place) {
      return { kind: 'street', place: null, commands: [], needsPlace: true, spoken: 'Which place should I explore at street level?' };
    }
    const commands: GodsEyeCommand[] = [];
    if (!lastPlace || place.toLowerCase() !== lastPlace.toLowerCase()) commands.push({ tool: 'fly_to_location', args: { query: place } });
    commands.push(
      { tool: 'set_layer_visibility', args: { layerId: 'cctv', enabled: true } },
      { tool: 'control_cctv', args: { action: 'nearest' } },
      { tool: 'set_panel_open', args: { panelId: 'cctv-panel', open: true } },
    );
    return {
      kind: 'street', place, commands,
      spoken: `Opening the nearest available public camera around ${titleCase(place)}. This is fixed-camera coverage, not continuous Street View.`,
    };
  }

  const scan = SCAN.exec(text);
  if (scan) {
    const tail = String(scan[1] || '').trim();
    if (tail && !SCAN_SELF.test(tail) && !isSelfPlace(cleanPlace(tail)) && (SCAN_NOT_A_PLACE.test(tail) || NOT_A_PLACE.test(tail))) return null;
    const place = SCAN_SELF.test(tail) ? lastPlace : cleanPlace(tail) || lastPlace;
    if (!place) {
      // A bare "scan it" with no God's Eye view yet is ambiguous (a document? a page?) — only claim
      // it when God's Eye was named.
      if (!mentionsGodsEye) return null;
      return { kind: 'scan', place: null, commands: [], needsPlace: true, spoken: 'Which place should I scan? Say "show me" a place first, or "scan London".' };
    }
    const shown = titleCase(place);
    const commands: GodsEyeCommand[] = [];
    if (!lastPlace || place.toLowerCase() !== lastPlace.toLowerCase()) commands.push({ tool: 'fly_to_location', args: { query: place } });
    commands.push({ tool: 'solomon_scan', args: {} });
    return { kind: 'scan', place, commands, spoken: `Scanning ${shown} live: flights, cameras, satellites, quakes, traffic and vessels are coming up on Ronin Atlas.` };
  }

  const layer = layerFor(text);
  if (layer && (LAYER_ON.test(text) || LAYER_OFF.test(text))) {
    const enabled = !LAYER_OFF.test(text);
    const at = LAYER_PLACE.exec(text);
    const place = at ? cleanPlace(at[1]) : lastPlace;
    const commands: GodsEyeCommand[] = [];
    if (at && place) commands.push({ tool: 'fly_to_location', args: { query: place } });
    commands.push({ tool: 'set_layer_visibility', args: { layerId: layer.layerId, enabled } });
    if (layer.layerId === 'cctv' && enabled) {
      commands.push(
        { tool: 'control_cctv', args: { action: 'nearest' } },
        { tool: 'set_panel_open', args: { panelId: 'cctv-panel', open: true } },
      );
    }
    const where = place ? ` over ${titleCase(place)}` : '';
    const spoken = enabled && layer.layerId === 'cctv'
      ? `Opening the nearest available public camera${place ? ` around ${titleCase(place)}` : ''}.`
      : enabled ? `Live ${layer.label} on${where}.` : `${layer.label[0].toUpperCase()}${layer.label.slice(1)} off.`;
    return { kind: 'layer', place: place || null, commands, spoken };
  }

  const show = SHOW.exec(text);
  // "pull up Ronin Atlas" / "show me Ronin Atlas": the program itself, not a place to fly to (falls to the name branch).
  const showsOnlyTheProgram = show ? GODS_EYE_NAME.test(show[1] ?? '') && !cleanPlace(String(show[1] ?? '').replace(GODS_EYE_NAME, ' ').replace(/^\s*(?:on|over|of|at)\s+/i, '')) : false;
  if (show && !showsOnlyTheProgram) {
    const place = cleanPlace(show[1]);
    if (!place || NOT_A_PLACE.test(place) || OTHER_LANE.test(place)) return null;
    // Things, not places: software-like nouns, purpose clauses ("… to make you …", "… for your …"),
    // or a long object are never flown to the globe (tool-discovery; 2026-09-28 "open source tools … on
    // an m3 8gb mac" became a God's Eye location).
    if (isToolDiscoveryRequest(text) || THING_NOT_PLACE.test(place) || place.trim().split(/\s+/).length > 6) return null;
    // "find taco shops near downtown Phoenix" asks for the PLACES, not a flight to a place named "Taco Shops Near
    // Downtown Phoenix": the places-near lane lists them (found live in Sol Ghost, 2026-10-07). Naming God's Eye
    // still sends it to the globe.
    if (!mentionsGodsEye && isPlacesNearRequest(text)) return null;
    // Only a REAL place goes to the live globe (the router's own real-place signal), unless God's Eye
    // was named outright.
    if (!mentionsGodsEye && !subjectReferencesRealPlace(`show me ${place}`).real) return null;
    return {
      kind: 'show',
      place,
      commands: [{ tool: 'fly_to_location', args: { query: place } }],
      spoken: `Here is ${titleCase(place)} on Ronin Atlas. Say "scan it" to bring up what is live there.`,
    };
  }

  // "ronin atlas London" / "god's eye on London" — the name plus a place, no verb.
  if (mentionsGodsEye) {
    // "open Ronin Atlas" is the program, not a flight to a place called "open": the verb that opens it is no place.
    const place = cleanPlace(text.replace(GODS_EYE_NAME, ' ')
      .replace(/^\s*(?:open|launch|start|show(?:\s+me)?|pull\s+up|bring\s+up|use|go\s+to|switch\s+to|turn\s+on)\b\s*/i, '')
      .replace(/^\s*(?:on|over|of|at)\s+/i, ''));
    if (place && !NOT_A_PLACE.test(place)) {
      return { kind: 'show', place, commands: [{ tool: 'fly_to_location', args: { query: place } }], spoken: `Here is ${titleCase(place)} on Ronin Atlas.` };
    }
    return { kind: 'show', place: lastPlace, commands: [], spoken: lastPlace ? `Ronin Atlas is on ${titleCase(lastPlace)}.` : 'Ronin Atlas is open. Where should I look?' };
  }
  return null;
}

/** What the app needs to open God's Eye and run this turn's commands through the bridge. */
export interface GodsEyeDirective {
  url: string;
  ready: boolean;
  kind: GodsEyeIntentKind;
  place: string | null;
  commands: GodsEyeCommand[];
  /** Set when God's Eye could not be brought up — shown instead of an empty frame. */
  reason?: string;
  /** False when the God's Eye checkout is not installed (unified check, gods-eye-install.ts). */
  installed?: boolean;
  /**
   * Present only when God's Eye was asked for BY NAME and is not installed: the pane shows a
   * "Set up God's Eye" button (POST /api/gods-eye/setup) with these facts, instead of a dead pane.
   */
  setup?: GodsEyeSetupOfferView;
}

/** What the pane shows before the operator starts setup (see gods-eye-setup.ts). */
export interface GodsEyeSetupOfferView {
  available: boolean;
  reason?: string;
  download: string;
  disk: string;
  dataNote: string;
  nodeWarning?: string;
}

// ── Route decision: never land on a dead pane ─────────────────────────────────────────────────────
//
// ROUTE-01 (operator 2026-09-25) sends "show me <place>" to God's Eye. On a fresh install God's Eye is
// not there, and that turned a working map answer into a pane saying "not installed". So:
//   • installed                       → God's Eye (ROUTE-01, unchanged)
//   • not installed, named outright    → God's Eye pane with a Set up God's Eye offer
//   • not installed, "show me <place>" → the live-map lane (an OpenStreetMap answer for that place)
//   • not installed, anything else     → not a God's Eye turn; normal routing
export type GodsEyeRouteDecision =
  | { lane: 'gods-eye'; intent: GodsEyeIntent }
  | { lane: 'setup-offer'; intent: GodsEyeIntent }
  | { lane: 'live-map'; intent: GodsEyeIntent; place: string; mapTranscript: string }
  | { lane: 'none' };

/** Did the operator name Ronin Atlas (or its former name, God's Eye) outright ("use ronin atlas", "gods eye on Berlin")? */
export function namesGodsEye(transcript: string): boolean {
  return GODS_EYE_NAME.test(String(transcript || ''));
}

export function decideGodsEyeRoute(
  transcript: string,
  lastPlace: string | null = null,
  options: { installed?: boolean } = {},
): GodsEyeRouteDecision {
  const intent = parseGodsEyeIntent(transcript, lastPlace);
  if (!intent) return { lane: 'none' };
  const installed = options.installed ?? isGodsEyeInstalled();
  if (installed) return { lane: 'gods-eye', intent };
  if (namesGodsEye(transcript)) return { lane: 'setup-offer', intent };
  if (intent.kind === 'show' && intent.place) {
    return { lane: 'live-map', intent, place: intent.place, mapTranscript: `show me a map of ${intent.place}` };
  }
  return { lane: 'none' };
}

/** The spoken line for an explicit God's Eye ask when it is not installed. */
export function godsEyeSetupOfferSpoken(setup: GodsEyeSetupOfferView): string {
  return setup.available
    ? `Ronin Atlas isn't installed yet. I can set it up for you — ${setup.download} to download. Use the Set up Ronin Atlas button.`
    : `Ronin Atlas isn't installed yet, and it can't be set up right now: ${setup.reason ?? 'setup is unavailable.'}`;
}

// ── Conversation memory: what God's Eye is looking at, per tenant + conversation ─────────────────
const LAST_PLACE_TTL_MS = 2 * 60 * 60 * 1000;
const lastPlaces = new Map<string, { place: string; at: number }>();
const key = (tenantId: string, conversationId: string) => `${tenantId}␟${conversationId}`;

export function rememberGodsEyePlace(tenantId: string, conversationId: string, place: string | null): void {
  if (!place) return;
  lastPlaces.set(key(tenantId, conversationId), { place, at: Date.now() });
}

export function recallGodsEyePlace(tenantId: string, conversationId: string, now = Date.now()): string | null {
  const hit = lastPlaces.get(key(tenantId, conversationId));
  if (!hit) return null;
  if (now - hit.at > LAST_PLACE_TTL_MS) {
    lastPlaces.delete(key(tenantId, conversationId));
    return null;
  }
  return hit.place;
}

/** Router predicate: is this transcript a God's Eye command (show / scan / layer / globe)? */
export function isGodsEyeRequest(transcript: string, lastPlace: string | null = null): boolean {
  return parseGodsEyeIntent(transcript, lastPlace) !== null;
}
