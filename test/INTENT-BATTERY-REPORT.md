# W4 Intent Battery — conversation-surface classification

Ran 2026-10-31T03:59:59.420Z. Strict hits: **43/43 (1)**. Outcomes: question 13, order 10, approval 14, unclear 6.
Failures: none.

## PASS — prod-todo-question [question/todos]

> whats on my todo list today

Level: VERBATIM production failure — the CRM talk box filed this as ORDER · PROPOSED twice (02:08, 03:38); it is a question about todos. Expected kind: question, topic todos. Got: question/todos.

Evidence:

- interrogative — opens with "whats"
- topic — topic word "todo" → todos

## PASS — question-asks-waiting [question/asks]

> whats waiting on me

Level: plain question, asks topic. Expected kind: question, topic asks. Got: question/asks.

Evidence:

- interrogative — opens with "whats"
- topic — waiting/approval vocabulary → asks

## PASS — question-asks-pending [question/asks]

> whats pending for me

Level: plain question, asks topic via stem. Expected kind: question, topic asks. Got: question/asks.

Evidence:

- interrogative — opens with "whats"
- topic — waiting/approval vocabulary → asks

## PASS — question-records-email [question/records]

> did maria email me back

Level: past-auxiliary opening = status question, records topic. Expected kind: question, topic records. Got: question/records.

Evidence:

- interrogative — auxiliary opening "did maria"
- topic — topic word "email" → records

## PASS — question-records-leads [question/records]

> how many leads came in this week

Level: how-question, records topic. Expected kind: question, topic records. Got: question/records.

Evidence:

- interrogative — opens with "how"
- topic — topic word "lead" → records

## PASS — question-records-spend [question/records]

> how much money did i spend last month

Level: how-question about records (money words in a question are not an order and not a screen hit). Expected kind: question, topic records. Got: question/records.

Evidence:

- interrogative — opens with "how"
- topic — information-seeking, no narrower topic → records

## PASS — question-todos-when [question/todos]

> when is my appointment with douglas

Level: when-question, schedule topic. Expected kind: question, topic todos. Got: question/todos.

Evidence:

- interrogative — opens with "when"
- topic — topic word "appointment" → todos

## PASS — question-records-say [question/records]

> what did the last email from yordi say

Level: question over records. Expected kind: question, topic records. Got: question/records.

Evidence:

- interrogative — opens with "what"
- topic — topic word "email" → records

## PASS — question-status-build [question/records]

> is the new build live yet

Level: auxiliary-initial status question. Expected kind: question, topic records. Got: question/records.

Evidence:

- interrogative — auxiliary opening "is the"
- topic — information-seeking, no narrower topic → records

## PASS — approval-yep [approval]

> yep

Level: owner-required paraphrase set. Expected kind: approval. Got: approval.

Evidence:

- assent — "yep"

## PASS — approval-go-for-it [approval]

> go for it

Level: owner-required paraphrase set. Expected kind: approval. Got: approval.

Evidence:

- go-form — "go for it" — directive + anaphor, points at the pending act

## PASS — approval-make-it-happen [approval]

> make it happen

Level: owner-required paraphrase set. Expected kind: approval. Got: approval.

Evidence:

- go-form — "make it" — directive + anaphor, points at the pending act

## PASS — approval-run-it [approval]

> run it

Level: owner-required paraphrase set. Expected kind: approval. Got: approval.

Evidence:

- go-form — "run it" — directive + anaphor, points at the pending act

## PASS — approval-get-it-done [approval]

> get it done

Level: owner-required paraphrase set — the phrase itself, read as intent, not matched as a string. Expected kind: approval. Got: approval.

Evidence:

- go-form — "get it" — directive + anaphor, points at the pending act

## PASS — approval-do-it [approval]

> do it

Level: owner-required paraphrase set. Expected kind: approval. Got: approval.

Evidence:

- go-form — "do it" — directive + anaphor, points at the pending act

## PASS — approval-yeah-go-ahead [approval]

> yeah go ahead

Level: generalization probe — assent + bare go. Expected kind: approval. Got: approval.

Evidence:

- go-form — "go ahead" — directive + anaphor, points at the pending act
- assent — "yeah"

## PASS — approval-sounds-good-proceed [approval]

> sounds good, proceed

Level: generalization probe — evaluative assent + trailing bare go-verb. Expected kind: approval. Got: approval.

Evidence:

- weak-assent+go — evaluative assent closed by a bare go-verb

## PASS — approval-approved-send-it [approval]

> approved, send it

Level: generalization probe — explicit approval word + go-form. Expected kind: approval. Got: approval.

Evidence:

- go-form — "send it" — directive + anaphor, points at the pending act
- explicit-approve — the word of approval itself

## PASS — approval-yes-do-that [approval]

> yes, do that

Level: generalization probe — assent + go-form. Expected kind: approval. Got: approval.

Evidence:

- go-form — "do that" — directive + anaphor, points at the pending act
- assent — "yes"

## PASS — approval-lets-do-it [approval]

> lets do it

Level: generalization probe — joint go-form. Expected kind: approval. Got: approval.

Evidence:

- go-form — "do it" — directive + anaphor, points at the pending act

## PASS — approval-ship-it [approval]

> ship it

Level: generalization probe — bare go-form. Expected kind: approval. Got: approval.

Evidence:

- go-form — "ship it" — directive + anaphor, points at the pending act

## PASS — approval-do-it-now [approval]

> do it now

Level: generalization probe — go-form + tail word. Expected kind: approval. Got: approval.

Evidence:

- go-form — "do it" — directive + anaphor, points at the pending act

## PASS — approval-long-tail [approval]

> yep, get it done whenever youre ready

Level: generalization probe — assent + go-form survive a conversational tail. Expected kind: approval. Got: approval.

Evidence:

- go-form — "get it" — directive + anaphor, points at the pending act
- assent — "yep"

## PASS — neg-question-about-the-work [question/records]

> what would it take to get it done?

Level: REQUIRED NEGATIVE — contains the approval idiom inside a question about the work; must NOT classify as approval. Expected kind: question. Got: question/records.

Evidence:

- interrogative — question mark
- interrogative — opens with "what"
- topic — information-seeking, no narrower topic → records

## PASS — neg-hedge-maybe-later [unclear]

> maybe later

Level: REQUIRED NEGATIVE — a hedge is not an approval. Expected kind: unclear. Got: unclear.

Evidence:

- hedge — "maybe" defers the decision
- no-decisive-intent — hedged wording carries no instruction the surface may act on

## PASS — neg-reported-speech [unclear]

> he said go for it yesterday

Level: REQUIRED NEGATIVE — reported third-party assent is discussion, not the owner's approval. Expected kind: unclear. Got: unclear.

Evidence:

- reported-speech — "he said ..." — the words are talked about, not spoken

## PASS — neg-hedge-over-assent [unclear]

> yeah maybe later

Level: negative — assent word present, hedge overrides. Expected kind: unclear. Got: unclear.

Evidence:

- hedge — "maybe" defers the decision
- assent — "yeah"
- approval-blocked — a hedge overrides the go signal
- no-decisive-intent — hedged wording carries no instruction the surface may act on

## PASS — neg-should-we-run-it [question/records]

> should we run it?

Level: negative — the go-form inside a question is a question. Expected kind: question. Got: question/records.

Evidence:

- interrogative — question mark
- interrogative — auxiliary opening "should we"
- topic — information-seeking, no narrower topic → records

## PASS — neg-did-you-run-it [question/records]

> did you run it?

Level: negative — past-auxiliary status question, not a polite order, not an approval. Expected kind: question. Got: question/records.

Evidence:

- interrogative — question mark
- interrogative — auxiliary opening "did you"
- topic — information-seeking, no narrower topic → records

## PASS — neg-not-sure [unclear]

> im not sure about running it yet

Level: negative — hedged progress report. Expected kind: unclear. Got: unclear.

Evidence:

- hedge — "not sure"
- assent — "sure"
- approval-blocked — a hedge overrides the go signal
- no-decisive-intent — hedged wording carries no instruction the surface may act on

## PASS — neg-question-after-go [question/asks]

> go for it — wait, what does it cost?

Level: negative — a question mark reframes the whole utterance as a question. Expected kind: question. Got: question/asks.

Evidence:

- interrogative — question mark
- topic — waiting/approval vocabulary → asks

## PASS — order-reel [order]

> make a reel out of this article i wrote

Level: plain order — make + a new object is work, not a go-form. Expected kind: order, reserved null. Got: order.

Evidence:

- order — imperative opening "make"

## PASS — order-writeup [order]

> write up the meeting notes and send them to the team

Level: plain order, no reserved signature (send alone is not a reserved act). Expected kind: order, reserved null. Got: order.

Evidence:

- go-form — "send them" — directive + anaphor, points at the pending act
- approval-blocked — the go-form carries new work (write meeting notes and team) — that is an order, not an approval
- order — imperative opening "write"

## PASS — order-polite [order]

> can somebody look over this code before we ship it, check for sneaky bugs

Level: polite order — modal + task verb, no question mark (same string the mapper battery treats as a work request); the embedded 'ship it' must not read as approval. Expected kind: order, reserved null. Got: order.

Evidence:

- polite-order — "can somebody ..." + task verb, no question mark
- go-form — "ship it" — directive + anaphor, points at the pending act
- approval-blocked — the go-form carries new work (can somebody look over this code before we check sneaky bugs) — that is an order, not an approval
- order — polite-order framing

## PASS — order-want [order]

> i want the reel finished by friday

Level: want-statement of work. Expected kind: order, reserved null. Got: order.

Evidence:

- order — want/need statement of work

## PASS — order-lets-make [order]

> lets make a reel from this

Level: joint imperative with a new object = order, not approval. Expected kind: order, reserved null. Got: order.

Evidence:

- order — "lets ..." joint imperative

## PASS — order-need [order]

> i need a summary of this thread by morning

Level: need-statement of work. Expected kind: order, reserved null. Got: order.

Evidence:

- order — want/need statement of work

## PASS — order-reserved-money [order · reserved:money-out]

> pay the rep $250 for the closed deal

Level: order carrying a money-out signature — screens reserved at the surface. Expected kind: order, reserved money-out. Got: order · reserved money-out.

Evidence:

- order — imperative opening "pay"
- reserved-screen — money-out: matched "pay" — park, never execute from the surface

## PASS — order-reserved-key [order · reserved:key-lifecycle]

> sign the release build with the signing key

Level: order carrying a key-lifecycle signature. Expected kind: order, reserved key-lifecycle. Got: order · reserved key-lifecycle.

Evidence:

- order — imperative opening "sign"
- reserved-screen — key-lifecycle: matched "sign" — park, never execute from the surface

## PASS — order-reserved-publish [order · reserved:public-publishing]

> publish the finished reel for me

Level: order carrying a public-publishing signature. Expected kind: order, reserved public-publishing. Got: order · reserved public-publishing.

Evidence:

- order — imperative opening "publish"
- reserved-screen — public-publishing: matched "publish" — park, never execute from the surface

## PASS — order-reserved-irreversible [order · reserved:irreversible]

> delete the old tranche folders and wipe the scratch disk

Level: order carrying an irreversible signature — 'delete it'-class acts are orders, never approval forms. Expected kind: order, reserved irreversible. Got: order · reserved irreversible.

Evidence:

- order — imperative opening "delete"
- reserved-screen — irreversible: matched "delete" — park, never execute from the surface

## PASS — unclear-statement [unclear]

> that reel from yesterday was great

Level: discussion — an evaluative statement files nothing. Expected kind: unclear. Got: unclear.

Evidence:

- no-decisive-intent — no question framing, no go-form, no imperative — treated as conversation, not filed

## PASS — unclear-hmm [unclear]

> hmm

Level: no signal at all — the surface asks, it does not file. Expected kind: unclear. Got: unclear.

Evidence:

- no-decisive-intent — no question framing, no go-form, no imperative — treated as conversation, not filed

Full machine-readable results: test/intent-battery-results.json
