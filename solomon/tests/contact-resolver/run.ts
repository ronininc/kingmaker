#!/usr/bin/env tsx
// Proves the contact resolver: name → sendable handle, FAIL-CLOSED on ambiguity, WHOLE-TOKEN matching
// (anti-substring, diacritic-safe), identity-based clustering (never merges two different people who share
// a name), handle ranking + tie-break, cross-source merge/dedup, osascript injection safety, resilient
// source gathering, and the resolver→actuator handoff guarantee. Pure + deterministic — mock
// ContactSources + a mock ExecRunner, no real Contacts app. Hardened after an adversarial review.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'cr-'));

import {
  resolveRecipient, macContactsSource, crmContactsSource, parseMacContacts,
  type ContactSource, type ContactCandidate, type ContactHandle,
} from '../../server/src/runtime/contact-resolver.js';
import { MacDeviceActuator, type ExecRunner, type ExecResult } from '../../server/src/runtime/mac-device-actuator.js';
import { canonicalHandle } from '../../server/src/runtime/handle-normalization.js';

const US = String.fromCharCode(31); // the osascript field separator
const h = (kind: 'phone' | 'email', value: string, label: string | null = null): ContactHandle =>
  ({ kind, value, raw: value, label, serviceHint: kind === 'email' ? 'imessage' : 'unknown' });
const staticSource = (name: string, candidates: ContactCandidate[]): ContactSource => ({ name, lookup: async () => candidates });
const cand = (contactName: string, handles: ContactHandle[], source = 'test', contactId?: string): ContactCandidate => ({ contactName, source, handles, contactId });

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  // 1) PASSTHROUGH — the query is already a handle; no lookup happens.
  {
    let looked = false;
    const src: ContactSource = { name: 't', lookup: async () => { looked = true; return []; } };
    const r = await resolveRecipient('+1 (555) 123-4567', [src]);
    assert.equal(r.status === 'passthrough' && r.handle, '+15551234567');
    assert.equal(looked, false, 'an explicit handle must not trigger a contact lookup');
    const e = await resolveRecipient('Sarah@Example.com', [src]);
    assert.equal(e.status === 'passthrough' && e.handle, 'sarah@example.com');
    ok('CR-01 explicit phone/email → passthrough (canonicalized), no lookup');
  }

  // 2) SINGLE RESOLVED — one person, one handle.
  {
    const r = await resolveRecipient('Sarah', [staticSource('t', [cand('Sarah Chen', [h('phone', '+15551230000', 'mobile')])])]);
    assert.equal(r.status, 'resolved');
    if (r.status === 'resolved') { assert.equal(r.handle, '+15551230000'); assert.equal(r.needsHandleConfirm, false); assert.equal(r.contactName, 'Sarah Chen'); }
    ok('CR-02 one person, one handle → resolved (needsHandleConfirm=false)');
  }

  // 3) FAIL-CLOSED — two DIFFERENT-named people match "Sarah" → ambiguous(multiple_contacts).
  {
    const r = await resolveRecipient('Sarah', [staticSource('t', [
      cand('Sarah Chen', [h('phone', '+15551230000', 'mobile')]),
      cand('Sarah Miller', [h('phone', '+15559990000', 'mobile')]),
    ])]);
    assert.equal(r.status, 'ambiguous');
    assert.equal(r.status === 'ambiguous' && r.ambiguity, 'multiple_contacts');
    ok('CR-03 two differently-named people → ambiguous(multiple_contacts)');
  }

  // 4) WHOLE-TOKEN — "Sar" must NOT match "Sarah Chen" (anti-substring).
  {
    const src = staticSource('t', [cand('Sarah Chen', [h('phone', '+15551230000')])]);
    assert.equal((await resolveRecipient('Sar', [src])).status, 'not_found', 'a substring of a name must not resolve');
    assert.equal((await resolveRecipient('sarah chen', [src])).status, 'resolved');
    ok('CR-04 whole-token match: "Sar" ✗, "sarah chen" ✓');
  }

  // 5) MULTIPLE HANDLES with a clear top → resolved(mobile) + alternates, needsHandleConfirm.
  {
    const r = await resolveRecipient('Sarah', [staticSource('t', [cand('Sarah Chen', [
      h('phone', '+15551230000', 'mobile'), h('phone', '+15551239999', 'work'), h('email', 'sarah@x.com', 'work'),
    ])])]);
    assert.equal(r.status, 'resolved');
    if (r.status === 'resolved') { assert.equal(r.handle, '+15551230000'); assert.equal(r.needsHandleConfirm, true); assert.equal(r.alternates.length, 2); }
    ok('CR-05 mobile beats work/email → resolved(mobile) with alternates + needsHandleConfirm');
  }

  // 6) MULTIPLE HANDLES tied at top (two unlabeled phones) → ambiguous(multiple_handles).
  {
    const r = await resolveRecipient('Sarah', [staticSource('t', [cand('Sarah Chen', [
      h('phone', '+15551230000', null), h('phone', '+15551239999', null),
    ])])]);
    assert.equal(r.status === 'ambiguous' && r.ambiguity, 'multiple_handles');
    ok('CR-06 two equally-preferred numbers → ambiguous(multiple_handles), no coin-flip send');
  }

  // 7) CROSS-SOURCE MERGE — CRM + Contacts, SAME person by shared handle; duplicate number de-dupes.
  {
    const crm = crmContactsSource(() => [{ fullName: 'Sarah Chen', phone: '+1 555-123-0000' }]);
    const contacts = staticSource('macos-contacts', [cand('Sarah Chen', [h('phone', '+15551230000', 'mobile'), h('email', 'sarah@x.com', 'home')], 'macos-contacts')]);
    const r = await resolveRecipient('Sarah Chen', [crm, contacts]);
    assert.equal(r.status, 'resolved');
    if (r.status === 'resolved') {
      assert.equal(r.handle, '+15551230000');
      assert.ok(r.source.includes('crm') && r.source.includes('macos-contacts'), 'merged person credits both sources');
      assert.equal(r.alternates.length, 1, 'duplicate phone merged to one; email is the alternate');
    }
    ok('CR-07 CRM+Contacts same person (shared handle) → merged, duplicate de-duped');
  }

  // 8) NOT FOUND — no name match, and a matched name whose only handle is unsendable.
  {
    assert.equal((await resolveRecipient('Zebra', [staticSource('t', [cand('Sarah Chen', [h('phone', '+15551230000')])])])).status, 'not_found');
    assert.equal((await resolveRecipient('Bob', [staticSource('t', [cand('Bob Jones', [h('phone', 'not-a-number', 'mobile')])])])).status, 'not_found');
    ok('CR-08 no match / no sendable handle → not_found (fail-closed)');
  }

  // 9) macOS Contacts source: injection-safe (name is argv) + correct parsing of the osascript output.
  {
    const EVIL = 'O\'Brien"; do shell script "x"';
    const calls: { file: string; args: string[] }[] = [];
    const runner: ExecRunner = {
      async run(file, args): Promise<ExecResult> {
        calls.push({ file, args: [...args] });
        return { code: 0, stdout: `id-1${US}Sarah Chen${US}phone:_$!<Mobile>!$_:+1 (555) 123-0000${US}email:_$!<Home>!$_:sarah@x.com\n`, stderr: '' };
      },
    };
    const cands = await macContactsSource(runner).lookup(EVIL);
    const call = calls[0];
    const dash = call.args.indexOf('--');
    assert.deepEqual(call.args.slice(dash + 1), [EVIL], 'the query name is the trailing argv, verbatim');
    assert.ok(!call.args.slice(0, dash).join(' ').includes('do shell script "x"'), 'the query never enters a script fragment');
    assert.equal(cands[0].contactName, 'Sarah Chen');
    assert.equal(cands[0].contactId, 'id-1');
    assert.equal(cands[0].handles[0].label, 'mobile');
    assert.equal(cands[0].handles.length, 2);
    ok('CR-09 macOS Contacts source: query is argv-only; id + Apple labels parsed/cleaned');
  }

  // 10) parseMacContacts — blank/stray lines skipped; a custom LABEL containing a colon parses (value = last colon).
  {
    const parsed = parseMacContacts(`id-1${US}Sarah Chen${US}phone:_$!<Mobile>!$_:+15551230000\n\nstray-no-sep\nid-3${US}Al${US}phone:home: main:+15557778888\n`);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1].contactName, 'Al');
    assert.equal(parsed[1].handles[0].value, '+15557778888', 'value taken after the LAST colon, so a colon in the label is safe');
    assert.equal(parsed[1].handles[0].label, 'home: main');
    ok('CR-10 parseMacContacts: stray lines skipped; colon-in-label parses correctly');
  }

  // 11) HANDOFF GUARANTEE — a resolved handle is one the Mac actuator accepts (shared normalization).
  {
    const r = await resolveRecipient('Sarah', [staticSource('t', [cand('Sarah Chen', [h('phone', '+1 (555) 123-0000', 'mobile')])])]);
    assert.equal(r.status, 'resolved');
    if (r.status === 'resolved') {
      assert.ok(canonicalHandle(r.handle), 'the resolved handle must canonicalize');
      const calls: unknown[] = [];
      const runner: ExecRunner = { async run() { calls.push(1); return { code: 0, stdout: '', stderr: '' }; } };
      await new MacDeviceActuator({ recipient: r.handle, runner, sleep: async () => {} }).navigate();
      assert.ok(calls.length > 0, 'the actuator accepted the resolved handle and issued navigate');
    }
    ok('CR-11 resolved handle is accepted by the Mac actuator (shared handle-normalization)');
  }

  // 12) REGRESSION (review): two DIFFERENT people who SHARE a name (disjoint handles, no id) must NOT merge.
  {
    const r = await resolveRecipient('Sarah Chen', [staticSource('t', [
      cand('Sarah Chen', [h('phone', '+15551110000', 'mobile')]),
      cand('Sarah Chen', [h('phone', '+15552220000', 'work')]),
    ])]);
    assert.equal(r.status, 'ambiguous', 'same-named distinct people must not collapse to one resolved send');
    assert.equal(r.status === 'ambiguous' && r.ambiguity, 'multiple_contacts');
    assert.equal(r.status === 'ambiguous' && r.candidates.length, 2);
    ok('CR-12 same name, different people (disjoint handles) → multiple_contacts (fail-closed hole closed)');
  }

  // 13) Same person, disjoint handles, but a SHARED contact id → correctly merged.
  {
    const r = await resolveRecipient('Sarah Chen', [staticSource('t', [
      cand('Sarah Chen', [h('email', 'sarah@x.com', 'home')], 'contacts', 'ABPerson-42'),
      cand('Sarah Chen', [h('phone', '+15551230000', 'mobile')], 'contacts', 'ABPerson-42'),
    ])]);
    assert.equal(r.status, 'resolved', 'a shared stable id merges the two cards into one person');
    if (r.status === 'resolved') { assert.equal(r.handle, '+15551230000'); assert.equal(r.alternates.length, 1); }
    ok('CR-13 same id, disjoint handles → merged into one person');
  }

  // 14) DIACRITICS (review): folded in place — "mu" ✗ "Müller"; the ASCII spelling "muller" ✓ "Müller".
  {
    const src = staticSource('t', [cand('Müller', [h('phone', '+15551230000', 'mobile')])]);
    assert.equal((await resolveRecipient('mu', [src])).status, 'not_found', 'a 2-char substring must not queue-jump an accented name');
    assert.equal((await resolveRecipient('muller', [src])).status, 'resolved', 'the ASCII spelling resolves the accented name');
    assert.equal((await resolveRecipient('Müller', [src])).status, 'resolved');
    ok('CR-14 diacritics folded in place: "mu" ✗, "muller" ✓ "Müller" (no fragment, no false-negative)');
  }

  // 15) RESILIENCE (review): a throwing source (async OR sync) contributes nothing; a healthy source still resolves.
  {
    const asyncThrower: ContactSource = { name: 'boom-async', lookup: async () => { throw new Error('boom'); } };
    const syncThrower: ContactSource = { name: 'boom-sync', lookup: () => { throw new Error('sync boom'); } };
    const healthy = staticSource('t', [cand('Sarah Chen', [h('phone', '+15551230000', 'mobile')])]);
    assert.equal((await resolveRecipient('Sarah', [asyncThrower, syncThrower, healthy])).status, 'resolved', 'a healthy source resolves despite failing peers');
    assert.equal((await resolveRecipient('Sarah', [asyncThrower, syncThrower])).status, 'not_found', 'only-failing sources → not_found, never a thrown error');
    ok('CR-15 a failing source (async or sync throw) never throws the resolve');
  }

  console.log(`CONTACT RESOLVER: ${passed}/15 PASSED`);
  if (passed !== 15) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
