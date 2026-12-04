#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — leadengine socials + media enrichers, native in Solomon's
// spine. Ports pipeline/socials.py (holehe email->accounts) and pipeline/media.py (yt-dlp public-channel
// activity). Both are tool-gated OSINT/subprocess seams: absent tool, or nothing to resolve from, yields an
// honest coverage note — never an invented profile or a fabricated activity signal. Hermetic: seams injected.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
  const enr = await import('../../server/src/apps/leadengine/enrichment.js') as any;
  const { enrichSocials, enrichMedia, defaultIsPublicUrl } = enr;

  // ── SOCIALS (holehe seam) ────────────────────────────────────────────────────
  const s1 = new LeadRecord({ businessName: 'Acme', domain: 'acme.example', emails: ['jane@acme.example'] });
  await enrichSocials(s1, { holehe: async () => ['twitter.com', 'github.com'] });
  assert.deepEqual(Object.keys(s1.socials).sort(), ['github.com', 'twitter.com'], 'holehe hits become social entries');
  assert.match(s1.socials['twitter.com'], /account exists for jane@acme.example/, 'the entry records what it actually knows (an account exists), not a fabricated URL');
  assert.ok(s1.provenance.some((p: any) => p.field === 'socials' && /holehe/.test(p.source)), 'socials are provenance-stamped to holehe');

  // Tool not configured → honest note, no invention.
  const s2 = new LeadRecord({ emails: ['x@acme.example'] });
  await enrichSocials(s2);
  assert.ok(Object.keys(s2.socials).length === 0 && s2.coverageNotes.some((n: string) => /not configured/.test(n)), 'no tool → note, no socials');

  // Tool present but nothing to resolve from → the OTHER honest note.
  const s3 = new LeadRecord({ businessName: 'NoEmail' });
  await enrichSocials(s3, { holehe: async () => ['x.com'] });
  assert.ok(s3.coverageNotes.some((n: string) => /No email\/handle available/.test(n)), 'no email → note, holehe not run');

  // A throwing probe degrades to a note, not a crash.
  const s4 = new LeadRecord({ emails: ['x@acme.example'] });
  await enrichSocials(s4, { holehe: async () => { throw new Error('holehe boom'); } });
  assert.ok(s4.coverageNotes.some((n: string) => /probe failed/.test(n)), 'a failing probe is noted, never thrown');

  // ── MEDIA (yt-dlp seam), channel-gated ───────────────────────────────────────
  // holehe-style socials are NOT http URLs, so media correctly finds no confirmed channel.
  const m0 = new LeadRecord({ socials: { 'twitter.com': 'account exists for x@y.com' } });
  await enrichMedia(m0, { fetchChannelMedia: async () => ({ count: 9, urls: ['u'] }) });
  assert.ok(m0.mediaCount === 0 && m0.coverageNotes.some((n: string) => /No confirmed video channel/.test(n)), 'a non-URL social is not a channel — media does not fetch (no fabricated activity)');

  // A confirmed http channel + fetch seam → count + up to 2 clip URLs, stamped; recency stays null (honest).
  const m1 = new LeadRecord({ socials: { youtube: 'https://youtube.com/@acme' } });
  await enrichMedia(m1, { isPublicUrl: async () => true, fetchChannelMedia: async () => ({ count: 5, urls: ['c1', 'c2', 'c3'] }) });
  assert.equal(m1.mediaCount, 5, 'media_count from the fetch');
  assert.deepEqual(m1.mediaUrls, ['c1', 'c2'], 'at most 2 clip URLs stashed');
  assert.equal(m1.mediaRecentDays, null, 'recency left null — not reliably available (never faked)');
  assert.ok(m1.provenance.some((p: any) => p.field === 'mediaUrls' && /yt-dlp/.test(p.source)), 'media provenance-stamped to the channel');

  // SSRF gate: a confirmed channel whose host is not public is skipped before any fetch.
  let fetched = false;
  const m2 = new LeadRecord({ socials: { site: 'https://internal.local/feed' } });
  await enrichMedia(m2, { isPublicUrl: async () => false, fetchChannelMedia: async () => { fetched = true; return { count: 1, urls: [] }; } });
  assert.ok(!fetched && m2.coverageNotes.some((n: string) => /not public.*SSRF/.test(n)), 'a non-public channel is refused before the fetch runs (SSRF guard)');

  // No seam passed → the public-media probe is ATTACHED BY DEFAULT (6633c45d: the seam used to sit
  // empty and every run logged "not configured"). A non-media host is refused by the probe before
  // any yt-dlp spawn or network call, so this stays hermetic and yields nothing — never invented activity.
  const m3 = new LeadRecord({ socials: { site: 'https://example.com/vids' } });
  await enrichMedia(m3, { isPublicUrl: async () => true });
  assert.ok(!m3.coverageNotes.some((n: string) => /not configured/.test(n)), 'the media probe is attached by default — no "not configured" gap');
  assert.ok(m3.mediaCount === 0 && m3.mediaUrls.length === 0 && !m3.provenance.some((p: any) => p.field === 'mediaUrls'), 'a non-media host yields no media and no provenance stamp (nothing fabricated)');

  // A throwing fetch degrades to a note.
  const m4 = new LeadRecord({ socials: { site: 'https://example.com/vids' } });
  await enrichMedia(m4, { isPublicUrl: async () => true, fetchChannelMedia: async () => { throw new Error('yt-dlp boom'); } });
  assert.ok(m4.coverageNotes.some((n: string) => /media fetch failed/.test(n)), 'a failing fetch is noted');

  // defaultIsPublicUrl rejects non-http, malformed, and loopback (hermetic — resolves a literal IP).
  assert.equal(await defaultIsPublicUrl('ftp://example.com'), false, 'non-http scheme rejected');
  assert.equal(await defaultIsPublicUrl('not a url'), false, 'malformed URL rejected');
  assert.equal(await defaultIsPublicUrl('http://127.0.0.1/x'), false, 'loopback host rejected (SSRF)');

  // ── INTEGRATION: socials feeds media (the Python order) ───────────────────────
  const chain = new LeadRecord({ domain: 'acme.example', emails: ['jane@acme.example'] });
  await enrichSocials(chain, { holehe: async () => ['linkedin.com'] });
  await enrichMedia(chain, { fetchChannelMedia: async () => ({ count: 3, urls: ['x'] }) });
  assert.ok(Object.keys(chain.socials).length === 1 && chain.mediaCount === 0, 'holehe socials are non-URL, so the following media stage finds no channel — end to end honest');

  console.log('LEADENGINE_SOCIALS_MEDIA PASS · holehe socials + yt-dlp media as governed subprocess seams; tool-gated + channel-gated + SSRF-gated; honest notes when absent; never an invented profile or fabricated activity');
}

main().catch((error) => { console.error(error); process.exit(1); });
