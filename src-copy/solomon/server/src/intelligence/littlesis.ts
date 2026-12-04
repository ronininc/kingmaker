// ============================================================
//  server/src/intelligence/littlesis.ts — Solomon's LittleSis consumer.
//
//  The "who-can-help-me" relationship graph, as a governed intelligence source
//  for the reach-out spine. Given a decision-maker or company name it pulls their
//  PUBLIC board / position / ownership / professional ties from LittleSis (a
//  public-accountability project, ODbL data) and returns a normalized `network`
//  that can ride into an answer's evidence — the same shape the Ronin CRM's
//  dossier reads (Robbie's rule: the same capability lives in Solomon AND Ronin,
//  feeding every engine that can use it).
//
//  Doctrine:
//   • Business relationship-mapping only — no personal skip-tracing, no biometric
//     or breach-data enrichment. This surfaces public accountability ties.
//   • Fail-open + best-effort: LittleSis may throttle, and most small-business
//     leads simply are not in it — an empty/absent network is the honest, common
//     result (it lights up for leads tied to notable orgs/boards).
//   • Evidence is a LEAD, not proof: corroborate with primary records before action.
//
//  Ported from the CRM's proven worker/littlesis.ts; the normalization is split
//  into a pure buildNetwork() so it proves deterministically, offline.
// ============================================================

const API = 'https://littlesis.org/api';
const UA = 'Solomon/1.0 (+https://ronininc.org; governed public research)';

const CATEGORIES: Record<number, string> = {
  1: 'Position', 2: 'Education', 3: 'Membership', 4: 'Family', 5: 'Donation',
  6: 'Transaction', 7: 'Lobbying', 8: 'Social', 9: 'Professional',
  10: 'Ownership', 11: 'Hierarchy', 12: 'Generic',
};
// board / membership / professional / ownership / hierarchy = an actionable tie.
const WARM = new Set([1, 3, 9, 10, 11]);

export type LittleSisEntity = { id: string; name: string | null; type: string | null; blurb: string | null };
export type LittleSisRelationship = {
  category: string; our_role: string | null; their_role: string | null;
  related: { id: string; name: string | null; type: string | null }; is_current: boolean | null;
};
export type LittleSisNetwork = {
  entity: LittleSisEntity;
  relationships: LittleSisRelationship[];
  summary: {
    total: number; by_category: Record<string, number>;
    boards_positions: Array<{ org_or_person: string; role: string | null }>;
    connected_people: string[]; orgs: string[];
  };
  source: string; note: string;
};

type Raw = Record<string, unknown>;
const attrs = (o: unknown): Raw => ((o as { attributes?: Raw })?.attributes) || {};

async function llGet(path: string): Promise<Raw | null> {
  try {
    const r = await fetch(API + path, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return (await r.json()) as Raw;
  } catch { return null; }
}

/**
 * PURE normalization: a search hit + its raw relationships + resolved other-entity
 * names -> a normalized LittleSisNetwork. No I/O, so it proves deterministically.
 * `names` maps a related entity id -> { name, type }.
 */
export function buildNetwork(
  hit: Raw,
  rawRels: Raw[],
  names: Record<string, { name: string | null; type: string | null }>,
  maxRel = 24,
): LittleSisNetwork {
  const a0 = attrs(hit);
  const entity: LittleSisEntity = { id: String(hit.id), name: (a0.name as string) ?? null, type: (a0.primary_ext as string) ?? null, blurb: (a0.blurb as string) ?? null };

  const rels = rawRels.slice()
    .sort((x, y) => (WARM.has(Number(attrs(y).category_id)) ? 1 : 0) - (WARM.has(Number(attrs(x).category_id)) ? 1 : 0))
    .slice(0, maxRel);

  const relationships: LittleSisRelationship[] = [];
  const summary: LittleSisNetwork['summary'] = { total: 0, by_category: {}, boards_positions: [], connected_people: [], orgs: [] };
  for (const r of rels) {
    const at = attrs(r); const cat = Number(at.category_id);
    const e1 = String(at.entity1_id), e2 = String(at.entity2_id); const isE1 = e1 === entity.id; const other = isE1 ? e2 : e1;
    const rel: LittleSisRelationship = {
      category: CATEGORIES[cat] || 'Other',
      our_role: ((isE1 ? at.description1 : at.description2) as string) ?? null,
      their_role: ((isE1 ? at.description2 : at.description1) as string) ?? null,
      related: { id: other, ...(names[other] || { name: null, type: null }) },
      is_current: (at.is_current as boolean) ?? null,
    };
    relationships.push(rel);
    summary.by_category[rel.category] = (summary.by_category[rel.category] || 0) + 1;
    const rname = rel.related.name; const rtype = (rel.related.type || '').toLowerCase();
    if (rname) {
      if (WARM.has(cat)) summary.boards_positions.push({ org_or_person: rname, role: rel.our_role || rel.their_role });
      if (rtype.includes('person')) summary.connected_people.push(rname);
      else if (rtype) summary.orgs.push(rname);
    }
  }
  summary.total = relationships.length;
  return {
    entity, relationships, summary,
    source: 'LittleSis (public accountability data, ODbL)',
    note: 'Public-record ties as LittleSis has them — a lead, not proof; corroborate before acting. Business relationship-mapping only; no personal skip-tracing.',
  };
}

/**
 * LIVE: a person/org name -> its public relationship network, or null (not found /
 * blocked / empty). Best-effort and fail-open — never throws into the reach-out spine.
 */
export async function fetchNetwork(query: string, maxRel = 24): Promise<LittleSisNetwork | null> {
  const q = (query || '').trim();
  if (!q) return null;
  const search = await llGet('/entities/search?q=' + encodeURIComponent(q));
  const hit = ((search?.data as Raw[]) || [])[0];
  if (!hit) return null;
  const entityId = String(hit.id);

  const relData = await llGet(`/entities/${entityId}/relationships`);
  const rawRels = ((relData?.data as Raw[]) || []);

  // resolve the "other" entity names (bounded, deduped, polite)
  const otherIds = [...new Set(rawRels.map((r) => {
    const at = attrs(r); const e1 = String(at.entity1_id), e2 = String(at.entity2_id);
    return e1 === entityId ? e2 : e1;
  }))].slice(0, 40);
  const names: Record<string, { name: string | null; type: string | null }> = {};
  for (const oid of otherIds) {
    const d = await llGet(`/entities/${oid}`);
    const da = attrs((d as { data?: unknown })?.data);
    if (Object.keys(da).length) names[oid] = { name: (da.name as string) ?? null, type: (da.primary_ext as string) ?? null };
  }

  return buildNetwork(hit, rawRels, names, maxRel);
}
