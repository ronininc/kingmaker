// WORLD COMMAND DETECTION — routes a real-place request to the 3-D CONSTRUCTED-WORLD lane.
//
// Operator decision (3-D-first for real places): a spoken request that references a real place with
// a spatial/view verb ("show me downtown Phoenix", "render the Chicago skyline", "build a model of
// the map around the harbour") is answered by CONSTRUCTING a navigable 3-D scene of that place from
// real OSM building footprints — not by the flat 2-D map lane. The 2-D live-map lane is DEMOTED to
// explicit asks ("show me a FLAT map", "street map of…"), which this detector deliberately excludes
// so they fall through to it. A "make a movie of X" stays on the video lane (also excluded here).
//
// Place detection reuses the deterministic prior `subjectReferencesRealPlace` (a geocoder proves it
// later; a false positive fails safe — it geocodes and either resolves or serves the offline sample,
// never a fabricated location). The verb gate keeps a bare place mention in a non-spatial sentence
// ("email the Paris office") out of the lane.

import { subjectReferencesRealPlace, MAP_AS_ACTION } from './outcome-engine-router.js';
import { isSatelliteImageryRequest } from './nasa-imagery-manifest.js';
import { isDriveRequest } from './control-surface/providers/drive/request.js';

/** A spatial-view / world-construction verb. Broad on purpose (3-D-first), but a verb IS required so
 *  an incidental place name in a non-spatial request never launches a render. */
const WORLD_VERB = /\b(?:show|render|build|construct|model|visuali[sz]e|explore|walk|drive|fly(?:\s+(?:over|through))?|take\s+me\s+(?:to|through)|tour|see|view|generate|create|make)\b/i;

/** A MOVING request ("fly/drive/walk through", "tour", "walkthrough") → the video walkthrough lane;
 *  a plain "show me <place>" stays the still. Deliberately narrow so a still request never triggers
 *  the (heavier) video render by accident. */
const WALKTHROUGH_CUE = /\b(?:fly|drive|walk)\s+(?:me\s+)?(?:through|down|along|around|into)\b|\b(?:fly[- ]?through|walk[- ]?through|drive[- ]?through|fly[- ]?over)\b|\bwalkthrough\b|\bflythrough\b|\btour\b|\btake\s+me\s+(?:on|for|through|down)\b|\bthrough\s+the\s+streets\b/i;

/** True when a world request asks to MOVE through the place (a video walkthrough) rather than see a still. */
export function isWalkthroughRequest(text: string): boolean {
  const t = String(text || '').trim();
  if (!t) return false;
  if (isSatelliteImageryRequest(t)) return false;
  return isWorldRequest(t) && WALKTHROUGH_CUE.test(t);
}

/** EXPLICIT 2-D map asks stay on the flat live-map lane — this lane stands down for them. */
const EXPLICIT_2D_MAP = /\b(?:flat|street|road|2-?d|topo(?:graphic)?)\s+map\b|\bmap\s+view\b|\bon\s+(?:a|the)\s+map\b/i;

/** A creative video request ("make a movie of X") belongs to the diffusion video lane, not here. */
const VIDEO_GEN = /\b(?:movie|film|video|clip|animation|animate|trailer|reel|footage)\b/i;

/** A WEATHER ask (typos included — "show me the wether in sudan" was routed HERE and offered a 3-D
 *  construction of the weather) belongs to the live-weather lane; this lane stands down for it. */
const WEATHER_ASK = /\b(?:weather|wether|wheather|weater|forecast|forcast|temperature|clima|tiempo|pron[oó]stico)\b/i;

/** An explicit FLAT-media request ("an image/photo/poster of X") belongs to the image/create lane —
 *  a request to construct or explore the PLACE ("show me / render / build <place>") does not name one. */
const FLAT_MEDIA_NOUN = /\b(?:image|picture|photo(?:graph)?|drawing|illustration|logo|poster|flyer|postcard|painting|sketch)\b/i;

/** A SOFTWARE / DIGITAL artifact ("build a website for a taco truck in Phoenix") belongs to CodeGen —
 *  the place names the CLIENT, not a scene to construct. Live 2026-09-27: that exact order was routed
 *  here and answered "the construction render is not available on this machine" instead of building
 *  the site. Bare "site"/"store" are deliberately NOT listed: "the construction site in Phoenix" and
 *  "the store on Main St" are real places someone may want to see in 3-D. */
const DIGITAL_ARTIFACT_NOUN = /\b(?:web\s*site|websites?|web\s*pages?|webpages?|landing\s*pages?|home\s*pages?|homepages?|web\s*apps?|webapps?|mobile\s+apps?|apps?|applications?|online\s+store|storefront|e-?commerce|shopify|crm|dashboard|portal|api|chat\s*bot|chatbot|bot|script|source\s+code|code(?:base)?|program|software|plugin|extension|newsletter|email\s+(?:template|campaign)|funnel|blog|booking\s+(?:page|system|site)|menu\s+site|online\s+menu|ordering\s+(?:page|site|system))\b/i;

/** A STORAGE "drive" is a noun, never the verb "drive (through)": "my google drive", "the USB drive", "OneDrive".
 *  Live 2026-10-08: "put the backup files … in my google drive" passed the verb gate on the word "drive" and was offered
 *  a 3-D model of "that place". The noun is blanked before the verb gate reads the sentence. */
const STORAGE_DRIVE_NOUN = /\b(?:google|g|i?cloud|one|share[d]?|team|hard|flash|thumb|usb|external|network|disk|ssd|backup|my|your|our|his|her|their)\s*drive\b|\bdrive\s+(?:folder|account|storage|link|files?)\b/gi;

/**
 * Does this transcript ask to CONSTRUCT/SEE a real place in 3-D? True iff it carries a spatial verb,
 * references a real place, and is not an explicit 2-D-map ask, a creative-video ask, or a flat-image ask.
 */
export function isWorldRequest(text: string): boolean {
  const t = String(text || '').trim();
  if (!t) return false;
  if (isSatelliteImageryRequest(t)) return false;
  if (EXPLICIT_2D_MAP.test(t)) return false; // explicit flat/street map → 2-D live-map lane
  if (VIDEO_GEN.test(t)) return false; // "make a movie of X" → diffusion video lane
  if (FLAT_MEDIA_NOUN.test(t)) return false; // "an image/photo/poster of X" → image/create lane
  if (WEATHER_ASK.test(t)) return false; // weather (typos included) → live-weather lane
  if (DIGITAL_ARTIFACT_NOUN.test(t)) return false; // a website/app/CRM/code → CodeGen; the place is the client
  if (isDriveRequest(t)) return false; // putting files into Google Drive → the files-into-Drive lane; "in a folder" is not a place
  const verbs = t.replace(STORAGE_DRIVE_NOUN, ' ');
  if (!WORLD_VERB.test(verbs) && !MAP_AS_ACTION.test(verbs)) return false; // must be a spatial-view/construction request ("map" only as an action)
  return subjectReferencesRealPlace(t).real === true;
}

/**
 * Best-effort display name of the requested place, for the plan's spoken preview only (the geocoder
 * resolves the authoritative coordinates at execute time). Returns '' when no clean name is present;
 * the caller then says "that place" rather than guessing.
 */
export function requestedWorldPlace(text: string): string {
  // "in 3D" names the medium, not part of the place ("downtown Phoenix in 3D" -> "downtown Phoenix").
  const t = String(text || '').replace(/\s+in\s+(?:3-?d|three[- ]d(?:imensional)?)\b/gi, ' ');
  const of = t.match(/\b(?:of|for|in|around|near|over|through|at|above)\s+(?:the\s+)?([A-Z][\w'’.-]*(?:\s+(?:of\s+|the\s+)?[A-Z][\w'’.-]*){0,3})/);
  if (of) return of[1].trim().slice(0, 80);
  const show = t.match(/\b(?:show|render|build|model|explore|walk|tour|construct|visuali[sz]e)\s+(?:me\s+)?(?:the\s+)?([A-Za-z][\w'’.-]*(?:\s+[\w'’.-]+){0,3})/i);
  if (show) return show[1].replace(/\b(?:a|the|me|3-?d|model|scene|of)\b/gi, '').trim().slice(0, 80);
  return '';
}
