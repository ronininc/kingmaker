import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { appendAuditEvent } from '../storage/db.js';
import { hashOsirisReport, runOsirisBehavioralAnalysis, type OsirisAnalysisRequest, type OsirisBehaviorReport, type OsirisTrackingResult } from './osiris-behavioral-analysis.js';

const MEDIA = /\.(mp4|mov|m4v|webm|mkv)$/i;
const MAX_TRACKER_JSON = 32 * 1024 * 1024;

function safeSegment(value: string): string {
  const segment = value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!segment || segment === '.' || segment === '..') throw new Error('OSIRIS_BAD_SESSION_ID');
  return segment;
}

export function osirisReportRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'osiris-behavioral');
}

export function storeOsirisReport(report: OsirisBehaviorReport, env: NodeJS.ProcessEnv = process.env): void {
  const dir = join(osirisReportRoot(env), safeSegment(report.tenantId));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `${safeSegment(report.sessionId)}.json`), temporary = `${target}.${process.pid}.tmp`;
  const payload = JSON.stringify({ ...report, reportHash: hashOsirisReport(report) }, null, 2);
  writeFileSync(temporary, payload, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, target);
}

export function readOsirisReport(tenantId: string, sessionId: string, env: NodeJS.ProcessEnv = process.env): OsirisBehaviorReport | null {
  const path = join(osirisReportRoot(env), safeSegment(tenantId), `${safeSegment(sessionId)}.json`);
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as OsirisBehaviorReport & { reportHash?: string };
  const { reportHash, ...report } = parsed;
  if (!reportHash || reportHash !== hashOsirisReport(report)) throw new Error('OSIRIS_REPORT_INTEGRITY_FAILED');
  return report;
}

function baselinePath(tenantId: string, env: NodeJS.ProcessEnv = process.env): string { return join(osirisReportRoot(env), safeSegment(tenantId), 'subject-baselines.json'); }
function readBaselineDepth(tenantId: string): Record<string, number> { try { return JSON.parse(readFileSync(baselinePath(tenantId), 'utf8')); } catch { return {}; } }
function updateBaselineDepth(report: OsirisBehaviorReport): void {
  const counts = readBaselineDepth(report.tenantId);
  for (const moment of report.classificationLog) counts[moment.subjectId] = (counts[moment.subjectId] ?? 0) + 1;
  const target = baselinePath(report.tenantId); mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.tmp`; writeFileSync(temporary, JSON.stringify(counts), { mode: 0o600 }); renameSync(temporary, target);
}

export async function runLocalOsirisTracker(media: OsirisAnalysisRequest['media'], env: NodeJS.ProcessEnv = process.env): Promise<OsirisTrackingResult> {
  const explicit = String(env.SOLOMON_OSIRIS_TRACKER ?? '').trim();
  const dimosPython = String(env.SOLOMON_DIMOS_PYTHON ?? '').trim() || join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv', 'bin', 'python');
  const dimosWorker = resolve(process.cwd(), 'server', 'voice-sidecar', 'osiris_behavioral_tracker.py');
  const executable = explicit || dimosPython;
  const prefix = explicit ? [] : [dimosWorker];
  if (!isAbsolute(executable) || !existsSync(executable) || (!explicit && !existsSync(dimosWorker))) throw new Error('OSIRIS_LOCAL_TRACKER_UNAVAILABLE');
  const mediaPath = resolve(media.localPath);
  if (!isAbsolute(media.localPath) || !existsSync(mediaPath) || !statSync(mediaPath).isFile() || !MEDIA.test(basename(mediaPath))) throw new Error('OSIRIS_LOCAL_MEDIA_UNAVAILABLE');
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, [...prefix, '--input', mediaPath, '--format', 'solomon-osiris-v1', ...(media.hasAudio ? ['--audio'] : [])], {
      cwd: dirname(executable), env: { PATH: env.PATH ?? '/usr/bin:/bin', HOME: env.HOME ?? '', TMPDIR: env.TMPDIR ?? '/tmp',
        SOLOMON_NETWORK_DISABLED: '1', SOLOMON_UPSTREAM_ROOT: env.SOLOMON_UPSTREAM_ROOT ?? '', SOLOMON_DIMOS_POSE_MODEL: env.SOLOMON_DIMOS_POSE_MODEL ?? '',
        SOLOMON_MEDIAPIPE_FACE_MODEL: env.SOLOMON_MEDIAPIPE_FACE_MODEL ?? join(dirname(dirname(executable)), 'share', 'mediapipe', 'face_landmarker.task'),
        SOLOMON_MEDIAPIPE_HAND_MODEL: env.SOLOMON_MEDIAPIPE_HAND_MODEL ?? join(dirname(dirname(executable)), 'share', 'mediapipe', 'hand_landmarker.task') },
      stdio: ['ignore', 'pipe', 'pipe'], shell: false,
    });
    let stdout = Buffer.alloc(0), stderr = '';
    const kill = () => { child.kill('SIGKILL'); reject(new Error('OSIRIS_TRACKER_OUTPUT_TOO_LARGE')); };
    child.stdout.on('data', chunk => { stdout = Buffer.concat([stdout, Buffer.from(chunk)]); if (stdout.length > MAX_TRACKER_JSON) kill(); });
    child.stderr.on('data', chunk => { stderr = `${stderr}${String(chunk)}`.slice(-2000); });
    child.on('error', () => reject(new Error('OSIRIS_LOCAL_TRACKER_FAILED')));
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`OSIRIS_LOCAL_TRACKER_FAILED:${stderr.replace(/[\r\n]+/g, ' ').slice(0, 300)}`));
      try { resolveResult(JSON.parse(stdout.toString('utf8')) as OsirisTrackingResult); }
      catch { reject(new Error('OSIRIS_TRACKER_OUTPUT_INVALID')); }
    });
  });
}

export function analyzeLocalOsirisMedia(request: OsirisAnalysisRequest): Promise<OsirisBehaviorReport> {
  const historical = readBaselineDepth(request.tenantId);
  return runOsirisBehavioralAnalysis({ ...request, baselineDepth: { ...historical, ...request.baselineDepth } }, {
    track: media => runLocalOsirisTracker(media),
    store: report => { storeOsirisReport(report); updateBaselineDepth(report); },
    audit: event => appendAuditEvent({ tenantId: event.tenantId, userId: event.actorId,
      mutationType: 'osiris.behavioral_determination', entityType: 'osiris_behavior_session', entityId: event.sessionId,
      payload: { determination: event.determination, viewerRole: event.viewerRole, viewedBy: event.viewedBy } }).eventId,
  });
}
