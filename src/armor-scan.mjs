// Armor scan seam — gate (a) of the update push. Mirrors W6's injected
// interfaces (installation signer, armor sealer): the real scanner is
// Scripture Armor itself, injected by the armor lane at assembly. This
// package never scans on its own authority and NEVER treats a missing
// scanner as a pass — absence is the AWAITING-ARMOR-SCAN halt, exactly as
// W6 halts at AWAITING-ARMOR-SEAL.
//
// Scanner interface (injected):
//   scanner.scan({ digest, manifest }) -> { verdict: 'green' | 'red', detail? }
// The scan covers the exact bundle bytes: the digest + per-file manifest
// produced by bundle.mjs. Only an explicit 'green' verdict opens the gate.
export function scanBundle(scanner, { digest, manifest } = {}) {
  if (!scanner || typeof scanner.scan !== 'function') {
    return { ok: false, halt: true, code: 'AWAITING-ARMOR-SCAN' };
  }
  let verdict;
  try {
    verdict = scanner.scan({ digest, manifest });
  } catch (err) {
    return { ok: false, code: 'ARMOR-SCAN-NOT-GREEN', detail: `scanner error: ${err.message}` };
  }
  if (!verdict || verdict.verdict !== 'green') {
    return { ok: false, code: 'ARMOR-SCAN-NOT-GREEN', detail: verdict?.detail ?? null };
  }
  return { ok: true, verdict };
}
