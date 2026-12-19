// Metadata-only skill composition. Recommendations are data, never authority or tool calls.
const label = value => typeof value === 'string' && /^[a-z][a-z0-9.-]{1,79}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function workflowDescriptor(value) {
  if (!label(value?.input) || !label(value?.output) || !label(value?.outcome) ||
    !Array.isArray(value.capabilities) || value.capabilities.length > 12 ||
    !value.capabilities.every(label)) return null;
  return Object.freeze({input:value.input, output:value.output, outcome:value.outcome,
    capabilities:[...new Set(value.capabilities)].sort()});
}

export function suggestWorkflow(methods, {input, output, outcome, capabilities = [], verified = []}) {
  if (![input,output,outcome].every(label) || !Array.isArray(capabilities) || !capabilities.every(label))
    throw Error('Expected typed input, output and outcome labels');
  const permitted = new Set(capabilities);
  const skills = methods.flatMap(method => {
    const m = workflowDescriptor(method.workflow);
    if (!m || !hash(method.sha256) || typeof method.version !== 'string' ||
      !m.capabilities.every(cap => permitted.has(cap))) return [];
    return [{id:method.id, version:method.version, sha256:method.sha256, ...m}];
  }).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const exact = new Map(skills.map(skill => [skill.id, skill]));
  // Only the trusted caller may supply verification receipts. The CLI does not
  // accept arbitrary receipt files or let a method promote its own description.
  for (const receipt of verified) {
    if (receipt?.outcome !== outcome || receipt.input !== input || receipt.output !== output ||
      !hash(receipt.evidenceSha256) || !Array.isArray(receipt.steps) ||
      !receipt.steps.length || receipt.steps.length > 6) continue;
    const steps = receipt.steps.map(step => {
      const current = exact.get(step?.id);
      return current?.sha256 === step?.sha256 && current?.version === step?.version ? current : null;
    });
    if (steps.every((s,i) => s && s.input === (i ? steps[i-1]?.output : input)) &&
        steps.at(-1).output === output && steps.at(-1).outcome === outcome)
      return {status:'verified-match', steps, evidenceSha256:receipt.evidenceSha256, authorityGranted:false};
  }
  const byInput = new Map();
  for (const s of skills) {
    if (!byInput.has(s.input)) byInput.set(s.input, []);
    byInput.get(s.input).push(s);
  }
  const frontier = [{type:input,steps:[]}], reached = new Set([input]);
  for (let i=0; i<frontier.length; i++) {
    const {type,steps} = frontier[i];
    if (steps.length >= 6) continue;
    for (const s of byInput.get(type) ?? []) {
      const next = [...steps,s];
      if (s.output === output && s.outcome === outcome)
        return {status:'candidate', steps:next, authorityGranted:false};
      if (!reached.has(s.output)) {
        reached.add(s.output);
        frontier.push({type:s.output,steps:next});
      }
    }
  }
  // No executable code or guessed permissions: the research gap itself is a draft.
  return {status:'needs-research', steps:[],
    draft:{status:'draft-not-callable', input, output, outcome, knownReachableTypes:[...reached].sort()},
    authorityGranted:false};
}
