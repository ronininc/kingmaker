import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const version = readFileSync('VERSION', 'utf8').trim();
const checklist = readFileSync('PILOT_CHECKLIST.md', 'utf8');
const releaseNotes = readFileSync('RELEASE_NOTES.md', 'utf8');
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const migration = readFileSync('MIGRATION_NOTES.md', 'utf8');
const reportDoc = readFileSync('docs/RC1_RELEASE_REPORT.md', 'utf8');
const healthScript = readFileSync('scripts/launch-health-report.ts', 'utf8');

assert.equal(version, 'Solomon OS v1.0.0-rc1');
for (const section of ['Installation', 'Configuration', 'Launch', 'Rollback', 'Backup', 'Recovery', 'Known limitations', 'Success criteria', 'Failure criteria', 'Operator checklist', 'Daily startup', 'Daily shutdown', 'Incident response']) assert.ok(checklist.includes(section));
for (const section of ['Outcome', 'Runtime corrections', 'Proof system', 'Safe pruning', 'Distribution', 'Release recommendation']) assert.ok(releaseNotes.includes(`## ${section}`));
assert.ok(releaseNotes.includes('GO for the final private physical-voice test'));
assert.ok(releaseNotes.includes('HOLD for public release'));
assert.ok(changelog.includes('v1.0.0-rc1'));
assert.ok(migration.includes('No schema migration is required'));
assert.ok(reportDoc.includes('Readiness score'));
for (const field of ['memory_usage_mb', 'runtime_latency_ms', 'workspace_fps_estimate', 'event_throughput_per_second', 'stream_reconnect_count', 'retrieval_retry_count', 'verification_failures', 'capacity_denials', 'policy_denials', 'connector_failures', 'digital_twin_render_failures', 'top_slow_operations', 'top_repeated_failures', 'readiness_score']) assert.ok(healthScript.includes(field));
console.log('release candidate readiness validation passed');
