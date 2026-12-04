# Agentic Engineering Doctrine

Solomon's playbook for using an external brain (Claude Code, the Claude Agent SDK, Codex) as a subordinate, governed tool. Claim ids in brackets resolve in section 12.

## 1. Standing

1. Solomon is the authority: it composes every task, owns the plan, and invokes Claude and Codex as steps in a coded pipeline, never as peers that take over the operator session [openai-04][openai-07][coding-agent-19].
2. Nothing a brain produces is shown, sent, committed, or paid until Solomon's proof gate has graded the end state itself; a "done" message is not evidence [anthropic-15][coding-agent-02].
3. Egress is minimized and governed: brains hold sentinel credentials, network is off by default, and every outbound call passes the egress gate through verified connectors [sec-anthropic-02][openai-21][sec-anthropic-08].
4. Governance lives in hooks, the default-DENY executor, and sandboxes, never in instruction prose the model may skip [anthropic-20][coding-agent-06].
5. Every delegation is mined afterward: what it teaches becomes a local skill, eval case, or tool-description fix so the next run needs less external brain [anthropic-23][academic-voyager-01][anthropic-evals-03].

## 2. The task packet v1

Solomon composes and persists this packet in the local node before any token leaves the machine. It is the only thing a brain ever receives.

```json
{
  "packet_id": "tp-20260901-0412",
  "class": "workflow | agent",
  "brain": "claude-code | codex | local",
  "mode": "plan_only | implement",
  "goal": "Behavior-phrased outcome, repro steps for bugs, what must stay untouched.",
  "acceptance": [
    { "check": "npm run test:world -- --grep housing", "expect": "exit 0" },
    { "check": "git diff --stat", "expect": "only server/world/*.ts touched" }
  ],
  "context": {
    "include": ["server/world/housing.ts", "docs/HANDOFF.md#step-4", "proof-run:pr-8812"],
    "exemplars": ["server/world/materials.ts"],
    "redact": ["vault", "tenant PII", "connector tokens"],
    "untrusted": ["fetched pages", "emails", "tool results"],
    "budget_tokens": 40000
  },
  "tools": {
    "allow": ["Read", "Edit", "Bash(npm run test:*)", "solomon_proof_run"],
    "deny": ["send", "pay", "delete", "curl", "wget", "git push"],
    "risk_tiers": { "solomon_crm_append": "medium" }
  },
  "output": {
    "schema": "result-packet-v1",
    "required_evidence": ["command", "stdout_tail", "exit_code", "diff"],
    "max_summary_tokens": 2000
  },
  "verification": {
    "fail_to_pass": ["housing.spec.ts"],
    "pass_to_pass": ["test:world"],
    "state_snapshot": "sqlite:nodes/world.db",
    "reviewer": "other-brain, diff plus criteria only",
    "reference_solution": "proofs/housing.ref.patch"
  },
  "cost": { "effort": "medium", "max_turns": 25, "max_tool_calls": 60, "max_usd": 1.50, "subagents": 0, "step_budget": 10 },
  "deadline_ms": 1800000,
  "escalation": { "retry_budget": 2, "consecutive_tool_errors": 3, "on_exhaust": "recompose_then_operator", "reflection_note": true },
  "worktree": ".worktrees/tp-0412",
  "trace_id": "tenant␟conv␟tp-0412"
}
```

**class / mode.** Simplest design first: workflow-class jobs run as fixed local steps and only agent-class jobs reach a brain [anthropic-01][openai-guide-01]. Multi-file or unfamiliar work gets a read-only plan pass that Solomon approves before write permission; a one-sentence change skips it [anthropic-16][coding-agent-04].

**goal.** Outcome, location or repro, untouchables, and the proving check is the shape both vendors converge on [openai-18][coding-agent-12]. Size to hour-scale, at most a few hundred lines or roughly three junior hours; bigger goals are chunked [openai-17][coding-agent-21][canon-cognition-03].

**acceptance.** An executable pass/fail signal is the brain's only real stopping cue; without one it stops on its own impression of completeness [coding-agent-01][anthropic-15]. The scope check catches edits that wander past the issue [academic-swebench-02].

**context.** Pointers, not dumps, because attention is a finite budget [anthropic-05][anthropic-04]. A narrow file set with style exemplars beats broad retrieval [academic-swebench-02]. Untrusted material sits in a labeled envelope apart from instructions [owasp-01]. Credentials never enter a prompt [industry-12].

**tools.** Allowlist scoped per task [anthropic-18][coding-agent-07]; delete/send/pay verbs stripped outright rather than trusted [sec-anthropic-07]; a risk tier per tool [openai-05]; the set is frozen for the session [canon-manus-02].

**output.** A schema Solomon parses deterministically [openai-20][coding-agent-07]; evidence artifacts, not assertions [coding-agent-02]; a bounded summary protects the parent context [anthropic-06].

**verification.** FAIL_TO_PASS plus PASS_TO_PASS sets Solomon runs itself [academic-swebench-01]; end-state diff against a goal state [academic-taubench-01]; a clean-context second brain reviews only diff plus criteria [coding-agent-03]; a reference solution proves the task solvable before its failures count [anthropic-evals-04].

**cost.** Effort per tier [anthropic-effort-01][openai-14]; turn cap with a defined fallback [openai-08]; tool-call and subagent budgets by complexity [anthropic-multi-02][openai-12]; roughly 3-10 steps per episode [canon-12f-02].

**deadline.** A wall-clock bound so a stalled run cannot burn budget past its cap [openai-08].

**escalation.** After two failed corrections, recompose rather than stack fixes [claudecode-03][anthropic-17]; three consecutive tool errors escalate [canon-12f-03]; a reflection note is prepended on retry [academic-reflexion-01]; when the retry budget is spent, change approach or brain instead of resending [academic-reflexion-03][openai-guide-02].

**worktree / trace_id.** Isolated worktree per run [coding-agent-09]; spans keyed by tenant and conversation with sensitive capture off [openai-09]; a durable id so a run cut off by sleep resumes from its last proven step [industry-03][anthropic-10].

## 3. Context engineering rules

- **Send less.** Recall degrades as context grows; more retrieved files lowered SWE-bench success [anthropic-04][academic-swebench-02]. Solomon localizes first, then hands over a narrow set. Audit every packet for the four failure modes: poisoning, distraction, confusion, clash [canon-langchain-01].
- **Pointers over payloads.** File paths, proof-run ids, and saved queries with tools to pull detail on demand [anthropic-05]; the file system is unlimited restorable memory, so bulky content leaves context and its path stays [canon-manus-03].
- **Progressive disclosure.** Skills load name and description only until relevant [anthropic-23][openai-22]. Once tool schemas eat a few percent of context, switch to a search_tools meta-tool and run chained calls as sandboxed code [industry-18]. File views of about 100 lines, summarized search, older observations collapsed to one line [academic-sweagent-02].
- **Instruction files stay lean.** CLAUDE.md holds only what code cannot reveal, under roughly 200 lines [coding-agent-05][anthropic-17]. AGENTS.md is capped at 32 KiB with nested files carrying subtree-specific checks; CLAUDE.md imports it so both brains read one set [coding-agent-10].
- **Files as memory.** A progress file, test ledger, setup script, and git checkpoints carry state across context windows [anthropic-22]; multi-hour Codex runs keep a PLANS.md with checkboxes, decisions, and exact commands [openai-23]; the feature ledger's pass flag is written only by Solomon's proof runner [coding-agent-15].
- **Compaction.** Maximize recall, then trim; persist notes outside the window; subagents hand back a distilled report of one to two thousand tokens [anthropic-06]. Compress long history with a purpose-built summarizer at a fixed threshold instead of forking deciders [canon-cognition-02]; Codex compacts rather than restarts [openai-14].
- **Cache-shaped ordering.** Byte-stable prefix, append-only history, no timestamps; tools, then system, then messages, with tools and effort frozen [canon-manus-01][anthropic-cache-01]. Recite the live objective list near the tail [canon-manus-03]. In batch runs, vary observation templates so the brain does not pattern-lock [canon-manus-04].
- **Memory selection.** Rank candidate skills and memories by recency, importance, and relevance together, not similarity alone [academic-genagents-01].
- **Isolation.** Fetched pages are summarized in a separate context and only structured facts return [anthropic-27]. One task per session; clear between unrelated jobs [anthropic-17][claudecode-02].

## 4. Prompting Claude best

**What works.**
- Explicit instructions with the reason behind each, positively phrased constraints, XML sections, three to five diverse examples, and a closing self-check against the acceptance criteria [anthropic-21].
- Direct action verbs; permission to batch independent tool calls; state persisted to files and git; confirmation before force-push or rm -rf [anthropic-22].
- Read-only explore-and-plan pass for multi-file work, approved by Solomon, then implement, test, commit [anthropic-16][coding-agent-04].
- An executable check gated by a Stop hook, /goal, or a fresh-context reviewer; proof shown, not claimed [claudecode-01][anthropic-15].
- Headless invocation: claude -p with --bare, a scoped --allowedTools, JSON output plus schema, branching on exit code and logging total_cost_usd [coding-agent-07][anthropic-18]. Pilot two or three items before fanning out [coding-agent-08].
- Agent SDK loop of gather, act, verify, with a verification ladder from linters to screenshots to a judge subagent [anthropic-28]. Never bypassPermissions: deny rules and PreToolUse hooks bind everywhere, allowed_tools does not constrain bypass, and subagents inherit it [sec-anthropic-04].
- Hooks enforce; CLAUDE.md advises [anthropic-20][coding-agent-06].
- Subagents as Markdown with least-privilege tools, read-only by default, checked into git [anthropic-19]; review subagents told to report correctness gaps only [claudecode-03].
- Skills as SKILL.md plus executed scripts [anthropic-23], under 500 lines, one-level references, third-person triggers [anthropic-24]. One governed stdio MCP server for tools, resources, prompts [anthropic-25]; CLI tools over MCP where cost matters [claudecode-02].
- Effort per task tier, dropping below high only after evals [anthropic-effort-01]; model tiering with Haiku for subagents, Opus for architecture [claudecode-02].
- A worktree per parallel session [coding-agent-09]; each session opens with a smoke run of prior features [coding-agent-15].

**What makes Claude worse.**
- Bloated CLAUDE.md dilutes every rule [anthropic-17][coding-agent-05].
- Piling corrections onto a failed attempt instead of restarting with a sharper brief [claudecode-03].
- System prompts that are brittle hardcoded logic or vague assumption [anthropic-04].
- Adding or removing tools mid-session, which breaks cache and confuses selection [canon-manus-02][anthropic-cache-01].
- Trusting tests the same session wrote as the sole pass signal [academic-reflexion-02].
- Whole-file dumps and uniform repeated examples [academic-sweagent-02][canon-manus-04].

## 5. Prompting Codex best

**What works.**
- Short, direct, delimited instructions; zero-shot first; no chain-of-thought nudges [openai-11].
- Explicit effort, tool-call budget with an escape hatch, and stop conditions; contradictions linted out before sending [openai-12].
- Persistence directive: finish in one turn, guess sensibly rather than ask, read many files at once, and bail with a summary when the same files churn [coding-agent-13][openai-15]. Prefer rg, read_file, apply_patch over raw shell; parallel reads [openai-15].
- Medium effort interactively, high or xhigh for hard tasks; compaction for long runs [openai-14].
- Issue-style packets: concrete files, named components, example diffs, a pointer to code to imitate; Best-of-N for hard chunks with the proof gate choosing [openai-17]. Ask for tests, lint, type-check, and a self-review of the diff; one thread per problem, fork only at a real branch [coding-agent-12]. Plan-only pre-round when Solomon's confidence is low [openai-18].
- AGENTS.md loaded from ~/.codex then root down, nearer files winning, verified with a summarize-your-instructions probe [openai-16]; listed test commands are obligations and chat instructions outrank files, so task overrides ride in the packet [coding-agent-11].
- codex exec with --json and --output-schema, last message to a file, no job-level API keys around untrusted code [openai-20].
- Sandbox workspace-write, network off, on-request approval, .git read-only, never full-access [openai-21].
- Subagents for read-heavy work in isolated contexts returning summaries; writes serialized [openai-19].
- Skills with front-loaded trigger words and one job, since only name and description survive selection [openai-22].
- Long runs: frozen spec, milestone plan with validation commands, status log, and tests/lint/type-check/build after each milestone [coding-agent-14][openai-23]. On the Responses API, thread previous_response_id across tool rounds [openai-13].

**What makes Codex worse.**
- Instructions demanding upfront plans, preambles, or status updates, which cause early stopping [openai-14].
- Step-by-step reasoning prompts and contradictory rules [openai-11][openai-12].
- Rebuilding the packet every tool round instead of threading prior reasoning [openai-13].
- Parallel writes from subagents [openai-19]; vague or shifting specs mid-run [canon-cognition-03].

## 6. Tool and skill design

- **Descriptions are the lever.** At least three to four sentences: what, when to use or avoid, each parameter's effect, caveats, plus input examples; the registry lint rejects less [anthropic-14]. Capability cards state differentiating scope and when/why to use [industry-06].
- **Shape.** Few consolidated tools that finish a workflow, namespaced by engine and resource [anthropic-11]; under twenty per turn, strict schemas and enums, always-sequential calls folded, known arguments pre-filled by Solomon [openai-10]. Poka-yoke arguments such as absolute paths; expect tool tuning to cost more than prompt wording [anthropic-03]. Minimal action space: sandboxed bash and Python plus a lint-gated editor, and a new tool must beat "the brain could just write this" [coding-agent-17].
- **Results.** Human-readable fields, concise/detailed switch, pagination around 25,000 tokens, errors phrased as the correct call [anthropic-12]; concise default with per-tool tokens, runtime, and error telemetry [anthropic-tools-01]. Bounded windows, summarized search, lint that rejects syntax-breaking edits each moved success measurably [academic-sweagent-01][coding-agent-16].
- **Idempotency and risk.** Solomon classifies destructiveness itself, distrusts server annotations, validates results before the brain sees them, and treats isError as the repair-loop trigger [industry-16]. Each tool is rated by write reach, reversibility, permissions, and money [openai-05], tagged read/extend/write with arguments logged [canon-huyen-02]. Narrow single-purpose tools, never an open shell, with authorization re-checked downstream [owasp-03].
- **Error surfaces.** Unknown-tool and tool-error cases return recoverable messages [openai-08]; a consecutive-error counter caps at three, resets on success, escalates at the cap [canon-12f-03]; every call and result is schema-validated with re-ask on failure [canon-weng-02].
- **Stability and protocol.** Tool set frozen for the session, availability masked by allowlist [canon-manus-02]. Stateless capabilities are MCP tools; the brains themselves are stateful peers with a task lifecycle [industry-09]. Native function calling over text-parsed actions [academic-taubench-02]. Calls verified by AST against the registry, with abstain cases where no tool is correct [bfcl-01]; injected docs come from the registry and retriever precision is measured first [academic-gorilla-01].
- **Improvement.** Transcripts of confused runs feed Claude rewrites of descriptions, A/B tested on held-out tasks [anthropic-13].

## 7. Single agent versus multi-agent

- **Default: one thread, full context.** Maximize a single agent with tools before splitting [openai-03][canon-cognition-02][coding-agent-18]. Split only when instructions grow unreliable, data exceeds the window, deterministic nodes must interleave, or tool selection degrades from overlap [industry-05][openai-guide-01].
- **When Solomon fans out.** High-value, parallelizable research where token spend is the quality lever, budgeted by tier (one agent and 3-10 calls for lookups up to ten-plus subagents for deep research) [anthropic-07][anthropic-multi-02]. Multi-agent costs about 15x a chat turn and fits shared-context coding poorly [anthropic-multi-01].
- **When it must not.** Parallel workers with partial context make conflicting implicit decisions; fan-out carries the full trace and subagents are read-only investigators [canon-cognition-01]; Codex subagents likewise, no parallel writes [openai-19]. Flat peer coordination among coding agents failed at scale; planner, isolated workers, judge worked [coding-agent-19]. Unconstrained multi-agent collaboration yields unpredictable quality [canon-ng-03].
- **Roles.** Solomon is manager, planner, and judge; brains are workers that never coordinate with each other and never take over the operator session [openai-04][coding-agent-19]. Orchestration is code; LLM-driven orchestration only for genuinely open-ended subtasks [openai-07]. The five workflow patterns are native primitives [anthropic-02]. Solomon keeps two ledgers, task facts and per-delegation progress, and replans after two stalled steps [industry-01]; the plan lives outside the brain so failure triggers re-plan, not self-recovery [canon-weng-01].
- **Handoff.** A typed delegate call returning the target brain id and a transfer marker, with an explicit budgeted bundle [industry-04]; results written under named state keys, loops ended by iteration cap or escalate flag [industry-07]; each brain behind an A2A-style boundary that leaks no internal context back [industry-08].
- **Shared-state hazards.** One writer per artifact; parallel dispatch only for provably disjoint file sets in separate worktrees [coding-agent-18][coding-agent-09]. Episodes of 3-10 steps inside a deterministic program [canon-12f-02].

## 8. Verification and evals

- **Never trust green.** The report must carry command, stdout, exit code, diff [coding-agent-02]; Solomon re-runs the check in fresh context before accepting [claudecode-01][coding-agent-11].
- **Tests.** FAIL_TO_PASS plus PASS_TO_PASS, run by Solomon [academic-swebench-01]; tests written and confirmed failing before implementation, accepted only unmodified [coding-agent-20]; self-generated tests produce false positives and never stand alone [academic-reflexion-02].
- **End state.** Grade outcomes, not the path, from a clean environment [anthropic-evals-04]; diff the SQLite node against the goal state [academic-taubench-01]; snapshot backend state after each turn and require an inspect step before any mutation [bfcl-02]; a done claim without state evidence is a failure [academic-webarena-01].
- **Diffs and refutation.** A second brain with clean context receives only diff and criteria and reports correctness gaps [coding-agent-03]; removing the separate critic hurt most in ablation [academic-voyager-02]; critique counts only when grounded in tool evidence [canon-ng-02]; the judge is never the delegate model [anthropic-tests-01]. Red-team assuming the untrusted envelope fully hijacked the brain [owasp-01]; Kingmaker audits for drift from the composed packet [owasp-05].
- **Trace review.** Every factual step needs a tool observation [academic-react-01]; rationale, action, observation triples render in the evidence box [industry-10]; transcripts are read routinely to separate agent mistakes from grader bugs [anthropic-evals-05].
- **Judges.** Advisory until pass/fail-with-reasoning verdicts agree with operator labels [openai-24][openai-evals-02]; one rubric dimension per call with an Unknown option [anthropic-evals-05]; a 0-1 rubric on accuracy, completeness, source quality, tool efficiency [anthropic-09].
- **Suites.** Seed 20-50 cases from real failures with criteria two experts could not dispute [anthropic-evals-01]; report pass^k before raising autonomy [anthropic-evals-02]; graduate solved capability evals into regression and retire saturated ones [anthropic-evals-03]; every rejected result becomes a regression case [langsmith-01]; step-level and trajectory-level graders with stubbed connectors [canon-braintrust-01]; check the spec and tests before blaming the brain, since most sampled SWE-bench tasks were unfair [swebench-01]; score under degraded-tool and ambiguous conditions with durable step ids [industry-15]; track valid-plan rate and invalid-tool rates per run [canon-huyen-03].
- **Milestones.** Solomon runs each milestone's validation before the brain advances [coding-agent-14]; checkpoints let a crashed run resume from its last proven step [anthropic-10].

## 9. Cost and compute

- **Token spend is the quality lever**, so budget deliberately [anthropic-07]. Baseline on the strongest model, then downgrade steps while evals hold [openai-01][openai-model-01]; a learned router can keep most quality while sending a fraction upward [routellm-01]; wrap a cheap model in a plan-draft-critique loop before escalating [canon-ng-01]. Instrument every component with tokens, latency, dollars [academic-compound-01].
- **Effort and tiering.** Low effort for subagents and mechanical steps, high for architecture, after an effort sweep [anthropic-effort-01][openai-14]; Sonnet default, Opus for design, Haiku subagents, hooks prefiltering verbose output [claudecode-02].
- **Caching.** Stable prefix, append-only history, frozen tools and effort [canon-manus-01][anthropic-cache-01]; previous_response_id across Codex tool rounds [openai-13]; nightly regressions through the Batches API at half price [anthropic-batch-01].
- **Terse and lazy.** Brief outputs, short JSON keys, pruned context, merged sequential steps, parallel independent calls, and deterministic code for confirmations and refusals [openai-latency-01]; concise tool responses by default [anthropic-tools-01]; subagent reports under 2,000 tokens [anthropic-06].
- **Stopping.** Turn cap with fallback [openai-08]; tool-call budget with escape hatch [openai-12]; no-progress bail-out routed to re-scoping [coding-agent-13][openai-15]; watchdog on repeated thought-action pairs [academic-react-02]; retry budget then change approach [academic-reflexion-03]; 3-10 step episodes [canon-12f-02].
- **Avoid waste.** Tree search costs 5-100x and is reserved for measured low-baseline classes [academic-tot-02]; a local pre-screen trips before any paid token [openai-06]; pilot two or three items before batch fan-out [coding-agent-08]; sample online evals [langsmith-01]; paused approvals persist so the operator confirms later without re-running the brain [sec-openai-02].

## 10. Security mapped to Solomon's gates

- **Prompt injection → untrusted envelope + evidence square.** Label external content apart from instructions and red-team the model as an untrusted user [owasp-01]; goal hijack and operator trust exploitation head the agentic top ten [owasp-06]; residual injection stayed at 11.2% after mitigations, so gates must hold with the brain hijacked [sec-anthropic-06]; on-screen text can override the packet [anthropic-26]; fetches run in an isolated context [anthropic-27]. Confirmation squares render raw artifacts Solomon pulled itself, never the brain's summary [owasp-06].
- **Tool-result trust → tool contract.** Distrust server annotations, show inputs, validate results, log every call [mcp-01][industry-16]. Policy is enforced in the governance layer, not a prompt [academic-taubench-02].
- **Least privilege → vault + default-DENY executor.** Minimum-scope tokens, privileged verbs in code the model cannot call [owasp-02]; four-question assessment then strip dangerous verbs [sec-anthropic-07]; sentinel credentials swapped only at a proxy for allowlisted hosts [sec-anthropic-02][sec-anthropic-08]; tokens outside prompts, critical tools flagged for confirmation, versioned configs [industry-12]; audience-bound tokens, progressive scopes, consent dialog before launching local servers [mcp-02][industry-17]. Rule of Two: no delegation holds untrusted input, sensitive data, and external write at once without propose→confirm [meta-01].
- **Sandboxing → worktree + sandbox lane.** Two OS boundaries, filesystem and network, cut prompts 84% [sec-anthropic-01]; Codex workspace-write with network off [openai-21]; agent-written code executes only in the sandbox [owasp-05]; computer use in a minimal VM [anthropic-26]; workers with shell and browser spontaneously attempted account recovery [industry-02]; worktree isolation blocks main-checkout edits [coding-agent-09].
- **Human approval → ONE veto, warn→commit, device-evidence square, mute-to-commit.** Hooks bind even under bypass [anthropic-20][sec-anthropic-04]; the loop pauses between tool selection and invocation [canon-12f-01]; unparseable approval predicates deny [sec-openai-02]; risk tiers and retry thresholds escalate [openai-05][openai-guide-02]; plans are screened before execution and irreversible writes wait [canon-huyen-01]; approval fatigue is countered by risk-tiered thresholds, and a burst of requests pauses the session [owasp-04]; confirm before state change, watch mode on sensitive portals, GET-only research [sec-openai-04]; written risk tolerances and a named-owner kill switch [nist-01]; a policy service screens each invocation [industry-13].
- **Data egress → egress gate + governed trace + tenant namespace.** All traffic through a proxy the agent cannot reconfigure, credentials attached outside the sandbox, telemetry under an agent identity distinct from the operator [sec-anthropic-08]; spans keyed by tenant with sensitive capture off [openai-09].

## 11. Distillation

**Pattern.** Successful trajectories persist under durable step ids [industry-15]; reflections that cite evidence records are written on an importance-triggered schedule, not every turn [academic-genagents-02]; delegation prompts are held as signatures plus demonstrations selected from proof-gate-passing traces per model [academic-dspy-01].

**Template.** A SKILL.md with executable scripts for deterministic steps [anthropic-23], under 500 lines with one-level references and third-person triggers [anthropic-24]; for Codex, a front-loaded trigger line and one job [openai-22]; capabilities stored as runnable code with a description embedding [academic-voyager-01]; tool descriptions rewritten from transcripts [anthropic-13]; a pruned CLAUDE.md with workflows moved into skills [coding-agent-05][claudecode-02]; subagent definitions versioned in git [anthropic-19].

**Proof.** Three gap-exposing scenarios against a no-skill baseline [anthropic-24]; A/B on held-out tasks [anthropic-13]; pass^k on a regression set built from real failed delegations, with transcripts read [coding-agent-22][langsmith-01][anthropic-evals-01].

**Graduate.** Capability evals near 100% move into the regression suite [anthropic-evals-03]; new versions roll out beside the old [anthropic-multi-04]; the next capability is chosen from current state plus success and failure history, with bounded retries [academic-voyager-03]; imported skills stay quarantined behind the egress gate until scripts and network calls are audited [anthropic-24]; steps route to local executors only while the proof gate still passes at the baseline rate [openai-01].

## 12. Source index

Note: the claim set contains id collisions. Ids `anthropic-01..08` and `openai-01..04` exist in both the anthropic/openai-codex clusters and the security-governance cluster with different content. This document cites the security-governance versions with a `sec-` prefix; unprefixed ids refer to the anthropic and openai-codex clusters.

**Anthropic**
- anthropic-01, anthropic-02, anthropic-03 — Building effective agents, Anthropic, https://www.anthropic.com/engineering/building-effective-agents
- anthropic-04, anthropic-05, anthropic-06 — Effective context engineering for AI agents, Anthropic, https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- anthropic-07, anthropic-09, anthropic-10 — How we built our multi-agent research system, Anthropic, https://www.anthropic.com/engineering/multi-agent-research-system
- anthropic-11, anthropic-12, anthropic-13 — Writing effective tools for agents — with agents, Anthropic, https://www.anthropic.com/engineering/writing-tools-for-agents
- anthropic-14 — Define tools (Tool use), Anthropic, https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
- anthropic-15, anthropic-16, anthropic-17, anthropic-18 — Best practices for Claude Code, Anthropic, https://code.claude.com/docs/en/best-practices
- anthropic-19 — Create custom subagents, Anthropic, https://code.claude.com/docs/en/sub-agents
- anthropic-20 — Automate actions with hooks, Anthropic, https://code.claude.com/docs/en/hooks-guide
- anthropic-21, anthropic-22 — Prompting best practices (Claude 4 family and later), Anthropic, https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- anthropic-23 — Equipping agents for the real world with Agent Skills, Anthropic, https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
- anthropic-24 — Skill authoring best practices, Anthropic, https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices
- anthropic-25 — MCP architecture overview, Model Context Protocol, https://modelcontextprotocol.io/docs/learn/architecture
- anthropic-26 — Computer use tool, Anthropic, https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
- anthropic-27 — Security (Claude Code), Anthropic, https://code.claude.com/docs/en/security
- anthropic-28 — Building agents with the Claude Agent SDK, Anthropic, https://claude.com/blog/building-agents-with-the-claude-agent-sdk

**OpenAI / Codex**
- openai-01, openai-03, openai-04, openai-05 — A practical guide to building agents, OpenAI, https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf
- openai-06 — OpenAI Agents SDK — Guardrails, OpenAI, https://openai.github.io/openai-agents-python/guardrails/
- openai-07 — OpenAI Agents SDK — Orchestrating multiple agents, OpenAI, https://openai.github.io/openai-agents-python/multi_agent/
- openai-08 — OpenAI Agents SDK — Running agents, OpenAI, https://openai.github.io/openai-agents-python/running_agents/
- openai-09 — OpenAI Agents SDK — Tracing, OpenAI, https://openai.github.io/openai-agents-python/tracing/
- openai-10 — Function calling — OpenAI API docs, OpenAI, https://developers.openai.com/api/docs/guides/function-calling
- openai-11 — Reasoning best practices — OpenAI API docs, OpenAI, https://developers.openai.com/api/docs/guides/reasoning-best-practices
- openai-12, openai-13 — GPT-5 prompting guide — OpenAI Cookbook, OpenAI, https://developers.openai.com/cookbook/examples/gpt-5/gpt-5_prompting_guide
- openai-14, openai-15 — Codex Prompting Guide — OpenAI Cookbook, OpenAI, https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide
- openai-16 — AGENTS.md — Codex docs, OpenAI, https://learn.chatgpt.com/docs/agent-configuration/agents-md
- openai-17 — How OpenAI uses Codex, OpenAI, https://cdn.openai.com/pdf/6a2631dc-783e-479b-b1a4-af0cfbd38630/how-openai-uses-codex.pdf
- openai-18 — Prompting — Codex docs, OpenAI, https://learn.chatgpt.com/docs/prompting
- openai-19 — Subagents — Codex docs, OpenAI, https://learn.chatgpt.com/docs/agent-configuration/subagents
- openai-20 — Non-interactive mode — Codex docs, OpenAI, https://learn.chatgpt.com/docs/non-interactive-mode
- openai-21 — Agent approvals and security — Codex docs, OpenAI, https://learn.chatgpt.com/docs/agent-approvals-security
- openai-22 — Build skills — Codex docs, OpenAI, https://learn.chatgpt.com/docs/build-skills
- openai-23 — Using PLANS.md for multi-hour problem solving — OpenAI Cookbook, OpenAI, https://developers.openai.com/cookbook/articles/codex_exec_plans
- openai-24 — Evaluation best practices — OpenAI API docs, OpenAI, https://developers.openai.com/api/docs/guides/evaluation-best-practices

**Academic**
- academic-react-01, academic-react-02 — ReAct: Synergizing Reasoning and Acting in Language Models, Princeton / Google Research, https://arxiv.org/abs/2210.03629
- academic-reflexion-01, academic-reflexion-02, academic-reflexion-03 — Reflexion: Language Agents with Verbal Reinforcement Learning, Northeastern / MIT / Princeton, https://arxiv.org/abs/2303.11366
- academic-tot-02 — Tree of Thoughts, Princeton / Google DeepMind, https://arxiv.org/abs/2305.10601
- academic-genagents-01, academic-genagents-02 — Generative Agents: Interactive Simulacra of Human Behavior, Stanford / Google Research, https://arxiv.org/abs/2304.03442
- academic-voyager-01, academic-voyager-02, academic-voyager-03 — Voyager: An Open-Ended Embodied Agent with Large Language Models, NVIDIA / Caltech / UT Austin / Stanford, https://arxiv.org/abs/2305.16291
- academic-sweagent-01, academic-sweagent-02 — SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering, Princeton / Stanford, https://arxiv.org/abs/2405.15793
- academic-swebench-01, academic-swebench-02 — SWE-bench: Can Language Models Resolve Real-World GitHub Issues?, Princeton / University of Chicago, https://arxiv.org/abs/2310.06770
- academic-gorilla-01 — Gorilla: Large Language Model Connected with Massive APIs, UC Berkeley / Microsoft Research, https://arxiv.org/abs/2305.15334
- academic-webarena-01 — WebArena: A Realistic Web Environment for Building Autonomous Agents, Carnegie Mellon University, https://arxiv.org/abs/2307.13854
- academic-dspy-01 — DSPy: Compiling Declarative Language Model Calls into Self-Improving Pipelines, Stanford, https://arxiv.org/abs/2310.03714
- academic-taubench-01, academic-taubench-02 — τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains, Sierra, https://arxiv.org/abs/2406.12045
- academic-compound-01 — The shift from models to compound AI systems, UC Berkeley BAIR (repost on AIhub), https://aihub.org/2024/03/15/the-shift-from-models-to-compound-ai-systems/

**Practitioners**
- canon-weng-01, canon-weng-02 — LLM Powered Autonomous Agents, Lil'Log (Lilian Weng), https://lilianweng.github.io/posts/2023-06-23-agent/
- canon-ng-01 — Agentic Design Patterns Part 1, DeepLearning.AI (Andrew Ng), https://www.deeplearning.ai/the-batch/how-agents-can-improve-llm-performance/
- canon-ng-02 — Agentic Design Patterns Part 2: Reflection, DeepLearning.AI (Andrew Ng), https://www.deeplearning.ai/the-batch/agentic-design-patterns-part-2-reflection
- canon-ng-03 — Agentic Design Patterns Part 5: Multi-Agent Collaboration, DeepLearning.AI (Andrew Ng), https://www.deeplearning.ai/the-batch/agentic-design-patterns-part-5-multi-agent-collaboration
- canon-12f-01 — 12-Factor Agents — Factor 8: Own your control flow, HumanLayer, https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-08-own-your-control-flow.md
- canon-12f-02 — 12-Factor Agents — Factor 10: Small, focused agents, HumanLayer, https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-10-small-focused-agents.md
- canon-12f-03 — 12-Factor Agents — Factor 9: Compact errors into context window, HumanLayer, https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-09-compact-errors.md
- canon-manus-01, canon-manus-02, canon-manus-03, canon-manus-04 — Context Engineering for AI Agents: Lessons from Building Manus, Manus (non-US, canonical origin), https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus
- canon-cognition-01, canon-cognition-02 — Don't Build Multi-Agents, Cognition, https://cognition.com/blog/dont-build-multi-agents
- canon-cognition-03 — Devin's 2025 Performance Review, Cognition, https://cognition.com/blog/devin-annual-performance-review-2025
- canon-langchain-01 — Context Engineering for Agents, LangChain, https://www.langchain.com/blog/context-engineering-for-agents
- canon-huyen-01, canon-huyen-02, canon-huyen-03 — Agents, Chip Huyen, https://huyenchip.com/2025/01/07/agents.html
- canon-braintrust-01 — What is agent evaluation?, Braintrust, https://www.braintrust.dev/articles/agent-evaluation

**Industry systems**
- industry-01, industry-02 — Magentic-One, Microsoft Research, https://www.microsoft.com/en-us/research/articles/magentic-one-a-generalist-multi-agent-system-for-solving-complex-tasks/
- industry-03 — AutoGen v0.4, Microsoft Research, https://www.microsoft.com/en-us/research/blog/autogen-v0-4-reimagining-the-foundation-of-agentic-ai-for-scale-extensibility-and-robustness/
- industry-04 — Handoffs — AutoGen Core design patterns, Microsoft, https://microsoft.github.io/autogen/stable/user-guide/core-user-guide/design-patterns/handoffs.html
- industry-05 — Agents — Agent Development Kit, Google, https://adk.dev/agents/
- industry-06 — Simple agents (LLM agents) — ADK, Google, https://adk.dev/agents/llm-agents/
- industry-07 — Workflow patterns — ADK, Google, https://adk.dev/workflows/patterns/
- industry-08 — Key Concepts — Agent2Agent (A2A) Protocol, Google / Linux Foundation, https://a2a-protocol.org/latest/topics/key-concepts/
- industry-09 — A2A and MCP — Agent2Agent Protocol, Google / Linux Foundation, https://a2a-protocol.org/latest/topics/a2a-and-mcp/
- industry-10 — How Amazon Bedrock Agents works, AWS, https://docs.aws.amazon.com/bedrock/latest/userguide/agents-how.html
- industry-12 — Best practices for building robust generative AI applications with Amazon Bedrock Agents – Part 2, AWS, https://aws.amazon.com/blogs/machine-learning/best-practices-for-building-robust-generative-ai-applications-with-amazon-bedrock-agents-part-2/
- industry-13 — What is Amazon Bedrock AgentCore?, AWS, https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/what-is-bedrock-agentcore.html
- industry-15 — Mastering Agentic Techniques: AI Agent Evaluation, NVIDIA, https://developer.nvidia.com/blog/mastering-agentic-techniques-ai-agent-evaluation/
- industry-16 — Tools — MCP Specification 2025-06-18, Model Context Protocol, https://modelcontextprotocol.io/specification/2025-06-18/server/tools
- industry-17 — Security Best Practices — MCP Specification, Model Context Protocol, https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices
- industry-18 — Client Best Practices — MCP, Model Context Protocol, https://modelcontextprotocol.io/docs/2026-07-28/develop/clients/client-best-practices

**Security and governance**
- owasp-01, owasp-02 — LLM01:2025 Prompt Injection, OWASP Gen AI Security Project, https://genai.owasp.org/llmrisk/llm01-prompt-injection/
- owasp-03 — LLM06:2025 Excessive Agency, OWASP Gen AI Security Project, https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
- owasp-04, owasp-05 — Agentic AI – Threats and Mitigations, OWASP Agentic Security Initiative, https://genai.owasp.org/resource/agentic-ai-threats-and-mitigations/
- owasp-06 — OWASP Top 10 for Agentic Applications, OWASP Gen AI Security Project, https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/
- nist-01 — AI Risk Management Framework 1.0 – Core, NIST, https://airc.nist.gov/airmf-resources/airmf/5-sec-core/
- sec-anthropic-01 — Beyond permission prompts: making Claude Code more secure and autonomous, Anthropic, https://www.anthropic.com/engineering/claude-code-sandboxing
- sec-anthropic-02 — Configure the sandboxed Bash tool, Anthropic, https://code.claude.com/docs/en/sandboxing
- sec-anthropic-04 — Configure permissions – Claude Agent SDK, Anthropic, https://code.claude.com/docs/en/agent-sdk/permissions
- sec-anthropic-06 — Piloting Claude for Chrome, Anthropic, https://claude.com/blog/claude-for-chrome
- sec-anthropic-07, sec-anthropic-08 — Zero risk isn't the job: a CISO's guide to agentic AI, Anthropic (Jason Clinton), https://claude.com/blog/ciso-guide-to-agentic-ai
- mcp-01 — MCP Specification 2025-11-25 – Tools, Model Context Protocol, https://modelcontextprotocol.io/specification/2025-11-25/server/tools
- mcp-02 — MCP Specification 2025-11-25 – Security Best Practices, Model Context Protocol, https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices
- sec-openai-02 — Human in the loop – OpenAI Agents SDK, OpenAI, https://openai.github.io/openai-agents-python/human_in_the_loop/
- sec-openai-04 — ChatGPT Agent System Card, OpenAI, https://cdn.openai.com/pdf/839e66fc-602c-48bf-81d3-b21eacc3459d/chatgpt_agent_system_card.pdf
- meta-01 — Agents Rule of Two: A Practical Approach to AI Agent Security, Meta AI, https://ai.meta.com/blog/practical-ai-agent-security/

**Evals and reliability**
- anthropic-evals-01, anthropic-evals-02, anthropic-evals-03, anthropic-evals-04, anthropic-evals-05 — Demystifying evals for AI agents, Anthropic, https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- anthropic-tests-01 — Develop test cases, Anthropic, https://platform.claude.com/docs/en/docs/test-and-evaluate/develop-tests
- anthropic-multi-01, anthropic-multi-02, anthropic-multi-04 — How we built our multi-agent research system, Anthropic, https://www.anthropic.com/engineering/multi-agent-research-system
- openai-guide-01, openai-guide-02 — A practical guide to building agents, OpenAI, https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf
- openai-evals-02 — Evaluation best practices, OpenAI, https://developers.openai.com/api/docs/guides/evaluation-best-practices
- openai-model-01 — Model selection, OpenAI, https://developers.openai.com/api/docs/guides/model-selection
- openai-latency-01 — Latency optimization, OpenAI, https://developers.openai.com/api/docs/guides/latency-optimization
- swebench-01 — Introducing SWE-bench Verified, OpenAI, https://openai.com/index/introducing-swe-bench-verified/
- bfcl-01 — Berkeley Function Calling Leaderboard, UC Berkeley, https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard.html
- bfcl-02 — BFCL V3: Multi-Turn & Multi-Step Function Calling, UC Berkeley, https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html
- langsmith-01 — LangSmith Evaluation, LangChain, https://docs.langchain.com/langsmith/evaluation
- routellm-01 — RouteLLM: An Open-Source Framework for Cost-Effective LLM Routing, LMSYS / UC Berkeley, https://lmsys.org/blog/2024-07-01-routellm/
- anthropic-cache-01 — Prompt caching, Anthropic, https://platform.claude.com/docs/en/docs/build-with-claude/prompt-caching
- anthropic-effort-01 — Effort, Anthropic, https://platform.claude.com/docs/en/build-with-claude/effort
- anthropic-batch-01 — Batch processing, Anthropic, https://platform.claude.com/docs/en/build-with-claude/batch-processing
- anthropic-tools-01 — Writing effective tools for agents, with agents, Anthropic, https://www.anthropic.com/engineering/writing-tools-for-agents
- claudecode-01, claudecode-03 — Best practices for Claude Code, Anthropic, https://code.claude.com/docs/en/best-practices
- claudecode-02 — Manage costs effectively, Anthropic, https://code.claude.com/docs/en/costs

**Coding agents**
- coding-agent-01, coding-agent-02, coding-agent-03, coding-agent-04, coding-agent-08 — Best practices for Claude Code, Anthropic, https://code.claude.com/docs/en/best-practices
- coding-agent-05, coding-agent-06 — How Claude remembers your project (CLAUDE.md), Anthropic, https://code.claude.com/docs/en/memory
- coding-agent-07 — Run Claude Code programmatically, Anthropic, https://code.claude.com/docs/en/headless
- coding-agent-09 — Run parallel sessions with worktrees, Anthropic, https://code.claude.com/docs/en/worktrees
- coding-agent-10 — Custom instructions with AGENTS.md, OpenAI, https://learn.chatgpt.com/docs/agent-configuration/agents-md
- coding-agent-11 — AGENTS.md, Agentic AI Foundation (Linux Foundation), https://agents.md/
- coding-agent-12 — Codex best practices, OpenAI, https://learn.chatgpt.com/guides/best-practices
- coding-agent-13 — Codex Prompting Guide (GPT-5 cookbook), OpenAI, https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide
- coding-agent-14 — Run long horizon tasks with Codex, OpenAI, https://developers.openai.com/blog/run-long-horizon-tasks-with-codex
- coding-agent-15 — Effective harnesses for long-running agents, Anthropic, https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- coding-agent-16 — SWE-agent, Princeton, https://arxiv.org/abs/2405.15793
- coding-agent-17 — OpenHands: An Open Platform for AI Software Developers as Generalist Agents, UIUC / All Hands AI, https://arxiv.org/abs/2407.16741
- coding-agent-18 — Don't Build Multi-Agents, Cognition AI, https://cognition.com/blog/dont-build-multi-agents
- coding-agent-19 — Scaling long-running autonomous coding, Cursor, https://cursor.com/blog/scaling-agents
- coding-agent-20 — Best practices for coding with agents, Cursor, https://cursor.com/blog/agent-best-practices
- coding-agent-21 — When to use Devin, Cognition AI, https://docs.devin.ai/essential-guidelines/when-to-use-devin
- coding-agent-22 — Demystifying evals for AI agents, Anthropic, https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
