# CRM skill index entry (ready to commit to `ronininc/ronininc-crm`)

This session could not write to the CRM repo: the request for access was refused. The entry below follows the shape that the CRM MCP `get_skill` tool returns (`slug`, `name`, `description`, `instructions`, `references[]`, as read by `server/src/runtime/crm-engines.ts`). Commit it wherever the CRM keeps its skill library.

```json
{
  "slug": "solomon-model-router",
  "name": "Solomon Model Router",
  "description": "Local, credential-isolating, governed model router: Codex and Claude Code (and Solomon engines) use any provider Robbie approved, pick a model per task, fail over when a provider or the ChatGPT weekly limit runs dry, and record every routing decision in a hash-chained audit trail.",
  "instructions": "Lives in TSS at tools/model-router (CLI: npm run solomon:model-router -- <command>, or tools/model-router/bin/smr). Activation is Robbie's alone: smr init; smr provider approve <id>; smr key set <id> (hidden terminal entry, never chat); smr start; smr test-model <provider>/<model> --live --yes; smr doctor must show 0 FAIL; then smr enable codex and/or smr enable claude-code. Agents must never ask for a key in chat and never approve on his behalf (approvals read the terminal, not stdin). Health: smr status, smr doctor, smr audit tail. Undo: smr rollback --all restores the pre-install Codex/Claude config byte-for-byte. Proof suites: npm run test:model-router, test:model-router-credential-gate (CI hard gate), test:model-router-harness-e2e.",
  "references": [
    "tools/model-router/README.md",
    "tools/model-router/docs/remake/behavior-spec.md",
    "tools/model-router/docs/remake/architecture.md",
    "tools/model-router/docs/remake/review-gaps.md",
    "tools/model-router/docs/remake/sandbox-report.md",
    "tools/model-router/docs/remake/signoff.md",
    "tools/model-router/NOTICE"
  ],
  "usedIn": { "foundationStack": false, "recipes": [], "addOnPacks": [] }
}
```
