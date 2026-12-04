# Agent rules for this repo

## UI lock: the Machine evidence board (operator, 2026-10-01). Do not remove or replace it.
- **The Machine evidence board (`app/src/machine/EvidenceMachine.tsx`) is the default surface for ALL information shown to the operator.** `machineMode` is ON by default. The Settings ▸ Appearance switch may turn it off; nothing else may.
- **Program takeovers are in the same Machine style and only while that program runs:** Ronin Atlas (formerly God's Eye; only when the Ronin Atlas program is in use), Titan (`TitanMachine`, the whole evidence space during a render), CodeGen (`CodegenMachine`, three boxes: the code being written, what it does, and will-it-work plus progress and time remaining), and Outreach (`OutboundBatchMachine`, only while the owner has the morning outreach batch open: the staged emails, what was held back and why, and Send All / Stop; the next answer or Exit ends it).
- **Several workflows at once means the workflow map** (`WorkflowMapMachine`): drag, arrow keys, finger-drag, or voice to focus. Never a grid of text cards.
- **The engine bar** (`EngineBar`) stays at the top of the display. It is multi-select, and the picked engines run in tandem on the next request (server: `operator-engine-selection.ts`). Voice sets the same pick.
- Never swap in `EngineCockpitBoard`, `EvidenceStage`, `ConcurrentTurnTiles`, or a new board for general answers. Start any surface work from `app/src/machine/*` and keep the Machine look.
- `tests/machine-board-lock` guards this. If it fails, your change broke the operator's UI: fix the change, not the test.

## Skills
Task recipes live in `.claude/skills/<name>/SKILL.md` (Claude Code loads them automatically; other agents read the matching file when a task fits its description). Vendored ones carry `VENDORED.md` with their source and flags; the ledger is `.claude/skills/SKILLS_INTAKE.md`. A skill is a recipe, not an activated Solomon capability.

## Proof
Every claim of "done" names the command that proved it. Run the targeted suites. `test:all` flakes on the 8 GB host.
