import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Research over-fetch fix: background source-capture must NOT full-page-capture API/data endpoints.
// On simple turns (weather/lookup) the biggest latency waste was a 13–30s browser screenshot of raw
// JSON (open-meteo forecast, geocoding APIs) whose evidence is the DATA already fetched. isCapturablePage
// skips API/data URLs while keeping real article pages (news/wiki/docs) that ARE worth capturing.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'server/src/runtime/background-source-capture.ts'));
  const { isCapturablePage } = mod;

  // ── skip: API / data endpoints (the slow, useless captures) ──
  for (const url of [
    'https://api.open-meteo.com/v1/forecast?latitude=33.44&longitude=-112.07&current=temperature_2m',
    'https://geocoding-api.open-meteo.com/v1/search?name=phx',
    'https://api.github.com/repos/x/y',
    'https://data.example.com/feed.json',
    'https://x.api.example.com/thing',
    'https://example.com/report.csv',
    'https://example.com/places.geojson',
    'ftp://example.com/file',
    'not a url',
  ]) assert.equal(isCapturablePage(url), false, `API/data/invalid URL must be skipped: ${url}`);

  // ── keep: real readable article pages (worth capturing as evidence) ──
  for (const url of [
    'https://en.wikipedia.org/wiki/Seattle',
    'https://www.who.int/news-room/fact-sheets/detail/mental-health-at-work',
    'https://commission.europa.eu/news-and-media/news/eu-kids-act',
    'https://www.reuters.com/world/some-breaking-story',
    'https://ddnews.gov.in/en/india-becomes-worlds-third-largest',
  ]) assert.equal(isCapturablePage(url), true, `real article page must still capture: ${url}`);

  console.log('PASS research-capture-gate — API/data endpoints (open-meteo, *-api hosts, .json/.csv/.geojson) are skipped for page-capture; real article pages still capture. Kills the 13–30s JSON-screenshot waste on simple research turns.');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
