// BROWSER DEVICE ACTUATOR — increment 3 of the device-orchestration loop.
//
// A concrete DeviceActuator backed by Playwright Chromium: read-ops observe; typeDraft fills a field
// (reversible); screenshot PINS the live screen for the evidence square; commit clicks the commit control
// and confirms it LANDED (verifyText) before returning applied — it never claims a send/submit succeeded
// that it did not verify. Real use is HEADED and supervised (web access = human-present, not bot-evasion),
// so the operator watches the live browser and clears any human check themselves.

import { createHash } from 'node:crypto';
import { launchWithSlot } from './browser-instance-mutex.js';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { getEvidenceScreenshotsDir } from '../utils/runtime-paths.js';
import type { DeviceActuator, DeviceActuatorScreenshot } from './device-action-executor.js';
import type { DeviceActionStep } from './device-action-governance.js';
import { actionVerification, type PageSignals } from './control-surface/providers/action-verification.js';

async function loadChromium(): Promise<{ launch: (opts: { headless: boolean }) => Promise<any> }> {
  const mod = await import('playwright');
  const chromium = (mod as { chromium?: unknown }).chromium;
  if (!chromium) throw new Error('BROWSER_RUNTIME_UNAVAILABLE');
  return chromium as { launch: (opts: { headless: boolean }) => Promise<any> };
}

export interface BrowserDeviceActuatorOptions {
  /** Real supervised use is headed (the operator watches). Tests run headless. */
  headless?: boolean;
  timeoutMs?: number;
}

export class BrowserDeviceActuator implements DeviceActuator {
  private browser: any = null;
  private page: any = null;
  private readonly headless: boolean;
  private readonly timeoutMs: number;

  constructor(opts: BrowserDeviceActuatorOptions = {}) {
    this.headless = opts.headless ?? false;
    this.timeoutMs = Math.max(2_000, Math.min(opts.timeoutMs ?? 15_000, 60_000));
  }

  private async ensurePage(): Promise<any> {
    if (this.page) return this.page;
    const chromium = await loadChromium();
    if (!this.browser) this.browser = await launchWithSlot(() => chromium.launch({ headless: this.headless }));
    const context = await this.browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: false });
    this.page = await context.newPage();
    this.page.setDefaultTimeout(this.timeoutMs);
    return this.page;
  }

  async navigate(target: string): Promise<void> {
    const page = await this.ensurePage();
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs });
  }

  async read(target?: string): Promise<string> {
    const page = await this.ensurePage();
    if (target) return String(await page.locator(target).first().innerText().catch(() => ''));
    return String(await page.innerText('body').catch(() => ''));
  }

  async typeDraft(target: string, text: string): Promise<void> {
    const page = await this.ensurePage();
    await page.fill(target, text);
  }

  /** Open a SPECIFIC recipient/thread (a `select` step like `__recipient__:@acme`). There is no reliable,
   *  provider-agnostic way to resolve+verify a DM recipient across Gmail/Instagram/WhatsApp/Discord, so
   *  this fails CLOSED: rather than navigate to the generic inbox and draft into the wrong (or a missing)
   *  thread, it refuses until a per-provider recipient-selection primitive exists. */
  async select(step: DeviceActionStep): Promise<void> {
    const who = String(step.target ?? '').replace(/^__recipient__:/, '') || step.describe;
    throw new Error(`BROWSER_RECIPIENT_SELECT_UNSUPPORTED: cannot verifiably open the conversation with "${who}" — refusing to draft into the wrong thread. A per-provider recipient-selection step is required first.`);
  }

  async screenshot(): Promise<DeviceActuatorScreenshot> {
    const page = await this.ensurePage();
    const dir = getEvidenceScreenshotsDir();
    mkdirSync(dir, { recursive: true });
    const hash = createHash('sha256').update(`${String(await page.url())}:${Date.now()}`).digest('hex').slice(0, 16);
    const name = `device-action-${hash}.png`;
    await page.screenshot({ path: join(dir, name), fullPage: false, animations: 'disabled' });
    return { path: join(dir, name), previewUrl: `/evidence-screenshots/${encodeURIComponent(name)}` };
  }

  /** Commit-time page signals: url, title, the receipt count, the commit control's presence. Read-only. */
  private async commitSignals(page: any, step: DeviceActionStep): Promise<PageSignals> {
    const url = String(page.url()); // page.url() is synchronous in Playwright
    const title = typeof page.title === 'function' ? await Promise.resolve(page.title()).then(String).catch(() => null) : null;
    const expectCount = step.verifyText ? await page.getByText(step.verifyText, { exact: false }).count().catch(() => 0) : null;
    let present: boolean | null = null;
    if (step.target && typeof page.locator === 'function') {
      try { present = (await page.locator(step.target).count()) > 0; } catch { present = null; }
    }
    return { url, title, expectCount, target: present === null ? null : { present } };
  }

  async commit(step: DeviceActionStep): Promise<{ landed: boolean; landedUrl?: string; detail: string }> {
    const page = await this.ensurePage();
    // Capture a PRE-click baseline so verifyText proves a NEW state, not one already on screen. Sending the
    // same message text twice into an existing thread would otherwise "verify" instantly against the prior
    // copy even if the new commit was rejected.
    const before = await this.commitSignals(page, step);
    const urlBefore = String(before.url);
    if (step.target) await page.click(step.target);
    if (step.verifyText) {
      const deadline = Date.now() + this.timeoutMs;
      // Landed only on OBSERVED new state (action-verification 'commit'): a navigation away from the pre-click
      // URL, or a NEW matching element (count strictly greater than the baseline). A pre-existing identical
      // element never counts, and neither does any other change (a title flicker, the button vanishing).
      let last: { signals: string[] } = { signals: [] };
      while (Date.now() < deadline) {
        const after = await this.commitSignals(page, step);
        const v = actionVerification('commit', before, after);
        last = v;
        if (v.verified) {
          const landedUrl = String(after.url);
          if (v.signals.includes('url_changed')) return { landed: true, landedUrl, detail: `Verified: the page navigated after the commit (was ${urlBefore}).` };
          return { landed: true, landedUrl, detail: `Verified: a NEW "${step.verifyText}" element appeared after the commit (count ${before.expectCount} → ${after.expectCount}).` };
        }
        await page.waitForTimeout(150).catch(() => {});
      }
      const other = last.signals.filter((s) => s !== 'target_still_visible');
      return { landed: false, landedUrl: String(page.url()), detail: `Commit clicked but no NEW state (a new "${step.verifyText}" element or a navigation) appeared over the pre-click baseline — NOT verified as landed; it did not take effect${other.length ? ` (only: ${other.join(', ')})` : ''}.` };
    }
    const landedUrl = String(page.url());
    // No verifier ⇒ we have NO proof the commit landed (a click resolving is not a provider-state
    // change). Fail closed: report NOT landed so executeDeviceAction never records an unverified
    // click as an applied/committed send. Supply verifyText (or a provider receipt) to prove it.
    return { landed: false, landedUrl, detail: 'Commit clicked but landing is UNVERIFIED (no verifyText) — reported NOT landed. Supply verifyText to prove it.' };
  }

  async close(): Promise<void> {
    try { await this.browser?.close(); } catch { /* best effort */ } finally { this.browser = null; this.page = null; }
  }
}
