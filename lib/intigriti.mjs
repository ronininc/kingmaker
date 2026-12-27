// lib/intigriti.mjs — read-only Intigriti Researcher API (v1.0, beta) for Kingmaker.
//
// Official API only: https://api.intigriti.com/external/researcher with a Personal Access Token from the owner's
// Intigriti account settings. The token is read only from INTIGRITI_TOKEN (never from files, the vault or arguments).
// Every call is a bounded GET. This module never submits reports, writes data, contacts programs or runs tests.
// The ranking is advice: max bounty plus scope breadth plus recent activity, with the reasons shown.
import { stdin, stdout, stderr } from 'node:process';

export const INTIGRITI_API_BASE = 'https://api.intigriti.com/external/researcher';
export const INTIGRITI_TOKEN_ENV = 'INTIGRITI_TOKEN';
export const INTIGRITI_TOKEN_PAGE = 'https://app.intigriti.com/';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 25_000;
const MAX_DETAIL_PROGRAMS = 10;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

const fail = (message, code) => { const error = new Error(message); error.code = code; return error; };
const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const enumValue = (e) => ({ id: Number.isInteger(e?.id) ? e.id : null, value: str(e?.value, 80) || null });
const money = (m) => ({ value: num(m?.value), currency: str(m?.currency, 12) || 'USD' });
const toMs = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1e11) return Math.round(n * 1000); // seconds
  if (n > 1e14) return Math.round(n / 1000); // microseconds
  return Math.round(n); // milliseconds
};

/** The token from INTIGRITI_TOKEN only. Never reads files, the vault or arguments. */
export function intigritiToken(env = process.env) {
  const token = typeof env?.[INTIGRITI_TOKEN_ENV] === 'string' ? env[INTIGRITI_TOKEN_ENV].trim() : '';
  if (!token) throw fail(`Intigriti is not connected. Create a Personal Access Token in your Intigriti account settings and set ${INTIGRITI_TOKEN_ENV} in the environment.`, 'not_configured');
  if (token.length < 8 || token.length > 4096 || /[\s\u0000-\u001f\u007f-\u009f]/u.test(token)) throw fail(`${INTIGRITI_TOKEN_ENV} is not a valid token.`, 'bad_token');
  return token;
}

export const intigritiConfigured = (env = process.env) => { try { intigritiToken(env); return true; } catch { return false; } };

/** Is the token set? No network, no token echo. */
export function intigritiStatus(env = process.env) {
  let configured = true, problem = null;
  try { intigritiToken(env); } catch (error) { configured = false; problem = error.message; }
  return {
    configured,
    tokenEnv: INTIGRITI_TOKEN_ENV,
    tokenPage: INTIGRITI_TOKEN_PAGE,
    endpoint: INTIGRITI_API_BASE,
    readOnly: true,
    problem,
    note: 'Read-only: GET programs, program detail (scope and rules), activities and payouts only. Never submits reports, contacts programs, requests payouts or runs tests.',
  };
}

/** One bounded read-only GET on the fixed Researcher API. Path must start with /v1/. No retry, no write method. */
export async function intigritiGet(path, { env = process.env, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const token = intigritiToken(env);
  if (typeof path !== 'string' || !path.startsWith('/v1/') || /[\s#]/u.test(path)) throw fail('Invalid Intigriti API path.', 'bad_request');
  let response;
  try {
    response = await fetchImpl(`${INTIGRITI_API_BASE}${path}`, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw fail('The Intigriti API did not answer. Check the network; no retry was made.', 'network'); }
  if (response.status === 401 || response.status === 403) {
    const error = fail(`Intigriti refused the token or the request (HTTP ${response.status}). Check ${INTIGRITI_TOKEN_ENV} and the rate limit (600 reads per 5 minutes); no retry was made.`, 'http');
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = fail(`Intigriti API answered HTTP ${response.status}; no retry was made.`, 'http');
    error.status = response.status;
    throw error;
  }
  if (!response.body) throw fail('Intigriti returned no response body.', 'bad_response');
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw fail('The Intigriti response was larger than the local limit.', 'bad_response'); }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error?.code === 'bad_response') throw error;
    throw fail('The Intigriti response could not be read; no retry was made.', 'network');
  }
  let json;
  try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('Intigriti did not return JSON.', 'bad_response'); }
  return json;
}

const query = (params) => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
const clampLimit = (value, fallback = 500) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 500) : fallback;
};

/** Pure: one program overview row from the API into a small stable shape. */
export function mapProgram(row) {
  const web = str(row?.webLinks?.detail, 500);
  return {
    id: str(row?.id, 64),
    handle: str(row?.handle, 120),
    name: str(row?.name, 200),
    following: row?.following === true,
    minBounty: money(row?.minBounty),
    maxBounty: money(row?.maxBounty),
    confidentiality: enumValue(row?.confidentialityLevel).value,
    status: enumValue(row?.status),
    type: enumValue(row?.type),
    industry: str(row?.industry, 120) || null,
    url: /^https:\/\//i.test(web) ? web : null,
  };
}

/** Read-only: the programs this token can access. One GET, up to 500 rows. */
export async function intigritiPrograms({ limit = 500, statusId = null, typeId = null, following = null, env = process.env, fetchImpl = fetch } = {}) {
  const json = await intigritiGet(`/v1/programs${query({ statusId, typeId, following, limit: clampLimit(limit) })}`, { env, fetchImpl });
  const rows = Array.isArray(json?.records) ? json.records : [];
  return { maxCount: Number.isInteger(json?.maxCount) ? json.maxCount : rows.length, programs: rows.map(mapProgram) };
}

const mapDomain = (d) => ({
  id: str(d?.id, 64),
  endpoint: str(d?.endpoint, 300),
  type: enumValue(d?.type).value,
  tier: enumValue(d?.tier).value,
  description: str(d?.description, 1000),
  requiredSkills: Array.isArray(d?.requiredSkills) ? d.requiredSkills.map((s) => str(s?.name ?? s?.value, 80)).filter(Boolean) : [],
});

/** Pure: one program detail into scope and rules. */
export function mapProgramDetail(row) {
  const domains = Array.isArray(row?.domains?.content) ? row.domains.content.map(mapDomain) : [];
  const roe = row?.rulesOfEngagement?.content ?? null;
  const req = roe?.testingRequirements ?? null;
  return {
    ...mapProgram(row),
    scopeVersionId: str(row?.domains?.id, 64) || null,
    domains,
    rules: roe ? {
      versionId: str(row?.rulesOfEngagement?.id, 64) || null,
      description: str(roe.description, 4000),
      safeHarbour: roe.safeHarbour === true,
      intigritiMe: req?.intigritiMe === true,
      automatedTooling: Number.isInteger(req?.automatedTooling) ? req.automatedTooling : null,
      userAgent: str(req?.userAgent, 300) || null,
      requestHeader: str(req?.requestHeader, 300) || null,
    } : null,
  };
}

/** Read-only: one program with scope domains and rules. Accepts a GUID or a handle. */
export async function intigritiProgram(idOrHandle, { env = process.env, fetchImpl = fetch } = {}) {
  const key = str(idOrHandle, 200);
  if (!key) throw fail('Give a program id (GUID) or handle.', 'bad_request');
  if (GUID.test(key)) return mapProgramDetail(await intigritiGet(`/v1/programs/${key}`, { env, fetchImpl }));
  const { programs } = await intigritiPrograms({ limit: 500, env, fetchImpl });
  const found = programs.find((p) => p.handle.toLowerCase() === key.toLowerCase());
  if (!found) throw fail(`No program with handle "${key}" was found.`, 'not_found');
  return mapProgramDetail(await intigritiGet(`/v1/programs/${found.id}`, { env, fetchImpl }));
}

/** Pure: one activity row into a small stable shape. */
export function mapActivity(row, i = 0) {
  const a = row?.activity && typeof row.activity === 'object' ? row.activity : {};
  return {
    programId: str(row?.programId, 64),
    type: enumValue(row?.type).value,
    createdAt: toMs(row?.createdAt),
    following: row?.following === true,
    summary: str(a.message ?? a.description ?? a.title ?? a.text ?? a.type ?? '', 300) || null,
    key: `${str(row?.programId, 64)}:${toMs(row?.createdAt) ?? 0}:${i}`,
  };
}

/** Read-only: recent program activities. One GET, up to 500 rows. */
export async function intigritiActivities({ limit = 100, following = null, createdSince = null, env = process.env, fetchImpl = fetch } = {}) {
  const json = await intigritiGet(`/v1/programs/activities${query({ following, createdSince, limit: clampLimit(limit, 100) })}`, { env, fetchImpl });
  const rows = Array.isArray(json?.records) ? json.records : [];
  return { maxCount: Number.isInteger(json?.maxCount) ? json.maxCount : rows.length, activities: rows.map(mapActivity) };
}

const ageDays = (ms, now) => (ms ? Math.max(0, (now - ms) / DAY_MS) : null);

/** Pure: one payout row into a small stable shape. Amount and dates only; no account data. */
export function mapPayout(row) {
  return {
    id: str(row?.id, 64),
    amount: money(row?.amount),
    status: enumValue(row?.status),
    createdAt: toMs(row?.createdAt),
    paidAt: toMs(row?.paidAt),
  };
}

/** Read-only: the owner's payouts from the Researcher API. One GET, up to 500 rows. */
export async function intigritiPayouts({ limit = 500, statusId = null, createdSince = null, paidSince = null, offset = null, env = process.env, fetchImpl = fetch } = {}) {
  const json = await intigritiGet(`/v1/payouts${query({ statusId, createdSince, paidSince, limit: clampLimit(limit), offset })}`, { env, fetchImpl });
  const rows = Array.isArray(json?.records) ? json.records : [];
  return { maxCount: Number.isInteger(json?.maxCount) ? json.maxCount : rows.length, payouts: rows.map(mapPayout) };
}

/**
 * Pure: split payouts into paid, pending, overdue and other. Overdue here means unpaid and created more than
 * `overdueDays` days ago. That is a local reminder rule, not an Intigriti service-level promise.
 */
export function classifyPayouts(payouts, { now = Date.now(), overdueDays = 30 } = {}) {
  const paid = [], pending = [], overdue = [], other = [];
  const totals = {};
  const addTotal = (bucket, p) => {
    const cur = p.amount.currency || 'USD';
    totals[cur] ??= { paid: 0, pending: 0, overdue: 0 };
    totals[cur][bucket] += p.amount.value;
  };
  for (const p of payouts) {
    const statusText = `${p.status?.value ?? ''}`;
    const isPaid = p.paidAt !== null || /paid|completed|sent|processed|settled/i.test(statusText);
    const isUnpaid = /pending|processing|approved|scheduled|requested|review|open|queued|awaiting/i.test(statusText) || (!isPaid && !/reject|cancel|declin|expired|withdraw|invalid/i.test(statusText));
    const row = {
      ...p,
      createdIso: p.createdAt ? new Date(p.createdAt).toISOString() : null,
      paidIso: p.paidAt ? new Date(p.paidAt).toISOString() : null,
    };
    if (isPaid) {
      paid.push(row);
      addTotal('paid', p);
    } else if (isUnpaid) {
      const days = ageDays(p.createdAt, now);
      row.daysUnpaid = days === null ? null : Math.floor(days);
      if (row.daysUnpaid !== null && row.daysUnpaid >= overdueDays) { overdue.push(row); addTotal('overdue', p); }
      else { pending.push(row); addTotal('pending', p); }
    } else other.push(row);
  }
  const byDate = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0);
  paid.sort((a, b) => (b.paidAt ?? b.createdAt ?? 0) - (a.paidAt ?? a.createdAt ?? 0));
  pending.sort(byDate);
  overdue.sort(byDate);
  return {
    paid, pending, overdue, other,
    totals,
    overdueDays,
    note: `Overdue means unpaid for more than ${overdueDays} days since creation. This is a local reminder rule, not an Intigriti payment promise.`,
  };
}

/** Read-only: fetch payouts and group them as paid, pending and overdue. */
export async function intigritiPayoutSummary({ limit = 500, overdueDays = 30, now = Date.now(), env = process.env, fetchImpl = fetch } = {}) {
  const { maxCount, payouts } = await intigritiPayouts({ limit, env, fetchImpl });
  const grouped = classifyPayouts(payouts, { now, overdueDays: Number.isInteger(overdueDays) && overdueDays >= 0 ? overdueDays : 30 });
  return { source: 'intigriti', generatedAt: new Date(now).toISOString(), readOnly: true, maxCount, ...grouped };
}

const fmtDate = (iso) => (iso ? iso.slice(0, 10) : '-');
const fmtPayout = (p) => `${fmtMoney(p.amount)}  created ${fmtDate(p.createdIso)}${p.paidIso ? `  paid ${fmtDate(p.paidIso)}` : p.daysUnpaid !== null && p.daysUnpaid !== undefined ? `  unpaid ${p.daysUnpaid} days` : ''}  status: ${p.status?.value ?? '?'}  id: ${p.id}`;

const fmtPayouts = (r) => {
  const lines = [`Intigriti payouts (read-only): ${r.paid.length} paid, ${r.pending.length} pending, ${r.overdue.length} overdue${r.other.length ? `, ${r.other.length} other` : ''}${r.maxCount > r.paid.length + r.pending.length + r.overdue.length + r.other.length ? ` (first page of ${r.maxCount})` : ''}`];
  for (const [label, list] of [['PAID', r.paid], ['PENDING', r.pending], ['OVERDUE', r.overdue], ['OTHER', r.other]]) {
    if (!list.length) { if (label !== 'OTHER') lines.push(`${label}: none`); continue; }
    lines.push(`${label}:`);
    for (const p of list) lines.push(`  ${fmtPayout(p)}`);
  }
  lines.push(r.note);
  return lines.join('\n');
};

/**
 * Pure: rank programs by a transparent score. Inputs: mapped programs, mapped activities, and mapped details by
 * program id. Output: rows sorted by score, then max bounty, then name. Advice only: the API has no competition or
 * difficulty data, so this ranks leads, not guaranteed profit.
 */
export function rankIntigritiPrograms(programs, { activities = [], details = new Map(), now = Date.now() } = {}) {
  const byProgram = new Map();
  for (const a of activities) {
    if (!a?.programId) continue;
    const cur = byProgram.get(a.programId) ?? { count: 0, latest: null };
    cur.count += 1;
    if (a.createdAt && (!cur.latest || a.createdAt > cur.latest)) cur.latest = a.createdAt;
    byProgram.set(a.programId, cur);
  }
  const rows = programs.map((p) => {
    const detail = details instanceof Map ? details.get(p.id) : details?.[p.id];
    const domains = Array.isArray(detail?.domains) ? detail.domains : [];
    const activity = byProgram.get(p.id) ?? { count: 0, latest: null };
    const reasons = [];
    let score = 0;

    const max = p.maxBounty?.value ?? 0, min = p.minBounty?.value ?? 0;
    score += Math.min(45, Math.round(45 * Math.min(1, Math.log10(1 + max) / Math.log10(1 + 20_000))));
    reasons.push(max > 0 ? `max bounty ${max} ${p.maxBounty?.currency ?? 'USD'}${min > 0 ? ` (min ${min})` : ''}` : 'no published bounty');

    if (domains.length) {
      score += Math.min(20, domains.length * 2);
      reasons.push(`${domains.length} scope domain${domains.length === 1 ? '' : 's'}`);
    } else if (detail) reasons.push('scope not listed in detail');

    const fresh = ageDays(activity.latest, now);
    if (fresh !== null) {
      if (fresh <= 7) { score += 15; reasons.push(`active in the last 7 days (${activity.count} recent activities)`); }
      else if (fresh <= 30) { score += 8; reasons.push(`active in the last 30 days (${activity.count} activities)`); }
      else reasons.push(`last activity ${Math.round(fresh)} days ago`);
    } else if (activity.count > 0) reasons.push(`${activity.count} recent activit${activity.count === 1 ? 'y' : 'ies'}`);
    else reasons.push('no recent activity seen');

    if (p.type?.value && /bug bounty/i.test(p.type.value)) { score += 5; reasons.push('bug bounty program'); }
    else if (p.type?.value) reasons.push(`${p.type.value} program`);
    if (p.following) { score += 5; reasons.push('you follow this program'); }
    if (p.confidentiality && !/public/i.test(p.confidentiality)) reasons.push(`access: ${p.confidentiality}`);
    if (p.status?.value) reasons.push(`status: ${p.status.value}`);

    return {
      programId: p.id,
      handle: p.handle,
      name: p.name,
      url: p.url,
      maxBounty: p.maxBounty,
      minBounty: p.minBounty,
      type: p.type?.value ?? null,
      status: p.status?.value ?? null,
      confidentiality: p.confidentiality,
      industry: p.industry,
      following: p.following,
      scopeDomains: domains.length,
      domains: domains.map((d) => ({ endpoint: d.endpoint, tier: d.tier, type: d.type, requiredSkills: d.requiredSkills })),
      rules: detail?.rules ?? null,
      latestActivityAt: activity.latest ? new Date(activity.latest).toISOString() : null,
      activityCount: activity.count,
      score,
      reasons,
    };
  });
  return rows.sort((a, b) => b.score - a.score || b.maxBounty.value - a.maxBounty.value || a.name.localeCompare(b.name));
}

/** Read-only: pull programs, activity and scope for the top programs, then rank them. */
export async function intigritiBest({ limit = 10, detailLimit = MAX_DETAIL_PROGRAMS, env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const take = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 50) : 10;
  const detailsToRead = Number.isInteger(detailLimit) && detailLimit >= 0 ? Math.min(detailLimit, 25) : MAX_DETAIL_PROGRAMS;
  const [{ maxCount, programs }, activityResult] = await Promise.all([
    intigritiPrograms({ limit: 500, env, fetchImpl }),
    intigritiActivities({ limit: 100, env, fetchImpl }),
  ]);
  const preSorted = [...programs].sort((a, b) => b.maxBounty.value - a.maxBounty.value).slice(0, detailsToRead);
  const details = new Map();
  for (const p of preSorted) {
    if (!GUID.test(p.id)) continue;
    try { details.set(p.id, mapProgramDetail(await intigritiGet(`/v1/programs/${p.id}`, { env, fetchImpl }))); }
    catch (error) { if (error?.code !== 'http' && error?.code !== 'network' && error?.code !== 'bad_response') throw error; }
  }
  const ranked = rankIntigritiPrograms(programs, { activities: activityResult.activities, details, now });
  return {
    source: 'intigriti',
    api: INTIGRITI_API_BASE,
    generatedAt: new Date(now).toISOString(),
    readOnly: true,
    advisory: true,
    note: 'Ranked leads from the official Researcher API. Max bounty and scope are lead signals, not guaranteed profit. Read-only: no report is submitted and no program is contacted.',
    programCount: programs.length,
    activityCount: activityResult.activities.length,
    maxCount,
    best: ranked.slice(0, take),
  };
}

const fmtMoney = (m) => (m?.value ? `${m.value} ${m.currency || 'USD'}` : 'none');
const fmtBest = (best) => [
  `Intigriti best opportunities (${best.best.length} of ${best.programCount} programs, read-only, advisory)`,
  ...best.best.flatMap((r, i) => [
    `${i + 1}. ${r.name} [${r.handle}] — score ${r.score} — max bounty ${fmtMoney(r.maxBounty)}`,
    `   id: ${r.programId}${r.url ? `  ${r.url}` : ''}`,
    `   why: ${r.reasons.join('; ')}`,
  ]),
].join('\n');

const fmtProgram = (p) => [
  `${p.name} [${p.handle}]`,
  `id: ${p.id}${p.url ? `  ${p.url}` : ''}`,
  `status: ${p.status?.value ?? '?'}  type: ${p.type?.value ?? '?'}  access: ${p.confidentiality ?? '?'}  industry: ${p.industry ?? '?'}`,
  `bounty: ${fmtMoney(p.minBounty)} - ${fmtMoney(p.maxBounty)}`,
  `scope domains (${p.domains?.length ?? 0}):`,
  ...(p.domains ?? []).map((d) => `  - ${d.endpoint}${d.tier ? ` (${d.tier})` : ''}${d.type ? ` [${d.type}]` : ''}`),
  p.rules ? `rules: safeHarbour=${p.rules.safeHarbour} automatedTooling=${p.rules.automatedTooling ?? '?'} userAgent=${p.rules.userAgent ?? '-'}` : 'rules: not returned',
  p.rules?.description ? `rules text: ${p.rules.description}` : '',
].filter(Boolean).join('\n');

/** `kingmaker intigriti status | programs [--limit N] [--json] | show ID|HANDLE | activity [--limit N] [--json] | best [--limit N] [--json]` */
export async function cmdIntigriti(args, { env = process.env, fetchImpl = fetch, output = stdout, error = stderr } = {}) {
  const [verb = 'status', ...rest] = args;
  const flag = (name, list) => { const i = list.indexOf(name); if (i < 0) return null; const value = list[i + 1]; if (value === undefined) throw fail(`Missing value for ${name}`, 'bad_request'); list.splice(i, 2); return value; };
  try {
    if (verb === 'status') { output.write(`${JSON.stringify(intigritiStatus(env))}\n`); return 0; }
    if (verb === 'programs') {
      const list = [...rest], json = list.includes('--json'); const lim = flag('--limit', list);
      if (list.filter((a) => a !== '--json').length) throw fail('Usage: kingmaker intigriti programs [--limit N] [--json]', 'bad_request');
      const r = await intigritiPrograms({ limit: lim ?? 500, env, fetchImpl });
      output.write(`${json ? JSON.stringify({ ...r, readOnly: true }) : [`Intigriti programs (${r.programs.length} of ${r.maxCount})`, ...r.programs.map((p) => `${p.handle}  ${p.name}  max ${fmtMoney(p.maxBounty)}  ${p.status?.value ?? ''}`)].join('\n')}\n`);
      return 0;
    }
    if (verb === 'activity') {
      const list = [...rest], json = list.includes('--json'); const lim = flag('--limit', list);
      if (list.filter((a) => a !== '--json').length) throw fail('Usage: kingmaker intigriti activity [--limit N] [--json]', 'bad_request');
      const r = await intigritiActivities({ limit: lim ?? 100, env, fetchImpl });
      output.write(`${json ? JSON.stringify({ ...r, readOnly: true }) : [`Intigriti activity (${r.activities.length} of ${r.maxCount})`, ...r.activities.map((a) => `${a.createdAt ? new Date(a.createdAt).toISOString() : '-'}  ${a.programId}  ${a.type ?? ''}${a.summary ? `  ${a.summary}` : ''}`)].join('\n')}\n`);
      return 0;
    }
    if (verb === 'show') {
      const list = [...rest], json = list.includes('--json');
      const id = list.find((a) => a !== '--json');
      if (!id || list.filter((a) => a !== '--json' && a !== id).length) throw fail('Usage: kingmaker intigriti show ID|HANDLE [--json]', 'bad_request');
      const r = await intigritiProgram(id, { env, fetchImpl });
      output.write(`${json ? JSON.stringify({ ...r, readOnly: true }) : fmtProgram(r)}\n`);
      return 0;
    }
    if (verb === 'payouts') {
      const list = [...rest], json = list.includes('--json'); const lim = flag('--limit', list); const overdue = flag('--overdue-days', list);
      if (list.filter((a) => a !== '--json').length) throw fail('Usage: kingmaker intigriti payouts [--limit N] [--overdue-days N] [--json]', 'bad_request');
      const r = await intigritiPayoutSummary({ limit: lim ? Number(lim) : 500, overdueDays: overdue ? Number(overdue) : 30, env, fetchImpl });
      output.write(`${json ? JSON.stringify(r) : fmtPayouts(r)}\n`);
      return 0;
    }
    if (verb === 'best') {
      const list = [...rest], json = list.includes('--json'); const lim = flag('--limit', list);
      if (list.filter((a) => a !== '--json').length) throw fail('Usage: kingmaker intigriti best [--limit N] [--json]', 'bad_request');
      const r = await intigritiBest({ limit: lim ? Number(lim) : 10, env, fetchImpl });
      output.write(`${json ? JSON.stringify(r) : fmtBest(r)}\n`);
      return 0;
    }
    error.write('Usage: kingmaker intigriti status | programs [--limit N] [--json] | show ID|HANDLE [--json] | activity [--limit N] [--json] | payouts [--limit N] [--overdue-days N] [--json] | best [--limit N] [--json]\n');
    return 2;
  } catch (e) { error.write(`${e.message}\n`); return 2; }
}
