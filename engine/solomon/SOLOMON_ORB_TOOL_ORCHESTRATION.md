# Solomon Orb Tool Orchestration Doctrine

Status: canonical interface and execution doctrine
Scope: orb runtime, membership entitlements, tool orchestration, CodeGen, fabrication, CRM, merchant workflows, connectors, audit, approval gates

## Verdict

The Solomon orb is not a planning assistant.

The Solomon orb is the primary orchestration surface for every tool included in the user's membership.

A user should not plan with Solomon and then manually copy that plan into another Solomon-owned tool. If Solomon can plan the work, the user's membership includes the tool, and governance permits the action, Solomon must route the work into execution directly.

---

## Primary Rule

> Speak to the orb. Watch the system act.

The user interaction model is:

1. User speaks naturally to the orb.
2. Solomon identifies intent.
3. Solomon checks membership entitlements.
4. Solomon checks tool availability.
5. Solomon checks governance permissions.
6. Solomon creates or selects the execution plan.
7. Solomon asks for required approvals.
8. Solomon invokes the correct tool adapter.
9. Solomon monitors progress.
10. Solomon records audit/replay evidence.
11. Solomon reports status and outcome through the orb.

The orb owns orchestration. Governance owns permission. Tools own execution.

---

## Manual Transfer Is A Failure State

Manual transfer is only acceptable when:

- the user lacks the required membership entitlement
- the tool is not connected or installed
- the adapter has not been implemented
- the requested action requires approval not yet granted
- the requested action violates governance
- the external tool does not expose an executable interface

Otherwise, asking the user to copy a plan into another Solomon tool is invalid UX.

---

## CodeGen Flow

When the user asks Solomon to build software, scripts, launchers, automations, sites, dashboards, or workflow code, the orb must:

1. Confirm CodeGen entitlement.
2. Confirm project/workspace context.
3. Check access mode and approval requirements.
4. Create a governed build objective.
5. Create a build gate when required.
6. Ask for approval when required.
7. Invoke the CodeGen adapter directly.
8. Monitor generation and test results.
9. Record audit events.
10. Return completion, failure, or next action through the orb.

The user should not manually re-enter the instruction into CodeGen.

---

## Fabrication Flow

When the user asks Solomon to make, print, fabricate, cut, modify, or prepare a physical product, the orb must:

1. Confirm fabrication entitlement.
2. Confirm available machines/materials when known.
3. Check safety and governance requirements.
4. Create a fabrication job plan.
5. Create a fabrication review gate when required.
6. Invoke the fabrication adapter only when allowed.
7. Block unsafe or unauthorized execution.
8. Record audit and replay evidence.
9. Report progress and result through the orb.

Fabrication must remain governed because physical output has real-world risk.

---

## Merchant Operations Flow

When the user asks Solomon to update a merchant asset, menu, website, campaign, CRM workflow, customer follow-up queue, or sales operation, the orb must:

1. Confirm membership entitlement.
2. Pull available merchant context.
3. Apply deterministic merchant playbooks and governance.
4. Generate the proposed change.
5. Route approvals through governance.
6. Invoke the connected tool or local adapter when allowed.
7. Track the unfinished item if the user stops midway.
8. Surface the item through returning-user continuity.
9. Record audit and release state.

---

## Tool Authority Model

Membership defines what tools the user possesses.

Governance defines what actions are allowed.

The orb coordinates the full workflow.

The execution adapter performs the actual tool call.

The audit store records what happened.

The continuity system remembers what remains unfinished.

---

## Required Orchestration Chain

Orb Intent

Membership Entitlement Check

Tool Capability Check

Governance Permission Check

Approval Middleware

Execution Adapter

Audit Store

Continuity/Resume System

Orb Status Response

---

## Tool Registry Requirement

Solomon must maintain a tool registry describing:

- tool id
- display name
- category
- membership tier requirement
- connection status
- local availability
- external dependency status
- supported actions
- governance action mapping
- adapter status
- approval requirements
- audit requirements

No tool should be invoked outside the registry.

---

## Membership Requirement

Solomon must distinguish between:

- tools the user is entitled to use
- tools available locally
- tools requiring external connection
- tools blocked by governance
- tools planned but not implemented

The orb must explain the difference plainly.

Example:

> CodeGen is included in your membership, but the adapter is not connected in this runtime. I can prepare the governed build objective now and queue execution when the adapter is available.

---

## Governance Boundary

The orb may orchestrate every entitled tool.

The orb may not bypass governance.

The orb may not execute gated actions without approval.

The orb may not hide audit events.

The orb may not pretend an adapter exists when it does not.

The orb may not claim completion when only a plan was produced.

---

## Sovereign Runtime Alignment

Tool orchestration must follow sovereign parity doctrine.

External AI and external connectors are accelerators only.

If a connector is unavailable, Solomon must continue with local planning, local governance, local audit, local queues, and any available local adapter.

---

## Final Rule

If Solomon can understand the request, the user's membership includes the required tool, the adapter exists, and governance permits the action, Solomon must move the work into the tool automatically.

The user speaks.

Solomon governs.

The tools execute.

The orb reports.
