export function isResolverExecutableAdmitted(entry, hash) {
  if (!entry || !/^[a-f0-9]{64}$/.test(hash) || entry.target_sha256 !== hash ||
      entry.admission !== 'admitted' || entry.counts?.critical !== 0 ||
      !Number.isSafeInteger(entry.counts?.high) || entry.counts.high < 0 ||
      !Array.isArray(entry.highFindingDispositions) ||
      entry.highFindingDispositions.length !== entry.counts.high) return false;

  const findings = new Set();
  for (const item of entry.highFindingDispositions) {
    if (!item || !Number.isSafeInteger(item.findingIndex) || item.findingIndex < 0 ||
        findings.has(item.findingIndex) || item.status !== 'dispositioned' ||
        typeof item.evidence !== 'string' || !item.evidence.trim()) return false;
    findings.add(item.findingIndex);
  }
  return true;
}
