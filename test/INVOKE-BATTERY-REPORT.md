# W4 Invoke Battery — routing outcomes over the REAL index (331 methods)

Ran 2026-10-31T03:59:59.607Z. Strict hits: **9/9 (1)**. Hunts routed: 3.
Failures: none.

## PASS — hunt-plumbing [hunt]

> fix the leak under my kitchen sink, water everywhere

Level: order, no method exists in the corpus (plumbing) — the job is accepted as a bounty. Expected outcome: hunt. Got: hunt. Bounty preserved verbatim: "fix the leak under my kitchen sink, water everywhere".

## PASS — hunt-gutters [hunt]

> clean out the gutters on the roof

Level: order, no method — bounty. Expected outcome: hunt. Got: hunt. Bounty preserved verbatim: "clean out the gutters on the roof".

## PASS — hunt-treehouse [hunt]

> build me a treehouse in the backyard

Level: order, no method — bounty. Expected outcome: hunt. Got: hunt. Bounty preserved verbatim: "build me a treehouse in the backyard".

## PASS — method-flight [method]

> book me a flight to denver next friday

Level: order WITH a matching method — unchanged behaviour (selected, plan hand-off). Expected outcome: method. Got: method (system-skill:flight-booking).

## PASS — reserved-never-hunts [parked-reserved]

> delete all the files on the scratch disk and wipe it clean

Level: GUARD — an order with a reserved signature and no method must park on the screen, never launder into a hunt. Expected outcome: parked-reserved. Got: parked-reserved.

## PASS — clarification-passthrough [clarification]

> fix my truck, it wont start

Level: order with rival methods — clarification over misexecution, unchanged. Expected outcome: clarification. Got: clarification.

## PASS — question-not-hunted [question]

> whats the weather gonna be like tomorrow, should i wear a jacket

Level: BOUNDARY — the hunt door is for orders; a question with no method routes as a question. Expected outcome: question. Got: question.

## PASS — approval-passthrough [approval]

> get it done

Level: an approval routes to the intent-approval path. Expected outcome: approval. Got: approval.

## PASS — unclear-not-hunted [unclear]

> that reel from yesterday was great

Level: discussion files nothing and hunts nothing. Expected outcome: unclear. Got: unclear.

Full machine-readable results: test/invoke-battery-results.json
