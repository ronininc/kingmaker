#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  resolvePortal,
  queueNotice,
  listNotices,
  resetPortalQueue,
  fulfilmentNotice,
  DEFAULT_SUPPORT_ADDRESS,
} from '../../server/src/runtime/customer-service-portal.js';
import { RONIN_CONTACT_LINE, RONIN_SUPPORT_EMAIL, answerPublicQuestion, RONIN_PUBLIC_KNOWLEDGE } from '../../server/src/runtime/public-assistant.js';
import {
  pacedCall,
  isThrottled,
  resetCjPacing,
  fetchCjProducts,
  DEFAULT_MIN_INTERVAL_MS,
} from '../../server/src/runtime/cj-product-feed.js';

async function main(): Promise<void> {
  let passed = 0;

  // ── Customer service portal ──────────────────────────────────────────────

  // SP-01: the founder's address is the default with no configuration at all.
  resetPortalQueue();
  const portal = resolvePortal({} as NodeJS.ProcessEnv);
  assert.equal(portal.address, 'ronininc2026@gmail.com');
  assert.equal(DEFAULT_SUPPORT_ADDRESS, 'ronininc2026@gmail.com');
  console.log('PASS SP-01 ronininc2026@gmail.com is the default customer-service portal with zero configuration');
  passed += 1;

  // SP-02: THE HONESTY GATE — with no mail transport, canSend is FALSE and the
  // reason names what is missing. Claiming a customer was emailed when they were
  // not is the failure this exists to prevent.
  assert.equal(portal.canSend, false, 'no transport configured => cannot send');
  assert.match(String(portal.blockedReason), /SOLOMON_SMTP_HOST/);
  assert.match(String(portal.blockedReason), /SPF, DKIM and DMARC/);
  console.log('PASS SP-02 with no mail transport canSend is FALSE and the blocker names SMTP + SPF/DKIM/DMARC');
  passed += 1;

  // SP-03: a queued notice is never labelled SENT.
  const notice = queueNotice({ id: 'n1', kind: 'CUSTOMER_MESSAGE', subject: 's', body: 'b', createdAt: '2026-07-25T10:00:00Z', env: {} as NodeJS.ProcessEnv });
  assert.equal(notice.to, 'ronininc2026@gmail.com');
  assert.equal(notice.deliveryState, 'QUEUED_LOCAL', 'a notice with no transport must NEVER read as SENT');
  assert.notEqual(notice.deliveryState, 'SENT');
  console.log('PASS SP-03 a notice with no transport is QUEUED_LOCAL, never reported as SENT');
  passed += 1;

  // SP-04: a paid order addresses fulfilment work to the portal, and a TEST
  // payment says so in the SUBJECT so it cannot be mistaken for revenue.
  resetPortalQueue();
  const real = fulfilmentNotice({ id: 'ord_1', productName: 'Smart Watch', amountMinor: 4999, currency: 'USD', quantity: 1, isTestPayment: false }, '2026-07-25T11:00:00Z', {} as NodeJS.ProcessEnv);
  assert.equal(real.to, 'ronininc2026@gmail.com');
  assert.ok(!real.subject.includes('TEST'), 'a real order must not be labelled test');
  const test = fulfilmentNotice({ id: 'ord_2', productName: 'Smart Watch', amountMinor: 4999, currency: 'USD', quantity: 1, isTestPayment: true }, '2026-07-25T12:00:00Z', {} as NodeJS.ProcessEnv);
  assert.match(test.subject, /TEST PAYMENT — NOT REVENUE/);
  assert.match(test.body, /nothing should be shipped/i);
  assert.equal(listNotices().length, 2);
  assert.equal(listNotices()[0].id, 'notice_ord_2', 'newest notice first');
  console.log('PASS SP-04 paid orders address fulfilment to the portal; test payments are labelled NOT REVENUE in the subject');
  passed += 1;

  // SP-05: the public chatbot hands out the address — and ONLY the address. It
  // must not become a channel for internal detail.
  assert.equal(RONIN_SUPPORT_EMAIL, 'ronininc2026@gmail.com');
  assert.ok(RONIN_CONTACT_LINE.includes('ronininc2026@gmail.com'));
  const answer = answerPublicQuestion('how do I contact you about a problem with my order?', {
    knowledge: RONIN_PUBLIC_KNOWLEDGE, contactLine: RONIN_CONTACT_LINE, products: [],
  });
  const text = `${answer.text} ${(answer.suggestions ?? []).join(' ')}`;
  for (const secret of ['margin', 'supplier cost', 'CJ', 'cjdropshipping', 'SMTP']) {
    assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), `public reply leaked "${secret}"`);
  }
  console.log('PASS SP-05 the public assistant publishes the support address and leaks nothing internal alongside it');
  passed += 1;

  // ── CJ rate-limit pacing ─────────────────────────────────────────────────

  // CJP-01: throttling is recognised from BOTH an HTTP 429 and a rate-limit
  // message inside a 200 body — the live API used the second form.
  assert.equal(isThrottled({ status: 429, body: {} }), true);
  assert.equal(isThrottled({ status: 200, body: { message: 'Too Many Requests' } }), true);
  assert.equal(isThrottled({ status: 200, body: { message: 'request frequency is too high' } }), true);
  assert.equal(isThrottled({ status: 200, body: { data: { list: [] } } }), false, 'a genuinely empty result is NOT throttling');
  console.log('PASS CJP-01 throttling is detected from HTTP 429 and from a rate-limit message in a 200 body');
  passed += 1;

  // CJP-02: PACING — back-to-back calls are spaced by at least the minimum
  // interval. This is the bug: rapid keyword searches returned empty lists.
  resetCjPacing();
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  let clock = 1_000_000;
  const now = () => clock;
  const ok = async () => ({ status: 200, body: { data: { list: [] } } });
  await pacedCall(ok, { url: 'u', headers: {} }, { sleep, now });
  // No time passes on the fake clock, so the second call must wait the full gap.
  await pacedCall(ok, { url: 'u', headers: {} }, { sleep, now });
  await pacedCall(ok, { url: 'u', headers: {} }, { sleep, now });
  assert.equal(waits.length, 2, 'the first call is immediate; each subsequent call waits');
  for (const w of waits) assert.ok(w >= DEFAULT_MIN_INTERVAL_MS - 1, `wait ${w}ms must respect the ${DEFAULT_MIN_INTERVAL_MS}ms minimum interval`);
  console.log(`PASS CJP-02 consecutive calls are paced ≥${DEFAULT_MIN_INTERVAL_MS}ms apart; the first is not delayed`);
  passed += 1;

  // CJP-03: a throttled call is RETRIED with exponential backoff, and succeeds.
  resetCjPacing();
  const backoffs: number[] = [];
  let attempt = 0;
  const throttleTwice = async () => {
    attempt += 1;
    if (attempt <= 2) return { status: 429, body: { message: 'Too Many Requests' } };
    return { status: 200, body: { data: { list: [{ pid: '1' }] } } };
  };
  clock = 2_000_000;
  const retried = await pacedCall(throttleTwice, { url: 'u', headers: {} }, { sleep: async () => {}, now, onBackoff: (ms) => { backoffs.push(ms); } });
  assert.equal(retried.status, 200, 'the call must succeed after backing off');
  assert.equal(retried.attempts, 3);
  assert.equal(retried.throttled, true, 'the throttling must be reported even though it recovered');
  // onBackoff reports ONLY retry backoffs, so growth is unambiguous.
  assert.equal(backoffs.length, 2, 'each throttled attempt backs off exactly once');
  assert.equal(backoffs[0], DEFAULT_MIN_INTERVAL_MS);
  assert.equal(backoffs[1], DEFAULT_MIN_INTERVAL_MS * 2, 'backoff must double, not repeat');
  console.log(`PASS CJP-03 a throttled call retries with doubling backoff (${backoffs.join('ms, ')}ms) and then succeeds`);
  passed += 1;

  // CJP-04: THE CORE BUG — persistent throttling must NOT be reported as an
  // empty catalogue. "No products" and "you were throttled" are different facts,
  // and confusing them is how the operator concludes there is no inventory.
  resetCjPacing();
  const alwaysThrottled = async (req: { url: string }) => {
    if (req.url.includes('getAccessToken')) return { status: 200, body: { data: { accessToken: 't' } } };
    return { status: 429, body: { message: 'Too Many Requests' } };
  };
  const result = await fetchCjProducts({
    keyword: 'smart watch',
    env: { CJ_ACCESS_TOKEN: 'k', CJ_EMAIL: 'o@example.com' } as NodeJS.ProcessEnv,
    transport: alwaysThrottled,
    pacing: { sleep: async () => {}, now, maxRetries: 2 },
  });
  assert.equal(result.ok, false, 'throttled is not a success');
  assert.equal(result.state, 'THROTTLED', 'throttling must have its OWN state, not PROVIDER_ERROR and not an empty LIVE result');
  assert.notEqual(result.state, 'LIVE');
  assert.match(String(result.reason), /rate-limited/i);
  assert.match(String(result.reason), /products exist/i, 'the reason must say inventory is not the problem');
  console.log('PASS CJP-04 persistent throttling returns THROTTLED with a truthful reason — never an empty "no inventory" result');
  passed += 1;

  console.log(`support portal + cj pacing PASS (${passed}/9)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
