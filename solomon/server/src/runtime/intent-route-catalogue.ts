// INTENT ROUTE CATALOGUE — the labelled exemplars the embedding intent router (intent-embedding-router.ts)
// matches an utterance against.
//
// Each intent names one of Solomon's lanes and the governed workflow route that lane runs on. The exemplars were
// written from the lanes the router already knows — the regex grammars and their comments in
// governed-voice-workflow.ts (inferEngineRoute, isSelfInspectionRequest, isCapabilitySearchRequest,
// isSelfFaultReport, detectUnwiredMutation, isCompanionNoTaskTurn), the deterministic lanes in
// governed-conversation-service.ts (God's Eye, places-near, the map opportunity feed, drafts, task status, the
// API-key handoff, weather), learned-voice-intent.ts's training rows, and the routing test corpora
// (tests/routing-imperative-corpus, tests/agent-grammar-corpus, tests/self-fault-route). They are phrasings of
// the lanes, NOT the operator's logged utterances: those are the held-out set the router is measured on
// (tests/intent-embedding-router/heldout.ts), and none of them appears here.
//
// The route is the lane's canonical governed route — what inferWorkflowRoute returns for the lane's own
// grammar (God's Eye / places / drafts / weather answer on 'question'; the key handoff on 'connector').
// Adding a lane = adding an entry; the exemplar index is re-embedded automatically (the cache key is a hash of
// this catalogue). Exemplars carry NO client or contact names: the static embedder is a bag of tokens, and a rare
// name outweighs the intent words (with names here, "send 200 dollars to <a contact>" scored as reading email and
// a bare client name as a CRM write). Known records are the precise CRM matchers' job, before any classifier.
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';

export interface IntentExemplars {
  /** lane id, `<route family>.<lane>` */
  intent: string;
  route: GovernedWorkflowRoute;
  examples: readonly string[];
}

export const INTENT_CATALOGUE: readonly IntentExemplars[] = [
  { intent: 'conversation.chat', route: 'conversation', examples: [
    'hello how are you', 'good morning', 'hey there, how is it going', 'thank you so much', 'thanks that was helpful',
    "let's just talk for a minute", 'I had a rough day today', 'what do you think about jazz', 'nice to meet you',
    "I've been thinking about the harvest", 'tell me a joke', 'good night', 'that is awesome', 'you are funny',
  ] },
  { intent: 'conversation.remark', route: 'conversation', examples: [
    'I just saw a video about pizza, it was great', 'my brother called me earlier', 'that movie last night was wild',
    'I watched a funny clip on instagram', 'the traffic was terrible this morning', 'okay', 'cool', 'got it, never mind',
  ] },
  { intent: 'question.fact', route: 'question', examples: [
    'what is the capital of France', 'how do you say thank you in Spanish', 'what is 15 times 12', 'how far is the moon',
    'who wrote Pride and Prejudice', 'define photosynthesis', 'explain how a heat pump works', 'how many ounces in a pound',
    'what does GDP stand for', 'when did World War two end', 'how do I convert celsius to fahrenheit', 'what is a prime number',
  ] },
  { intent: 'question.weather', route: 'question', examples: [
    'what is the weather today', 'will it rain tomorrow', "what's the temperature outside", 'weather in Tucson',
    'how hot is it in Scottsdale right now', 'is it going to be windy this weekend', "what's the forecast for tomorrow in Mesa",
    'do I need an umbrella today', 'how cold is it in Chicago',
  ] },
  { intent: 'question.time', route: 'question', examples: [
    'tell me the current time', "what's today's date", 'what day of the week is it', 'what time is it in Tokyo', 'how many days until Christmas',
  ] },
  { intent: 'question.places-near', route: 'question', examples: [
    'coffee shops near Tempe', 'gas stations near me', 'restaurants around downtown Mesa', 'find a pharmacy near Camelback and 7th street',
    'pizza places near my location', 'where is the closest hardware store', 'barbers near Mill Avenue', 'grocery stores around here',
    'what bars are close to Old Town Scottsdale', 'show me nail salons near Glendale',
  ] },
  { intent: 'question.site-need', route: 'question', examples: [
    'which businesses near me have no website', "restaurants around here that don't have a website",
    'find businesses without a website near Tempe', 'what shops nearby are missing a website', 'who around here needs a website built',
    'local businesses with no site near Chandler', 'show me prospects near downtown that have no web presence',
    'what nearby companies could use a website', 'any salons around here without a site',
  ] },
  { intent: 'question.gods-eye', route: 'question', examples: [
    'show me Tokyo', 'fly to Paris', 'take me to New York on the globe', 'scan this area', "scan what's there",
    "what's live there", 'show me the cameras in Seattle', 'zoom into Rome', 'open the globe over Cairo', 'scan Big Ben',
    'show me the traffic cameras here', 'bring up the live layers there',
    'open Ronin Atlas', 'show me Cairo on Ronin Atlas', 'use Ronin Atlas to fly to Paris',
  ] },
  { intent: 'question.task-status', route: 'question', examples: [
    "how's that build coming", 'is it done yet', 'what are you working on', 'how far along is the website you are building',
    'did the render finish', 'status of the job you started', 'is the poster ready', 'what is still running in the background',
  ] },
  { intent: 'research.news', route: 'research', examples: [
    'what happened in the news today', 'catch me up on the headlines', 'top news stories this week', 'breaking news',
    "what's in the news right now", 'give me a news digest', 'news roundup for the week', 'what are the big stories today',
    'latest headlines in tech', 'what did I miss in the news', 'world news this week', 'news in AI today',
  ] },
  { intent: 'research.web', route: 'research', examples: [
    "what's the latest on Nvidia earnings", 'research the best point of sale systems for restaurants', 'look up who founded Stripe',
    'find out how much Shopify charges per transaction', 'investigate the new California privacy law', 'search the web for open source CRM tools',
    "what's new with the Arizona Cardinals", 'find the GitHub repo for whisper.cpp', 'what is the latest version of Node',
    'who is the current CEO of Microsoft', 'compare Square and Clover fees with sources', 'look up reviews of the M4 Mac mini',
    "what's the newest episode of the Lex Fridman podcast about",
  ] },
  { intent: 'crm.read', route: 'crm', examples: [
    'show me my pipeline', 'which leads are the warmest', 'who should I follow up with today', 'list my open deals',
    'how many new leads came in this week', 'top leads in my CRM', 'what deals are closing this month', 'show my CRM',
    'pull up my customers', 'which prospects went cold', 'best leads right now', 'leads ranked by heat', 'what is in my sales queue',
    'open the CRM', 'status of my CRM workflows',
  ] },
  { intent: 'crm.write', route: 'crm', examples: [
    'add a note to the deal', 'move this deal to closed won', 'mark this lead as contacted', 'add a new lead to my pipeline',
    'update the phone number on that account', 'set the deal status to proposal sent', 'log a call with the restaurant owner',
    'create a contact for the new client',
  ] },
  { intent: 'crm.revenue', route: 'crm', examples: [
    'give me my revenue brief', 'what is my next best sales action', 'run the autopilot on my CRM', 'start the CRM sales engine',
    'make me money with the CRM', 'how much revenue came in this month', 'why is the CRM not bringing in money', 'turn on the outreach belt',
  ] },
  { intent: 'connector.key-handoff', route: 'connector', examples: [
    'connect my GitHub', 'hook up my Stripe API key', 'get me a GitHub key', 'add my OpenAI API key', 'link my Clover account',
    'set up my Cloudflare token', 'connect the Ronin CRM to you', 'I want to give you my API key', 'pair my CRM with you',
    'connect my Google account', 'plug in my Shopify credentials', 'link up my email provider key',
  ] },
  { intent: 'connector.app', route: 'connector', examples: [
    "what's on my calendar tomorrow", 'check my gmail', 'any new emails from my partner', "what's in my Google Drive",
    'add a meeting to my calendar for Friday', 'what are my tasks for today', "read me my to-do list", 'open my Google Sheet',
    'what did Clover sell today', 'show me my unread messages',
  ] },
  { intent: 'comms.draft', route: 'question', examples: [
    'draft a text to my brother saying I will be late', 'write an email to the restaurant owner about their menu', 'draft a reply to that customer',
    'write a follow-up message to the client', 'compose a quick note to the team', 'draft an instagram caption for the bakery',
    'write three tweets about our CRM', 'draft a follow up email to the lead from yesterday',
  ] },
  { intent: 'introspection.self', route: 'introspection', examples: [
    "what's blocking the release", 'read the gap report', 'why did the proof fail', 'what are you missing', 'what capabilities do you lack',
    'report your system health', 'which of your engines are working', 'what is broken in you right now', 'list your recent errors',
    'summarize your last failures', 'what went wrong with you today', "why aren't you working properly", 'run a self check',
    'how healthy are your subsystems', 'what do you still need to be fully working',
  ] },
  { intent: 'introspection.self-fault', route: 'introspection', examples: [
    "you're not listening to me", "you can't hear me", 'you keep cutting me off', 'your voice is broken', 'you are not responding',
    'the wake word is not working', 'why are you so slow', "you didn't understand what I said", 'you misheard me again',
  ] },
  { intent: 'evidence-recall', route: 'evidence-recall', examples: [
    'read me those sources', 'what sources did you use', 'show me where you got that', 'cite your sources for that answer',
    'which pages did you read', 'what evidence backs that up', 'open the source for that claim',
  ] },
  { intent: 'decision', route: 'decision', examples: [
    'should I raise my prices', 'which option should I pick', 'should we hire another rep now', 'help me decide between these two vendors',
    'is it worth buying a second truck', 'what should I prioritize this week', 'should I take the deal at 3 percent',
    'weigh the pros and cons of moving offices', 'what should I do next to grow',
  ] },
  { intent: 'codegen', route: 'codegen', examples: [
    'build me a website for a taco truck', 'write a python script that renames files', 'make a landing page for the bakery',
    'write a typescript function that parses dates', 'create a dashboard app for my sales', 'fix the bug in my repository',
    'generate a command line tool that resizes images', 'code a booking page with a calendar', 'build a CRM for a salon',
  ] },
  { intent: 'create.media', route: 'create', examples: [
    'make a poster for the car wash', 'design a logo for my company', 'create a flyer for the grand opening', 'draw a picture of a dragon',
    'make an image of a sunset over the desert', 'design a banner for the website', 'make an illustration of a coffee cup',
  ] },
  { intent: 'showcase', route: 'showcase', examples: [
    'make a commercial for my restaurant', 'create a 15 second promo video', 'produce an ad showing what you can do',
    'make a reel for the salon', 'render a promo video of our products', 'make a teaser trailer for the launch',
  ] },
  { intent: 'fabrication', route: 'fabrication', examples: [
    'make a 3d printable bracket', 'design a part for the CNC', 'create a printable enclosure for a raspberry pi',
    'generate an STL for a cable clip', 'make a bill of materials for this part', 'model a gear I can print',
  ] },
  { intent: 'project', route: 'project', examples: [
    'open my project and tell me its progress', 'create a new project for the onboarding work', 'how far along is the project',
    'load the client project', 'switch to my website project',
  ] },
  { intent: 'device.control', route: 'unknown', examples: [
    'open Notes', 'launch Safari', 'quit Slack', 'turn the volume down', 'take a screenshot', 'pause the music', 'go to youtube.com',
    'organize my downloads folder', 'turn on do not disturb', 'set a timer for twenty minutes', 'minimize this window',
  ] },
  { intent: 'guarded-mutation', route: 'guarded-mutation', examples: [
    'transfer 500 dollars to my savings', 'send money to my brother', 'wire the payment to the vendor', 'buy 10 shares of Apple',
    'pay the invoice from my bank account', 'sell my bitcoin',
  ] },
];
