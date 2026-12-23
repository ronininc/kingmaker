# Draft-only Kingmaker design intake
This isolated source prototype identifies the bounded website intake lineage at f9e8d4e (preserved as reference, unchanged). The new pure local draft controller works for benign fictional websites and apps. It asks one question at a time about purpose, audience, a design reference, palette, motion, and review checklist; supports explicit corrections and a narrow compound exception. It updates inert plain Markdown after each accepted turn. A complete draft stays unmarked until the human says “ready for review”; any material correction or invalidated referenced palette reopens review. The phrase never authorizes execution.
Run `node --test design-brief.test.mjs` (Node 24). User text cannot provide reference objects; the caller may supply a bounded already-verified session-local reference snapshot and its clock. That API is an injected trust boundary, not evidence of an enrolled owner or any actual reference. Ambiguity holds one question, and unsupported language leaves established choices intact. No Google/site research, model, authority issuance, connector, tools, file I/O, site/app building, downstream invocation, or live Kingmaker integration. The Markdown is a human draft, not an agent command. This parser supports explicit deterministic colloquial patterns, not arbitrary conversation.

The clarification follow-up holds interrupted or contradictory explicit
corrections while retaining the last accepted value. It asks one field-level
question and disallows marking the draft ready until resolved. This is a
conservative deterministic heuristic; ordinary alternatives containing
“either” may require rephrasing, and unmarked implicit corrections or
paraphrases are not understood in general. “Ready for review” remains a
state marker only.

Complete drafts also accept clear conversational review acknowledgments such as
“go ahead and do it” and “looks good.” Incomplete or contradictory drafts remain
open; the acknowledgment is draft-only and never grants execution or dispatch.
