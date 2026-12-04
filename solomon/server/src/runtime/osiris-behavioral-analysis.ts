import { createHash, randomUUID } from 'node:crypto';

export const OSIRIS_CLASSIFICATIONS = [
  'posture', 'facialExpression', 'handBehavior', 'eyeBehavior', 'headMovement',
  'torsoLean', 'proxemics', 'vocalProsody', 'synchrony', 'baselineDeviation',
] as const;

export type OsirisClassification = typeof OSIRIS_CLASSIFICATIONS[number];
export type OsirisViewerRole = 'OWNER' | 'REP';

export interface TrackingIntegrity {
  score: number;
  explodedBones: number;
  slidingFeet: number;
  poppingHips: number;
  identitySwitches: number;
  frameCoverage: number;
}

export interface SubjectMoment {
  subjectId: string;
  timestampMs: number;
  classifications: Record<OsirisClassification, string | null>;
  signalQuality: Partial<Record<OsirisClassification, number>>;
}

export interface OsirisTrackingResult {
  model: string;
  local: true;
  subjects: Array<{ subjectId: string; relativePositionMeters?: [number, number, number] }>;
  integrity: TrackingIntegrity;
  moments: SubjectMoment[];
}

export interface OsirisAnalysisRequest {
  tenantId: string;
  actorId: string;
  viewerRole: OsirisViewerRole;
  assignedSubjectIds?: string[];
  media: { localPath: string; kind: 'recording' | 'live-feed'; hasAudio: boolean };
  consent: {
    recordingLawful: boolean;
    noticeGiven: boolean;
    participantConsent: boolean;
    jurisdiction: string;
    recordedAt: string;
  };
  baselineDepth: Record<string, number>;
}

export type OsirisDeterminationKind =
  | 'ENGAGED' | 'DISENGAGED' | 'AGREEMENT' | 'RESISTANCE' | 'CONFUSION'
  | 'BUYING_SIGNAL' | 'DECEPTION_MARKERS' | 'BLUFFING_MARKERS' | 'ABSTAIN';

export interface OsirisDetermination {
  id: string;
  subjectId: string;
  timestampMs: number;
  kind: OsirisDeterminationKind;
  confidence: number;
  statement: string;
  evidence: Array<{ classification: OsirisClassification; value: string; timestampMs: number }>;
  abstentionReason?: string;
}

export interface OsirisBehaviorReport {
  sessionId: string;
  tenantId: string;
  createdAt: string;
  tracker: string;
  localOnly: true;
  integrity: TrackingIntegrity;
  subjects: OsirisTrackingResult['subjects'];
  classificationLog: SubjectMoment[];
  determinations: OsirisDetermination[];
  summary: string;
  auditEventIds: string[];
}

export interface OsirisAuditEvent {
  eventId: string;
  tenantId: string;
  actorId: string;
  sessionId: string;
  viewerRole: OsirisViewerRole;
  determination: OsirisDetermination;
  viewedBy: string;
}

export interface OsirisBehaviorDependencies {
  track(media: OsirisAnalysisRequest['media']): Promise<OsirisTrackingResult>;
  audit(event: Omit<OsirisAuditEvent, 'eventId'>): Promise<string> | string;
  store(report: OsirisBehaviorReport): Promise<void> | void;
  now?: () => Date;
  id?: () => string;
}

const INTEGRITY_MIN = 0.78;
const COVERAGE_MIN = 0.6;

function normalized(value: string | null): string {
  return (value ?? '').trim().toLowerCase().replace(/[ _-]+/g, '-');
}

function evidence(moment: SubjectMoment, names: OsirisClassification[]): OsirisDetermination['evidence'] {
  return names.flatMap(classification => {
    const value = moment.classifications[classification];
    return value ? [{ classification, value, timestampMs: moment.timestampMs }] : [];
  });
}

function has(moment: SubjectMoment, name: OsirisClassification, choices: string[]): boolean {
  const value = normalized(moment.classifications[name]);
  return choices.some(choice => value.includes(choice));
}

function scoreConfidence(moment: SubjectMoment, integrity: TrackingIntegrity, baselineDepth: number, used: OsirisClassification[]): number {
  const quality = used.reduce((sum, key) => sum + Math.max(0, Math.min(1, moment.signalQuality[key] ?? 0)), 0) / used.length;
  const coverage = OSIRIS_CLASSIFICATIONS.filter(key => moment.classifications[key] != null).length / OSIRIS_CLASSIFICATIONS.length;
  const baseline = Math.min(1, Math.max(0, baselineDepth) / 20);
  return Number((0.4 * integrity.score + 0.35 * quality + 0.15 * coverage + 0.1 * baseline).toFixed(3));
}

function determinationFor(moment: SubjectMoment, integrity: TrackingIntegrity, baselineDepth: number, id: () => string): OsirisDetermination {
  const rules: Array<{ kind: Exclude<OsirisDeterminationKind, 'ABSTAIN'>; used: OsirisClassification[]; matches: boolean; statement: string }> = [
    { kind: 'DISENGAGED', used: ['torsoLean', 'eyeBehavior', 'posture', 'baselineDeviation'], matches: has(moment, 'torsoLean', ['withdraw', 'away']) && has(moment, 'eyeBehavior', ['gaze-break', 'away']) && has(moment, 'baselineDeviation', ['high', 'depart']), statement: 'Subject disengaged: torso withdrawal and gaze break departed from their baseline.' },
    { kind: 'BUYING_SIGNAL', used: ['torsoLean', 'eyeBehavior', 'headMovement'], matches: has(moment, 'torsoLean', ['approach', 'lean-in']) && has(moment, 'eyeBehavior', ['direct', 'speaker']) && has(moment, 'headMovement', ['nod']), statement: 'Subject showed a buying signal: approach lean, direct gaze, and an affirmative nod aligned.' },
    { kind: 'RESISTANCE', used: ['torsoLean', 'headMovement', 'handBehavior'], matches: has(moment, 'torsoLean', ['withdraw', 'away']) && (has(moment, 'headMovement', ['shake']) || has(moment, 'handBehavior', ['adaptor', 'fidget'])), statement: 'Subject showed resistance: withdrawal aligned with a head shake or adaptor behavior.' },
    { kind: 'CONFUSION', used: ['facialExpression', 'headMovement', 'vocalProsody'], matches: has(moment, 'facialExpression', ['confus', 'brow-furrow']) && has(moment, 'headMovement', ['tilt']) && has(moment, 'vocalProsody', ['pause', 'slower']), statement: 'Subject showed confusion: facial tension, head tilt, and changed pause placement aligned.' },
    { kind: 'AGREEMENT', used: ['headMovement', 'synchrony'], matches: has(moment, 'headMovement', ['nod']) && has(moment, 'synchrony', ['mirror', 'synchron']), statement: 'Subject showed agreement: affirmative head movement synchronized with the other participant.' },
    { kind: 'DECEPTION_MARKERS', used: ['eyeBehavior', 'handBehavior', 'baselineDeviation'], matches: has(moment, 'eyeBehavior', ['gaze-break']) && has(moment, 'handBehavior', ['adaptor', 'manipulator']) && has(moment, 'baselineDeviation', ['high', 'depart']), statement: 'Subject showed deception-associated markers: gaze break and adaptor behavior departed from baseline; this is not a finding that they lied.' },
    { kind: 'BLUFFING_MARKERS', used: ['vocalProsody', 'facialExpression', 'baselineDeviation'], matches: has(moment, 'vocalProsody', ['pitch-rise', 'pace-change']) && has(moment, 'facialExpression', ['incongruent']) && has(moment, 'baselineDeviation', ['high', 'depart']), statement: 'Subject showed bluffing-associated inconsistency across prosody and expression relative to baseline; intent is not asserted.' },
    { kind: 'ENGAGED', used: ['torsoLean', 'eyeBehavior'], matches: has(moment, 'torsoLean', ['approach', 'lean-in']) && has(moment, 'eyeBehavior', ['direct', 'speaker']), statement: 'Subject engaged: approach lean and direct gaze aligned.' },
  ];
  const coverage = OSIRIS_CLASSIFICATIONS.filter(key => moment.classifications[key] != null).length / OSIRIS_CLASSIFICATIONS.length;
  const rule = rules.find(candidate => candidate.matches);
  if (!rule || coverage < COVERAGE_MIN) return {
    id: id(), subjectId: moment.subjectId, timestampMs: moment.timestampMs, kind: 'ABSTAIN',
    confidence: scoreConfidence(moment, integrity, baselineDepth, OSIRIS_CLASSIFICATIONS.slice()),
    statement: 'Osiris abstained: the observed signals do not support a deterministic behavioral determination.',
    evidence: evidence(moment, OSIRIS_CLASSIFICATIONS.slice()),
    abstentionReason: coverage < COVERAGE_MIN ? 'INSUFFICIENT_CLASSIFICATION_COVERAGE' : 'NO_RULE_SATISFIED',
  };
  return { id: id(), subjectId: moment.subjectId, timestampMs: moment.timestampMs, kind: rule.kind,
    confidence: scoreConfidence(moment, integrity, baselineDepth, rule.used), statement: rule.statement,
    evidence: evidence(moment, rule.used) };
}

function assertRequest(request: OsirisAnalysisRequest): void {
  if (!request.consent.recordingLawful || !request.consent.noticeGiven || !request.consent.participantConsent) throw new Error('OSIRIS_CONSENT_REQUIRED');
  if (!request.media.localPath.startsWith('/')) throw new Error('OSIRIS_LOCAL_MEDIA_REQUIRED');
  if (!request.consent.jurisdiction.trim() || !request.consent.recordedAt.trim()) throw new Error('OSIRIS_CONSENT_RECORD_INCOMPLETE');
  if (request.viewerRole === 'REP' && (!request.assignedSubjectIds || request.assignedSubjectIds.length === 0)) throw new Error('OSIRIS_REP_SCOPE_REQUIRED');
}

function assertIntegrity(result: OsirisTrackingResult): void {
  const i = result.integrity;
  if (!result.local) throw new Error('OSIRIS_LOCAL_PROCESSING_REQUIRED');
  if (i.score < INTEGRITY_MIN || i.frameCoverage < 0.7 || i.explodedBones || i.slidingFeet || i.poppingHips || i.identitySwitches) {
    throw new Error('OSIRIS_TRACKING_INTEGRITY_FAILED');
  }
  if (result.moments.some(moment => OSIRIS_CLASSIFICATIONS.some(key => !(key in moment.classifications)))) throw new Error('OSIRIS_CLASSIFICATION_SCHEMA_INCOMPLETE');
}

function redactForClearance(report: OsirisBehaviorReport, request: OsirisAnalysisRequest): OsirisBehaviorReport {
  if (request.viewerRole === 'OWNER') return report;
  const allowed = new Set(request.assignedSubjectIds);
  const determinations = report.determinations.filter(item => allowed.has(item.subjectId));
  return { ...report, subjects: report.subjects.filter(item => allowed.has(item.subjectId)),
    classificationLog: [], determinations, summary: `${determinations.length} behavioral determination(s) available for the representative's assigned subjects.` };
}

export async function runOsirisBehavioralAnalysis(request: OsirisAnalysisRequest, deps: OsirisBehaviorDependencies): Promise<OsirisBehaviorReport> {
  assertRequest(request);
  const id = deps.id ?? randomUUID;
  const tracked = await deps.track(request.media);
  assertIntegrity(tracked);
  const sessionId = id();
  const permittedMoments = request.viewerRole === 'OWNER' ? tracked.moments
    : tracked.moments.filter(moment => request.assignedSubjectIds!.includes(moment.subjectId));
  const determinations = permittedMoments.map(moment => determinationFor(moment, tracked.integrity, request.baselineDepth[moment.subjectId] ?? 0, id));
  const report: OsirisBehaviorReport = {
    sessionId, tenantId: request.tenantId, createdAt: (deps.now ?? (() => new Date()))().toISOString(),
    tracker: tracked.model, localOnly: true, integrity: tracked.integrity, subjects: tracked.subjects,
    classificationLog: tracked.moments, determinations,
    summary: determinations.length ? determinations.map(item => `${item.subjectId} at ${(item.timestampMs / 1000).toFixed(2)}s: ${item.statement} Confidence ${Math.round(item.confidence * 100)}%.`).join(' ') : 'No analyzable subject moments were produced.',
    auditEventIds: [],
  };
  for (const determination of determinations) {
    const eventId = await deps.audit({ tenantId: request.tenantId, actorId: request.actorId, sessionId,
      viewerRole: request.viewerRole, determination, viewedBy: request.actorId });
    report.auditEventIds.push(eventId);
  }
  await deps.store(report);
  return redactForClearance(report, request);
}

export function hashOsirisReport(report: OsirisBehaviorReport): string {
  return createHash('sha256').update(JSON.stringify(report)).digest('hex');
}
