# Solomon High-Risk Execution Report

## Mode System Explanation

Solomon has two action modes:
- `standard`
- `high-risk`

`standard` is the default.

## Execution Gating Rules

An action can run only if:
- high-risk mode is on
- the action is approved
- governance allows it
- the payload is valid
- a healthy connector exists

If any one of these fails, Solomon blocks the run.

## Safety Guarantees

- no execution in standard mode
- no silent execution
- no execution without approval
- no execution on bad payloads
- no replay re-execution

## Approval Flow

1. Solomon creates an action plan.
2. Operator approves or rejects the action.
3. Approval is logged.
4. Only then can execution be attempted in high-risk mode.

## Execution Lifecycle

Action records keep:
- approval state
- execution state
- operator
- connector used
- trace ID
- ledger chain links

## Example Outputs

Standard mode:
- action plan present
- execution blocked

High-risk mode without approval:
- execution blocked

High-risk mode with approval:
- execution may proceed if governance and connector checks pass

## Validation Results

The approval gate, execution gate, and replay safety were validated in tests and live runtime checks.

## Known Limitations

Real outside action proof still depends on a real outside connector.

