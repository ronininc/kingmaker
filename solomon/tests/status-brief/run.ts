// THE BRIEFING — "what do we got going on" → a spoken status brief whose every figure is a live read
// shown on the board as it is said (server/src/runtime/status-brief.ts + status-brief-reader.ts).
//
// Hermetic: an in-memory fake speaks the Ronin CRM's MCP result shape; the audit chain is an isolated
// runtime root (never the operator's backend). The figures below are TEST FIXTURES of the fake CRM —
// the point of every assertion is that the brief says exactly what the CRM read returned, and nothing
// when a read fails.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'status-brief-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';
process.env.SOLOMON_TIMEZONE = 'America/Phoenix';

let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };

// Phoenix is UTC-7 all year (no DST): 7:00 AM local = 14:00 UTC.
const PHX = (iso: string) => Date.parse(`${iso}-07:00`);

async function main(): Promise<void> {
  const sb = await import('../../server/src/runtime/status-brief.js');
  type Inputs = import('../../server/src/runtime/status-brief.js').StatusBriefInputs;

  // ── 1. INTENT ─────────────────────────────────────────────────────────────────────────────────
  const yes = [
    'what do we got going on', 'Yo Solomon, what do we got going on?', 'hey mia what do we got going on', "what've we got going on",
    "what's going on", 'what do we have going on today', 'brief me', 'Solomon, brief me.', 'give me the brief', 'give me a status briefing',
    'status brief', 'evening briefing please', 'while I was away', 'what happened while i was away', 'what did i miss', 'fill me in',
    'can you brief me', 'anything new while i was out',
  ];
  for (const t of yes) assert.equal(sb.isStatusBriefQuestion(t), true, `should brief: ${t}`);
  ok(`SB-01 ${yes.length} plain-language asks open the brief (address + courtesy prefixes stripped)`, true);
  const no = [
    "what's going on with Valley Titans", "what's going on in the news today", 'brief me on the Clover contract', 'what is a brief',
    'good morning', 'status', 'what did i miss in the meeting notes', 'give me the brief for the Vito ad', 'show me my revenue funnel',
    'what is going on with the website industry', 'catch me up on my email', 'report',
  ];
  for (const t of no) assert.equal(sb.isStatusBriefQuestion(t), false, `must not brief: ${t}`);
  ok(`SB-02 ${no.length} neighbouring questions stay with their own lanes`, true);

  // ── 2. WINDOW — stated the way a person says it ─────────────────────────────────────────────────
  const tz = 'America/Phoenix';
  const now = PHX('2026-10-03T19:30:00');
  const w7 = sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: PHX('2026-10-03T07:00:00') });
  ok('SB-03 last brief at 7 AM today → "since 7 AM this morning"', w7.spokenLabel === 'since 7 AM this morning' && w7.basis === 'last-brief' && w7.startMs === PHX('2026-10-03T07:00:00'), w7.spokenLabel);
  ok('SB-04 yesterday 9:15 PM → "since yesterday at 9:15 PM"', sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: PHX('2026-10-02T21:15:00') }).spokenLabel === 'since yesterday at 9:15 PM');
  ok('SB-05 three days back → the weekday', sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: PHX('2026-09-30T18:00:00') }).spokenLabel === 'since Wednesday at 6 PM');
  const first = sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: null });
  ok('SB-06 no previous brief → the start of today, "so far today"', first.basis === 'start-of-day' && first.startMs === PHX('2026-10-03T00:00:00') && first.spokenLabel === 'so far today');
  ok('SB-07 a brief minutes ago → "in the last 12 minutes"', sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: now - 12 * 60_000 }).spokenLabel === 'in the last 12 minutes');
  const old = sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: now - 30 * 86_400_000 });
  ok('SB-08 a month-old brief is clamped to 7 days', now - old.startMs === sb.MAX_BRIEF_WINDOW_MS && /^since Sep 26$/.test(old.spokenLabel), old.spokenLabel);
  // Two briefs in the same millisecond (fast reads) — or a clock stepped back — must not reset the window to the
  // whole day while the revenue baseline still compares against that brief ("$599 so far today" was wrong).
  const sameMs = sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: now });
  const stepped = sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: now + 5_000 });
  ok('SB-52 a last brief recorded this same millisecond (or "after" now) is still the last brief: an empty window, never the whole day',
    sameMs.basis === 'last-brief' && sameMs.startMs === now && stepped.basis === 'last-brief' && stepped.startMs === now, `${sameMs.basis} ${stepped.basis}`);

  // ── 3. COMPOSITION — exact figures, every one on its card ──────────────────────────────────────────
  const asOf = new Date(now).toISOString();
  const base = (over: Partial<Inputs> = {}): Inputs => ({
    window: w7, crmConnected: true, ownerName: 'Yordan', assistantName: 'Solomon', nowMs: now, tz, briefId: 'brief_test',
    revenue: { ok: true, value: { engines: [
      { id: 'ronin-store', label: 'the Ronin Store', state: 'running', revenueSinceCents: 920_000, ordersSince: 11, source: 'd1:store_orders' },
      { id: 'car-flipper', label: 'Car Flipper', state: 'running', revenueSinceCents: 264_700, ordersSince: 1, source: 'd1:flips' },
      { id: 'wholesale', label: 'Wholesale deals', state: 'running', revenueSinceCents: 0, ordersSince: 0, source: 'd1:acq' },
      { id: 'copy-trader', label: 'Copy Trader', state: 'not_connected', revenueSinceCents: null, ordersSince: null, source: 'crm' },
    ], cumulative: null, source: 'Ronin CRM · owner_brief', asOf } },
    leads: { ok: true, value: { count: 14, atLeast: false, bySource: [{ source: 'instagram', n: 6 }, { source: 'website', n: 5 }, { source: 'unattributed', n: 3 }], newest: [{ name: 'Quik Burrito', source: 'map', createdAt: asOf }], source: 'Ronin CRM · owner_brief', asOf } },
    content: { ok: true, value: { connected: true, latest: { platform: 'Instagram', kind: 'reel', caption: 'Jarvis is here', url: null, postedAt: asOf, views: 12_400, engagement: 830, avgViews: 4_000, avgEngagement: 300, sampleSize: 12 }, source: 'Ronin CRM · owner_brief', asOf } },
    ...over,
  });
  const brief = sb.composeStatusBrief(base());
  const keys = brief.segments.map((s) => s.key).join(',');
  ok('SB-09 segment order: opening, revenue, leads, content, sign-off', keys === 'opening,revenue,leads,content,signoff', keys);
  ok('SB-10 opening greets by time of day + owner name and states the window out loud',
    brief.segments[0]!.spoken === "Good evening, Yordan. Here's where things stand since 7 AM this morning.", brief.segments[0]!.spoken);
  const rev = brief.segments[1]!;
  ok('SB-11 revenue: exact total + top engines; an engine with no data is named as not counted, never zero',
    rev.spoken === "The engines brought in $11,847: $9,200 from the Ronin Store and $2,647 from Car Flipper. Copy Trader isn't reporting, so it's not counted.", rev.spoken);
  ok('SB-12 the revenue card shows the spoken figures (total + per engine) and the not-connected engine',
    rev.card.figure === '$11,847' && rev.card.rows.some((r) => r.label === 'the Ronin Store' && r.value.startsWith('$9,200'))
    && rev.card.rows.some((r) => r.label === 'Car Flipper' && r.value.startsWith('$2,647')) && rev.card.rows.some((r) => r.label === 'Copy Trader' && r.value === 'not connected'));
  ok('SB-13 leads: count + top attributed sources, card shows the count',
    brief.segments[2]!.spoken === 'We added 14 new leads to the pipeline — 6 from instagram and 5 from website.' && brief.segments[2]!.card.figure === '14', brief.segments[2]!.spoken);
  ok('SB-14 content: views vs the measured average, as a multiple',
    brief.segments[3]!.spoken === 'Your latest Instagram reel is at 12,400 views — 3.1 times your average.' && brief.segments[3]!.card.figure === '12,400', brief.segments[3]!.spoken);
  ok('SB-15 sign-off: welcome home (evening) with the owner name', brief.segments[4]!.spoken === 'Welcome home, Yordan.');
  // EVIDENCE BEFORE SPEECH: every dollar amount and count spoken appears on that segment's card.
  for (const seg of brief.segments) {
    const shown = [seg.card.figure ?? '', ...seg.card.rows.map((r) => r.value)].join(' | ');
    for (const figure of seg.spoken.match(/\$[\d,]+(?:\.\d\d)?|\b\d[\d,]*\b/g) ?? []) {
      if (/^\d$/.test(figure) && /\b7 AM\b/.test(seg.spoken)) continue; // the window's clock is on the opening card's detail
      assert.ok(shown.includes(figure) || seg.card.detail.includes(figure), `segment ${seg.key} speaks ${figure} but its card does not show it: ${shown}`);
    }
  }
  ok('SB-16 evidence before speech: every figure spoken is on the card shown while it is spoken', true);
  ok('SB-17 the full brief fits the ~30 s budget', brief.estimatedSeconds <= 32 && brief.spoken === brief.segments.map((s) => s.spoken).join(' '), `${brief.estimatedSeconds}s`);

  // REAL NUMBERS ONLY: zero is said as zero; a failed read is DROPPED, never estimated.
  const zero = sb.composeStatusBrief(base({ revenue: { ok: true, value: { engines: [
    { id: 'ronin-store', label: 'the Ronin Store', state: 'running', revenueSinceCents: 0, ordersSince: 0, source: 'd1' },
  ], cumulative: null, source: 'crm', asOf } } }));
  ok('SB-18 a connected engine that took nothing is said plainly', zero.segments[1]!.spoken === 'No revenue movement on the Ronin Store since 7 AM this morning.', zero.segments[1]!.spoken);
  const failed = sb.composeStatusBrief(base({ revenue: { ok: false, reason: 'owner_brief did not answer within 8 s', source: 'Ronin CRM · owner_brief' } }));
  ok('SB-19 a revenue read that failed drops the line (no dollar figure is spoken) and is listed as dropped',
    !failed.segments.some((s) => s.key === 'revenue') && !/\$/.test(failed.spoken) && failed.dropped.some((d) => d.key === 'revenue' && /8 s/.test(d.reason)));
  const stopped = sb.composeStatusBrief(base({ revenue: { ok: true, value: { engines: [
    { id: 'ronin-store', label: 'the Ronin Store', state: 'running', revenueSinceCents: 5_050, ordersSince: 1, source: 'd1' },
    { id: 'car-flipper', label: 'Car Flipper', state: 'stopped', revenueSinceCents: 0, ordersSince: 0, source: 'd1' },
  ], cumulative: null, source: 'crm', asOf } } }));
  ok('SB-20 cents are exact, a single earner is named, a stopped engine is called out',
    stopped.segments[1]!.spoken === 'The engines brought in $50.50, all of it from the Ronin Store. Car Flipper is not running.' && stopped.segments[1]!.card.tone === 'alert', stopped.segments[1]!.spoken);
  const nothing = sb.composeStatusBrief(base({
    revenue: { ok: false, reason: 'timeout', source: 'crm' }, leads: { ok: false, reason: 'timeout', source: 'crm' }, content: { ok: false, reason: 'timeout', source: 'crm' },
  }));
  ok('SB-21 nothing loaded → one honest line, no figures, three dropped reads',
    nothing.segments.map((s) => s.key).join() === 'opening,nothing-loaded,signoff' && nothing.dropped.length === 3 && !/\d{2,}/.test(nothing.segments[1]!.spoken));
  const offline = sb.composeStatusBrief(base({ crmConnected: false, connectHint: 'Say "connect my CRM"' }));
  ok('SB-22 CRM not connected → said once plainly, with how to connect on the card',
    offline.segments[1]!.key === 'not-connected' && /not connected to your CRM/.test(offline.segments[1]!.spoken) && /connect my CRM/.test(offline.segments[1]!.card.detail));
  const noLeads = sb.composeStatusBrief(base({ leads: { ok: true, value: { count: 0, atLeast: false, bySource: [], newest: [], source: 'crm', asOf } } }));
  ok('SB-23 zero leads → "No new leads since …"', noLeads.segments[2]!.spoken === 'No new leads since 7 AM this morning.');
  const floor = sb.composeStatusBrief(base({ leads: { ok: true, value: { count: 100, atLeast: true, bySource: [], newest: [], source: 'crm', asOf } } }));
  ok('SB-24 a capped page is a floor ("at least 100"), never a made-up exact count', /at least 100 new leads/.test(floor.segments[2]!.spoken) && floor.segments[2]!.card.figure === '≥100');
  const noAccount = sb.composeStatusBrief(base({ content: { ok: true, value: { connected: false, unavailable: 'no-account', latest: null, source: 'crm', asOf } } }));
  const unsupported = sb.composeStatusBrief(base({ content: { ok: true, value: { connected: false, unavailable: 'not-supported', latest: null, source: 'crm', asOf } } }));
  ok('SB-25 content not connected is said plainly; a CRM that cannot report content does not claim "no account"',
    /no account is connected/.test(noAccount.segments[3]!.spoken) && unsupported.segments[3]!.spoken === "I can't see content performance from here yet.");
  const noName = sb.composeStatusBrief(base({ ownerName: null, nowMs: PHX('2026-10-03T09:10:00'), window: sb.resolveBriefWindow({ nowMs: PHX('2026-10-03T09:10:00'), tz, lastBriefAtMs: PHX('2026-10-03T07:00:00') }) }));
  ok('SB-26 no owner name configured → no invented name; morning greeting + "Welcome back"',
    noName.segments[0]!.spoken.startsWith('Good morning. ') && noName.segments.at(-1)!.spoken === 'Welcome back.');
  const firstBrief = sb.composeStatusBrief(base({ revenue: { ok: true, value: { engines: [], cumulative: { nowCents: 400_000, payments: 2, baselineCents: null, baselineAt: null }, source: 'crm · situation_report', asOf } } }));
  const delta = sb.composeStatusBrief(base({ revenue: { ok: true, value: { engines: [], cumulative: { nowCents: 518_470, payments: 4, baselineCents: 400_000, baselineAt: asOf }, source: 'crm · situation_report', asOf } } }));
  ok('SB-27 cumulative fallback: with no recorded baseline it states the total and says so',
    /stands at \$4,000\. I have no earlier total to compare/.test(firstBrief.segments[1]!.spoken));
  ok('SB-28 cumulative fallback: later briefs speak the measured change since the last brief',
    delta.segments[1]!.spoken === 'We brought in $1,184.70 since 7 AM this morning, for $5,184.70 received to date.' && delta.segments[1]!.card.figure === '+$1,184.70', delta.segments[1]!.spoken);
  ok('SB-29 the withheld line names no figure', !/\d/.test(sb.statusBriefWithheldLine()));
  const olderLeads = sb.composeStatusBrief(base({ figureWindows: { leads: sb.resolveBriefWindow({ nowMs: now, tz, lastBriefAtMs: PHX('2026-10-02T21:15:00') }) } }));
  ok('SB-53 a figure measured from an older brief (its last read failed) names its own window; the opening keeps the newest',
    olderLeads.segments[0]!.spoken.endsWith('since 7 AM this morning.') && olderLeads.segments[1]!.spoken.startsWith('The engines brought in $11,847:')
    && olderLeads.segments[2]!.spoken === 'We added 14 new leads to the pipeline since yesterday at 9:15 PM — 6 from instagram and 5 from website.'
    && olderLeads.segments[2]!.card.detail === 'Since yesterday 9:15 PM (America/Phoenix)', olderLeads.segments[2]!.spoken);

  // ── 4. LIVE READS + AUDIT (fake CRM over the real MCP client, isolated audit chain) ─────────────────
  const [db, tenants, mcp, reader] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/ronin-crm-mcp.js'),
    import('../../server/src/runtime/status-brief-reader.js'),
  ]);
  db.initDb();
  tenants.createTenant('primary', 'Status brief tenant');
  const okResult = (v: unknown) => ({ ok: true, isError: false, error: null, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } });
  let hasOwnerBrief = true;
  let leadsDown = false;
  let ownerBriefLeads = true;
  let gapLead: { id: string; name: string; status: string; source: string; created_at: number } | null = null;
  let revenueReceived = 400_000;
  const calls: string[] = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const fake = {
    async callTool(tool: string, args: Record<string, unknown> = {}) {
      calls.push(`${tool}:${JSON.stringify(args)}`);
      if (tool === 'owner_brief') {
        if (!hasOwnerBrief) return { ok: false, isError: false, error: 'MCP error -32601: Unknown tool: owner_brief', result: null };
        return okResult({
          as_of: nowSec, since: args.since,
          engines: [{ id: 'ronin-store', label: 'Ronin Store', state: 'running', revenue_since_cents: 125_000, orders_since: 3, source: 'd1:store_orders' }],
          ...(ownerBriefLeads ? { leads: { since_count: 2, by_source: [{ source: 'instagram', n: 2 }], newest: [{ id: 'c1', name: 'Quik Burrito', source: 'instagram', created_at: nowSec - 60 }] } } : {}),
          content: { connected: false },
        });
      }
      if (tool === 'situation_report') return okResult({ contacts_by_status: [], pipeline: [], meetings_by_status: [], unread_replies: 0, active_campaigns: 0, revenue_received_cents: revenueReceived, payments_received: 2, autopilot: { enabled: false } });
      if (tool === 'list_leads' && leadsDown) return { ok: false, isError: false, error: 'list_leads: upstream timeout', result: null };
      if (tool === 'list_leads') return okResult({ leads: [
        ...(gapLead ? [gapLead] : []),
        // Created after the previous brief was recorded (the fallback window starts at that record).
        { id: 'c_new', name: 'Pizza Studio', status: 'lead', source: 'map', created_at: Math.ceil(Date.now() / 1000) + 1 },
        { id: 'c_old', name: 'Valley Titans', status: 'active', source: 'referral', created_at: nowSec - 40 * 86_400 },
      ] });
      throw new Error(`unexpected tool ${tool}`);
    },
  };
  const crm = new mcp.RoninCrm(fake as never);
  const env = { ...process.env, SOLOMON_OWNER_NAME: 'Yordan', SOLOMON_WAKE_PHRASE: 'Hey Mia' } as NodeJS.ProcessEnv;
  const b1 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'voice', crm, env });
  ok('SB-30 owner_brief is called with the window start (unix seconds); per-engine figures are spoken exactly',
    /^owner_brief:\{"since":\d+\}$/.test(calls[0]!) && b1.segments.find((s) => s.key === 'revenue')!.spoken.startsWith('The engines brought in $1,250, all of it from the Ronin Store.'), calls[0]);
  ok('SB-31 an engine the CRM did not report is shown as not connected (never silently left out)',
    b1.segments.find((s) => s.key === 'revenue')!.card.rows.length === reader.BRIEF_ENGINES.length
    && /7 engines aren't reporting/.test(b1.segments.find((s) => s.key === 'revenue')!.spoken));
  ok('SB-32 the assistant name comes from the host wake phrase; the owner name from SOLOMON_OWNER_NAME',
    b1.assistantName === 'Mia' && b1.ownerName === 'Yordan' && b1.segments.at(-1)!.spoken.endsWith(', Yordan.'));
  ok('SB-33 the brief carries its audit receipt (event id + chain hash)', !!b1.audit?.eventId && /^[0-9a-f]{64}$/.test(String(b1.audit?.hash)), JSON.stringify(b1.audit));
  ok('SB-34 a first brief covers today from midnight', b1.window.basis === 'start-of-day');

  // The CRM predates owner_brief → situation_report + list_leads, revenue vs the previous brief's total.
  hasOwnerBrief = false;
  calls.length = 0;
  const b2 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  ok('SB-35 the next brief starts where the last one was recorded', b2.window.basis === 'last-brief' && b2.window.startAt === reader.listStatusBriefAudit('primary', 5).find((r) => r.payload.briefId === b1.id)!.timestamp);
  ok('SB-36 fallback reads: owner_brief missing → situation_report + list_leads', calls.some((c) => c.startsWith('situation_report')) && calls.some((c) => c.startsWith('list_leads')));
  ok('SB-37 fallback leads: only contacts created inside the window are counted', /We added 1 new lead to the pipeline — 1 from map\./.test(b2.spoken), b2.spoken);
  ok('SB-38 fallback content: the CRM cannot report it, so the brief says so without claiming "no account"', /I can't see content performance from here yet\./.test(b2.spoken));
  ok('SB-39 a first cumulative read has no baseline (b1 used owner_brief), so it states the total', /stands at \$4,000/.test(b2.spoken));
  revenueReceived = 459_900;
  const b3 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'voice', crm, env });
  ok('SB-40 the following brief speaks the measured change from the recorded baseline', /We brought in \$599 in the last \d+ minutes?, for \$4,599 received to date\./.test(b3.spoken), b3.spoken);

  // The audit trail the operator asked to see.
  const withheld = reader.recordStatusBriefWithheld({ tenantId: 'primary', userId: 'unknown-voice', transcript: 'what do we got going on' });
  const trail = reader.listStatusBriefAudit('primary', 10);
  ok('SB-41 the audit lists every brief (newest first) and the withheld attempt, each with its chain hashes',
    trail.length === 4 && trail[0]!.eventId === withheld.eventId && trail[0]!.mutationType === reader.STATUS_BRIEF_WITHHELD
    && trail.slice(1).every((r) => r.mutationType === reader.STATUS_BRIEF_DELIVERED && /^[0-9a-f]{64}$/.test(r.newHash) && /^[0-9a-f]{64}$/.test(r.prevHash)));
  const rec = trail.find((r) => r.payload.briefId === b1.id)!;
  ok('SB-42 the delivered record holds what was spoken, each line\'s figure/source/read time, and the read-only flag',
    Array.isArray(rec.payload.segments) && (rec.payload.segments as Array<{ spoken: string; source: string }>).some((s) => /\$1,250/.test(s.spoken) && /owner_brief/.test(s.source)) && rec.payload.readOnly === true && rec.payload.channel === 'voice');
  ok('SB-43 the governed audit chain still verifies after the brief records', db.verifyAuditChain('primary').valid === true);

  // Read failure → the line is dropped, the brief still records what it did say.
  const broken = new mcp.RoninCrm({ async callTool() { return { ok: false, isError: false, error: 'socket hang up', result: null }; } } as never);
  const b4 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'voice', crm: broken, env, timeoutMs: 500 });
  ok('SB-44 an unreachable CRM: no figure is spoken, every dropped read is recorded with its reason',
    b4.segments.some((s) => s.key === 'nothing-loaded') && !/\$\d/.test(b4.spoken) && b4.dropped.length === 3);
  const slow = new mcp.RoninCrm({ callTool: () => new Promise(() => { /* never answers */ }) } as never);
  const t0 = Date.now();
  const b5 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'voice', crm: slow, env, timeoutMs: 150 });
  ok('SB-45 a CRM that never answers is cut at the per-read deadline, never waited on', Date.now() - t0 < 2_000 && b5.dropped.every((d) => /did not answer within/.test(d.reason)), `${Date.now() - t0}ms`);
  const none = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'voice', crm: null, env });
  ok('SB-46 no CRM configured → the not-connected line, nothing read', none.segments[1]!.key === 'not-connected');

  // THE WINDOW ONLY MOVES PAST WHAT WAS READ. b4 (unreachable), b5 (never answered) and `none` (no CRM) reported
  // nothing, so none of them may be where the next window starts — leads and revenue in that gap would be lost.
  const recorded = (id: string) => reader.listStatusBriefAudit('primary', 50).find((r) => r.payload.briefId === id)!;
  hasOwnerBrief = false;
  revenueReceived = 470_000;
  const b6 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  ok('SB-54 failed and not-connected briefs never move the window: the next brief measures from the last brief that read the CRM',
    b6.window.startAt === recorded(b3.id).timestamp && /We brought in \$101 [^.]*, for \$4,700 received to date\./.test(b6.spoken), `${b6.window.startAt} · ${b6.spoken}`);
  // Partial failure: revenue reads, leads does not. Revenue's window moves to that brief; leads' stays at b6, so a
  // lead that arrives while the leads read is down is still reported by the next brief.
  const b6At = Date.parse(recorded(b6.id).timestamp);
  gapLead = { id: 'c_gap', name: 'Gap Diner', status: 'lead', source: 'walk-in', created_at: Math.ceil(b6At / 1000) };
  while (Date.now() <= gapLead.created_at * 1000) await new Promise((resolve) => setTimeout(resolve, 25));
  leadsDown = true;
  revenueReceived = 480_000;
  const b7 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  ok('SB-55 a partial read drops only the failed line (recorded as dropped) and speaks the rest',
    b7.dropped.map((d) => d.key).join() === 'leads' && /We brought in \$100 [^.]*, for \$4,800 received to date\./.test(b7.spoken) && !/new leads?/.test(b7.spoken), b7.spoken);
  leadsDown = false;
  const b8 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  const b8Windows = recorded(b8.id).payload.windows as Record<string, { startAt: string }>;
  ok('SB-56 only the figures actually read move: revenue measures from the partial brief, leads still from the last good leads read — the gap lead is reported',
    b8Windows.revenue!.startAt === recorded(b7.id).timestamp && b8Windows.leads!.startAt === recorded(b6.id).timestamp
    && /No new revenue received [^.]*\. The total holds at \$4,800\./.test(b8.spoken) && /We added 2 new leads to the pipeline/.test(b8.spoken), `${JSON.stringify(b8Windows)} · ${b8.spoken}`);
  // owner_brief takes one `since` per call: when leads' last good read is older than revenue's, leads are read
  // with their own call from their own window.
  hasOwnerBrief = true;
  ownerBriefLeads = false;
  const b8Sec = Math.floor(Date.parse(recorded(b8.id).timestamp) / 1000);
  while (Math.floor(Date.now() / 1000) <= b8Sec) await new Promise((resolve) => setTimeout(resolve, 25));
  const b9 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  ownerBriefLeads = true;
  calls.length = 0;
  const b10 = await reader.runStatusBrief({ tenantId: 'primary', userId: 'owner', channel: 'typed', crm, env });
  const sinces = calls.filter((c) => c.startsWith('owner_brief:')).map((c) => Number(JSON.parse(c.slice('owner_brief:'.length)).since)).sort((a, b) => a - b);
  ok('SB-57 per-engine CRM: revenue reads from the last brief that read it, leads from their own (older) window in a separate owner_brief call',
    b9.dropped.map((d) => d.key).join() === 'leads' && sinces.length === 2 && sinces[0] === b8Sec
    && sinces[1] === Math.floor(Date.parse(recorded(b9.id).timestamp) / 1000) && /We added 2 new leads to the pipeline/.test(b10.spoken),
    `${JSON.stringify(sinces)} b8=${b8Sec} · ${b10.spoken}`);
  ok('SB-58 the governed audit chain still verifies after the partial-read briefs', db.verifyAuditChain('primary').valid === true);

  // ── 5. THROUGH THE GOVERNED TURN ────────────────────────────────────────────────────────────────
  const [evi, twin, ws, conv, pi, cs] = await Promise.all([
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/runtime/pending-intent.js'),
    import('../../server/src/runtime/control-surface/contracts.js'),
  ]);
  evi.initCommandRuntimeStorage(); twin.initDigitalTwinStorage(); ws.initWorkspaceStreamStorage();
  conv.__resetGovernedConversationState(); pi.__resetPendingIntents();
  hasOwnerBrief = true;
  mcp.__setRoninCrmForTests(crm);
  let n = 0;
  const turn = (transcript: string, mode: 'voice' | 'text') => conv.runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode, conversationId: 'sb-conv', requestId: `sb-${++n}`, transcript });
  const typed = await turn('what do we got going on', 'text');
  ok('SB-47 a typed ask runs the brief: route-engine words (exempt from the model rail), the structured brief attached',
    typed.answerSource === 'route-engine' && !!typed.statusBrief && typed.responsePlain === typed.statusBrief!.spoken && typed.statusBrief!.segments.length >= 4, `${typed.answerSource} ${typed.responsePlain?.slice(0, 80)}`);
  ok('SB-48 the turn\'s brief was audited', reader.listStatusBriefAudit('primary', 1)[0]!.payload.briefId === typed.statusBrief!.id);
  const before = reader.listStatusBriefAudit('primary', 50).length;
  const callsBefore = calls.length;
  const unverified = cs.nonePrincipal('primary', 'owner', 'no_attestation', true);
  const heard = await cs.runWithTurnPrincipal(unverified, () => turn('Yo Mia, what do we got going on?', 'voice'));
  ok('SB-49 an unrecognised voice gets the withheld line: no brief, no CRM read, the refusal audited',
    heard.responsePlain === sb.statusBriefWithheldLine() && !heard.statusBrief && calls.length === callsBefore
    && reader.listStatusBriefAudit('primary', 50).length === before + 1 && reader.listStatusBriefAudit('primary', 1)[0]!.mutationType === reader.STATUS_BRIEF_WITHHELD,
    String(heard.responsePlain));
  const ownerVoice = { ...cs.nonePrincipal('primary', 'owner', 'owner_match', true), kind: 'owner_voice' as const };
  const spoken = await cs.runWithTurnPrincipal(ownerVoice, () => turn('Yo Mia, what do we got going on?', 'voice'));
  ok('SB-50 the owner\'s recognised voice gets the brief, recorded as a voice brief',
    !!spoken.statusBrief && spoken.answerSource === 'route-engine' && reader.listStatusBriefAudit('primary', 1)[0]!.payload.channel === 'voice', String(spoken.responsePlain).slice(0, 80));
  const other = await turn("what's going on with Valley Titans", 'text');
  ok('SB-51 a question about one contact is not taken by the brief', !other.statusBrief);

  // TYPED ASKS ARE GATED BY THE SAME AUTHORITY. In login-required / public-SaaS posture a typed guest is bound to
  // the primary tenant but is not its owner (no desktop, enforcement off, no session): the owner-only line, no
  // read, the refusal audited. A signed-in customer is no different.
  const typedAs = (principal: ReturnType<typeof cs.nonePrincipal>, transcript: string, sessionRole?: 'ROOT' | 'OPERATOR' | 'CUSTOMER' | null) =>
    cs.runWithTurnPrincipal(principal, () => conv.runGovernedConversationTurn({ tenantId: 'primary', userId: principal.userId, mode: 'text', conversationId: `sb-${principal.userId}`, requestId: `sb-${++n}`, transcript, sessionRole }));
  const auditBefore = reader.listStatusBriefAudit('primary', 50).length;
  const crmCallsBefore = calls.length;
  const guestTyped = await typedAs(cs.nonePrincipal('primary', 'guest-customer', 'no_nonce', false), 'what do we got going on', null);
  const customerTyped = await typedAs(cs.nonePrincipal('primary', 'customer-1', 'no_nonce', false), 'brief me', 'CUSTOMER');
  ok('SB-59 a typed guest or customer bound to primary gets the owner-only line: no brief, no CRM read, no figure, the refusal audited',
    guestTyped.responsePlain === sb.statusBriefOwnerOnlyLine() && !guestTyped.statusBrief && customerTyped.responsePlain === sb.statusBriefOwnerOnlyLine() && !customerTyped.statusBrief
    && calls.length === crmCallsBefore && !/\d/.test(sb.statusBriefOwnerOnlyLine())
    && reader.listStatusBriefAudit('primary', 50).length === auditBefore + 2 && reader.listStatusBriefAudit('primary', 1)[0]!.payload.reason === 'not_owner',
    `${guestTyped.responsePlain} | ${customerTyped.responsePlain}`);
  // The owner's own typed paths keep working: the sovereign local owner (a loopback program on a ROOT session)
  // and the operator console (a principal that can authorize).
  const sovereignTyped = await typedAs({ ...cs.nonePrincipal('primary', 'owner', 'local_process', true), kind: 'local_process' }, 'what do we got going on', 'ROOT');
  const consoleTyped = await typedAs({ ...cs.nonePrincipal('primary', 'owner', 'desktop_nonce', true), kind: 'operator_typed' }, 'what do we got going on', null);
  ok('SB-60 the owner still gets the brief typed: the sovereign local owner (ROOT session) and the operator console',
    !!sovereignTyped.statusBrief && sovereignTyped.answerSource === 'route-engine' && !!consoleTyped.statusBrief && reader.listStatusBriefAudit('primary', 1)[0]!.payload.channel === 'typed',
    `${sovereignTyped.responsePlain?.slice(0, 60)} | ${consoleTyped.responsePlain?.slice(0, 60)}`);
  mcp.__setRoninCrmForTests(undefined);

  // ── 6. THE AUDIT ROUTE IS BOUND TO THE SESSION'S TENANT ─────────────────────────────────────────────
  // An OPERATOR of tenant B naming ?tenantId=primary must never read primary's brief audit (its revenue lines).
  const [auth, routes, expressMod] = await Promise.all([
    import('../../server/src/storage/auth-accounts.js'),
    import('../../server/src/routes/status-brief.js'),
    import('../../server/node_modules/express/index.js'),
  ]);
  tenants.createTenant('tenant-b', 'Another tenant');
  const root = auth.createBootstrapRootAccount({ username: 'root-owner', email: auth.PRIMARY_OWNER_EMAIL || 'root-owner@solomon.local', password: 'Root-Owner-9!x' });
  auth.createManagedAccount({ actorAccountId: root.account.id, username: 'operator-b', email: 'operator-b@tenant-b.example', password: 'Operator-Bb9!x', role: 'OPERATOR', defaultTenantId: 'tenant-b' });
  const operatorB = auth.loginWithCredentials('operator-b', 'Operator-Bb9!x');
  const app = (expressMod as unknown as { default: () => import('express').Express }).default();
  app.use('/api/status-brief', routes.statusBriefRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const auditUrl = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/api/status-brief/audit`;
  const getAudit = async (query: string, token: string, headers: Record<string, string> = {}) => {
    const r = await fetch(auditUrl + query, { headers: { authorization: `Bearer ${token}`, ...headers } });
    return { status: r.status, body: await r.json() as { ok: boolean; error?: string; data?: { entries: unknown[] } } };
  };
  try {
    const crossQuery = await getAudit('?tenantId=primary', operatorB.sessionToken);
    const crossHeader = await getAudit('', operatorB.sessionToken, { 'x-tenant-id': 'primary' });
    const ownB = await getAudit('', operatorB.sessionToken);
    const rootOwn = await getAudit('?tenantId=primary', root.sessionToken);
    ok('SB-61 the audit route is bound to the session tenant: an operator of another tenant naming primary (query or header) is refused, never served',
      crossQuery.status === 403 && crossQuery.body.error === 'TENANT_ACCESS_DENIED' && !crossQuery.body.data && crossHeader.status === 403 && !crossHeader.body.data,
      JSON.stringify({ crossQuery, crossHeader: crossHeader.status }));
    ok("SB-62 each owner surface reads its own tenant: tenant B sees none of primary's briefs; primary's ROOT sees its own",
      ownB.status === 200 && ownB.body.data!.entries.length === 0 && rootOwn.status === 200 && rootOwn.body.data!.entries.length > 0,
      JSON.stringify({ ownB: ownB.status, rootOwn: rootOwn.status }));
  } finally {
    server.close();
  }

  console.log(`\nstatus-brief: ${pass} checks passed`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
