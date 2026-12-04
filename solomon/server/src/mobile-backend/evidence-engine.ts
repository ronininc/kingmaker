import type { BackendStore, CrmCustomerRecord, EvidenceRecord, ObjectiveRecord, PlanPackageRecord } from './schema.js';

export type EvidenceNeed = 'CRM' | 'INTERNET' | 'FILES' | 'MANUAL' | 'HISTORY';

export interface EvidenceGap {
  need: EvidenceNeed;
  reason: string;
  requiredFor: string;
}

export interface EvidenceCompilation {
  objectiveId: string;
  planId?: string;
  evidence: EvidenceRecord[];
  gaps: EvidenceGap[];
  status: 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'INSUFFICIENT_EVIDENCE' | 'UNKNOWN';
  summary: string;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function includesAny(value: string, terms: string[]): boolean {
  const lower = value.toLowerCase();
  return terms.some((term) => lower.includes(term));
}

function classifyNeeds(objective: ObjectiveRecord, plan?: PlanPackageRecord): EvidenceNeed[] {
  const text = `${objective.objectiveText} ${objective.confirmedGoal} ${plan?.recommendedPath ?? ''}`;
  const needs = new Set<EvidenceNeed>(['MANUAL']);

  if (includesAny(text, ['revenue', 'sales', 'customer', 'reactivation', 'retention', 'lead', 'crm', 'email', 'sms'])) needs.add('CRM');
  if (includesAny(text, ['shopify', 'supplier', 'wholesale', 'pricing', 'market', 'competitor', 'internet', 'source', 'dropship', 'trending product', 'print on demand'])) needs.add('INTERNET');
  if (includesAny(text, ['file', 'upload', 'logo', 'catalog', 'document', 'policy'])) needs.add('FILES');
  if (includesAny(text, ['history', 'previous', 'past', 'prior', 'outcome', 'replay'])) needs.add('HISTORY');

  return [...needs];
}

function crmSummary(customers: CrmCustomerRecord[]): string {
  if (!customers.length) return 'No CRM records available for this tenant.';
  const counts = customers.reduce<Record<string, number>>((acc, customer) => {
    acc[customer.status] = (acc[customer.status] ?? 0) + 1;
    return acc;
  }, {});
  return `CRM records available: ${customers.length}. Status counts: ${Object.entries(counts).map(([key, value]) => `${key}=${value}`).join(', ')}.`;
}

export async function compileEvidenceForObjective(params: {
  store: BackendStore;
  objective: ObjectiveRecord;
  plan?: PlanPackageRecord;
}): Promise<EvidenceCompilation> {
  const needs = classifyNeeds(params.objective, params.plan);
  const evidence: EvidenceRecord[] = [];
  const gaps: EvidenceGap[] = [];

  evidence.push(await params.store.createEvidence({
    id: nowId('evidence'),
    tenantId: params.objective.tenantId,
    objectiveId: params.objective.id,
    sourceKind: 'MANUAL',
    sourceRef: 'objective-intake',
    claim: `User objective recorded: ${params.objective.confirmedGoal}`,
    evidenceStatus: 'SUPPORTED',
    freshness: 'FRESH',
    proofId: params.objective.id,
  }));

  if (needs.includes('CRM')) {
    const customers = await params.store.listCrmCustomers(params.objective.tenantId, params.objective.merchantId);
    if (customers.length) {
      evidence.push(await params.store.createEvidence({
        id: nowId('evidence'),
        tenantId: params.objective.tenantId,
        objectiveId: params.objective.id,
        sourceKind: 'CRM',
        sourceRef: 'crm_customers',
        claim: crmSummary(customers),
        evidenceStatus: 'PARTIALLY_SUPPORTED',
        freshness: 'FRESH',
        proofId: `crm:${params.objective.tenantId}`,
      }));
    } else {
      gaps.push({ need: 'CRM', reason: 'No CRM customer records are available for this objective.', requiredFor: 'Audience selection, reactivation logic, customer consent, and revenue path validation.' });
    }
  }

  if (needs.includes('INTERNET')) {
    gaps.push({ need: 'INTERNET', reason: 'Internet acquisition adapter is not yet wired to this runtime.', requiredFor: 'Current supplier pricing, market context, product sourcing, competitor research, and external source-backed claims.' });
    evidence.push(await params.store.createEvidence({
      id: nowId('evidence'),
      tenantId: params.objective.tenantId,
      objectiveId: params.objective.id,
      sourceKind: 'INTERNET',
      sourceRef: 'internet-acquisition-staged',
      claim: 'Internet evidence is required but acquisition is staged, not executed.',
      evidenceStatus: 'INSUFFICIENT_EVIDENCE',
      freshness: 'UNKNOWN',
      proofId: undefined,
    }));
  }

  if (needs.includes('FILES')) {
    const files = await params.store.listContextFiles(params.objective.tenantId);
    if (files.length) {
      evidence.push(await params.store.createEvidence({
        id: nowId('evidence'),
        tenantId: params.objective.tenantId,
        objectiveId: params.objective.id,
        sourceKind: 'FILE',
        sourceRef: 'context_files',
        claim: `Context files available: ${files.length}.`,
        evidenceStatus: 'PARTIALLY_SUPPORTED',
        freshness: 'UNKNOWN',
        proofId: `files:${params.objective.tenantId}`,
      }));
    } else {
      gaps.push({ need: 'FILES', reason: 'No indexed context files are attached.', requiredFor: 'Logo assets, brand materials, policy proof, uploaded menus, product catalogs, or business documents.' });
    }
  }

  if (needs.includes('HISTORY')) {
    const decisions = await params.store.listDecisions(params.objective.tenantId, 10);
    if (decisions.length) {
      evidence.push(await params.store.createEvidence({
        id: nowId('evidence'),
        tenantId: params.objective.tenantId,
        objectiveId: params.objective.id,
        sourceKind: 'MEMORY',
        sourceRef: 'recent_decisions',
        claim: `Recent decision records available: ${decisions.length}. Outcome replay is not yet fully wired.`,
        evidenceStatus: 'PARTIALLY_SUPPORTED',
        freshness: 'AGING',
        proofId: `decisions:${params.objective.tenantId}`,
      }));
    } else {
      gaps.push({ need: 'HISTORY', reason: 'No historical decision records are available.', requiredFor: 'Outcome comparison, rejected option review, and recommendation replay.' });
    }
  }

  const supportedCount = evidence.filter((item) => item.evidenceStatus === 'SUPPORTED' || item.evidenceStatus === 'PARTIALLY_SUPPORTED').length;
  const status: EvidenceCompilation['status'] = gaps.length === 0 && supportedCount > 1
    ? 'SUPPORTED'
    : supportedCount > 1
      ? 'PARTIALLY_SUPPORTED'
      : 'INSUFFICIENT_EVIDENCE';

  return {
    objectiveId: params.objective.id,
    planId: params.plan?.id,
    evidence,
    gaps,
    status,
    summary: gaps.length
      ? `Evidence compilation found ${evidence.length} records and ${gaps.length} gaps. Unsupported numerical claims remain UNKNOWN.`
      : `Evidence compilation found ${evidence.length} records and no required gaps.`,
  };
}
