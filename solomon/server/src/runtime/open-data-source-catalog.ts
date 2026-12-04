import { selectRoninIntelligenceSources } from '../packs/ronin-intelligence-source-pack/index.js';

// OPEN-DATA SOURCE CATALOG — the descriptor-only registry of open/public INFORMATION sources Solomon
// can pull, and the deterministic context selector that picks the RELEVANT ones for a command.
//
// This is the data-source analogue of capability-scout: capability-scout lists open-source TOOLS
// (repos/engines Solomon can acquire); this lists open-source DATA (public feeds Solomon can read).
// Together they are the two halves of the open acquisition spine — "what can I build with" and
// "what can I look at".
//
// DOCTRINE:
//   - DESCRIPTOR ONLY. This module performs NO network calls, holds NO secrets/keys, and has no
//     clock or I/O. Every value is a static, honest description of a real public source. Nothing here
//     fetches, authenticates, or fabricates data — it only says which source WOULD answer a question.
//   - SOLOMON toggles the layers, not the user. `selectSourcesForIntent` is a deterministic
//     keyword -> source mapping so Solomon can read a command's context and light up exactly the
//     sources that matter (a fire near the grid -> active-fire + weather + world-events + infrastructure),
//     rather than making the operator hand-pick feeds.
//   - PURE + DETERMINISTIC. The same input always yields the same ordered output; selection derives
//     only from the constant catalog below.

/** A single open/public information source Solomon can pull from. Descriptor only. */
export interface OpenDataSource {
  /** Stable machine id (kebab-case), unique across the catalog. */
  id: string;
  /** Human-readable source name. */
  name: string;
  /** Topical family this source belongs to (legal, gov-open-data, business-registry, ...). */
  category: string;
  /** Real public API/base endpoints. Documentation values only — never called from this module. */
  endpoints: string[];
  /** Whether a caller must supply an API key/token. 'none' = anonymous/open access. */
  auth: 'none' | 'api-key';
  /** The data/usage license (or terms family) the source publishes under. */
  license: string;
  /** True when records carry usable geographic coordinates (mappable/pinnable). */
  geoCapable: boolean;
  /** How often the underlying data refreshes. */
  updateCadence: string;
  /** One-sentence description of what the source provides. */
  description: string;
  /** A realistic example query/request the source can answer (descriptor, not executed). */
  sampleQuery: string;
}

// The catalog. Ordered deliberately: selection output preserves this order so results are stable and
// readable (legal, gov, business, aviation, fire, weather, world-events, seismic, geo).
const CATALOG: readonly OpenDataSource[] = [
  {
    id: 'courtlistener',
    name: 'CourtListener (Free Law Project)',
    category: 'legal',
    endpoints: [
      'https://www.courtlistener.com/api/rest/v4/',
      'https://www.courtlistener.com/api/rest/v4/search/',
      'https://www.courtlistener.com/api/rest/v4/dockets/',
    ],
    auth: 'api-key',
    license: 'Public domain (US court records); CourtListener API terms',
    geoCapable: false,
    updateCadence: 'Daily (new filings and opinions)',
    description:
      'US federal and state court opinions, dockets, oral arguments and PACER filings — case law and litigation lookup.',
    sampleQuery: 'search?q=antitrust&type=o&court=ca9 — recent Ninth Circuit antitrust opinions',
  },
  {
    id: 'data-gov',
    name: 'data.gov (US open data catalog)',
    category: 'gov-open-data',
    endpoints: [
      'https://catalog.data.gov/api/3/action/package_search',
      'https://api.data.gov/',
    ],
    auth: 'none',
    license: 'US Public Domain / US Government Works (varies by dataset)',
    geoCapable: true,
    updateCadence: 'Varies by dataset (real-time to annual)',
    description:
      'The US federal open-data catalog (CKAN) indexing hundreds of thousands of government datasets across every agency.',
    sampleQuery: 'package_search?q=electric+grid+reliability — find grid/infrastructure datasets',
  },
  {
    id: 'opencorporates',
    name: 'OpenCorporates',
    category: 'business-registry',
    endpoints: [
      'https://api.opencorporates.com/v0.4/companies/search',
      'https://api.opencorporates.com/v0.4/companies/',
    ],
    auth: 'api-key',
    license: 'CC-BY-SA 4.0 (attribution + share-alike); API terms',
    geoCapable: false,
    updateCadence: 'Continuous (mirrors official registries as they update)',
    description:
      'The largest open database of companies — legal entities, jurisdictions, officers and corporate ownership from official registries.',
    sampleQuery: 'companies/search?q=Acme+Holdings&jurisdiction_code=us_az — who owns / registry lookup',
  },
  {
    id: 'opensky-network',
    name: 'OpenSky Network (ADS-B)',
    category: 'aviation',
    endpoints: [
      'https://opensky-network.org/api/states/all',
      'https://opensky-network.org/api/flights/aircraft',
    ],
    auth: 'none',
    license: 'CC-BY-SA 4.0 (research / non-commercial by default)',
    geoCapable: true,
    updateCadence: 'Real-time (state vectors every ~5-10 seconds)',
    description:
      'Community ADS-B receiver network exposing live and historical aircraft positions, callsigns and flight tracks worldwide.',
    sampleQuery: 'states/all?lamin=33.2&lomin=-112.4&lamax=33.7&lomax=-111.8 — flights over a bounding box',
  },
  {
    id: 'nasa-firms',
    name: 'NASA FIRMS (active fires)',
    category: 'fire',
    endpoints: [
      'https://firms.modaps.eosdis.nasa.gov/api/area/csv/',
      'https://firms.modaps.eosdis.nasa.gov/api/country/csv/',
    ],
    auth: 'api-key',
    license: 'Public domain (NASA / open data policy)',
    geoCapable: true,
    updateCadence: 'Near-real-time (~3 hours after satellite overpass)',
    description:
      'NASA Fire Information for Resource Management System — satellite-detected active fire / thermal-anomaly hotspots (MODIS, VIIRS).',
    sampleQuery: 'area/csv/{MAP_KEY}/VIIRS_SNPP_NRT/-112,33,-111,34/1 — active fires in an area, last day',
  },
  {
    id: 'weather-gov',
    name: 'NOAA / weather.gov (US National Weather Service)',
    category: 'weather',
    endpoints: [
      'https://api.weather.gov/alerts/active',
      'https://api.weather.gov/points/',
      'https://api.weather.gov/gridpoints/',
    ],
    auth: 'none',
    license: 'US Public Domain (NOAA / NWS)',
    geoCapable: true,
    updateCadence: 'Real-time alerts; forecasts refresh hourly',
    description:
      'US National Weather Service forecasts, observations and active alerts/warnings — including red-flag fire-weather and severe-storm advisories.',
    sampleQuery: 'alerts/active?area=AZ — active weather alerts (incl. red-flag fire weather) for a state',
  },
  {
    id: 'gdelt',
    name: 'GDELT Project (global events & news)',
    category: 'world-events',
    endpoints: [
      'https://api.gdeltproject.org/api/v2/doc/doc',
      'https://api.gdeltproject.org/api/v2/geo/geo',
    ],
    auth: 'none',
    license: 'Open data (GDELT Project; attribution)',
    geoCapable: true,
    updateCadence: 'Every 15 minutes',
    description:
      'A global index of the world news media — events, incidents, protests, disasters and their locations, updated continuously.',
    sampleQuery: 'doc/doc?query=wildfire+powergrid&mode=artlist&timespan=1d — recent world coverage of an event',
  },
  {
    id: 'usgs-earthquakes',
    name: 'USGS Earthquake Hazards',
    category: 'seismic',
    endpoints: [
      'https://earthquake.usgs.gov/fdsnws/event/1/query',
      'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson',
    ],
    auth: 'none',
    license: 'US Public Domain (USGS)',
    geoCapable: true,
    updateCadence: 'Real-time (minutes after an event)',
    description:
      'US Geological Survey seismic feed — earthquake magnitude, depth, epicenter and shake data worldwide.',
    sampleQuery: 'query?format=geojson&starttime=2026-09-01&minmagnitude=4 — recent M4+ earthquakes',
  },
  {
    id: 'overpass-osm',
    name: 'Overpass API / OpenStreetMap',
    category: 'geo',
    endpoints: [
      'https://overpass-api.de/api/interpreter',
      'https://nominatim.openstreetmap.org/search',
    ],
    auth: 'none',
    license: 'ODbL 1.0 (OpenStreetMap; attribution + share-alike)',
    geoCapable: true,
    updateCadence: 'Continuous (community edits; minutely diffs)',
    description:
      'Query the OpenStreetMap map database — roads, buildings, power grid, substations, amenities and boundaries by area or tag.',
    sampleQuery: '[out:json];node["power"="substation"](33.2,-112.4,33.7,-111.8);out; — power infrastructure in a box',
  },
  {
    id: 'deflock',
    name: 'DeFlock ALPR / surveillance-camera map (OpenStreetMap)',
    category: 'surveillance-transparency',
    endpoints: ['https://overpass-api.de/api/interpreter'],
    auth: 'none',
    license: 'MIT (DeFlock) over ODbL OpenStreetMap data',
    geoCapable: true,
    updateCadence: 'Continuous (crowdsourced OSM edits)',
    description:
      'Locate fixed surveillance cameras and automatic license-plate readers (ALPRs, e.g. Flock Safety) mapped in OpenStreetMap by the DeFlock project — camera positions and facing, for surveillance transparency (never plate reads or personal tracking).',
    sampleQuery: 'node["man_made"="surveillance"]["surveillance:type"="ALPR"](33.2,-112.4,33.7,-111.8);out; — ALPRs in a box',
  },
  {
    id: 'fred',
    name: 'FRED — Federal Reserve Economic Data',
    category: 'economic',
    endpoints: ['https://api.stlouisfed.org/fred/series/observations'],
    auth: 'api-key',
    license: 'Free (St. Louis Fed; FRED API terms)',
    geoCapable: false,
    updateCadence: 'Per-series (daily to annual)',
    description: 'Authoritative economic time series — GDP, inflation (CPI), interest rates, unemployment, money supply, housing — from the Federal Reserve.',
    sampleQuery: 'series_id=GDP → quarterly US GDP observations',
  },
  {
    id: 'polygon',
    name: 'Polygon.io market data',
    category: 'market-data',
    endpoints: ['https://api.polygon.io/v2/aggs/ticker'],
    auth: 'api-key',
    license: 'Commercial (free tier available)',
    geoCapable: false,
    updateCadence: 'Real-time to end-of-day',
    description: 'Stock, options, forex and crypto market data — aggregates, quotes, trades and reference data. Data only; Solomon never executes trades.',
    sampleQuery: '/v2/aggs/ticker/AAPL/range/1/day/2026-01-01/2026-09-01 → daily bars',
  },
  {
    id: 'hf-datasets',
    name: 'Hugging Face Datasets Server',
    category: 'datasets',
    endpoints: ['https://datasets-server.huggingface.co/rows', 'https://datasets-server.huggingface.co/search'],
    auth: 'none',
    license: 'Per-dataset (mostly open; check each dataset card)',
    geoCapable: false,
    updateCadence: 'Continuous (community dataset uploads)',
    description: 'Read rows of thousands of public, curated datasets by name without downloading them — a world-scale knowledge library on demand.',
    sampleQuery: 'dataset=stanfordnlp/imdb&split=train&length=10 → sample rows',
  },
  {
    id: 'dolthub',
    name: 'DoltHub — versioned SQL data (Git for Data)',
    category: 'versioned-data',
    endpoints: ['https://www.dolthub.com/api/v1alpha1'],
    auth: 'none',
    license: 'Per-repo (public DoltHub repos)',
    geoCapable: false,
    updateCadence: 'Per-repo commits (version-controlled)',
    description: 'Query public, version-controlled SQL databases (Git-for-data) with full history and diffs — curated reference datasets you can pin to a commit.',
    sampleQuery: '/{owner}/{repo}/main?q=SELECT ... → SQL over a public data repo',
  },
  {
    id: 'common-crawl',
    name: 'Common Crawl web index',
    category: 'web-archive',
    endpoints: ['https://index.commoncrawl.org'],
    auth: 'none',
    license: 'Common Crawl terms (open; attribution)',
    geoCapable: false,
    updateCadence: 'Monthly crawls',
    description: 'Query the index of Common Crawl’s web-scale archive to find captured pages for a URL or host across monthly crawls — historical web evidence at scale.',
    sampleQuery: '?url=example.com/*&output=json → captured snapshots for a host',
  },
  {
    id: 'transit-gtfs',
    name: 'Open transit data (GTFS)',
    category: 'transit',
    endpoints: ['https://transit.land/api/v2/rest'],
    auth: 'api-key',
    license: 'Per-feed (mostly open GTFS)',
    geoCapable: true,
    updateCadence: 'Per-agency (schedule + realtime)',
    description: 'Public-transit routes, stops and schedules (GTFS) — where buses and trains run and when, by agency and location.',
    sampleQuery: 'stops near a lat/lng; routes for an agency',
  },
] as const;

// Deterministic keyword -> source mapping. Each entry names the source id and the trigger terms that
// should light it up. Terms are matched case-insensitively; a single-word term matches a whole token
// or (when >= 4 chars) a token that contains it (so "wildfire" lights the "fire" sources), and a
// multi-word term is matched as a substring of the whole normalized command. Kept next to the catalog
// so the mapping and the descriptors stay in sync.
const INTENT_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  courtlistener: [
    'court', 'court case', 'courtcase', 'lawsuit', 'litigation', 'docket', 'judge', 'ruling',
    'opinion', 'legal', 'sued', 'sue', 'plaintiff', 'defendant', 'filing', 'appeal', 'precedent',
    'case law', 'caselaw', 'subpoena', 'indictment',
  ],
  'data-gov': [
    'data.gov', 'datagov', 'open data', 'dataset', 'datasets', 'government data', 'federal data',
    'public data', 'census', 'agency data', 'statistics',
  ],
  opencorporates: [
    'business', 'businesses', 'company', 'companies', 'corporation', 'corporate', 'llc',
    'incorporated', 'incorporation', 'who owns', 'owner', 'ownership', 'registry', 'registered',
    'shareholder', 'director', 'subsidiary', 'entity', 'firm',
  ],
  'opensky-network': [
    'flight', 'flights', 'flights over', 'aircraft', 'plane', 'planes', 'airplane', 'aviation',
    'ads-b', 'adsb', 'airspace', 'transponder', 'air traffic', 'callsign', 'tail number', 'helicopter',
  ],
  'nasa-firms': [
    'fire', 'wildfire', 'wildfires', 'blaze', 'burning', 'burn', 'hotspot', 'thermal anomaly',
    'active fire', 'firms', 'smoke',
  ],
  'weather-gov': [
    'weather', 'forecast', 'storm', 'hurricane', 'tornado', 'rain', 'snow', 'temperature', 'wind',
    'flood', 'flooding', 'red flag', 'fire weather', 'severe', 'heat', 'climate', 'blizzard',
    // A fire near infrastructure is also a fire-weather question (red-flag / wind), so fire terms
    // deliberately light the weather layer too.
    'fire', 'wildfire',
  ],
  gdelt: [
    'news', 'event', 'events', 'incident', 'incidents', 'protest', 'unrest', 'attack', 'conflict',
    'crisis', 'disaster', 'outbreak', 'riot', 'coup', 'sanctions', 'headline', 'breaking',
    'outage', 'blackout', 'explosion', 'shooting', 'happening',
    // Major physical events (fire/flood/quake) are also world-news events worth corroborating.
    'fire', 'wildfire', 'flood', 'earthquake',
  ],
  'usgs-earthquakes': [
    'earthquake', 'earthquakes', 'quake', 'seismic', 'magnitude', 'tremor', 'aftershock', 'fault',
    'usgs', 'tsunami', 'richter',
  ],
  'overpass-osm': [
    'map', 'osm', 'openstreetmap', 'overpass', 'geo', 'nearby', 'infrastructure', 'power grid',
    'grid', 'substation', 'power line', 'powerline', 'power', 'road', 'roads', 'building', 'buildings',
    'amenity', 'boundary', 'coordinates', 'street',
  ],
  deflock: [
    'alpr', 'alprs', 'license plate reader', 'license plate readers', 'plate reader', 'plate readers',
    'license plate camera', 'flock', 'flock safety', 'deflock', 'surveillance camera', 'surveillance cameras',
    'surveillance', 'being watched', 'cameras watching', 'spy camera', 'police camera',
  ],
  fred: [
    'gdp', 'inflation', 'cpi', 'interest rate', 'interest rates', 'unemployment', 'economy', 'economic',
    'federal reserve', 'recession', 'money supply', 'treasury yield', 'economic data', 'macroeconomic', 'jobs report',
  ],
  polygon: [
    'stock', 'stocks', 'share price', 'ticker', 'market data', 'equities', 'stock price', 'options chain',
    'ohlc', 'candles', 'securities', 'market cap', 'stock market',
  ],
  'hf-datasets': [
    'dataset', 'datasets', 'training data', 'hugging face', 'huggingface', 'benchmark data', 'corpus',
    'labeled data', 'ml dataset', 'open dataset',
  ],
  dolthub: ['dolt', 'dolthub', 'versioned data', 'sql dataset', 'data version', 'reference dataset'],
  'common-crawl': [
    'common crawl', 'commoncrawl', 'web archive', 'historical web', 'archived page', 'web snapshot', 'crawl index',
  ],
  'transit-gtfs': [
    'transit', 'bus', 'buses', 'train', 'trains', 'subway', 'metro', 'gtfs', 'public transport',
    'public transit', 'bus route', 'train schedule', 'light rail',
  ],
};

// When a command matches nothing specific, return a small, sensible default rather than everything:
// the broad US open-data catalog plus the world-events index answer the widest range of generic
// "what's going on / find data about" asks without flooding the board.
const DEFAULT_SOURCE_IDS: readonly string[] = ['data-gov', 'gdelt'];

/** Return the full catalog (a fresh array; entries are treated as read-only descriptors). */
export function listOpenDataSources(): OpenDataSource[] {
  return CATALOG.map((source) => ({ ...source }));
}

/** Look up one source by id, or undefined. */
export function getOpenDataSource(id: string): OpenDataSource | undefined {
  const found = CATALOG.find((source) => source.id === id);
  return found ? { ...found } : undefined;
}

/** Normalize free text to lowercase alphanumeric word tokens. */
function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** Does a single keyword match the given tokens / normalized text? */
function keywordMatches(keyword: string, tokens: string[], normalized: string): boolean {
  if (keyword.includes(' ')) {
    // Multi-word phrase: substring match against the whole normalized command.
    return normalized.includes(keyword);
  }
  for (const token of tokens) {
    if (token === keyword) return true;
    // Compound-word handling: a 4+ char keyword inside a longer token ("fire" in "wildfire").
    if (keyword.length >= 4 && token.includes(keyword)) return true;
  }
  return false;
}

/**
 * DETERMINISTIC context selector — pick the open-data sources relevant to a command's text.
 *
 * Solomon reads the command, this lights the layers: a fire-near-the-grid phrase returns the
 * active-fire, weather, world-events and infrastructure sources; "flights over X" returns aviation;
 * "who owns / business" returns the business registry; "court case / lawsuit" returns legal. An
 * empty or unrecognized command returns a small sensible default (US open-data catalog + world
 * events), never the whole catalog.
 *
 * Output preserves catalog order and contains no duplicates. Pure: same input -> same output.
 */
export function selectSourcesForIntent(text: string): OpenDataSource[] {
  const normalized = String(text ?? '').toLowerCase().trim();
  if (!normalized) {
    return CATALOG.filter((source) => DEFAULT_SOURCE_IDS.includes(source.id)).map((s) => ({ ...s }));
  }
  const tokens = tokenize(normalized);
  const selectedIds = new Set<string>();
  for (const source of CATALOG) {
    const keywords = INTENT_KEYWORDS[source.id] ?? [];
    if (keywords.some((keyword) => keywordMatches(keyword, tokens, normalized))) {
      selectedIds.add(source.id);
    }
  }
  const chosen = selectedIds.size > 0 ? selectedIds : new Set(DEFAULT_SOURCE_IDS);
  // Preserve catalog order for a stable, readable result.
  const base = CATALOG.filter((source) => chosen.has(source.id)).map((s) => ({ ...s }));
  const ronin = selectRoninIntelligenceSources(text).map((source):OpenDataSource => ({
    id:source.id,name:source.name,category:source.layers[0] ?? 'research',endpoints:[source.endpoint],
    auth:source.authEnv?'api-key':'none',license:'Provider terms; verify before use',geoCapable:source.geoCapable,
    updateCadence:'On demand; no background polling',description:source.description,sampleQuery:source.keywords[0] ?? source.name,
  }));
  return [...base,...ronin.filter((source)=>!base.some((existing)=>existing.id===source.id))];
}
