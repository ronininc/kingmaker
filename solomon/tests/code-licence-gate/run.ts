#!/usr/bin/env tsx
// What a build is BUILT FROM, as opposed to what it depicts. The Godot Asset
// Library made this concrete: a page of genuinely-fine MIT plugins sitting next
// to a "Rokojori Public Indie License" nobody has read.

import assert from 'node:assert/strict';
import { classifyCodeLicence, clearCodeForSale, buildNoticeFile, type CodeDependency } from '../../server/src/runtime/code-licence-gate.js';

const MIT_TEXT = 'Permission is hereby granted, free of charge, to any person obtaining a copy...';
const dep = (over: Partial<CodeDependency>): CodeDependency => ({
  id: 'x', name: 'Thing', licence: 'MIT', licenceText: MIT_TEXT, copyrightHolder: '2026 Someone',
  sourceUrl: 'https://example.com', ...over,
});

async function main(): Promise<void> {
  let passed = 0;

  // CLG-01: permissive does NOT block a sale. It creates a notice obligation.
  const mit = classifyCodeLicence(dep({ name: "Maaack's Game Template" }));
  assert.equal(mit.class, 'PERMISSIVE_NOTICE');
  assert.equal(mit.bundlable, true);
  assert.match(mit.obligation, /Reproduce the copyright line/);
  console.log('PASS CLG-01 MIT is bundlable and carries a notice obligation, not a block');
  passed += 1;

  // CLG-02: but the obligation must be DISCHARGEABLE. Without the licence text
  // there is no notice to ship, so it blocks until the text is captured.
  const noText = classifyCodeLicence(dep({ name: 'Ocean3D Lite', licenceText: '' }));
  assert.equal(noText.bundlable, false);
  assert.match(noText.problem!, /licence text was never captured/);
  assert.match(noText.problem!, /example\.com/, 'the fix must name where to get it');
  console.log('PASS CLG-02 MIT with no captured licence text blocks — an obligation you cannot discharge is a blocker');
  passed += 1;

  // CLG-03: GPL bundled into something sold is refused outright.
  const gpl = classifyCodeLicence(dep({ name: 'Some GPL lib', licence: 'GPL-3.0' }));
  assert.equal(gpl.class, 'COPYLEFT_BLOCKS');
  assert.equal(gpl.bundlable, false);
  assert.match(gpl.problem!, /whole work to be offered under the GPL/);
  assert.equal(classifyCodeLicence(dep({ licence: 'AGPL-3.0' })).bundlable, false);
  console.log('PASS CLG-03 GPL and AGPL cannot be bundled into a product you sell');
  passed += 1;

  // CLG-04: THE BOUNDARY. The same GPL code across a process boundary is fine —
  // this runtime already depends on that for ffmpeg and SearXNG.
  const ffmpeg = classifyCodeLicence(dep({ name: 'ffmpeg', licence: 'GPL-3.0', separateProcess: true }));
  assert.equal(ffmpeg.bundlable, true);
  assert.match(ffmpeg.obligation, /process boundary/);
  console.log('PASS CLG-04 GPL across a process boundary is fine — the boundary is the distinction, not the licence');
  passed += 1;

  // CLG-05: LGPL bundled is weak copyleft, and bundling IS static inclusion.
  const lgpl = classifyCodeLicence(dep({ licence: 'LGPL-2.1' }));
  assert.equal(lgpl.class, 'WEAK_COPYLEFT_BLOCKS');
  assert.equal(lgpl.bundlable, false);
  console.log('PASS CLG-05 LGPL blocks when bundled, because shipping a game statically includes it');
  passed += 1;

  // CLG-06: THE ONE FROM THE ASSET LIBRARY. An unread licence is refused —
  // and phrased as unread rather than rejected, since it may well permit this.
  const rokojori = classifyCodeLicence(dep({ name: 'Rokojori Action Library', licence: 'Rokojori Public Indie License' }));
  assert.equal(rokojori.class, 'UNKNOWN_BLOCKS');
  assert.equal(rokojori.bundlable, false);
  assert.match(rokojori.problem!, /nobody here has read it/);
  assert.match(rokojori.problem!, /It may permit exactly what you want/);
  assert.equal(classifyCodeLicence(dep({ licence: '' })).class, 'UNKNOWN_BLOCKS', 'no licence at all is also unknown');
  console.log('PASS CLG-06 an unrecognised licence blocks as UNREAD, not as rejected — the door stays open');
  passed += 1;

  // CLG-07: non-commercial and ShareAlike are refused for a sold build.
  assert.equal(classifyCodeLicence(dep({ licence: 'CC-BY-NC-4.0' })).bundlable, false);
  assert.equal(classifyCodeLicence(dep({ licence: 'CC-BY-SA-4.0' })).bundlable, false);
  assert.equal(classifyCodeLicence(dep({ licence: 'CC-BY-4.0' })).bundlable, true, 'plain CC BY is fine with credit');
  console.log('PASS CLG-07 NC and SA are refused for a sold build; plain CC BY passes with credit');
  passed += 1;

  // CLG-08: CC0 has no obligation and must not appear in the notice file.
  const cc0 = classifyCodeLicence(dep({ name: 'Public thing', licence: 'CC0-1.0', licenceText: '' }));
  assert.equal(cc0.class, 'PUBLIC_DOMAIN');
  assert.equal(cc0.bundlable, true, 'CC0 needs no licence text because it needs no notice');
  console.log('PASS CLG-08 CC0 needs no notice and no captured text');
  passed += 1;

  // CLG-09: THE PAYOFF. The notice document is GENERATED, turning the obligation
  // into a solved problem rather than a blocker.
  const cleared = clearCodeForSale([
    dep({ id: 'a', name: "Maaack's Game Template", copyrightHolder: '2026 Maaack', sourceUrl: 'https://github.com/Maaack/Godot-Game-Template' }),
    dep({ id: 'b', name: 'Ocean3D Lite', copyrightHolder: '2026 Ocean3D' }),
    dep({ id: 'c', name: 'Public thing', licence: 'CC0-1.0', licenceText: '' }),
    dep({ id: 'd', name: 'ffmpeg', licence: 'GPL-3.0', separateProcess: true, licenceText: '' }),
  ], 'Greek RPG');
  assert.equal(cleared.clear, true);
  assert.match(cleared.noticeFile, /THIRD-PARTY SOFTWARE NOTICES FOR GREEK RPG/);
  assert.match(cleared.noticeFile, /Maaack's Game Template/);
  assert.match(cleared.noticeFile, /Copyright \(c\) 2026 Maaack/);
  assert.match(cleared.noticeFile, /Permission is hereby granted/);
  assert.ok(!/Public thing/.test(cleared.noticeFile), 'CC0 imposes no notice and must not pad the document');
  assert.ok(!/ffmpeg/.test(cleared.noticeFile), 'a separate-process dependency is not bundled, so it is not a bundled notice');
  console.log('PASS CLG-09 the third-party notice document is generated — the obligation becomes a solved problem');
  passed += 1;

  // CLG-10: one bad dependency blocks the set, and no notice is emitted for a
  // build that cannot ship.
  const blocked = clearCodeForSale([dep({ id: 'a' }), dep({ id: 'b', name: 'Rokojori Action Library', licence: 'Rokojori Public Indie License' })], 'Greek RPG');
  assert.equal(blocked.clear, false);
  assert.equal(blocked.blockers.length, 1);
  assert.equal(blocked.noticeFile, '', 'a build that cannot ship must not be handed a notice file implying it can');
  assert.equal(buildNoticeFile([], 'x'), '');
  console.log('PASS CLG-10 one unclearable dependency blocks the set, and no notice is emitted for it');
  passed += 1;

  // CLG-11: and it is wired into the actual sale gate.
  const { clearForSale } = await import('../../server/src/runtime/software-release-lane.js');
  const base = { productId: 'greek-rpg', version: '1.0.0', tier: 'AAA' as const, priceCents: 10_000,
    artifacts: [{ platform: 'macos' as const, path: '/x.zip', bytes: 100, sha256: 'a'.repeat(64) }],
    assets: [], publishedAt: '2026-01-01T00:00:00Z' };
  assert.equal(clearForSale({ ...base, dependencies: [dep({})] }).sellable, true);
  const withGpl = clearForSale({ ...base, dependencies: [dep({ name: 'GPL thing', licence: 'GPL-3.0' })] });
  assert.equal(withGpl.sellable, false);
  assert.match(withGpl.reason, /GPL thing/);
  console.log('PASS CLG-11 the code gate actually blocks a sale, not just a report');
  passed += 1;

  console.log(`code licence gate PASS (${passed}/11)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
