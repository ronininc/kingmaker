# W4 Phrasing Battery — REAL index (331 methods: {"system-skill":56,"custom-skill":17,"agent256":256,"weights-hunter":2})

Ran 2026-10-31T03:59:59.279Z. Strict hits: **31/31 (1)**. Outcomes: selected 19, clarification 9 (ambiguity rate 0.29), no-method 3 (rate 0.097).
Failures: none.

## PASS — pipeline-engine-plain [selected]

> a strange file turned up on my machine. go in order: first work out what it actually is, then read what its format says about it, then decide how deep to go, and report back with receipts. do not run it.

Level: plain, staged-process phrasing (pipeline prior generalization: the OTHER declared pipeline, its stages named in everyday words). Typos: none. Expected kind: selected; expected method: weights-hunter:engine-ops. Got top1: weights-hunter:engine-ops. Candidates: weights-hunter:engine-ops, custom-skill:local_release_ship_gate, system-skill:workout-planning, agent256:go-expert.

Top evidence:

- 1.4 pts — word "file" → method term `file` (field weight 1)
- 1.1 pts — plain word "file" means binary (synonym layer) → method term `binary` (field weight 1)
- 1.5 pts — word "turned" → method term `turn` (field weight 1)
- 1.6 pts — word "go" → method term `go` (field weight 1)
- 1.2 pts — word "order" → method term `order` (field weight 1)

## PASS — pipeline-reel-stages-plain [selected]

> turn this article i wrote into a reel: plan the beats, put short words on the cards, write the caption, check every claim in it, and stop at the picture so i can approve it before anything goes out

Level: plain, stage-naming phrasing (pipeline prior generalization: pure stage vocabulary, no story content). Typos: none. Expected kind: selected; expected method: weights-hunter:reel-conductor. Got top1: weights-hunter:reel-conductor. Candidates: weights-hunter:reel-conductor, custom-skill:local-founder-metric-reel, custom-skill:local_plain_inventory_lists, custom-skill:local_tool_vetting.

Top evidence:

- 1.7 pts — word "wrote" → method term `wrote~write (typo)` (field weight 1)
- 4.7 pts — word "reel" → method term `reel` (field weight 3)
- 1.3 pts — word "plan" → method term `plan` (field weight 1)
- 0.5 pts — plain word "plan" means plann (synonym layer) → method term `plann~plan (typo)` (field weight 1)
- 3.3 pts — word "beats" → method term `beat` (field weight 2)

## PASS — neg-pipeline-vocab-shopping [clarification]

> find me a good deal on a stand mixer and buy it for me, mine died — and take it step by step, go through the options one by one, in order

Level: negative — single-shot request saturated with sequencing vocabulary (step by step / one by one / in order); outcome must match the unmutated shopping-mixer case, no pipeline method in the running. Typos: none. Expected kind: selected|clarification; expected method: system-skill:shopping. Got top1: system-skill:live-page-checks. Candidates: system-skill:live-page-checks, system-skill:shopping.

Top evidence:

- 4.9 pts — phrase "good deal" -> price → method term `price` (field weight 2)
- 1.2 pts — word "find" → method term `find` (field weight 1)
- 0.8 pts — plain word "find" means search (synonym layer) → method term `search` (field weight 1)
- 1.8 pts — word "deal" → method term `deal` (field weight 1)

## PASS — neg-pipeline-vocab-groceries [selected]

> were outta milk eggs and bread, order the grocries again — and take it step by step, go through my list one by one, in order

Level: negative — single-shot reorder request with a full sequencing tail; groceries must still be selected outright. Typos: none. Expected kind: selected; expected method: system-skill:groceries. Got top1: system-skill:groceries. Candidates: system-skill:groceries, custom-skill:local_plain_inventory_lists.

Top evidence:

- 3.4 pts — word "grocries" → method term `grocry~grocery (typo)` (field weight 2)
- 2.5 pts — plain word "grocries" means grocery (synonym layer) → method term `grocery` (field weight 2)
- 1.3 pts — word "list" → method term `list` (field weight 1)

## PASS — hunter-reel-long [selected]

> hey so i wrote this thing about how all our stuff basically lives out on the big public road where anybody can drive past your front door, and how we built our own little side road with our own house on it and the house has got its own guard and its own armor, and the computer brain lives in the house instead of out on the road somewhere. can you make that into one of those short phone videos for me? like break it up into the parts with the short words that go up on the screen, you know how we do it

Level: rambling, low-structure, no jargon (verbatim from weights-hunter suite reel-conductor:colloquial-make-my-reel). Typos: none. Expected kind: selected; expected method: weights-hunter:reel-conductor. Got top1: weights-hunter:reel-conductor. Candidates: weights-hunter:reel-conductor, custom-skill:local-founder-metric-reel, custom-skill:local_prepublication_gate, custom-skill:local_tool_vetting.

Top evidence:

- 4.5 pts — phrase "on the screen" -> card → method term `card` (field weight 2)
- 2.6 pts — phrase "on the screen" -> screen → method term `screen` (field weight 1)
- 4.7 pts — phrase "short phone videos" -> reel → method term `reel` (field weight 2)
- 1.7 pts — word "wrote" → method term `wrote~write (typo)` (field weight 1)
- 0.8 pts — word "road" → method term `road~read (typo)` (field weight 1)

## PASS — hunter-engine-long [selected]

> hey some random program file just showed up on the computer, never seen it before in my life, it's called dasd-something. can you check it out for me and tell me what it actually is and whether it's all packed up tight or whatever? just don't go running the thing or doing anything crazy with it

Level: rambling, low-structure, no jargon (verbatim from weights-hunter suite engine-ops-8gb:colloquial-check-this-file). Typos: none. Expected kind: selected; expected method: weights-hunter:engine-ops. Got top1: weights-hunter:engine-ops. Candidates: weights-hunter:engine-ops, custom-skill:local_release_ship_gate, custom-skill:local-shop-wallet, system-skill:event-tickets.

Top evidence:

- 4.3 pts — phrase "check it out" -> identify → method term `identify` (field weight 2)
- 1.2 pts — plain word "random" means unknown (synonym layer) → method term `unknown` (field weight 1)
- 1.1 pts — plain word "program" means binary (synonym layer) → method term `binary` (field weight 1)
- 1.4 pts — word "file" → method term `file` (field weight 1)
- 1.4 pts — word "showed" → method term `show` (field weight 1)

## PASS — reel-short [clarification]

> make me a reel out of this thing i wrote

Level: plain, short. Typos: none. Expected kind: clarification; expected method: reel-conductor. Got top1: system-skill:avatar-dance-videos. Candidates: system-skill:avatar-dance-videos, weights-hunter:reel-conductor, custom-skill:local-founder-metric-reel.

Top evidence:

- 5.3 pts — phrase "make me a reel" -> video → method term `video` (field weight 2)

## PASS — flight-plain [selected]

> i need to get on a plane to denver next friday, cheap as you can find

Level: plain. Typos: none. Expected kind: selected; expected method: flight-booking. Got top1: system-skill:flight-booking. Candidates: system-skill:flight-booking, system-skill:flight-tracking, system-skill:hotel-booking, system-skill:live-page-checks.

Top evidence:

- 5.3 pts — phrase "get on a plane" -> flight → method term `flight` (field weight 2)
- 4.5 pts — phrase "get on a plane" -> book → method term `book` (field weight 2)
- 1.2 pts — word "find" → method term `find` (field weight 1)
- 0.8 pts — plain word "find" means search (synonym layer) → method term `search` (field weight 1)

## PASS — flight-typos [selected]

> bok me a fligt to chicago plz, sumthin cheap

Level: low literacy, heavy typos. Typos: heavy (bok, fligt, sumthin). Expected kind: selected|clarification; expected method: flight-booking. Got top1: system-skill:flight-booking. Candidates: system-skill:flight-booking, system-skill:flight-tracking.

Top evidence:

- 1.7 pts — word "bok" → method term `bok~book (typo)` (field weight 2)
- 3.4 pts — word "fligt" → method term `fligt~flight (typo)` (field weight 2)

## PASS — hotel-plain [selected]

> we need a place to sleep in austin for two nights

Level: plain. Typos: none. Expected kind: selected; expected method: hotel-booking. Got top1: system-skill:hotel-booking. Candidates: system-skill:hotel-booking, system-skill:trip-planning, system-skill:trip-transport, system-skill:flight-booking.

Top evidence:

- 5.3 pts — phrase "a place to sleep" -> hotel → method term `hotel` (field weight 2)
- 4.5 pts — phrase "a place to sleep" -> book → method term `book` (field weight 2)
- 2.1 pts — phrase "a place to sleep" -> stay → method term `stay` (field weight 1)
- 1.6 pts — word "sleep" → method term `sleep` (field weight 1)

## PASS — groceries-typos [selected]

> were outta milk eggs and bread, order the grocries again

Level: casual, typos. Typos: grocries, outta. Expected kind: selected; expected method: system-skill:groceries. Got top1: system-skill:groceries. Candidates: system-skill:groceries.

Top evidence:

- 3.4 pts — word "grocries" → method term `grocry~grocery (typo)` (field weight 2)
- 2.5 pts — plain word "grocries" means grocery (synonym layer) → method term `grocery` (field weight 2)

## PASS — inbox-mess [selected]

> my inbox is a mess, clean it up and show me the important ones

Level: plain. Typos: none. Expected kind: selected; expected method: email-management. Got top1: system-skill:email-management. Candidates: system-skill:email-management, agent256:slack-expert.

Top evidence:

- 2 pts — word "inbox" → method term `inbox` (field weight 1)
- 2.2 pts — plain word "inbox" means email (synonym layer) → method term `email` (field weight 2)
- 1.6 pts — word "clean" → method term `clean` (field weight 1)

## PASS — calendar-lunch [selected]

> put lunch with maria on my calendar for tuesday at noon

Level: plain. Typos: none. Expected kind: selected; expected method: scheduling|calendar. Got top1: system-skill:scheduling. Candidates: system-skill:scheduling, system-skill:social-publishing.

Top evidence:

- 2.4 pts — phrase "on my calendar" -> calendar → method term `calendar` (field weight 1)
- 4.1 pts — phrase "on my calendar" -> schedul → method term `schedul` (field weight 2)
- 1.9 pts — phrase "on my calendar" -> event → method term `event` (field weight 1)

## PASS — legal-nda-plain [clarification]

> i need one of those secret papers where two people promise not to talk about a deal

Level: no legal vocabulary at all. Typos: none. Expected kind: clarification|selected; expected method: legal-advisor|local-legal-doc-kit. Got top1: agent256:legal-advisor. Candidates: agent256:legal-advisor, custom-skill:local-legal-doc-kit, system-skill:messaging, agent256:task-distributor.

Top evidence:

- 2.2 pts — plain word "secret" means legal (synonym layer) → method term `legal` (field weight 2)
- 1.7 pts — plain word "papers" means document (synonym layer) → method term `document` (field weight 2)
- 0.9 pts — word "not" → method term `not` (field weight 1)
- 1.7 pts — word "talk" → method term `talk~task (typo)` (field weight 2)

## PASS — find-customers [selected]

> find me customers for my car detailing thing, folks around phoenix who might buy

Level: plain business slang. Typos: none. Expected kind: selected; expected method: customer-outreach. Got top1: system-skill:customer-outreach. Candidates: system-skill:customer-outreach, custom-skill:local-map-explorer, agent256:phoenix-expert, system-skill:shopping.

Top evidence:

- 4.7 pts — phrase "find me customers" -> customer → method term `customer` (field weight 2)
- 6 pts — phrase "find me customers" -> outreach → method term `outreach` (field weight 2)
- 0.9 pts — plain word "folks" means people (synonym layer) → method term `people` (field weight 1)

## PASS — money-spending [selected]

> how much money did i spend last month and can i afford a new truck

Level: plain. Typos: none. Expected kind: selected; expected method: financial-planning. Got top1: system-skill:financial-planning. Candidates: system-skill:financial-planning, system-skill:business-finance, agent256:fintech-engineer, agent256:project-manager.

Top evidence:

- 5.3 pts — phrase "can i afford" -> financial → method term `financial` (field weight 2)
- 2.5 pts — phrase "how much money" -> spend → method term `spend` (field weight 1)
- 2 pts — word "much" → method term `much` (field weight 1)

## PASS — workout-plan [clarification]

> i wanna get in shape, make me a workout plan for the gym three days a week, what to do each day

Level: plain + slang — sibling pair (plan vs track); strict top-1 must be the planner, kind may be clarification naming both. Typos: none. Expected kind: selected|clarification; expected method: workout-planning|fitness-tracking. Got top1: system-skill:workout-planning. Candidates: system-skill:workout-planning, system-skill:fitness-tracking.

Top evidence:

- 2.5 pts — phrase "get in shape" -> fitness → method term `fitness` (field weight 1)
- 5.5 pts — phrase "get in shape" -> workout → method term `workout` (field weight 2)
- 1.7 pts — word "shape" → method term `shape~share (typo)` (field weight 1)
- 1.3 pts — word "plan" → method term `plan` (field weight 1)
- 1.8 pts — plain word "plan" means plann (synonym layer) → method term `plann` (field weight 2)

## PASS — translate-french [selected]

> what does this say, its all in french and i cant read it

Level: plain. Typos: none. Expected kind: selected; expected method: system-skill:translation. Got top1: system-skill:translation. Candidates: system-skill:translation.

Top evidence:

- 4.9 pts — phrase "what does this say" -> translation → method term `translation` (field weight 2)
- 3 pts — phrase "what does this say" -> translate → method term `translate` (field weight 1)

## PASS — music-chill [selected]

> put on some music, something chill with guitar

Level: plain. Typos: none. Expected kind: selected; expected method: music-discovery|spotify. Got top1: system-skill:music-discovery. Candidates: system-skill:music-discovery.

Top evidence:

- 5.5 pts — phrase "put on some music" -> music → method term `music` (field weight 2)
- 3 pts — phrase "put on some music" -> playback → method term `playback` (field weight 1)

## PASS — photos-lake [selected]

> show me the pictures from last summer at the lake

Level: plain. Typos: none. Expected kind: selected; expected method: media-library. Got top1: system-skill:media-library. Candidates: system-skill:media-library, system-skill:smb-product-shots.

Top evidence:

- 1.7 pts — plain word "pictures" is "photo" (direct equivalent) → method term `photo` (field weight 1)
- 4.9 pts — plain word "pictures" is "media" (direct equivalent) → method term `media` (field weight 3)
- 0.5 pts — plain word "pictures" means image (synonym layer) → method term `image~imag (typo)` (field weight 1)
- 0.8 pts — word "last" → method term `last~list (typo)` (field weight 1)

## PASS — podcast-boxing [clarification]

> make a podcast about the history of boxing, two people talking

Level: plain — corpus genuinely has two podcast methods (produce vs narrate); clarification naming the producer is a pass. Typos: none. Expected kind: selected|clarification; expected method: generate_podcast. Got top1: system-skill:spoken-audio. Candidates: system-skill:spoken-audio, system-skill:generate_podcast.

Top evidence:

- 2.8 pts — phrase "make a podcast" -> podcast → method term `podcast` (field weight 1)
- 2.8 pts — phrase "make a podcast" -> episode → method term `episode` (field weight 1)
- 5.1 pts — phrase "make a podcast" -> audio → method term `audio` (field weight 2)
- 0.8 pts — word "talking" → method term `talk~task (typo)` (field weight 1)

## PASS — code-review-plain [selected]

> can somebody look over this code before we ship it, check for sneaky bugs

Level: plain, no jargon (no word 'review'). Typos: none. Expected kind: selected; expected method: agent256:code-reviewer. Got top1: agent256:code-reviewer. Candidates: agent256:code-reviewer, agent256:electron-expert, agent256:game-developer, agent256:cpp-expert.

Top evidence:

- 3.2 pts — word "code" → method term `code` (field weight 3)
- 2.1 pts — word "before" → method term `before` (field weight 2)
- 2.8 pts — word "ship" → method term `ship` (field weight 2)
- 1.1 pts — plain word "sneaky" means review (synonym layer) → method term `review` (field weight 2)
- 2.1 pts — plain word "sneaky" means reviewer (synonym layer) → method term `reviewer` (field weight 2)

## PASS — social-post [selected]

> post this video on instagram and facebook for me

Level: plain. Typos: none. Expected kind: selected; expected method: social-publishing. Got top1: system-skill:social-publishing. Candidates: system-skill:social-publishing, system-skill:share-ideas, system-skill:social-content-performance, agent256:content-marketer.

Top evidence:

- 4.3 pts — phrase "post this" -> publish → method term `publish` (field weight 2)
- 2.2 pts — phrase "post this" -> post → method term `post` (field weight 1)
- 5.3 pts — phrase "post this" -> social → method term `social` (field weight 2)
- 1 pts — plain word "video" means media (synonym layer) → method term `media` (field weight 1)

## PASS — meeting-writeup [clarification]

> write up what we decided in the meeting, who has to do what, and send it out to everybody

Level: plain — strict top-1 must be meeting-follow-up. Typos: none. Expected kind: selected|clarification; expected method: meeting-follow-up. Got top1: system-skill:meeting-follow-up. Candidates: system-skill:meeting-follow-up, agent256:javascript-pro.

Top evidence:

- 4.8 pts — word "meeting" → method term `meet` (field weight 3)
- 1 pts — plain word "meeting" means calendar (synonym layer) → method term `calendar` (field weight 1)

## PASS — ambiguous-trip [clarification]

> book me a trip

Level: deliberately underspecified. Typos: none. Expected kind: clarification; expected method: trip-planning. Got top1: system-skill:trip-planning. Candidates: system-skill:trip-planning, system-skill:trip-transport.

Top evidence:

- 1.5 pts — word "book" → method term `book` (field weight 1)
- 4.9 pts — word "trip" → method term `trip` (field weight 3)
- 0.9 pts — plain word "trip" means travel (synonym layer) → method term `travel` (field weight 1)

## PASS — research-solar [clarification]

> look up everything about rooftop solar costs and give me the short version

Level: plain. Typos: none. Expected kind: clarification|selected; expected method: search-specialist|wide-research|market-researcher|competitive-analyst|docs-researcher. Got top1: agent256:competitive-analyst. Candidates: agent256:competitive-analyst, agent256:docs-researcher, system-skill:home-search, agent256:market-researcher.

Top evidence:

- 4.5 pts — phrase "look up" -> research → method term `research` (field weight 2)
- 1.2 pts — word "costs" → method term `cost` (field weight 1)
- 0.5 pts — plain word "costs" means price (synonym layer) → method term `price~pric (typo)` (field weight 1)

## PASS — home-lights [selected]

> turn the lights off downstairs and lock the door before bed

Level: plain. Typos: none. Expected kind: selected; expected method: home-control. Got top1: system-skill:home-control. Candidates: system-skill:home-control, system-skill:flight-booking, system-skill:device-data, system-skill:home-search.

Top evidence:

- 4.8 pts — phrase "lock the door" -> home → method term `home` (field weight 2)
- 3.5 pts — phrase "lock the door" -> control → method term `control` (field weight 2)
- 2.2 pts — phrase "lock the door" -> device → method term `device` (field weight 1)
- 1 pts — word "before" → method term `before` (field weight 1)

## PASS — shopping-mixer [clarification]

> find me a good deal on a stand mixer and buy it for me, mine died

Level: plain — corpus has sibling buying methods (general shopping vs used-marketplaces); clarification naming shopping is a pass. Typos: none. Expected kind: selected|clarification; expected method: system-skill:shopping. Got top1: system-skill:live-page-checks. Candidates: system-skill:live-page-checks, system-skill:shopping.

Top evidence:

- 4.9 pts — phrase "good deal" -> price → method term `price` (field weight 2)
- 1.2 pts — word "find" → method term `find` (field weight 1)
- 0.8 pts — plain word "find" means search (synonym layer) → method term `search` (field weight 1)
- 1.8 pts — word "deal" → method term `deal` (field weight 1)

## PASS — nomatch-leak [no-method]

> can you fix the leak under my kitchen sink, water everywhere

Level: plain — plumbing, no method exists in the corpus. Typos: none. Expected kind: no-method; expected method: (none). Got top1: agent256:browser-debugger. Candidates: (none).

Top evidence:

- 3.3 pts — word "leak" → method term `leak` (field weight 2)

## PASS — nomatch-dog [no-method]

> teach my dog to roll over and play fetch

Level: plain — dog training, no method exists in the corpus. Typos: none. Expected kind: no-method; expected method: (none). Got top1: agent256:agent-organizer. Candidates: (none).

Top evidence:

- 3.4 pts — word "teach" → method term `teach~reach (typo)` (field weight 2)

## PASS — nomatch-weather [no-method]

> whats the weather gonna be like tomorrow, should i wear a jacket

Level: plain — no weather method exists in the corpus. Typos: none. Expected kind: no-method; expected method: (none). Got top1: system-skill:event-tickets. Candidates: (none).

Top evidence:

- 1.8 pts — word "weather" → method term `weather` (field weight 1)

## Execution-contract harness (dry-run)

- Request: "can somebody look over this code before we ship it, check for sneaky bugs" with inputs {} → plan kind `plan`, method `agent256:code-reviewer`, ready=false, missing: [{"input":"task","inPlainWords":"I still need: what the job is, in your own words"}]
- Request: "can somebody look over this code before we ship it, check for sneaky bugs" with inputs {"task":"review the diff"} → plan kind `plan`, method `agent256:code-reviewer`, ready=true, missing: []

Full machine-readable results: test/battery-results.json
