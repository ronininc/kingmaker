// Review-bound composition. A composed workflow is proved to type-check end to
// end and to name exact skill bytes; it runs only for the digest that was approved.
import { workflowDescriptor } from '../../lib/workflow-index.mjs';
import { subjectDigest } from './owner-gate.mjs';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function composeWorkflow({ methods, steps, input, output }) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 6 || new Set(steps).size !== steps.length) throw Error('WORKFLOW_STEPS_INVALID');
  let carried = input;
  const bound = steps.map(stepId => {
    const found = methods.filter(m => m?.id === stepId), m = found.length === 1 ? found[0] : null, d = workflowDescriptor(m?.workflow);
    if (!d || !hash(m.sha256) || typeof m.version !== 'string') throw Error(`WORKFLOW_STEP_NOT_PINNED ${stepId}`);
    if (d.input !== carried) throw Error(`WORKFLOW_TYPE_BREAK ${stepId}`);
    carried = d.output;
    return { id: stepId, version: m.version, sha256: m.sha256, input: d.input, output: d.output, outcome: d.outcome, capabilities: d.capabilities };
  });
  if (carried !== output) throw Error('WORKFLOW_OUTPUT_MISMATCH');
  const plan = { schema: 'kingmaker.composed-workflow/1', input, output, steps: bound, capabilities: [...new Set(bound.flatMap(s => s.capabilities))].sort() };
  return { plan, planSha256: subjectDigest(plan), authorityGranted: false };
}
/** The handler for 'workflow-run'. Current bytes are compared with the approved plan immediately before each step. */
export function createComposedRunner({ currentMethods, runStep }) {
  return async (plan, gateReceipt) => {
    if (gateReceipt?.action !== 'workflow-run' || gateReceipt.subjectSha256 !== subjectDigest(plan)) throw Error('OWNER_APPROVAL_REQUIRED');
    const again = composeWorkflow({ methods: await currentMethods(), steps: plan.steps.map(s => s.id), input: plan.input, output: plan.output });
    if (again.planSha256 !== gateReceipt.subjectSha256) throw Error('WORKFLOW_CHANGED_AFTER_APPROVAL');
    let value = null; const ran = [];
    for (const step of plan.steps) {
      const now = (await currentMethods()).find(m => m.id === step.id);
      if (now?.sha256 !== step.sha256) throw Error(`WORKFLOW_CHANGED_AFTER_APPROVAL ${step.id}`);
      value = await runStep(step, value); ran.push(step.id);
    }
    return { ran, output: value ?? null };
  };
}
