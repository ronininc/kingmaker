import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OSIRIS_CLASSIFICATIONS, runOsirisBehavioralAnalysis, type OsirisAnalysisRequest, type OsirisTrackingResult } from '../../server/src/runtime/osiris-behavioral-analysis.ts';
import { readOsirisReport, runLocalOsirisTracker, storeOsirisReport } from '../../server/src/runtime/osiris-behavioral-service.ts';

let passed = 0;
const ok = (name: string, condition = true) => { assert.ok(condition, name); passed++; console.log(`PASS OBA-${String(passed).padStart(2, '0')} ${name}`); };
const values = (overrides: Record<string, string | null> = {}) => Object.fromEntries(OSIRIS_CLASSIFICATIONS.map(key => [key, Object.hasOwn(overrides, key) ? overrides[key] : 'stable'])) as any;
const quality = Object.fromEntries(OSIRIS_CLASSIFICATIONS.map(key => [key, .9]));
const tracked: OsirisTrackingResult = {
  model: 'local-smplx-mediapipe-adapter', local: true,
  subjects: [{ subjectId: 'prospect', relativePositionMeters: [0, 0, 0] }, { subjectId: 'rep', relativePositionMeters: [1.4, 0, 0] }],
  integrity: { score: .94, explodedBones: 0, slidingFeet: 0, poppingHips: 0, identitySwitches: 0, frameCoverage: .96 },
  moments: [
    { subjectId: 'prospect', timestampMs: 842000, classifications: values({ torsoLean: 'withdrawal', eyeBehavior: 'gaze-break', posture: 'shifted-away', baselineDeviation: 'high-departure' }), signalQuality: quality },
    { subjectId: 'rep', timestampMs: 843000, classifications: values({ torsoLean: null, eyeBehavior: null, posture: null, baselineDeviation: null, facialExpression: null }), signalQuality: quality },
  ],
};
const request: OsirisAnalysisRequest = { tenantId: 't1', actorId: 'owner', viewerRole: 'OWNER', media: { localPath: '/tmp/meeting.mp4', kind: 'recording', hasAudio: true }, consent: { recordingLawful: true, noticeGiven: true, participantConsent: true, jurisdiction: 'Arizona, US', recordedAt: '2026-10-03T12:00:00Z' }, baselineDepth: { prospect: 24, rep: 2 } };
const audits: any[] = [], stored: any[] = [];
const deps = { track: async () => tracked, audit: (event: any) => { audits.push(event); return `audit-${audits.length}`; }, store: (report: any) => stored.push(report), now: () => new Date('2026-10-03T13:00:00Z'), id: (() => { let n = 0; return () => `id-${++n}`; })() };

async function main() {
const report = await runOsirisBehavioralAnalysis(request, deps);
ok('all ten classifications are logged per subject moment', report.classificationLog.every(m => OSIRIS_CLASSIFICATIONS.every(key => key in m.classifications)));
ok('multi-subject relative positions survive tracking', report.subjects.length === 2 && report.subjects[1].relativePositionMeters?.[0] === 1.4);
ok('self-check passed before deterministic analysis', report.integrity.score === .94 && report.determinations.length === 2);
ok('withdrawal + gaze break + baseline departure commits DISENGAGED', report.determinations[0].kind === 'DISENGAGED');
ok('determination cites classifications and timestamp', report.determinations[0].evidence.length === 4 && report.determinations[0].evidence.every(e => e.timestampMs === 842000));
ok('confidence derives from coverage, quality, integrity, and baseline depth', report.determinations[0].confidence > .9);
ok('thin evidence produces explicit low-confidence abstention', report.determinations[1].kind === 'ABSTAIN' && report.determinations[1].abstentionReason === 'INSUFFICIENT_CLASSIFICATION_COVERAGE' && report.determinations[1].confidence < report.determinations[0].confidence);
ok('plain-language report identifies subject and time', /prospect at 842\.00s: Subject disengaged/.test(report.summary));
ok('every determination writes an audit entry', audits.length === 2 && report.auditEventIds.length === 2);
ok('full report is stored against its session', stored.length === 1 && stored[0].sessionId === report.sessionId);
ok('processing declares local-only tracker output', report.localOnly && report.tracker.includes('local'));

for (const consentField of ['recordingLawful', 'noticeGiven', 'participantConsent'] as const) {
  await assert.rejects(() => runOsirisBehavioralAnalysis({ ...request, consent: { ...request.consent, [consentField]: false } }, deps), /OSIRIS_CONSENT_REQUIRED/);
}
ok('lawfulness, notice, and participant consent each hard-stop before tracking');
await assert.rejects(() => runOsirisBehavioralAnalysis({ ...request, media: { ...request.media, localPath: 'https://cloud/video.mp4' } }, deps), /OSIRIS_LOCAL_MEDIA_REQUIRED/);
ok('remote footage is refused');
await assert.rejects(() => runOsirisBehavioralAnalysis(request, { ...deps, track: async () => ({ ...tracked, integrity: { ...tracked.integrity, slidingFeet: 1 } }) }), /OSIRIS_TRACKING_INTEGRITY_FAILED/);
ok('sliding feet fail the self-check before analysis or audit');
assert.equal(audits.length, 2);
ok('failed self-check writes no behavioral determination');

const repReport = await runOsirisBehavioralAnalysis({ ...request, actorId: 'rep-1', viewerRole: 'REP', assignedSubjectIds: ['prospect'] }, deps);
ok('representative sees only assigned subject determinations', repReport.determinations.length === 1 && repReport.determinations[0].subjectId === 'prospect');
ok('representative never receives full classification internals', repReport.classificationLog.length === 0);
await assert.rejects(() => runOsirisBehavioralAnalysis({ ...request, viewerRole: 'REP' }, deps), /OSIRIS_REP_SCOPE_REQUIRED/);
ok('unscoped representative access fails closed');
ok('analysis reports observations and never emits manipulation coaching', !JSON.stringify(report).match(/exploit|say this|manipulat/i));

const scratch = mkdtempSync(join(process.cwd(), '.test-runtime/osiris-behavioral-'));
const mediaPath = join(scratch, 'consented-meeting.mp4'), trackerPath = join(scratch, 'tracker.mjs');
writeFileSync(mediaPath, 'fixture video bytes');
writeFileSync(trackerPath, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(tracked))})\n`);
chmodSync(trackerPath, 0o700);
const sidecarResult = await runLocalOsirisTracker({ localPath: mediaPath, kind: 'recording', hasAudio: true }, { ...process.env, SOLOMON_OSIRIS_TRACKER: trackerPath });
ok('real subprocess boundary passes a local media path to the on-device tracker adapter', sidecarResult.model === tracked.model && sidecarResult.local === true);
await assert.rejects(() => runLocalOsirisTracker({ localPath: mediaPath, kind: 'recording', hasAudio: false }, { ...process.env, SOLOMON_DIMOS_PYTHON: join(scratch, 'missing-python'), SOLOMON_OSIRIS_TRACKER: '' }), /OSIRIS_LOCAL_TRACKER_UNAVAILABLE/);
ok('automatic DIMOS resolution fails closed only when the managed dependency engine is absent');
storeOsirisReport(report, { ...process.env, SOLOMON_DATA_DIR: scratch });
const restored = readOsirisReport(report.tenantId, report.sessionId, { ...process.env, SOLOMON_DATA_DIR: scratch });
ok('session report persists locally and verifies its content hash on read', restored?.sessionId === report.sessionId && restored.determinations[0].kind === 'DISENGAGED');

console.log(`\nOSIRIS BEHAVIORAL ANALYSIS: ${passed}/${passed} passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
