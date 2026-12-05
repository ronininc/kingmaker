export const TWIN_RETENTION_DOMAIN = 'kingmaker.twin-retention-readback/1';
const sha = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const label = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const keys = (value, names) => value && Object.keys(value).sort().join(',') === names;

export function validTwinReport(report) {
  return keys(report, 'driveSha256,method,reaSha256,remote,revision,schema,scope,upstream,upstreamRevision') &&
    report.schema === 'kingmaker.twin-egress-report/1' &&
    typeof report.method === 'string' && report.method.length <= 64 && label.test(report.method) &&
    revision.test(report.revision) && revision.test(report.upstreamRevision) &&
    sha.test(report.driveSha256) && sha.test(report.reaSha256) &&
    /^https:\/\/github\.com\/ronininc\/kingmaker-twin-[a-z0-9-]+\.git$/.test(report.remote) &&
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(report.upstream) &&
    typeof report.scope === 'string' && report.scope.length > 0 && report.scope.length <= 300 && !/[\r\n]/.test(report.scope);
}

export function validTwinReports(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 5 && value.every(validTwinReport) &&
    new Set(value.map(report => report.method)).size === value.length;
}

export function validTwinRetentionRecord(value) {
  return keys(value, 'meshReceipt,report,reportSha256') && validTwinReport(value.report) &&
    sha.test(value.reportSha256) && typeof value.meshReceipt === 'string' &&
    /^[A-Za-z0-9_-]{16,160}$/.test(value.meshReceipt);
}
