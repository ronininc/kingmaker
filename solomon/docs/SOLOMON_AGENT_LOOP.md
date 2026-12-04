# Solomon agent loop (control surface, WP2)

The agent loop is the goal-aware, catalog-driven **observe → plan → gate → act → verify** loop behind every
device / app / MCP request that the control surface owns. It does not execute anything by itself. Every tool call
goes through the WP1 authority: the EffectModel classifies it, the ActionBroker decides, and only the ToolGate calls
`provider.execute`. The loop never says "Done" for a step it could not observe landing, and says "Done" only when the
run COMPLETED: a run that stops early (FAILED, NEEDS_INFO, awaiting confirmation) reports its progress plainly.

Code: `server/src/runtime/control-surface/agent/` (+ `server/src/routes/agent.ts`). Contract: `control-surface/contracts.ts` (cs-v2, frozen).

## Who owns an utterance: `AgentLoop.claims()`

`claims({utterance, regexRoute})` is deterministic and does not use a model. It returns true only if all three hold:

1. **The route gate passes.** `regexRoute` is one of null, `unknown`, `question`, `conversation`, `project` or `guarded-mutation`. `guarded-mutation` counts only when the utterance has no money word (pay, transfer, wire, buy, purchase, invoice payment). Money stays on its guarded lane, and money is PROHIBITED (FD-3).
2. **It is not a question or an info request.** Wh-questions and aux-inverted questions ("is Notes open", "do you know…") are not tasks unless they carry a polite-imperative prefix ("can you open…"). Info requests (look up, search for, what is, tell me about, research, explain) go to Solomon's research and answer lanes.
3. **It has an action signal.** Any one of these counts:
   - a grammar hit (core frames plus `provider.grammar`);
   - an imperative verb;
   - a mention of an enabled MCP server or MCP tool name.

   Imperative verbs come from these sources:
   - `BASE_IMPERATIVE_VERBS` (about 120, with no app names);
   - phrasal verbs such as "zoom in" and "back up";
   - "create/make/take a <note|folder|screenshot|…>";
   - verbs an enabled tool declares.

Content-engine verbs are deliberately **not** task verbs: write, build, generate, design, draw, summarize, translate and similar. So "write me a poem" and "build me a website" stay with Solomon's engines.

Known hand-off: today's legacy regex router labels some device imperatives as `research`, `connector` or `crm`, for example "navigate to example.com" and "email the report to Bob". By spec the route gate defers those to that lane. `tests/agent-claims-corpus` pins this list (`LEGACY_LANE_OWNED`) so any change to the hand-off is explicit.

## Planner order

1. **Grammar** (`grammar-planner.ts`) runs first. It combines deterministic core frames with every provider's `grammar()`.
   - A call is emitted only if its tool is in the planner view (enabled, not PROHIBITED) **and** its arguments validate against the tool's input schema, meaning every required argument is bound from the utterance.
   - `open|launch|start <app>` resolves the app through the AppDirectory, with a confident match (score ≥ 0.75, at most 5 words).
   - A provider's `grammar()` may emit only its **own** tools (by catalog owner), and every string argument must appear in the utterance, be a schema enum value, or be a strictly shaped derived date/time (for example `T18:00`). Anything else is not a direct command and is left to the planner model, which proposes it.
   - An explicit URL or domain.tld (including the spoken form "example dot com") goes to `browser.open_url`. A bare word never becomes a URL.
   - Multi-step utterances are split on "and then", "then" or "and" only when every segment parses. An app opened earlier in the utterance carries over to a later click or type step.
2. **Local planner model** (`llm-planner.ts`) runs only if one is available and the principal may propose. It picks one next action with JSON-schema-constrained output. The prompt sections are, in order:
   - SYSTEM RULES;
   - OPERATOR REQUEST;
   - ACTIVE GOALS;
   - TOOLS (the top 8 cards);
   - STEPS SO FAR;
   - OBSERVATION.

   The output is validated before use:
   - `toolId` must be in the top-k enum;
   - the arguments are checked against the tool's input schema.

   One repair prompt carries the validator errors. For a third-party (MCP) tool those errors quote its property names and enum values, so they are fenced like its card; for a native tool, an argument name the model invented is reduced to identifier characters. After that the loop returns NEEDS_INFO, naming the first missing required field. For a third-party tool the spoken question contains no MCP-authored words: the tool is "that tool from <provider>" (the owner-configured server id, never the MCP-chosen title or tool id), and the field is named only when every one of its at most three words is on a closed allowlist of ordinary field words (so never a PIN, password or card number); otherwise Solomon asks for "a required detail".
3. **Retrieval top-1** (`retrieval.ts`) uses BM25F with these weights and boosts:
   - name ×3, verb ×1.5, keywords and description ×1;
   - ×2 when the utterance mentions the tool's app or provider;
   - ×1.2 for goal keywords.

   Retrieval is accepted only if all of these hold:
   - the score is at least 6;
   - the hit is on the tool's name or verbs;
   - the tool has **no** required arguments.
4. **NO_TOOL.** The loop records a neutral capability-gap signal: `recordUnsatisfiedCapabilityRequest({capability: 'tool:<verb>:<generic noun>', surface: 'agent'})`. The signal never contains names or message text, and it is recorded only for a principal who can authorize. The loop then says: "I don't have a tool for that yet — I've noted it as a capability gap."

## Each step

The loop handles every step in this order:

1. The untrusted-argument taint check.
2. `EffectModel.classify` (which may only raise the tier).
3. `ActionBroker.propose({origin: 'agent', plannerSource, runId, untrustedInputsUsed})`.

Then it acts on the broker's decision:

- **AUTO_APPROVED**:
  - the loop observes the provider before the call;
  - it calls `ToolGate.execute(approvalId)`;
  - it observes again after the call;
  - it verifies the step (below) and continues.

  The loop observes only for a principal who can authorize, because the screen is private data.
- **PROPOSED**:
  - the run is parked in the in-memory run store, which keeps it for 10 minutes;
  - the loop returns AWAITING_CONFIRMATION with the broker's spoken line.

  After the owner's yes, the broker calls the `'agent'` continuation. It checks that the run and the proposal match, executes the bound call **exactly once**, verifies it, and then continues the plan. Later steps are proposed on behalf of the **original** requester, because the yes approved exactly one call.
- **NEEDS_OWNER / REFUSED**: the loop speaks the broker's line and stops.

**Verification** (`verifier.ts`). A step counts as landed only if one of these holds:

- **VERIFIED**: the provider's observation says `verified`, or the call's `expect` text newly appears after the call (it was absent before).
- **UI_OBSERVED**: the state hash changed **and** the target label is present after the call.

Otherwise the step is **UNVERIFIED**, and the reply is "I did X, but I couldn't confirm it landed." After a verified step that serves a goal, the loop calls `goals.recordOutcome(servesGoalId, 'advanced')`.

## Prompt-injection defences (`untrusted.ts`)

- **Fencing.** All third-party text is wrapped in `<untrusted source="…">` fences. This covers AX/OCR/screen text, web pages and MCP results, and for an MCP tool card its title, schema property names, enum values and description (only the tool id and tier stay outside the fence). Fence markers inside the text are neutralised.
- **Observation handling.** The latest observation goes through `runToolResultRails` and `markUntrusted`, and is clamped to 2000 characters. A BLOCKed observation is withheld from the prompt.
- **Taint rules.** An argument is tainted when any of these holds:
  - it is a string of 4 or more characters that is absent from the utterance and goals but present in an observation of this run. Every `observe()` result and every execute result (except a first-party goals/system one) counts as untrusted, whatever the provider's `untrusted` flag says;
  - it **overlaps** an observation of this run. Each leaf string, and all leaves joined together (so a value chunked across array members or keys, such as `['zeb','ra ','lan','ter']`, is judged whole), is reduced to its content words: stopwords and every word of the utterance and goals are removed and the rest is concatenated. The observation is reduced the same way. Overlap is order-insensitive. The argument is tainted by any of these: a run of 8 or more content characters found in both; one observed content word of 5+ characters; 2 or more distinct observed content words of 3+ characters, in any order and with any filler between them; a 4+ character token that contains a digit and appears as a token in an observation; or a number of 3+ digits whose digits, in any order, match an observed number (a PIN, a CVV, a reversed code). Leaves that are pieces of one observed word or number also taint, in any order (`['nt','hu','er']` rebuilds `hunter`, `['21','48']` rebuilds `4821`), and the joined leaves also get the whole-value containment check. The same pieces split inside ONE string also taint: a run of 2 or more consecutive words, each a piece of one observed word or number, that together hold all its characters in any order (`'hu nt er'`, `'h-u-n-t-e-r'`, `'pin 48-21'`, `'4 8 2 1'`). A labelled secret on screen (`Password: bird`, `PIN = …`, `Recovery phrase: …`) makes each word of its value (3+ characters) taint on its own, below the 5-character single-word threshold. So wrapping, reordering, interleaving or chunking observed text does not launder it. The trade-off is deliberate: an ordinary 5+ letter word, or two shorter words, on the screen but not said by the owner also taint (a tainted READ is refused; a tainted YELLOW becomes RED and is proposed with a citation). Lexical taint cannot catch a paraphrase, translation or encoding of observed text;
  - it is a URL, email address or phone number that is not, token for token, one stated in the utterance or goals. The comparison is equality of extracted tokens, never substring containment, so `le.com` is not `google.com` and `ob@acme.com` is not `bob@acme.com`. URLs are found by parsing, not by a fixed `https://` or TLD-list pattern: lenient forms that WHATWG URL and `fetch` accept (`https:evil.ru`, `https:/evil.ru`, `https:\evil.ru`, `//evil.ru`), leading C0 controls (which the WHATWG parser strips, so `\u0001https://evil.ru` is fetchable), and any bare host the parser accepts with a real hostname all count: punycode or IDN hosts, homographs, a trailing-dot FQDN, `。` as a dot, shorthand IPv4 with a path or port (`10.1/?d=…`) and `localhost`. Both sides are compared as canonical host + path + query keys, so `example.com` and `https:example.com/` are the same URL.
  - it contains a hidden character (a C0 control other than tab/CR/LF, DEL, a C1 control, a soft hyphen, a zero-width or bidi mark, a word joiner or a BOM). No spoken instruction contains one, so it is tainted outright.
- **Effect of a taint.** A tainted call is sent with `argsFromUntrusted` to the EffectModel, which makes a YELLOW call RED. It also carries `untrustedInputsUsed: true` to the broker, so it is never a direct command.
- **Spoken citation.** The spoken summary cites the source, for example: "Note: the address came from the screen, not from you."
- **Spoken third-party words.** A third-party (MCP) tool is spoken as "a tool from <provider>" in proposal summaries and progress lines. Its MCP-chosen title and tool id are never spoken, and a schema key is spoken only when it passes the same field-word allowlist as the NEEDS_INFO question (argument values stay quoted).
- **Questions.** The planner's `ask_user` question is steerable by everything it read, so Solomon voices it only when it asks for no secret (PIN, password, passcode, recovery phrase, verification or texted code, card or account number, and similar) and it passes the same taint test as an argument, against this run's observations and the third-party tool cards the planner was shown. Otherwise Solomon says a neutral line that quotes none of it. A third-party tool's own NEEDS_INFO question is never voiced; a native tool's gets the same check. The same holds for NEEDS_DISAMBIGUATION: a third-party tool's candidate labels are never quoted (Solomon asks which one the owner means, in their own words), and a native tool's labels are quoted only when none of them asks for a secret or carries hidden characters.
- **Tainted READs.** Under the contract the EffectModel raises only a YELLOW call, so a tainted READ stays READ, and broker rule C1(4) would auto-approve a public READ. A network READ with a screen-sourced URL is an exfiltration channel, so the loop refuses a tainted READ **before** proposing it (no approval is minted).
- **Defence in depth.** An AUTO approval for a tainted call of any tier (for example a future graduated AUTO) is refused by the loop itself. The minted approval is closed with `markOutcome(FAILED, 'agent_refused_untrusted')`.
- **Audit.** Every untrusted-argument refusal writes a `control_surface.agent_refused_untrusted` audit event with the tool id, args hash, tier, and tainted argument keys and kinds. It never includes the raw values.

## Budgets and stops

Each run has these limits:

- **Steps**: at most 6. Proposed steps count toward the limit.
- **Active time**: at most 90 s. Waiting for the owner's confirmation does not count.
- **Planner-model calls**: at most 4 per run (a repair counts as one). Each call is bounded by min(12 s, remaining active time). The loop races the call against that deadline and the disarm signal, so queueing for the heavy slot cannot stretch it, and a disarm aborts it immediately. A late answer is dropped.

The run also stops in these cases:

- **Repeated call**: the same call (the same `argsHash`) is about to run twice.
- **Stand-down**: `arming.changed` fires with `armed: false`. The run is aborted, and nothing further is executed.
- **Disarmed at start**: the tenant is disarmed when the turn begins. The result is DISARMED.

Each state change publishes a `run.updated` event. The event carries the runId, status, tool id, tier, verified flag and the utterance's sha256, and never the raw utterance.

## Honest labels

Each surface uses one of these labels:

- **Planner**: the model name, `degraded` (only the general `SOLOMON_OLLAMA_MODEL` is installed), or `grammar only`.
- **Outcome**: VERIFIED, UI_OBSERVED or UNVERIFIED.
- **Missing authority** (broker, gate, effect or catalog not registered): "Device control isn't available in this build."

## Planner model and the 8 GB budget (`planner-model.ts`)

`available()` calls `GET {SOLOMON_OLLAMA_ENDPOINT}/api/tags` with a 2 s deadline and caches the result for 15 s in production. It then chooses the model in this order:

1. `SOLOMON_AGENT_PLANNER_MODEL`, if it is installed. If the pinned model is not installed, this is reported and nothing is substituted.
2. The first installed model from this list:
   - `qwen2.5:1.5b-instruct`;
   - `qwen2.5:3b-instruct`;
   - `granite3.1-dense:2b`;
   - `llama3.2:3b`;
   - `qwen2.5:1.5b`;
   - `qwen2.5:3b`.
3. `SOLOMON_OLLAMA_MODEL`, labelled degraded.
4. None: grammar only.

The 8 GB budget holds for these reasons:

- **Model size.** One planner model of 1.5B–3B parameters at q4 needs about 1.1–2 GB.
- **Shared heavy slot.** `generate()` goes through `runOllamaStructuredGeneration(priority: 'live')`, which already holds the shared heavy slot and the live inference lane. The planner never co-resides with a render. Keep `OLLAMA_MAX_LOADED_MODELS=1`.
- **No new resident process.** The catalog, loop and run store are in-process. The run store is capped at 500 runs with a 10-minute TTL.
- **No automatic downloads.** `POST /api/agent/planner-model/pull {model}` is the only pull path. It needs an operator_typed principal and accepts only allow-listed small models. Progress is streamed as Server-Sent Events.

## HTTP: `/api/agent`

Tenant: `requireBoundTenantIdFromRequest`. There is no guest tenant.

| Method | Path | Notes |
|---|---|---|
| GET | `/status` | `{plannerModel, degraded, plannerLabel, providers[], toolCount}` |
| GET | `/tools` | Every tool, including disabled and PROHIBITED ones (flagged `hiddenFromPlanner`). MCP descriptions are flagged untrusted. |
| GET | `/runs/:runId` | Tenant-scoped. Shows a hash and a masked preview of at most 80 characters, never the raw utterance. |
| POST | `/tools/:toolId/enable` or `/disable` | Needs operator_typed (`requireOperatorTyped`; 503 if no verifier is registered). Writes `cs_tool_overrides`, is audited, publishes `catalog.changed`, and **never changes a tier**. |
| POST | `/planner-model/pull` | Needs operator_typed. SSE `progress` events, then `done` or `error`. Audited at start and end. |

## Catalog (`catalog.ts`)

- **Composition.** The catalog is the union of every registered provider's `listTools()`, cached for 5 s per tenant. A provider that throws, or does not answer within 4 s, is dropped and logged.
- **Hidden tools.** PROHIBITED and disabled tools are hidden from planners. `get()` still describes them, so the ToolGate can refuse them.
- **ID rules.** An MCP provider may publish only under `mcp:<serverId>:`, so it cannot shadow a built-in id. Otherwise the first registered provider wins a collision.
- **Overrides.** `cs_tool_overrides(tenant_id, tool_id, enabled)` is created lazily. If the overrides cannot be read, every tool is treated as disabled (fail closed). An override can only **narrow**: effective = provider.enabled AND (override, or true when there is none). A tool that its provider reports disabled stays disabled, for example an MCP tool not yet reviewed or marked for re-review, or mac/browser control that is off in settings. `POST /tools/:id/enable` answers 409 `provider_disabled` for such a tool and says where to enable it.
- **Invalidation.** `catalog.changed` invalidates the tenant's cache.

## Founder decisions this package relies on

- **FD-2.** Owner GREEN grammar commands are their own approval. The broker applies this; `SOLOMON_CS_DIRECT_COMMAND_APPROVAL=0` switches to doctrine-strict mode. The loop marks grammar calls `plannerSource: 'grammar'` and never marks LLM or retrieval calls as grammar.
- **FD-3.** Money stays PROHIBITED, and money words keep the guarded lane.

## Proofs

These suites are hermetic:

- **`tests/control-surface-agent`**:
  - A1–A10;
  - the /api/agent routes;
  - catalog, retrieval, taint, verifier and schema units.
- **`tests/agent-claims-corpus`**: at least 100 claimed and at least 60 not claimed.
- **`tests/agent-grammar-corpus`**: at least 60 exact positives and at least 100 nulls, including the 7 lens hijack probes.

Both corpora take a `--legacy` flag, which runs the same corpus against the pre-WP2 parsers. That run is the failing-first record.

## Known limits and what needs the Mac

- **Planner quality.** How well a 1.5B–3B planner chooses tools and arguments, and its latency on an 8 GB Mac, has not been measured here. The tests use a scripted planner.
- **Provider behaviour.** The real `observe()` / `verified` behaviour of the mac and browser providers (WP3) decides how often steps are VERIFIED versus UNVERIFIED. This can only be checked on real hardware.
- **Retrieval threshold.** The threshold (6) and the AppDirectory match score (0.75) are tuned against the hermetic catalog and AppDirectory. Re-check them against the real WP3 AppDirectory scale.
- **READ results are not spoken.** Results of READ tools are returned in `steps[].observation` for the UI (WP5 and WP8). The loop does not read screen text aloud.
