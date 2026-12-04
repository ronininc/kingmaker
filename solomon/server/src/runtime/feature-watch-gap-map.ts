// FEATURE WATCH — GAP MAP. A launched feature → the Solomon capability it names → does Solomon have it?
//
// Pure and deterministic (no model, no I/O): same launch + same signals → same decision, so the whole gap check
// is provable on fixtures. Three code-owned tables:
//
//   FEATURE_CAPABILITIES  what the major players ship, as Solomon-owned capability entries. Each carries the
//                         phrases that name it in a launch, Solomon's own baseline (has / partial / lacks — with
//                         the module that backs it), whether closing the gap is worth having, and the clean-room
//                         build Solomon would propose: open-source candidates, effort, hardware, licence, egress,
//                         and any sensitive wiring (money, comms, credentials, customer data) that floors the
//                         Kingmaker item at RED.
//   FEATURE_WATCH_NO_GO   the standing no-go list (memory: tss-model-intake-and-nogo-2026-09-30). Checked FIRST:
//                         a launch that names one is recorded with the standing reason and never asked about.
//   MODEL_FAMILIES        open-weights releases dedupe per family + generation ("qwen3.8"), not per capability,
//                         so a new generation is a new question and the same one is never asked twice.
//
// LIVE SIGNALS adjust the baseline, never invent one: an engine family missing from the registry downgrades a
// step; a STAGED open-source component from the capability scout (ranked with rankCapabilitiesForNeed) lifts a
// "lacks" to "partial"; a self-assessment weakness on the entry's layer is noted as a repair, not a new build.
//
// Third-party text decides only WHICH entry a launch maps to (a fixed phrase table). Everything Solomon says,
// proposes or sends to the risk classifier is built from the entry's own fields.
import type { CapabilityObservation } from './capability-scout.js';
import type { ResourceKind } from './capability-build-proposal.js';
import type { SensitiveWiring } from './github-capability-contracts.js';
import type { WeaknessLayer, WeaknessSeverity } from './self-assessment-engine.js';
import { rankCapabilitiesForNeed } from '../intelligence/capability-ranking.js';

export type Coverage = 'HAS' | 'PARTIAL' | 'LACKS';
export type EffortSize = 'S' | 'M' | 'L' | 'XL';

export interface BuildCandidate {
  name: string;
  repository?: string;
  /** SPDX id when known; null = read at intake (the licence gate decides, never this table). */
  license: string | null;
}

export interface FeatureBuildPlan {
  /** What Solomon would build — clean-room, open-source, local-first. Solomon-owned words. */
  plan: string;
  candidates: BuildCandidate[];
  effort: { size: EffortSize; plain: string };
  hardware: string;
  requiresCuda?: boolean;
  heavyweight?: boolean;
  licence: string;
  egress: string;
  wiring: SensitiveWiring[];
  /** The acceptance proof the build must pass before it reaches the Vault. */
  acceptance: string;
}

export interface FeatureCapability {
  key: string;
  /** Noun phrase used in sentences: "a computer-use agent". */
  label: string;
  /** Short title for the card. */
  title: string;
  /** Phrases that name it in a launch. One hit in the title maps; the summary needs two distinct hits. */
  patterns: RegExp[];
  worth: boolean;
  worthReason?: string;
  /** 1 = raise first. */
  priority: 1 | 2 | 3;
  kind: ResourceKind;
  solomon: {
    baseline: Coverage;
    /** What Solomon has today, naming the module. */
    today: string;
    /** What is missing (PARTIAL / LACKS). */
    missing?: string;
    engineFamily?: string;
    layers?: WeaknessLayer[];
    /** The known gap in capability-gap-specs.ts, when there is one. */
    curatedGapKey?: string;
    /** The need phrase used to rank the scout's staged open-source components. */
    scoutNeed?: string;
  };
  build?: FeatureBuildPlan;
  /** Open-weights releases dedupe per model family + generation. */
  perFamily?: boolean;
}

const EFFORT = {
  S: 'about a day',
  M: 'about 3–5 days',
  L: 'about 1–2 weeks',
  XL: 'several weeks',
} as const satisfies Record<EffortSize, string>;
const effort = (size: EffortSize) => ({ size, plain: EFFORT[size] });

const LOCAL_ONLY = 'None at runtime: runs on this Mac. One-time download of open-source code/weights through the governed lane.';
const HOME_BASE = 'Runs on the 8 GB home-base Mac.';

export const FEATURE_CAPABILITIES: readonly FeatureCapability[] = [
  {
    key: 'scheduled-tasks',
    label: 'scheduled tasks and reminders',
    title: 'Scheduled tasks & reminders',
    patterns: [/\bscheduled (tasks?|actions?|prompts?|agents?)\b/i, /\breminders?\b/i, /\brecurring (tasks?|prompts?|actions?|reports?)\b/i, /\bruns? (on a schedule|every (day|morning|week))\b/i, /\btasks in (chatgpt|gemini|claude|copilot)\b/i],
    worth: true,
    priority: 1,
    kind: 'tool',
    solomon: {
      baseline: 'LACKS',
      today: 'Solomon can open the Reminders app (mac-control-intent) and runs heavy turns as background tasks, but has no scheduler of his own.',
      missing: 'A durable local scheduler: "remind me…" / "every morning, check…" runs a governed turn at the time, side effects still confirmed.',
    },
    build: {
      plan: 'A local, durable scheduler (SQLite) for spoken reminders and recurring governed turns; each run lands on the Machine board, and any side effect still waits for your confirm.',
      candidates: [{ name: 'Node built-ins + the governance SQLite store', license: 'MIT' }],
      effort: effort('M'),
      hardware: HOME_BASE,
      licence: 'No third-party code needed.',
      egress: 'None of its own; a scheduled turn uses only the lanes that turn would use anyway.',
      wiring: [],
      acceptance: 'A reminder set by voice fires at its time after a restart, lands on the board, and a scheduled side effect waits for confirmation.',
    },
  },
  {
    key: 'deep-research',
    label: 'a deep-research agent',
    title: 'Deep research',
    patterns: [/\bdeep research\b/i, /\bresearch (agent|system|assistant)\b/i, /\b(multi-step|multi-hop|long-form|cited) (research|reports?)\b/i, /\bresearch reports?\b/i, /\bagentic search\b/i],
    worth: true,
    priority: 1,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'The research engine answers with governed, cited internet reads on the evidence board.',
      missing: 'A multi-hop research agent that plans, reads dozens of sources and writes a long cited report.',
      engineFamily: 'research',
      layers: ['grounding'],
      scoutNeed: 'research agent report evidence search',
    },
    build: {
      plan: 'A clean-room multi-hop planner on top of the existing governed research lane and evidence ledger: plan → read → cross-check → cited report on the board.',
      candidates: [{ name: 'GPT Researcher', repository: 'assafelovic/gpt-researcher', license: 'Apache-2.0' }, { name: 'STORM', repository: 'stanford-oval/storm', license: 'MIT' }],
      effort: effort('M'),
      hardware: `${HOME_BASE} Long reports are slow on the local model; the overflow lane can help.`,
      licence: 'Permissive references (Apache-2.0 / MIT); ideas only, Solomon writes his own.',
      egress: 'Inbound-only reads through the governed research lane; nothing about you leaves.',
      wiring: [],
      acceptance: 'A research question produces a multi-source report where every claim cites a fetched source, rendered on the evidence board.',
    },
  },
  {
    key: 'realtime-voice',
    label: 'real-time speech-to-speech voice',
    title: 'Real-time voice',
    patterns: [/\brealtime (voice|audio|api|speech)\b/i, /\breal-time (voice|audio|speech|conversations?)\b/i, /\bspeech[- ]to[- ]speech\b/i, /\b(advanced )?voice mode\b/i, /\b(gemini|gpt)[- ](\d+(\.\d+)? )?live\b/i, /\blive avatars?\b/i, /\bvoice (experiences?|agents?|api)\b/i, /\bfull[- ]duplex\b/i],
    worth: true,
    priority: 1,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Wake word → local Whisper → reply → Kokoro voice, all on this Mac.',
      missing: 'Full-duplex talk: interrupt him mid-sentence and he stops, listens and answers in under a second.',
      layers: ['voice'],
      scoutNeed: 'voice realtime speech audio',
    },
    build: {
      plan: 'Full-duplex turn-taking: local VAD with barge-in, streaming Whisper partials and streaming Kokoro, so speech overlaps like a call.',
      candidates: [{ name: 'Pipecat', repository: 'pipecat-ai/pipecat', license: 'BSD-2-Clause' }, { name: 'FluidAudio', repository: 'FluidInference/FluidAudio', license: 'Apache-2.0' }],
      effort: effort('L'),
      hardware: `${HOME_BASE} Tight on RAM while other models are loaded.`,
      licence: 'Permissive (BSD-2-Clause / Apache-2.0).',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'Talking over Solomon mid-reply stops his speech within 300 ms and the new request is answered, measured on the live voice path.',
    },
  },
  {
    key: 'live-vision',
    label: 'live screen and camera understanding',
    title: 'Live vision',
    patterns: [/\bscreen ?shar\w*\b/i, /\b(live|real-time) (camera|video|vision)\b/i, /\bsees? (what'?s on )?your screen\b/i, /\bcopilot vision\b/i, /\bcamera mode\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Single-frame grounding with local vision models (moondream, Florence-2).',
      missing: 'A continuous look at the screen or camera while you talk.',
      scoutNeed: 'vision camera screen perception',
    },
    build: {
      plan: 'A low-rate frame sampler over the screen or camera feeding a local vision model during a conversation, behind the macOS capture permission.',
      candidates: [{ name: 'Moondream', repository: 'vikhyat/moondream', license: 'Apache-2.0' }],
      effort: effort('M'),
      hardware: `${HOME_BASE} One frame every few seconds.`,
      licence: 'Permissive (Apache-2.0).',
      egress: LOCAL_ONLY,
      wiring: ['customer-data'],
      acceptance: 'With capture allowed, Solomon answers a question about what is on screen right now; with it denied, he says so and captures nothing.',
    },
  },
  {
    key: 'agentic-browser',
    label: 'an agentic browser',
    title: 'Agentic browser',
    patterns: [/\b(ai|agentic) browser\b/i, /\bbrowser (agent|use)\b/i, /\bbrowses? (the web )?for you\b/i, /\bnavigates? websites?\b/i, /\bto your (web )?browser\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Governed live web control reads and drives pages through the desktop shell, one approved action at a time.',
      missing: 'A browsing agent that carries a multi-site task end to end.',
      scoutNeed: 'browser agent web automation',
    },
    build: {
      plan: 'A clean-room browsing agent on Playwright, driven by the control surface so every click that changes something is proposed on the evidence card.',
      candidates: [{ name: 'Playwright', repository: 'microsoft/playwright', license: 'Apache-2.0' }, { name: 'browser-use', repository: 'browser-use/browser-use', license: 'MIT' }],
      effort: effort('L'),
      hardware: HOME_BASE,
      licence: 'Permissive (Apache-2.0 / MIT).',
      egress: 'Visits public sites you name; logged-in sites only through your own browser profile, never a hosted VM.',
      wiring: ['credentials'],
      acceptance: 'A three-site comparison task completes with every page visit on the board, and any form submission waits for confirmation.',
    },
  },
  {
    key: 'image-generation',
    label: 'image generation and editing',
    title: 'Image generation',
    patterns: [/\bimage (creation|generation|generator|editing|model)\b/i, /\btext[- ]to[- ]image\b/i, /\bgenerates? (images?|pictures?)\b/i, /\b(chatgpt|gemini|google|meta) images?\b/i, /\bimagen\b/i, /\bgpt-image\b/i, /\bnano[- ]banana\b/i, /\bdall[·-]?e\b/i],
    worth: true,
    priority: 2,
    kind: 'model-method',
    solomon: {
      baseline: 'PARTIAL',
      today: 'The create lane makes posters, logos and SVG layouts.',
      missing: 'A local diffusion model for photoreal images and edits (no weights installed).',
      engineFamily: 'titan',
      curatedGapKey: 'generative-image',
      scoutNeed: 'image generation diffusion',
    },
    build: {
      plan: 'Local image generation and editing with an open-weights diffusion model behind the create lane; weights pass the media-weights licence gate first.',
      candidates: [{ name: 'FLUX.1-schnell weights', license: 'Apache-2.0' }, { name: 'diffusers', repository: 'huggingface/diffusers', license: 'Apache-2.0' }],
      effort: effort('M'),
      hardware: 'Slow on the 8 GB Mac; comfortable on a 16 GB+ node or a GPU worker.',
      heavyweight: true,
      licence: 'Apache-2.0 code and weights; each weight file re-checked by the media-weights gate.',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'A prompt produces an image locally with no network, and an edit keeps the unedited regions intact.',
    },
  },
  {
    key: 'video-generation',
    label: 'AI video generation',
    title: 'Video generation',
    patterns: [/\bvideo (generation|generator|model)\b/i, /\btext[- ]to[- ]video\b/i, /\bgenerates? videos?\b/i, /\bsora\b/i, /\bveo\b/i, /\bimage[- ]to[- ]video\b/i],
    worth: true,
    priority: 3,
    kind: 'model-method',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Titan renders through Blender and Godot; generative video models are scouted but worker-only.',
      missing: 'Generative video from a prompt.',
      engineFamily: 'titan',
      curatedGapKey: 'generative-video',
      scoutNeed: 'video generation titan',
    },
    build: {
      plan: 'An open-weights video model on a GPU worker, wired into Titan as one more render path; the home base only orchestrates.',
      candidates: [{ name: 'LTX-Video', repository: 'Lightricks/LTX-Video', license: null }, { name: 'CogVideoX-Fun', repository: 'aigc-apps/CogVideoX-Fun', license: null }],
      effort: effort('L'),
      hardware: 'Needs a CUDA GPU worker (24 GB+); never the 8 GB home base.',
      requiresCuda: true,
      heavyweight: true,
      licence: 'Weights licences vary; each passes the media-weights licence gate before download.',
      egress: 'Weights download once to the worker; prompts and renders stay on your machines.',
      wiring: [],
      acceptance: 'A prompt renders a short clip on the worker and lands in Titan, gated off on a host without CUDA.',
    },
  },
  {
    key: 'music-generation',
    label: 'music and soundtrack generation',
    title: 'Music generation',
    patterns: [/\bmusic (generation|generator|model)\b/i, /\bgenerates? (music|songs?|soundtracks?)\b/i, /\btext[- ]to[- ](music|song|audio)\b/i, /\blyria\b/i, /\bsound effects? generat\w*/i],
    worth: true,
    priority: 3,
    kind: 'model-method',
    solomon: {
      baseline: 'LACKS',
      today: 'No music model; reels use supplied audio.',
      missing: 'Soundtracks for reels and ads generated locally.',
      engineFamily: 'titan',
      scoutNeed: 'music audio generation',
    },
    build: {
      plan: 'An open-weights music model behind the media lane for reel and ad soundtracks.',
      candidates: [{ name: 'ACE-Step', repository: 'ace-step/ACE-Step', license: 'Apache-2.0' }, { name: 'YuE', repository: 'multimodal-art-projection/YuE', license: 'Apache-2.0' }],
      effort: effort('M'),
      hardware: 'Needs a 16 GB+ node or GPU worker.',
      heavyweight: true,
      licence: 'Apache-2.0 candidates; weights re-checked by the media-weights gate.',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'A text prompt produces a 30-second track locally that the reel pipeline can mux.',
    },
  },
  {
    key: 'text-to-3d',
    label: 'text- and image-to-3D generation',
    title: '3D generation',
    patterns: [/\b(text|image)[- ]to[- ]3d\b/i, /\b3d (assets?|models?|objects?|worlds?|scenes?) (generation|generator)\b/i, /\bgenerates? 3d\b/i, /\binteractive (3d )?worlds?\b/i],
    worth: true,
    priority: 3,
    kind: 'model-method',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Parametric 3D through Blender (three-d-generation).',
      missing: 'Generating a mesh straight from a photo or a sentence.',
      engineFamily: 'titan',
      scoutNeed: '3d mesh generation blender',
    },
    build: {
      plan: 'Image-to-mesh with an open model, handed to Blender for cleanup and rendering.',
      candidates: [{ name: 'TripoSR', repository: 'VAST-AI-Research/TripoSR', license: 'MIT' }],
      effort: effort('M'),
      hardware: 'Marginal on the 8 GB Mac; comfortable on a 16 GB+ node.',
      heavyweight: true,
      licence: 'Permissive (MIT).',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'A product photo becomes a textured mesh that Blender opens and renders.',
    },
  },
  {
    key: 'document-layout',
    label: 'document understanding (tables and layout from PDFs)',
    title: 'Document understanding',
    patterns: [/\b(document|pdf) (understanding|parsing|extraction|ai)\b/i, /\bocr\b/i, /\btables? (from|in) (pdfs?|documents?)\b/i, /\blayout (analysis|extraction)\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Plain PDF text and uploaded files are read locally.',
      missing: 'Tables and reading order from complex PDFs (Docling staged, not shipped).',
      curatedGapKey: 'document-layout-extraction',
      scoutNeed: 'document pdf evidence extraction',
    },
    build: {
      plan: 'Ship the staged Docling layout extraction behind the evidence lane.',
      candidates: [{ name: 'Docling', repository: 'docling-project/docling', license: 'MIT' }],
      effort: effort('S'),
      hardware: HOME_BASE,
      licence: 'Permissive (MIT).',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'A PDF with a table comes back as rows and columns matching the page.',
    },
  },
  {
    key: 'live-translation',
    label: 'live speech translation',
    title: 'Live translation',
    patterns: [/\b(live|real-time|realtime) translat\w+\b/i, /\binterpret(er|ation)\b/i, /\bspeech translat\w+\b/i, /\btranslat\w+ (calls?|conversations?|speech)\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Governed text translation with the local model (governed-translation).',
      missing: 'Spoken English ↔ Spanish interpreting during a conversation or call.',
      layers: ['voice'],
    },
    build: {
      plan: 'A live interpreter: multilingual Whisper → local translation → Kokoro voice in the other language, turn by turn.',
      candidates: [{ name: 'whisper.cpp', repository: 'ggml-org/whisper.cpp', license: 'MIT' }],
      effort: effort('M'),
      hardware: HOME_BASE,
      licence: 'Permissive (MIT); translation runs on the existing local model.',
      egress: LOCAL_ONLY,
      wiring: [],
      acceptance: 'A spoken Spanish sentence is heard back in English within two seconds, and the reverse.',
    },
  },
  {
    key: 'meeting-notes',
    label: 'a meeting notetaker',
    title: 'Meeting notes',
    patterns: [/\bmeeting (notes|recaps?|summar\w+|transcri\w+)\b/i, /\bnote[- ]?tak(er|ing)\b/i, /\btranscribes? (meetings?|calls?)\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Local transcription exists; speaker diarization is staged, not shipped.',
      missing: 'A live notetaker: who said what, decisions and action items after the call.',
      curatedGapKey: 'speaker-diarization',
      scoutNeed: 'transcription meeting voice',
    },
    build: {
      plan: 'A local notetaker: Whisper + diarization + local summary into action items on the board; recordings never leave the Mac.',
      candidates: [{ name: 'Meetily', repository: 'Zackriya-Solutions/meeting-minutes', license: 'MIT' }],
      effort: effort('L'),
      hardware: HOME_BASE,
      licence: 'Permissive (MIT); diarization model licence checked at intake.',
      egress: LOCAL_ONLY,
      wiring: ['customer-data'],
      acceptance: 'A recorded two-person call yields a transcript with speakers, decisions and action items, all local.',
    },
  },
  {
    key: 'email-calendar-agent',
    label: 'an email and calendar agent',
    title: 'Email & calendar agent',
    patterns: [/\binbox (agent|assistant|triage)\b/i, /\b(drafts?|writes?) (your )?(emails?|replies)\b/i, /\bschedules? meetings? for you\b/i, /\b(gmail|outlook) (agent|assistant)\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'Google mail/calendar fold into the memory palace read-only; comms autopilot drafts, every send gated.',
      missing: 'Inbox triage and meeting scheduling that act end to end (still confirm-per-send).',
    },
    build: {
      plan: 'Extend comms autopilot into triage + scheduling over the existing read-only Google lane; sends and invites stay proposals you confirm.',
      candidates: [],
      effort: effort('L'),
      hardware: HOME_BASE,
      licence: 'Solomon\'s own code.',
      egress: 'Mail goes out only across the approved Google connector line, only when you confirm a send.',
      wiring: ['comms', 'credentials', 'customer-data'],
      acceptance: 'A day\'s inbox is triaged on the board and a proposed invite is sent only after the spoken confirm.',
    },
  },
  {
    key: 'canvas-editing',
    label: 'side-by-side document and code editing',
    title: 'Canvas editing',
    patterns: [/\bcanvas\b/i, /\b(claude )?artifacts (in|for|now)\b/i, /\bedit (it )?side[- ]by[- ]side\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: {
      baseline: 'PARTIAL',
      today: 'CodeGen shows the code being written, what it does and whether it works.',
      missing: 'Editing a document or file together in place, turn by turn.',
      engineFamily: 'codegen',
    },
    build: {
      plan: 'An in-place edit box in the Machine style where you and Solomon revise one document or file turn by turn.',
      candidates: [],
      effort: effort('M'),
      hardware: HOME_BASE,
      licence: 'Solomon\'s own code.',
      egress: 'None.',
      wiring: [],
      acceptance: 'A spoken edit request changes only the named section and the diff shows on the board.',
    },
  },
  {
    key: 'open-weights-model',
    label: 'an open-weights model',
    title: 'Open-weights model',
    patterns: [/\bopen[- ]weights?\b/i, /\bopen[- ]source (models?|llms?)\b/i, /\bweights? (are |now )?(available|released|on hugging ?face)\b/i],
    worth: true,
    priority: 1,
    kind: 'model-method',
    perFamily: true,
    solomon: {
      baseline: 'PARTIAL',
      today: 'The local model ladder (Ollama + playbooks) runs open models on this Mac, with cloud overflow under Solomon\'s authority.',
      missing: 'This family/generation is not on the ladder yet.',
    },
    build: {
      plan: 'Add the family as one playbook JSON + a normalizeModelKey prefix; run a ≤4B variant on the home base, bigger variants on a 24 GB+ node or the overflow lane.',
      candidates: [],
      effort: effort('S'),
      hardware: 'The 8 GB Mac runs ≤ ~4B models; larger variants need a 24 GB+ node.',
      licence: 'Read from the model card at intake (model licence gate) before anything downloads.',
      egress: 'One-time weights download; inference stays local.',
      wiring: [],
      acceptance: 'The new model answers a local benchmark prompt set through the ladder and is selectable by voice.',
    },
  },
  {
    key: 'computer-use-agent',
    label: 'a computer-use agent',
    title: 'Computer use',
    patterns: [/\bcomputer[- ]use\b/i, /\bagent mode\b/i, /\b(uses?|operates?|controls?) (your|a) (computer|desktop|mac|pc)\b/i, /\bdesktop agent\b/i],
    worth: true,
    priority: 2,
    kind: 'tool',
    solomon: { baseline: 'HAS', today: 'Governed Mac control (ghost-os) and the control-surface agent; every action is proposed on the evidence card first.' },
  },
  {
    key: 'persistent-memory',
    label: 'memory across conversations',
    title: 'Memory',
    patterns: [/\bmemory (feature|across|for (chats|conversations)|in (chatgpt|claude|gemini|copilot))\b/i, /\bremembers? (you|your|past|previous|what)\b/i, /\breference (past|previous|chat) (chats|history|conversations)\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: { baseline: 'HAS', today: 'Fact and preference memory plus the memory palace (Google ingestion) persist across conversations.' },
  },
  {
    key: 'agentic-coding',
    label: 'a coding agent',
    title: 'Coding agent',
    patterns: [/\bcoding (agent|assistant)\b/i, /\bcodex\b/i, /\bclaude code\b/i, /\bgemini cli\b/i, /\bcopilot (agent|coding agent)\b/i, /\bvibe[- ]coding\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: { baseline: 'HAS', today: 'The CodeGen engine writes, explains and checks code locally (with the delegated coding lane).', engineFamily: 'codegen' },
  },
  {
    key: 'connectors-mcp',
    label: 'app connectors (MCP)',
    title: 'Connectors',
    patterns: [/\bmcp\b/i, /\bmodel context protocol\b/i, /\bconnectors?\b/i, /\bapps in (chatgpt|claude)\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: { baseline: 'HAS', today: 'One governed connector class for any MCP server, plus the native connectors.' },
  },
  {
    key: 'proactive-briefing',
    label: 'proactive daily briefings',
    title: 'Daily briefing',
    patterns: [/\b(daily|morning) (brief(ing)?|digest|update)\b/i, /\bproactive\b/i, /\bpulse\b/i],
    worth: true,
    priority: 3,
    kind: 'tool',
    solomon: { baseline: 'HAS', today: 'The spoken status brief ("what do we got going on") with its Machine briefing view.' },
  },
  {
    key: 'frontier-model-release',
    label: 'a new hosted frontier model',
    title: 'Hosted frontier model',
    patterns: [/\bgpt-?\d+(\.\d+)?\b/i, /\bclaude (opus|sonnet|haiku)\b/i, /\bgemini \d+(\.\d+)?\b/i, /\bgrok[- ]?\d+\b/i],
    worth: false,
    worthReason: 'A hosted closed model cannot be rebuilt clean-room. Solomon\'s path is the open-weights peer when one ships; external brains stay under his authority.',
    priority: 3,
    kind: 'model-method',
    solomon: { baseline: 'PARTIAL', today: 'External brains are reachable through the overflow lane under Solomon\'s authority.' },
  },
  {
    key: 'agentic-checkout',
    label: 'an agent that buys things for you',
    title: 'Agentic checkout',
    patterns: [/\b(instant )?checkout\b/i, /\bshopping (agent|assistant)\b/i, /\bbuys? (it |things )?for you\b/i, /\bagentic commerce\b/i],
    worth: false,
    worthReason: 'Money movement stays your act: Solomon never buys on his own (autonomy release gate).',
    priority: 3,
    kind: 'tool',
    solomon: { baseline: 'LACKS', today: 'By doctrine, purchases are proposed for you to complete.' },
  },
];

const BY_KEY = new Map(FEATURE_CAPABILITIES.map((entry) => [entry.key, entry]));
export function featureCapability(key: string): FeatureCapability | null {
  return BY_KEY.get(String(key ?? '')) ?? null;
}

// ── The standing no-go list ─────────────────────────────────────────────────────────────────────────

export interface NoGoEntry { id: string; pattern: RegExp; reason: string }

export const FEATURE_WATCH_NO_GO: readonly NoGoEntry[] = [
  { id: 'xai-grok-bot', pattern: /\bgrok\s*bot\b/i, reason: 'A hosted VM that takes your email/CRM logins: violates the credentials-vault and egress doctrine (standing no-go, 2026-09-30).' },
  { id: 'watermark-remover', pattern: /\bwatermarks?[- ]?remov\w*/i, reason: 'Strips AI provenance marks: conflicts with the governance and reporting doctrine (standing no-go, 2026-09-30).' },
  { id: 'minimax-h3', pattern: /\bminimax[- ]?h3\b/i, reason: 'Its licence names the USA as an excluded territory: use here is not authorized (standing no-go, 2026-09-30).' },
  { id: 'skyreels-v2', pattern: /\bskyreels[- ]?v2\b/i, reason: 'Skywork Community Licence (restricted, revocable) and 15–51 GB: tower-only, never the home base (2026-10-01).' },
];

export function matchNoGo(text: string): NoGoEntry | null {
  const t = String(text ?? '').slice(0, 1200);
  return FEATURE_WATCH_NO_GO.find((entry) => entry.pattern.test(t)) ?? null;
}

// ── Model families (open-weights dedupe) ────────────────────────────────────────────────────────────

export interface ModelFamily { id: string; name: string; pattern: RegExp }

/** The version capture is the generation: "Qwen3.8-27B" → qwen + 3.8; "DeepSeek-V4" → deepseek + v4. */
export const MODEL_FAMILIES: readonly ModelFamily[] = [
  { id: 'qwen', name: 'Qwen', pattern: /\bqwen[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'deepseek', name: 'DeepSeek', pattern: /\bdeepseek[- ]?((?:v|r)\d+(?:\.\d+)?)/i },
  { id: 'llama', name: 'Llama', pattern: /\bllama[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'gemma', name: 'Gemma', pattern: /\bgemma[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'mistral', name: 'Mistral', pattern: /\b(?:mistral|magistral|devstral|ministral|mixtral)[- ](?:small|medium|large)?[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'phi', name: 'Phi', pattern: /\bphi[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'gpt-oss', name: 'gpt-oss', pattern: /\bgpt-oss\b/i },
  { id: 'glm', name: 'GLM', pattern: /\bglm[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'kimi', name: 'Kimi', pattern: /\bkimi[- ]?k?(\d+(?:\.\d+)?)/i },
  { id: 'granite', name: 'Granite', pattern: /\bgranite[- ]?(\d+(?:\.\d+)?)/i },
  { id: 'olmo', name: 'OLMo', pattern: /\bolmo[- ]?(\d+(?:\.\d+)?)/i },
];

export function matchModelFamily(text: string): { family: ModelFamily; generation: string } | null {
  const t = String(text ?? '').slice(0, 600);
  for (const family of MODEL_FAMILIES) {
    const m = t.match(family.pattern);
    if (!m) continue;
    const generation = String(m[1] ?? '').toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12);
    return { family, generation };
  }
  return null;
}

// ── Mapping a launch to an entry ────────────────────────────────────────────────────────────────────

const LAUNCH_WORDS = /\b(introduc\w*|launch\w*|available|announc\w*|rolling out|rolls? out|releas\w*|unveil\w*|debut\w*|meet|new|now|today|try|build|api|preview|beta|general availability|ships?|shipping|brings?|bringing|coming to|expands?|upgrade[sd]?|adds?|open[- ]sourc\w*)\b/i;
const AI_WORDS = /\b(ai|a\.i\.|artificial intelligence|machine learning|llms?|models?|agents?|agentic|copilot|neural|generative|gemini|siri|apple intelligence|llama)\b/i;

/** Blog feeds carry research, policy and stories too: a launch reads like one in its title. */
export function looksLikeLaunch(title: string): boolean {
  return LAUNCH_WORDS.test(String(title ?? ''));
}
/** A title that names a capability twice over is a launch even without a launch word ("Agentic Search. …"). */
export const STRONG_MAPPING_SCORE = 4;
export function looksLikeAi(text: string): boolean {
  return AI_WORDS.test(String(text ?? ''));
}

export interface LaunchMapping {
  entry: FeatureCapability;
  score: number;
  /** Open-weights entries: the family + generation, and the per-family gap key. */
  family?: { id: string; name: string; generation: string };
  gapKey: string;
}

function hits(patterns: RegExp[], text: string): number {
  return patterns.filter((p) => p.test(text)).length;
}

/**
 * The entry a launch names. Title hits count 2, summary hits 1; a mapping needs 2 (one title phrase or two summary
 * phrases). Highest score wins; ties go to entries worth having, then priority, then key. An open-weights mapping
 * needs a known model family (it is how that gap is keyed); without one the launch stays unmapped.
 */
export function mapLaunch(input: { title: string; summary: string }): LaunchMapping | null {
  const title = String(input.title ?? '').slice(0, 300);
  const summary = String(input.summary ?? '').slice(0, 600);
  const familyMatch = matchModelFamily(`${title} ${summary}`);
  let best: LaunchMapping | null = null;
  for (const entry of FEATURE_CAPABILITIES) {
    let score = hits(entry.patterns, title) * 2 + hits(entry.patterns, summary);
    // A named model family with a generation in the title IS an open-weights launch from these channels.
    if (entry.perFamily && familyMatch && matchModelFamily(title)) score = Math.max(score, 2);
    if (score < 2) continue;
    if (entry.perFamily && !familyMatch) continue;
    const candidate: LaunchMapping = entry.perFamily && familyMatch
      ? {
        entry, score,
        family: { id: familyMatch.family.id, name: familyMatch.family.name, generation: familyMatch.generation },
        gapKey: `${entry.key}:${familyMatch.family.id}${familyMatch.generation ? `-${familyMatch.generation}` : ''}`,
      }
      : { entry, score, gapKey: entry.key };
    if (!best || better(candidate, best)) best = candidate;
  }
  return best;
}

function better(a: LaunchMapping, b: LaunchMapping): boolean {
  if (a.score !== b.score) return a.score > b.score;
  if (a.entry.worth !== b.entry.worth) return a.entry.worth;
  if (a.entry.priority !== b.entry.priority) return a.entry.priority < b.entry.priority;
  return a.entry.key < b.entry.key;
}

// ── Coverage: has / partial / lacks ─────────────────────────────────────────────────────────────────

export interface CoverageSignals {
  /** The engine families registered right now (operator-engine-selection ENGINE_FAMILIES). */
  engineFamilies: readonly string[];
  /** Known gap keys (capability-gap-specs listCuratedGapKeys). */
  curatedGapKeys: ReadonlySet<string>;
  /** Live weaknesses from the self-assessment engine (empty when it was not read). */
  weaknesses: ReadonlyArray<{ id: string; layer: WeaknessLayer; severity: WeaknessSeverity }>;
  /** The capability scout's observations + discoveries. */
  scout: readonly CapabilityObservation[];
}

export interface ScoutCandidate { name: string; repository: string; license: string | null; status: string; fit: number }

export interface CoverageAssessment {
  coverage: Coverage;
  /** Why, step by step — each line names the signal. */
  why: string[];
  /** A live weakness on this capability's layer: a repair for self-assessment, not a new build. */
  degraded: string | null;
  /** Staged / discovered open-source components that fit this need (heuristic fit, not evidence). */
  scoutCandidates: ScoutCandidate[];
}

const STEP_DOWN: Record<Coverage, Coverage> = { HAS: 'PARTIAL', PARTIAL: 'LACKS', LACKS: 'LACKS' };

export function assessCoverage(entry: FeatureCapability, signals: CoverageSignals): CoverageAssessment {
  let coverage = entry.solomon.baseline;
  const why = [`baseline ${coverage.toLowerCase()}: ${entry.solomon.today}`];

  if (entry.solomon.engineFamily && !signals.engineFamilies.includes(entry.solomon.engineFamily)) {
    coverage = STEP_DOWN[coverage];
    why.push(`engine family "${entry.solomon.engineFamily}" is not registered right now → ${coverage.toLowerCase()}`);
  }
  if (entry.solomon.curatedGapKey) {
    if (signals.curatedGapKeys.has(entry.solomon.curatedGapKey)) {
      if (coverage === 'HAS') coverage = 'PARTIAL';
      why.push(`known gap "${entry.solomon.curatedGapKey}" is open in the gap registry`);
    } else {
      why.push(`known gap "${entry.solomon.curatedGapKey}" is no longer in the gap registry`);
    }
  }

  const ranked = signals.scout.length && entry.solomon.scoutNeed
    ? rankCapabilitiesForNeed(entry.solomon.scoutNeed, [...signals.scout], 3).filter((r) => r.fit > 0)
    : [];
  const scoutCandidates: ScoutCandidate[] = ranked.map((r) => ({
    name: r.name, repository: r.observation.repository, license: r.observation.license ?? null, status: r.observation.status, fit: r.fit,
  }));
  const staged = ranked.find((r) => r.suggested);
  if (coverage === 'LACKS' && staged) {
    coverage = 'PARTIAL';
    why.push(`open-source component ${staged.observation.repository} is ${staged.observation.status.toLowerCase().replace(/_/g, ' ')} in the scout (fit ${staged.fit})`);
  }

  const layers = new Set(entry.solomon.layers ?? []);
  const weak = signals.weaknesses.find((w) => layers.has(w.layer) && w.severity !== 'INFO');
  const degraded = weak ? `${weak.id} (${weak.severity}) — a repair for self-assessment, not a new build` : null;

  return { coverage, why, degraded, scoutCandidates };
}
