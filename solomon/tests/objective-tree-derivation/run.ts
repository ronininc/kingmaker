#!/usr/bin/env tsx
/**
 * OBJECTIVE TREE DERIVATION — the tree must reflect the request that produced it.
 *
 * The bug this guards: generateObjectiveTree emitted a canned per-domain playbook. Two completely
 * different CODEGEN requests produced byte-identical objectives, tasks, priorities and expectations
 * — only the title string differed — and nothing in the output said the plan was a template. A
 * reader could not tell a plan written for their request from the generic one.
 *
 * These checks are offline and deterministic: no model call is involved in objective structure.
 */
import { createTransformationPlan } from '../../server/src/runtime/transformation-engine.js';
import { generateObjectiveTree, type ObjectiveTreeSpec } from '../../server/src/runtime/objective-tree-generator.js';
import { extractRequestSignals } from '../../server/src/runtime/request-signals.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function tree(request: string): ObjectiveTreeSpec {
  return generateObjectiveTree(createTransformationPlan({ tenantId: 'primary', request }));
}

function allTasks(spec: ObjectiveTreeSpec) {
  return spec.objectives.flatMap((objective) => objective.tasks);
}

/**
 * The plan body only. The title and summary always echoed the request, and `confidence` always
 * moved with it, so both could make a fully canned tree look request-specific — they are excluded
 * here to keep the comparison honest.
 */
function structure(spec: ObjectiveTreeSpec): string {
  return JSON.stringify({
    objectives: spec.objectives.map((objective) => ({
      title: objective.title,
      currentState: objective.currentState,
      targetState: objective.targetState,
      expansionOptions: objective.expansionOptions,
      tasks: objective.tasks,
    })),
    completionConditions: spec.completionConditions,
    driftWarnings: spec.driftWarnings,
  });
}

/**
 * A tree with no derivation block states nothing about its own provenance, which is the exact
 * failure this suite exists to catch — so report it as a failed check, not a crashed run.
 */
function derivationOf(spec: ObjectiveTreeSpec): ObjectiveTreeSpec['derivation'] {
  return spec.derivation ?? {
    templateId: '',
    parameterisedFromRequest: false,
    signalsUsed: [],
    provenancePlain: '(the tree declared no derivation)',
  };
}

// Two requests in the SAME domain (both classify CODEGEN) — same template, so if the tree still
// differs materially it is the request doing the work, not the domain switch.
const REQUEST_A = 'Build a HIPAA-compliant web app for patient intake using postgres, budget $5,000, within 3 weeks';
const REQUEST_B = 'Write a python CLI script to reconcile invoices so that finance closes the month faster';
const REQUEST_VAGUE = 'help me think about this';

async function main(): Promise<void> {
  const a = tree(REQUEST_A);
  const b = tree(REQUEST_B);
  const vague = tree(REQUEST_VAGUE);

  check(
    'OTD-01 both requests select the same domain template',
    a.domain === b.domain && derivationOf(a).templateId === derivationOf(b).templateId,
    `domain=${a.domain}/${b.domain} template=${derivationOf(a).templateId}`,
  );

  check(
    'OTD-02 materially different requests produce materially different trees',
    structure(a) !== structure(b),
    `structures differ: ${structure(a) !== structure(b)}`,
  );

  const titlesA = allTasks(a).map((entry) => entry.title);
  const titlesB = allTasks(b).map((entry) => entry.title);
  const sharedTitles = titlesA.filter((title) => titlesB.includes(title));
  check(
    'OTD-03 the difference is in the tasks, not only the project title',
    titlesA.length !== titlesB.length || sharedTitles.length < titlesA.length,
    `A=${titlesA.length} tasks, B=${titlesB.length} tasks, shared titles=${sharedTitles.length}`,
  );

  const derivedA = allTasks(a).filter((entry) => entry.derivedFrom);
  const derivedB = allTasks(b).filter((entry) => entry.derivedFrom);
  check(
    'OTD-04 each tree carries request-derived tasks',
    derivedA.length > 0 && derivedB.length > 0,
    `A derived=${derivedA.length} B derived=${derivedB.length}`,
  );

  // Auditability: a derived task must quote text that is really in the request.
  const quotedInRequest = derivedA.every((entry) => REQUEST_A.toLowerCase().includes(entry.derivedFrom!.value.toLowerCase()))
    && derivedB.every((entry) => REQUEST_B.toLowerCase().includes(entry.derivedFrom!.value.toLowerCase()));
  check(
    'OTD-05 every derived task quotes a literal span of its own request',
    quotedInRequest,
    `A values=[${derivedA.map((entry) => entry.derivedFrom!.value).join(' | ')}]`,
  );

  // A stated constraint must reach the PLAN BODY, not just the title echo — a canned tree passes
  // this check trivially if the whole spec (title included) is searched.
  const aText = structure(a).toLowerCase();
  const bText = structure(b).toLowerCase();
  check(
    'OTD-06 a constraint stated in one request does not appear in the other tree',
    aText.includes('hipaa') && !bText.includes('hipaa') && aText.includes('$5,000') && !bText.includes('$5,000'),
    `A has hipaa=${aText.includes('hipaa')} budget=${aText.includes('$5,000')}; B has hipaa=${bText.includes('hipaa')} budget=${bText.includes('$5,000')}`,
  );

  check(
    'OTD-07 stated constraints become completion conditions; unstated ones invent nothing',
    a.completionConditions.some((condition) => condition.includes('$5,000'))
      && a.completionConditions.length > b.completionConditions.length,
    `A=${a.completionConditions.length} conditions, B=${b.completionConditions.length}`,
  );

  // NO FAKE READINESS — the output must not present a template as a bespoke plan.
  const claimsBespoke = /bespoke|custom-?built|tailored\s+plan|written\s+specifically/i;
  check(
    'OTD-08 no tree claims to be a bespoke plan',
    !claimsBespoke.test(JSON.stringify(a)) && !claimsBespoke.test(JSON.stringify(b)) && !claimsBespoke.test(JSON.stringify(vague)),
    'no bespoke/custom-built/tailored claim in any tree',
  );

  check(
    'OTD-09 provenance names the template it came from',
    derivationOf(a).provenancePlain.toLowerCase().includes('template')
      && derivationOf(a).templateId.length > 0
      && derivationOf(a).parameterisedFromRequest === true,
    derivationOf(a).provenancePlain.slice(0, 110),
  );

  // DEGRADE TRUTHFULLY — a request that states nothing must SAY it derived nothing.
  check(
    'OTD-10 a request with no stated requirements reports an unparameterised template',
    extractRequestSignals(REQUEST_VAGUE).length === 0
      && derivationOf(vague).parameterisedFromRequest === false
      && derivationOf(vague).signalsUsed.length === 0
      && allTasks(vague).every((entry) => !entry.derivedFrom)
      && /nothing below was derived from it/i.test(derivationOf(vague).provenancePlain),
    derivationOf(vague).provenancePlain.slice(0, 120),
  );

  check(
    'OTD-11 objective generation is deterministic for the same request',
    JSON.stringify(tree(REQUEST_A)) === JSON.stringify(a),
    'same request yields an identical tree',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  OBJECTIVE TREE DERIVATION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
