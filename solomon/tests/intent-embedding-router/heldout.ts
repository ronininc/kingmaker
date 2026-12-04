// HELD-OUT ROUTING SET — real phrasings the operator used (Solomon's conversation_turns, 2026-09-30..10-07, read
// only), plus the live misroutes of 2026-10-06 named in the fix request. None of these appears in the exemplar
// catalogue (server/src/runtime/intent-route-catalogue.ts); run.ts asserts no row is a near-duplicate (token
// Jaccard >= 0.8) of any exemplar, so the measurement is honest.
//
// `intents` lists every lane that is a correct answer (a few phrasings are genuinely two lanes on the same route:
// "latest news on the Suns" is news AND a web lookup); `route` is the governed route that lane runs on.
import type { GovernedWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.ts';

export interface HeldOutRow { text: string; intents: string[]; route: GovernedWorkflowRoute; live?: string }

export const HELD_OUT: readonly HeldOutRow[] = [
  // ── today's live misroutes (2026-10-06) ──
  { text: 'scan it', intents: ['question.gods-eye'], route: 'question', live: "after 'show me London' → God's Eye scan" },
  { text: 'connect my CRM', intents: ['connector.key-handoff'], route: 'connector', live: 'answered with the CRM help list instead of the vault key handoff' },
  { text: "what businesses near downtown don't have a website", intents: ['question.site-need'], route: 'question', live: 'no places/site-need lane claimed it' },
  { text: 'hottest leads', intents: ['crm.read'], route: 'crm', live: 'regex gave up (unknown)' },
  { text: 'who are my hottest leads in the CRM right now', intents: ['crm.read'], route: 'crm' },
  { text: 'Solomon, please give a breakdown of your most recent failures to Claude.', intents: ['introspection.self'], route: 'introspection', live: 'researched on the web instead of introspection' },
  { text: 'Solomon, tell me what happened in the news cycle this week.', intents: ['research.news'], route: 'research', live: "'news cycle' matched cyclists; should be the news digest" },
  // ── news / research ──
  { text: 'what happened in the news this week', intents: ['research.news'], route: 'research' },
  { text: 'can you tell me what happened in AI this week in the news?', intents: ['research.news'], route: 'research' },
  { text: 'breaking news in ai', intents: ['research.news'], route: 'research' },
  { text: 'Solomon, what happened in the news cycle today?', intents: ['research.news'], route: 'research' },
  { text: 'Solomon, tell me what the news was today. Use research only.', intents: ['research.news'], route: 'research' },
  { text: "What's the latest on data center power demand?", intents: ['research.web', 'research.news'], route: 'research' },
  { text: "what's the latest on Cloudflare Workers pricing", intents: ['research.web'], route: 'research' },
  { text: 'who is the current CEO of Intel and when did they take over', intents: ['research.web'], route: 'research' },
  { text: 'what was patrick bet davids latest episode about', intents: ['research.web'], route: 'research' },
  { text: 'what happened on the patrik bet david podcast today', intents: ['research.web', 'research.news'], route: 'research' },
  { text: "what's the latest news on the Phoenix Suns", intents: ['research.web', 'research.news'], route: 'research' },
  { text: 'research skyreels v2 for solomon integration — license, hardware, can it run here', intents: ['research.web'], route: 'research' },
  { text: 'find the github repo YouTube AI Agent Studio by raunakpatil', intents: ['research.web'], route: 'research' },
  { text: 'is there a free open source email verifier I can use for my CRM instead of paying millionverifier or zerobounce?', intents: ['research.web'], route: 'research' },
  // ── answers ──
  { text: "What's the weather in Phoenix right now?", intents: ['question.weather'], route: 'question' },
  { text: 'whats the temp in london rn', intents: ['question.weather'], route: 'question' },
  { text: "Solomon, what's the weather like in Arizona right now?", intents: ['question.weather'], route: 'question' },
  { text: 'Solomon, what time is it? What?', intents: ['question.time'], route: 'question' },
  { text: 'What is 2 plus 2?', intents: ['question.fact'], route: 'question' },
  { text: 'Who won the 2022 FIFA World Cup?', intents: ['question.fact', 'research.web'], route: 'question' },
  { text: 'How tall is Mount Everest?', intents: ['question.fact'], route: 'question' },
  { text: 'coffee near me', intents: ['question.places-near'], route: 'question' },
  { text: 'what taco shops are near 16th street and McDowell in Phoenix', intents: ['question.places-near'], route: 'question' },
  { text: 'show me london', intents: ['question.gods-eye'], route: 'question' },
  { text: 'show me Phoenix', intents: ['question.gods-eye'], route: 'question' },
  { text: "Show me downtown Phoenix in God's Eye.", intents: ['question.gods-eye'], route: 'question' },
  { text: 'draft a text to Yordi telling him the onboarding build is ready to review', intents: ['comms.draft'], route: 'question' },
  { text: 'draft a follow-up text to the owner of Twoo Sweet about their website', intents: ['comms.draft'], route: 'question' },
  // ── the operator's records ──
  { text: 'how many warm leads do I have in the Orosolu CRM', intents: ['crm.read'], route: 'crm' },
  { text: "what's in my Ronin CRM pipeline today", intents: ['crm.read'], route: 'crm' },
  { text: 'bring up my crm', intents: ['crm.read'], route: 'crm' },
  { text: 'can you load my CRM?', intents: ['crm.read'], route: 'crm' },
  { text: 'open my crm please', intents: ['crm.read'], route: 'crm' },
  { text: 'Add a customer named Acme Corp with phone 555-0100 to my CRM', intents: ['crm.write'], route: 'crm' },
  { text: 'give me my revenue brief and the next best sales action', intents: ['crm.revenue'], route: 'crm' },
  { text: 'make money with my crm', intents: ['crm.revenue'], route: 'crm' },
  { text: 'what should I do next to make money?', intents: ['crm.revenue', 'decision'], route: 'crm' },
  { text: 'tell me whats on my todo list today', intents: ['connector.app'], route: 'connector' },
  // ── decisions ──
  { text: 'should I hire a second rep or wait until revenue is higher?', intents: ['decision'], route: 'decision' },
  { text: 'should I charge 125 dollars for a site if Ronin keeps 50 percent of the residual', intents: ['decision'], route: 'decision' },
  // ── making things ──
  { text: 'Make a poster for a bakery called Sweet Spot', intents: ['create.media'], route: 'create' },
  { text: 'make a logo for Orosolu', intents: ['create.media'], route: 'create' },
  { text: 'make me a poster of a football', intents: ['create.media'], route: 'create' },
  { text: "Make a commercial of what you're capable of", intents: ['showcase'], route: 'showcase' },
  { text: 'make a 10 second promo video for La Barquita', intents: ['showcase'], route: 'showcase' },
  { text: 'make a 3d printable phone stand', intents: ['fabrication'], route: 'fabrication' },
  { text: 'build a website for Twoo Sweet with anime.js animations', intents: ['codegen'], route: 'codegen' },
  { text: 'make me a website for asu.org', intents: ['codegen'], route: 'codegen' },
  { text: 'write me a typescript function markdownToHtml(src) for my blog', intents: ['codegen'], route: 'codegen' },
  // ── Solomon about itself ──
  { text: "you're not hearing me", intents: ['introspection.self-fault'], route: 'introspection' },
  { text: "you're not recognizing your wake word — I say Solomon and nothing happens, and barge-in doesn't stop you when I talk over you", intents: ['introspection.self-fault'], route: 'introspection' },
  { text: 'can you give me your system statuses?', intents: ['introspection.self'], route: 'introspection' },
  { text: 'tell me whats left to for your full functionality to be realized?', intents: ['introspection.self'], route: 'introspection' },
  { text: 'can you tell me what the status of your various node engines are internally?', intents: ['introspection.self'], route: 'introspection' },
  { text: "how are you doing — what's ready and what's not ready right now?", intents: ['introspection.self'], route: 'introspection' },
  { text: 'Solomon, can you read those sources to me?', intents: ['evidence-recall'], route: 'evidence-recall' },
  // ── conversation ──
  { text: 'I just watched a reel about tacos, it was hilarious', intents: ['conversation.remark'], route: 'conversation' },
];
