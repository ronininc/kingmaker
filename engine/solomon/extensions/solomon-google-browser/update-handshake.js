// Update handshake: the Solomon app keeps this unpacked folder current on disk; the native host reports
// the on-disk version, and these pure rules decide whether this running copy reloads itself onto it.
// No chrome.* calls here, so the same file is unit-tested in Node.
function solomonVersionParts(value) {
  if (typeof value !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(part => part <= 65535) ? parts : null;
}
function solomonCompareVersions(a, b) {
  const left = solomonVersionParts(a), right = solomonVersionParts(b);
  if (!left || !right) return NaN;
  for (let i = 0; i < 4; i += 1) { const diff = (left[i] || 0) - (right[i] || 0); if (diff) return diff; }
  return 0;
}
// Everything Chrome would ask the owner to approve, in the same shape the app and native host use.
function solomonManifestAccess(manifest) {
  const list = value => Array.isArray(value) ? value.filter(v => typeof v === 'string') : [];
  const out = new Set([
    ...list(manifest && manifest.permissions).map(p => `permission:${p}`),
    ...list(manifest && manifest.optional_permissions).map(p => `optional-permission:${p}`),
    ...list(manifest && manifest.host_permissions).map(h => `host:${h}`),
    ...list(manifest && manifest.optional_host_permissions).map(h => `optional-host:${h}`),
    ...(Array.isArray(manifest && manifest.content_scripts) ? manifest.content_scripts.flatMap(s => list(s && s.matches).map(m => `content:${m}`)) : []),
    ...list(manifest && manifest.externally_connectable && manifest.externally_connectable.matches).map(m => `external:${m}`),
  ]);
  return [...out].sort();
}
// Reload only when the disk copy is newer, nothing is in flight, it asks for no new access (Chrome's own
// prompt then needs the owner, so the app tells them where to click) and this version was not tried
// already: a reload that did not take is never repeated, so there is no loop.
function solomonReloadDecision({ running, disk, runningAccess = [], diskAccess = [], busy = false, attempted = null } = {}) {
  const order = solomonCompareVersions(disk, running);
  if (Number.isNaN(order)) return { reload: false, reason: 'UNKNOWN_VERSION' };
  if (order <= 0) return { reload: false, reason: 'CURRENT' };
  if (attempted === disk) return { reload: false, reason: 'ALREADY_TRIED' };
  if (!Array.isArray(diskAccess)) return { reload: false, reason: 'NEW_ACCESS', added: [] }; // unknown access is treated as new
  const have = new Set(runningAccess);
  const added = diskAccess.filter(item => !have.has(item));
  if (added.length) return { reload: false, reason: 'NEW_ACCESS', added };
  if (busy) return { reload: false, reason: 'BUSY' };
  return { reload: true, reason: 'NEWER_ON_DISK' };
}
