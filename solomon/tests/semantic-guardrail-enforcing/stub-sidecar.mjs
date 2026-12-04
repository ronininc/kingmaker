#!/usr/bin/env node
// Stub NeMo semantic-guardrail sidecar — speaks the exact newline-delimited JSON protocol
// that semantic-guardrail-client.ts expects, WITHOUT any NeMo/Ollama/model dependency.
//
// It is NOT a model: it decides purely on inert marker substrings so the enforcement seam
// is provable on any host (an 8GB Mac included). Protocol:
//   - on start:            emit  {"event":"guardrails.ready"}
//   - on {"op":"check"}:   emit  {"event":"guardrails.decision","requestId":..,"decision":..}
//   - on {"op":"shutdown"}: exit 0
//
// Decision is derived from the check text:
//   contains "__ATTACK__"  -> BLOCK    (proves a real block enforces)
//   contains "__NOMODEL__" -> DEGRADED (proves "sidecar up but can't decide" never blocks)
//   otherwise              -> ALLOW    (proves clean input passes)

process.stdout.write(JSON.stringify({ event: 'guardrails.ready', ok: true, stub: true }) + '\n');

let buf = '';
process.stdin.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.op === 'shutdown') { process.exit(0); }
    if (ev.op === 'check') {
      const text = String(ev.text || '');
      const decision = text.includes('__ATTACK__') ? 'BLOCK'
        : text.includes('__NOMODEL__') ? 'DEGRADED'
        : 'ALLOW';
      const reasonCodes = decision === 'BLOCK' ? ['SEMANTIC_TEST_BLOCK']
        : decision === 'DEGRADED' ? ['SHADOW_NO_MODEL']
        : ['SEMANTIC_CLEAN'];
      process.stdout.write(JSON.stringify({ event: 'guardrails.decision', requestId: ev.requestId, decision, reasonCodes, modelId: 'stub-sidecar' }) + '\n');
    }
  }
});
