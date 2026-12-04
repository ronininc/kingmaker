import type { EvidencePacket } from '../evidence_engine/evidence-model.js';
import { createEvidencePacket, evidenceFromOperationalObject } from '../evidence_engine/evidence-engine.js';
import { listOperationalObjects, getLatestEvidencePacket, persistExecutiveBriefSnapshot } from '../storage/evidence-runtime.js';

export interface ExecutiveOperationsBrief {
  blockers: string[];
  automation_opportunities: string[];
  merchant_risks: string[];
  merchant_opportunities: string[];
  acquisition_opportunities: string[];
  technology_company_opportunities: string[];
  operational_bottlenecks: string[];
  follow_ups: string[];
  scheduling_conflicts: string[];
  cash_opportunities: string[];
  open_repair_items: string[];
  highest_value_next_actions: string[];
  recommendation_evidence: Array<{ recommendation: string; evidence_packet: EvidencePacket }>;
  evidence_packets: EvidencePacket[];
  missing_information: string[];
  capacity_constraints: string[];
}

export function buildExecutiveOperationsBrief(packets: EvidencePacket[]): ExecutiveOperationsBrief {
  return {
    blockers: packets.flatMap((packet) => packet.operational_constraints),
    automation_opportunities: packets.flatMap((packet) => packet.recommended_actions.filter((action) => /automat|workflow|system/i.test(action))),
    merchant_risks: packets.flatMap((packet) => packet.conflicting_evidence.map((evidence) => evidence.excerpt_or_summary)),
    merchant_opportunities: packets.flatMap((packet) => packet.supporting_evidence.filter((evidence) => /merchant|customer|account/i.test(evidence.source_type)).map((evidence) => evidence.excerpt_or_summary)),
    acquisition_opportunities: packets.flatMap((packet) => packet.recommended_actions.filter((action) => /outreach|prospect|acquisition/i.test(action))),
    technology_company_opportunities: packets.flatMap((packet) => packet.recommended_actions.filter((action) => /technology|software|system|dashboard/i.test(action))),
    operational_bottlenecks: packets.flatMap((packet) => packet.operational_constraints),
    follow_ups: packets.flatMap((packet) => packet.recommended_actions.filter((action) => /follow|call|contact|review/i.test(action))),
    scheduling_conflicts: packets.flatMap((packet) => packet.conflicting_evidence.filter((evidence) => /schedule|calendar|capacity/i.test(evidence.excerpt_or_summary)).map((evidence) => evidence.excerpt_or_summary)),
    cash_opportunities: packets.flatMap((packet) => packet.recommended_actions.filter((action) => /cash|revenue|invoice|margin|profit/i.test(action))),
    open_repair_items: packets.flatMap((packet) => packet.repair_plan ? [packet.repair_plan.problem_statement] : []),
    highest_value_next_actions: packets.flatMap((packet) => packet.recommended_actions).slice(0, 5),
    recommendation_evidence: packets.flatMap((packet) => packet.recommended_actions.map((recommendation) => ({ recommendation, evidence_packet: packet }))),
    evidence_packets: packets,
    missing_information: packets.flatMap((packet) => packet.missing_information),
    capacity_constraints: packets.flatMap((packet) => packet.operational_constraints),
  };
}

export function buildExecutiveOperationsBriefFromStorage(tenantId: string): ExecutiveOperationsBrief {
  const objects = listOperationalObjects(tenantId, { limit: 100 });
  const latest = getLatestEvidencePacket(tenantId);
  const objectEvidence = objects.slice(0, 25).map((object) => evidenceFromOperationalObject(object, /risk|repair/i.test(object.entity_type) ? 'conflicts' : 'supports'));
  const generated = createEvidencePacket({
    userQuestion: 'Daily executive operations brief',
    finalConclusion: objects.length > 0 ? 'Executive brief generated from persisted operational objects.' : 'Executive brief has no persisted operational objects yet.',
    evidence: objectEvidence,
    missingInformation: objects.length > 0 ? [] : ['persisted merchant, follow-up, cash, repair, and scheduling records'],
    actions: objects.filter((object) => /FollowUp|Task|Opportunity|RevenueEvent|RepairItem/.test(object.entity_type)).slice(0, 8).map((object) => `${object.entity_type}: ${object.display_name}`),
    constraints: objects.filter((object) => /Risk|RepairItem/.test(object.entity_type)).map((object) => object.notes || object.display_name),
    relatedEntities: objects.map((object) => object.entity_id),
  });
  const brief = buildExecutiveOperationsBrief([...(latest ? [latest] : []), generated]);
  persistExecutiveBriefSnapshot(tenantId, brief);
  return brief;
}
