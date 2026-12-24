// What a phone still cannot do, from recorded offline output. A capability with no
// record is "unproven", which is a gap; it is never counted as working.
export function phoneGaps({ required, observed }) {
  if (!Array.isArray(required) || !required.length || new Set(required).size !== required.length || !Array.isArray(observed)) throw Error('PHONE_GAP_INPUT_INVALID');
  const rows = required.map(id => {
    const seen = observed.filter(o => o?.id === id);
    if (seen.length !== 1 || !/^[a-f0-9]{64}$/.test(seen[0].outputSha256 ?? '')) return { id, state: 'unproven' };
    return { id, state: seen[0].offline === true && seen[0].passed === true ? 'proven-offline' : seen[0].passed === true ? 'needs-network' : 'failed' };
  });
  return { schema: 'kingmaker.phone-gaps/1', rows, gaps: rows.filter(r => r.state !== 'proven-offline').map(r => r.id) };
}
