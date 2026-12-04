#!/usr/bin/env tsx
// Proves the governed portal browser loader PREFERS Patchright (the anti-bot-detection
// Playwright-Chromium fork) when it resolves, and falls back CLEANLY to plain
// Playwright when it does not — using the fake-chromium / resolver seams so neither
// real package is launched. Also proves the explicit chromium override wins first.
import assert from 'node:assert/strict';
import {
  loadChromium,
  __setPortalChromiumForTests,
  __setPortalBrowserModuleResolverForTests,
} from '../../server/src/runtime/governed-browser-write-runtime.js';

const FAKE_PATCHRIGHT = { id: 'patchright-chromium' };
const FAKE_PLAYWRIGHT = { id: 'playwright-chromium' };
const FAKE_OVERRIDE = { id: 'override-chromium' };

async function main(): Promise<void> {
  // 1) Patchright is preferred when its module resolves with a `.chromium`.
  __setPortalChromiumForTests(null);
  __setPortalBrowserModuleResolverForTests(async (specifier) =>
    specifier === 'patchright' ? { chromium: FAKE_PATCHRIGHT } : { chromium: FAKE_PLAYWRIGHT });
  assert.equal((await loadChromium()).id, 'patchright-chromium', 'patchright must be preferred when present');

  // 1b) Also handles patchright exported under a CJS default (`.default.chromium`).
  __setPortalBrowserModuleResolverForTests(async (specifier) =>
    specifier === 'patchright' ? { default: { chromium: FAKE_PATCHRIGHT } } : { chromium: FAKE_PLAYWRIGHT });
  assert.equal((await loadChromium()).id, 'patchright-chromium', 'patchright default export must be honoured');

  // 2) Falls back to Playwright when the patchright import THROWS (not installed).
  __setPortalBrowserModuleResolverForTests(async (specifier) => {
    if (specifier === 'patchright') throw new Error('Cannot find module patchright');
    return { chromium: FAKE_PLAYWRIGHT };
  });
  assert.equal((await loadChromium()).id, 'playwright-chromium', 'must fall back to playwright when patchright absent');

  // 2b) Falls back when patchright resolves but exposes no `.chromium`.
  __setPortalBrowserModuleResolverForTests(async (specifier) =>
    specifier === 'patchright' ? {} : { chromium: FAKE_PLAYWRIGHT });
  assert.equal((await loadChromium()).id, 'playwright-chromium', 'must fall back when patchright has no chromium');

  // 3) An explicitly injected chromium override wins FIRST, ahead of resolution.
  __setPortalChromiumForTests(FAKE_OVERRIDE);
  assert.equal((await loadChromium()).id, 'override-chromium', 'injected chromium override must win first');

  // Reset seams to real runtime behaviour.
  __setPortalChromiumForTests(null);
  __setPortalBrowserModuleResolverForTests(null);

  console.log('governed-portal-patchright: PASS (patchright preferred; clean playwright fallback; override wins first)');
}

main().catch((error) => { console.error(error); process.exit(1); });
