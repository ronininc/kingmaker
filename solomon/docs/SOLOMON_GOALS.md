# Solomon goals, reminders and the control-surface turn (WP5)

This document covers two things that ship together in work package WP5:

1. **The turn integration.** Every `POST /api/conversation/turn` is offered to the control surface
   first, under the principal (owner voice, typed operator, unverified voice, local process) who is
   actually on the turn.
2. **The goal model.** The owner's goals and reminders: captured by voice or in the Goals panel,
   stored per tenant and per user, audited, and offered to the agent loop as planning context.

## 1. The control-surface turn

### Who is on the turn

`routes/conversation.ts` resolves a principal right after it reads the turn mode, through the WP1
`PrincipalVerifier` (`CS_KEYS.principal`). The verifier hashes the **raw** `userText`, before
transcript correction, because the desktop attestation is bound to exactly what it posted. With no
verifier registered, the turn carries a `none` principal. That principal is enforced (and can
authorize nothing) whenever the desktop configured the attestation key or the nonce, or
`SOLOMON_CS_ENFORCE=1` is set.

The rest of the handler runs inside `runWithTurnPrincipal`. Every legacy commit point can therefore
ask `currentTurnPrincipal()` / `mayCommitLegacy()` who is speaking.

### The interceptor (`CS_KEYS.interceptor`)

Before any legacy lane reads the words (slot answers, production resume, delegation choices, the
conversation service's own yes-resolvers), the interceptor decides. It works in this order:

| Step | Utterance | What happens |
| --- | --- | --- |
| i | "Solomon, stand down" | Anyone disarms. The line spoken is "Standing down. Device control is off and nothing pending will run." |
| i | "arm yourself" | Only a principal that can authorize (owner voice or typed operator). Anyone else hears the NEEDS_OWNER line. |
| ii | A reply ("yes, go ahead", "confirm amber river", "cancel") with a broker proposal pending | `broker.resolveReply` resolves exactly one proposal. |
| ii | AFFIRM / CHALLENGE, no broker proposal, enforced, cannot authorize | Refused. Solomon says: "I heard a yes, but I couldn't verify it was your voice, so I didn't do anything. Say it again, or press Confirm on the screen." No legacy resolver ever sees it. |
| ii-b | The goal grammar binds a goal **write** (`goals.capture`, or a `goals.update` that changes status or priority) | Always a broker **proposal** with a read-back, never automatic: "Save this as a goal: “ship the beta”, this quarter? Say yes to save it, or "cancel"." Only the owner's yes stores it. Also reached by a negation-shaped goal statement with nothing pending ("my goal is to not drink soda"); because that summary itself contains a reply word, WP1's `sanitizeSummary` reads it back quoted inside its review line ("Here is the exact step I prepared for you to review, quoted word for word: “Save this as a goal: 'not drink soda'?”. Say yes to save it, or "cancel".") — the stored title is unchanged. A `goals.update` is resolved against the store (and its stored title read back) only for a requester that can authorize; a local program or unverified voice gets one fixed line ("Only my owner can change one of their goals. Nothing was changed.") whether or not a goal matches, and the store is not read. That holds end to end: an update that does not say "goal" ("mark acme as done") is left to the agent, but the goals provider's `grammar()` reads the ambient turn principal (the interceptor runs every turn inside `runWithTurnPrincipal`) and, for a requester that cannot authorize, maps the utterance without consulting the store — a review or update without the word "goal" is never bound, so a stored and an unknown goal give the same planner result (no existence oracle). A local program may still propose a capture (its own words, with the "A local program is asking me to:" prefix). |
| iii | The agent loop (WP2) claims it | `agent.runTurn` runs with the turn's principal. |
| iv | Anything else | The legacy path handles it, unchanged. |

A turn the control surface handled replies with the **control turn data** shape:

- `answerSource: 'route-engine'`;
- a verbatim answer contract of exactly the spoken line;
- `spokenResponse` set to that line;
- `dispatchExecuted` true only when a tool actually ran;
- `groundedResponsePacket: null`;
- `workflowRoute: 'control'`;
- `controlSurface: {kind, status, proposalId, runId, tier, verified, plannerSource, plannerModel}`.

With **no** control-surface services registered, the legacy turn path does not change. The
`tests/control-turn-integration` T7 case pins this byte for byte against a golden recorded from the
pre-WP5 base.

### Legacy commit points

These run only when `mayCommitLegacy(principal)` holds. That is always true with enforcement off,
and needs owner voice or a typed operator with enforcement on.

- production resume;
- slot answers that complete a stored task;
- delegation choices, and arming a delegation;
- pending intents and multi-step chain hops;
- the showcase / API-key hand-off / credential login / security scan / comms confirmations;
- arming a pending production for a later "go ahead".

A reply-shaped utterance aimed at a pending legacy intent from someone who may not commit is refused
out loud. The intent stays exactly as it was.

### The unverified-voice route policy

The policy applies when the principal is enforced, the turn is spoken, and the principal cannot
authorize. It covers the stranger, the TV, an echo, a too-short utterance, and the sidecar being down.

- **Allowed routes:** conversation, question, research, introspection, unknown. On these routes the
  palace recall, own-knowledge recall and retained interaction memory are all **off**. The owner's
  location grounding is off too. The turn is not learned from and is not filed into the owner's palace.
  (Founder memory has no recall on the turn path today, so there was nothing there to switch off.)
- **Private lanes on public routes stay closed.** This covers the signed-in Google page read, the
  opportunity map, the CRM-backed forecast, connector and GitHub reads, the external helper brain,
  and the build loop.
- **Every other route** is refused with: "I can only do that for my owner's verified voice. Type it,
  or enroll your voice in Settings." Those routes are crm, codegen, fabrication, connector, project,
  showcase, create, render, world, decision, evidence-recall and guarded-mutation.

The policy is voice-only, per the package spec. Text turns from a local process are governed by the
commit gates above and by WP1's local-process mutation guard. They are **not** refused private
**read** routes such as the CRM. This known limit is listed under section 4.

### Honest routing

- A laptop **imperative** is a task. Examples are "close the current tab", "organize my downloads
  folder" and "text Sarah that I'll be late". It routes to `unknown`, which is the route the agent
  claims, and never to `question`/`research`. This holds even when it says "today", "current" or
  "update". A domain navigation ("go to youtube.com") or a page zoom/scroll is a browser task, not a
  God's-Eye place.
- The three-word "substantive subject" fallback answers a **topic** ("the history of the
  transistor"). A reply to a proposal ("yes, go ahead") is not a topic, and neither is a declarative
  ("I want a pizza", "my goal this quarter is …"). An information-seeking declarative ("I'm looking
  for …", "I want to know …") still is.
- A semantic plan with confidence ≥ 0.8 may take the substantive-topic fallback. It may never take
  an interrogative or a precise lane, and it may never rescue an imperative into an informational
  lane.
- Unwired filesystem / settings / install mutations route to `unknown` **when an agent loop is
  registered**, because the agent proposes them through the broker. With no agent they stay
  default-denied (`guarded-mutation`). Money is always `guarded-mutation`.
- `LOAD_PROJECT` needs the noun project, program, workspace or repo. "open Notes" is not a project.
- The routing notice is written before anything is dispatched, so it never says "started". A request
  no lane handled says "No lane handled that yet — I've noted it as a capability gap." It also
  records a neutral gap signal: route plus a closed-vocabulary verb, never the operator's words.

### Recall and learning hygiene

- "remind me to|in|at|tomorrow …" is a reminder **request**, not a recall.
- Raw palace JSON (`solomon-mempalace-v1`) is never surfaced. Solomon uses the record's `verbatim`
  field, or drops the record. The live recall path drops held items whose relevance overlap with the
  question is below 0.3.
- A completed turn is recorded as `routing_outcome` at confidence **0.5** with `explicitSignal:
  null`. That value stays `PENDING_REVIEW`, because the learning boundary auto-accepts only at 0.8 or
  above. The learned voice intent trains only on outcomes whose `explicitSignal` is `confirmed` or
  `used`. A `corrected` outcome is a negative: it removes matching positives and vetoes that route
  for that request.

## 2. The goal model

### Store

The three tables are created lazily and keyed by tenant **and** user:

- `cs_goals`: goalId, title, detail, horizon, dueAt, metric, priority 1–5, status
  active|paused|done|dropped, parentGoalId, keywords, source {utteranceId, mode};
- `cs_goal_events`: append-only history per goal (created, updated, status changes, outcomes);
- `cs_reminders`: text, dueAt, status pending|fired|cancelled, optional goal link.

Every mutation commits in **one governed transaction** with its ledger row: `goal.captured`,
`goal.updated`, `goal.deleted`, `goal.outcome`, `reminder.created`, `reminder.cancelled`,
`reminder.fired` or `reminder.reopened`. If the ledger append fails, the change rolls back. Ledger
rows carry a sha256 of the text and a masked preview of at most 80 characters.

### Voice grammar (deterministic, no model)

A goal is captured only with an explicit marker:

- "my goal (this quarter) is (to) …" and "my top goal for the year is …";
- "one of my goals (this year) is …";
- "I want to <do something> **by <time>**";
- "this <period> I need to …";
- "add / set / create a goal (to) …" and "new goal: …".

"I want a pizza", "I want to go to bed" and "the goal of the game is to score" are not goals.

**A goal write is never auto-approved.** Earlier builds treated a grammar-bound `goals.capture` as the
owner's own approval (FD-2), so the grammar had to be perfect: every status remark it misread ("my goal
is done", "my goal is off track", "my goal is a lost cause") became a stored goal. Word lists could never
close that gap, so the policy changed instead:

- The provider classifies `goals.capture`, and a `goals.update` that changes status or priority, as
  YELLOW for that call (`classifyGoalCall`). YELLOW here means "always confirm"; nothing is sent anywhere
  (`externalWrite` stays false). The broker therefore proposes it on every planner path, the agent's included.
- The turn interceptor reads the goal back before anything is stored: "Save this as a goal: “done”? Say
  yes to save it, or "cancel"." For updates it says: "Mark your goal “ship the beta” as done? Say yes to
  change it, or "cancel"." A misparse costs one question, never a stored goal.
- Only the owner's yes stores it (the broker's `goals` continuation, then the ToolGate). A stranger's
  yes does nothing, and "cancel" or "no" stores nothing.
- If a broker ever auto-approved a goal write anyway, nothing runs. The approval is closed as FAILED and
  never spent, and the owner hears "I didn't save anything …".

The copular frame ("my goal is …") keeps only minimal shape checks: a question ("my goal is what?") or an
unfinished complement ("my goal is to") is not a goal. Any other complement of a clear marker is read back
as said.

| Asked | Tool |
| --- | --- |
| "what are my goals / priorities", "what's my top priority" | `goals.list` |
| "mark the beta goal as done", "drop the marathon goal", "pause / resume my Spanish goal", "make ship the beta my top priority" | `goals.update` |
| "how am I doing on the marathon", "how's my Spanish goal going" | `goals.review` |
| "remind me to call mom tomorrow at 6pm", "remind me in two hours to stretch" | `reminders.create` |
| "what are my reminders", "cancel the reminder to call mom" | `reminders.list`, `reminders.cancel` |

A goal reference resolves by token overlap of 0.5 or more with the goal's title and keywords. Several
goals tied at the best score produce a disambiguation (candidates), never a guess. An update or
review phrase without the word "goal" is claimed only if it matches one of the owner's goals, so
"mark the laundry task done" is left for other tools.

A grammar-bound update is read back to the owner as the goal it resolves to, so it is never allowed to
invert or overstate what was said:

- Any negation, including typed contractions without an apostrophe ("not done", "no longer active",
  "don't drop", "dont", "isnt", "didnt"), means the phrase is not bound.
- No qualifier may sit between the goal's name and the status or priority word. The only words
  allowed there are the frame's own: an optional "goal", then "as" (mark) or "my" / "a" (priority).
  "mark the beta goal as almost done", "... as far from done", "... as half done" and "make the beta
  goal my second top priority" are not bound.
- The reference in a grammar-bound update must be fully covered by the goal it resolves to, meaning
  every content word of the reference is in that goal. A partial (0.5) match with leftover words
  ("mark ship the beta partway done", "mark almost the beta goal as done") is not bound, so an
  unrecognised qualifier cannot slip through.

Refusing is the safe direction. The phrase is not bound as a goal update.

Times are parsed deterministically with an injectable clock:

- today, tonight, tomorrow (morning / afternoon / evening);
- weekdays, "at 6pm", "at 6" (1–7 read as PM), noon, midnight;
- "in 2 hours", "in half an hour";
- "by March", "by March 15";
- this / next week, month, quarter or year, and "by the end of the …";
- ISO dates.

Choices to know about:

- "next Friday" means the next Friday to come, the same as "Friday".
- A named month that has already passed this year means next year's, and the label includes the year.

### Tool provider `goals` (E4)

All seven tools touch private data:

- **GREEN:** `goals.capture`, `goals.update`, `reminders.create`, `reminders.cancel`. `goals.capture` and a
  status or priority `goals.update` are raised to YELLOW per call, so they are always confirmed;
- **READ:** `goals.list`, `goals.review`, `reminders.list`.

The provider refuses any call without an approval id, because even a private READ needs the broker.
It reads every write back before reporting it. The capture read-back is "Saved your goal: <title>,
<horizon>."

### Planning context (`CS_KEYS.goals`)

`activeGoals` returns active goals ordered by priority (highest first), then nearest due date, then
most recent change, limit 5, with keywords. `recordOutcome` writes a goal event and a `goal.outcome`
ledger row, only for a goal owned by that tenant and user.

### Reminders

The scheduler ticks every 15 s on an unref'd timer. It publishes exactly **one** `reminder.due`
event per reminder on the control event bus (`CS_KEYS.events`), and claims and marks the reminder
fired in the same transaction as its ledger row. With no event bus, nothing is marked fired. Nothing
is ever sent externally: reminders surface only inside Solomon.

### HTTP `/api/goals` (E3)

| Method | Path |
| --- | --- |
| `GET` / `POST` | `/` |
| `PATCH` / `DELETE` | `/:id` |
| `GET` | `/:id/events` |
| `GET` / `POST` | `/reminders` |
| `DELETE` | `/reminders/:id` |

The tenant is bound from the session. **Every** route, reads included, needs the `operator_typed`
principal through the contract's `requireOperatorTyped`, because goals are private data. That
principal is the desktop's authoritative window (nonce) or a real bearer session. With no verifier
the routes answer 503. A POST can take a natural `when` ("by March", "tomorrow at 8am") instead of an
ISO `dueAt`.

### Goals panel

`app/src/dashboard/goals/GoalsPanel.tsx` (with `goalsApi.ts`) lists goals most important first. From
the panel the operator can:

- edit a goal's title and deadline;
- mark a goal done, pause it, reactivate it or drop it;
- raise or lower its priority;
- open its progress (recorded events);
- add goals;
- manage pending reminders.

WP8 mounts the panel through `import.meta.glob`. It exports both a named and a default component.

## 3. Founder decisions this relies on

- **FD-1.** An attested OWNER decision is required to commit. The README text is untouched; the
  enforcement lives in the control-surface modules.
- **FD-2.** A grammar-bound owner GREEN command is its own approval (WP1 broker; default on). Goal writes are excluded: they are raised to YELLOW and always read back first.
- **FD-4.** An on-screen Confirm click (`operator_typed`) counts as approval.

## 4. Known limits

- The unverified-voice route policy is voice-only, per spec. A local process's **text** turn is
  still answered on private read routes such as the CRM, and on the legacy build lanes that execute
  an explicit command on the same turn. Extending the policy to every principal that cannot
  authorize is a one-line change in `unverified-policy.ts`.
- The desktop runner's `engineAck` answers "open settings" / "console" / "image" navigation phrases
  locally, before the turn reaches the server. So "open System Settings" never reaches the control
  surface today (`desktop/packaged-speech-live-runners.mjs`, WP7).
- Reminders fire into Solomon only. There is no OS notification or phone push: nothing is sent
  externally.
