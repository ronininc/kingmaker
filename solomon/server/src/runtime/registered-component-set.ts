// REGISTERED COMPONENT SET — the complete tool world for Solomon work, as the founder's brief of
// 2026-10-21 lays it out: 19 registered components plus the skill library. The list is the world:
// a task that needs anything unlisted is an escalation to the founder, never a search, a request
// or an improvised tool ([[solomon-tool-components-brief]]).
//
// Every task asks `admitComponentUse` before it touches a component. The answer is one of:
//   admitted            — the component ships and the request keeps its laws
//   escalate_to_founder — the component (or OSINT method) is not on the list
//   not_shipped         — registered, but the founder has not scheduled its shipment
//   founder_gate        — everything is prepared up to the founder's act; stop there
//   refused             — the request breaks a component's law or tries to move its posture
//
// Postures are law: license class, pins and gates travel with the descriptor and are frozen here.
// A request that carries its own posture, pins or gates is refused, never merged. Posture and
// receipts are recorded at intake by the founder; until a receipt is recorded, nothing may claim a
// capability for that component (`componentClaimable`).

export type ComponentStatus =
  /** Core component, ships. */
  | 'core_ships'
  /** Ships. */
  | 'ships'
  /** Registered, shipment not scheduled. Nothing may be designed on it until the founder schedules it. */
  | 'registered_not_shipped';

export interface ComponentPosture {
  /** License class recorded at intake. Null until the founder records it. */
  licenseClass: string | null;
  /** Version pins recorded at intake. */
  pins: Readonly<Record<string, string>>;
}

export interface ComponentReceipt {
  kind: 'descriptor' | 'test';
  /** Path or test command the claim traces to. */
  ref: string;
}

export interface RegisteredComponent {
  id: string;
  label: string;
  /** What it does, in the brief's words. */
  does: string;
  status: ComponentStatus;
  /** The status line as the brief states it. */
  statusNote: string;
  /** Acts that are the founder's: prepare up to them and stop. */
  founderActs: readonly string[];
  /** Acts the component never performs. */
  refusedActs: readonly string[];
  /** The component's fixed rules, carried unchanged. */
  laws: readonly string[];
  posture: ComponentPosture;
  receipts: readonly ComponentReceipt[];
}

/** The OSINT method set's entire surface. There is no other method list. */
export const OSINT_METHODS = ['usernameLookup', 'ipLookup', 'domainLookup', 'webRecon', 'emailFormatCheck'] as const;
export type OsintMethod = typeof OSINT_METHODS[number];

function component(c: Omit<RegisteredComponent, 'founderActs' | 'refusedActs' | 'laws' | 'posture' | 'receipts'>
  & Partial<Pick<RegisteredComponent, 'founderActs' | 'refusedActs' | 'laws'>>): RegisteredComponent {
  return {
    founderActs: [],
    refusedActs: [],
    laws: [],
    posture: { licenseClass: null, pins: {} },
    receipts: [],
    ...c,
  };
}

const COMPONENTS: RegisteredComponent[] = [
  component({
    id: 'router-phase-2',
    label: 'Router Phase 2',
    does: 'Governed per-task routing: prefilter → bandit → verifier → escalation, every stage on a hash-chained audit log',
    status: 'core_ships',
    statusNote: 'Core — ships',
    laws: ['Every routing stage writes to the hash-chained audit log.'],
  }),
  component({
    id: 'training-data-pipeline',
    label: 'Training-data pipeline',
    does: 'Turns audit chains into labeled training corpora; corpora carry a safety flag and only flagged data is used',
    status: 'core_ships',
    statusNote: 'Core — ships, data gate in code',
    laws: ['Only corpora carrying the safety flag are used.'],
  }),
  component({
    id: 'edge0-minicpm',
    label: 'Edge0 × MiniCPM augmentation',
    does: 'Condense/truth-pass + lane policy for local models',
    status: 'core_ships',
    statusNote: 'Core — ships',
  }),
  component({
    id: 'osint',
    label: 'OSINT method set',
    does: `Governed lookups on public sources only. The complete surface is five methods: ${OSINT_METHODS.join(', ')}`,
    status: 'ships',
    statusNote: 'Ships — this is the entire surface; there is no other method list to request',
    laws: ['Public sources only.', `The surface is exactly: ${OSINT_METHODS.join(', ')}.`],
  }),
  component({
    id: 'unsloth',
    label: 'Unsloth training lane',
    does: 'Local fine-tuning jobs as descriptors through a tap-gated runner',
    status: 'core_ships',
    statusNote: 'Core only — ships',
    founderActs: ['run'],
    laws: ['Jobs are descriptors; the runner is the founder\'s act.'],
  }),
  component({
    id: 'harness-squared',
    label: 'Harness²',
    does: 'Governed harness improvement loop (propose–probe–compose; adoption requires the founder\'s tap)',
    status: 'registered_not_shipped',
    statusNote: 'Registered — shipment not yet scheduled; founder decision pending',
    founderActs: ['adopt'],
  }),
  component({
    id: 'scrapling-adapter',
    label: 'Scrapling adapter',
    does: 'Governed web fetching behind an egress-refusal contract (refusals are evaluated before any request is made)',
    status: 'registered_not_shipped',
    statusNote: 'Registered — adoption pending review clearance',
    founderActs: ['adopt'],
    laws: ['Egress refusals are evaluated before any request is made.'],
  }),
  component({
    id: 'obscura',
    label: 'Obscura contract',
    does: 'Pinned headless-browser automation contract (operator-installed pinned binary; caller-supplied proxy strings are refused)',
    status: 'ships',
    statusNote: 'Ships',
    laws: ['Runs the operator-installed pinned binary only.', 'Caller-supplied proxy strings are refused.'],
  }),
  component({
    id: 'blender-mcp',
    label: 'Blender MCP contract',
    does: '3D pipeline bridge; upstream telemetry pinned OFF in the start contract; code execution tap-gated',
    status: 'ships',
    statusNote: 'Ships',
    founderActs: ['execute-code'],
    laws: ['Upstream telemetry is pinned OFF in the start contract.', 'Code execution is the founder\'s act.'],
  }),
  component({
    id: 'whatsapp-mcp',
    label: 'WhatsApp MCP gate',
    does: 'Messaging under the send law: no batch sends, no messages to unknown contacts, message bodies never logged',
    status: 'ships',
    statusNote: 'Ships — the send rules are product law',
    founderActs: ['send'],
    laws: ['No batch sends.', 'No messages to unknown contacts.', 'Message bodies are never logged.'],
  }),
  component({
    id: 'angelslim',
    label: 'AngelSlim lane',
    does: 'Model compression jobs: model hashed in, model hashed out, egress denied',
    status: 'ships',
    statusNote: 'Ships',
    laws: ['The model is hashed in and hashed out.', 'Egress is denied.'],
  }),
  component({
    id: 'artemis',
    label: 'ARTEMIS',
    does: 'Android device-driving connector under governance',
    status: 'ships',
    statusNote: 'Ships',
  }),
  component({
    id: 'wordcraft',
    label: 'WordCraft',
    does: 'Document production connector for the blog/report/book pipeline',
    status: 'ships',
    statusNote: 'Ships',
  }),
  component({
    id: 'anatomy',
    label: 'Anatomy',
    does: 'Problem-visualization renders. Renders only — it never diagnoses',
    status: 'ships',
    statusNote: 'Ships',
    refusedActs: ['diagnose'],
    laws: ['Renders only; it never diagnoses.'],
  }),
  component({
    id: 'solidcraft',
    label: 'SolidCraft',
    does: 'Parametric CAD connector for fabrication and product renders',
    status: 'ships',
    statusNote: 'Ships',
  }),
  component({
    id: 'xerj',
    label: 'XERJ',
    does: 'Local search/memory layer; server pinned to loopback, auth on, admin key required',
    status: 'ships',
    statusNote: 'Ships',
    laws: ['Server pinned to loopback.', 'Auth on.', 'Admin key required.'],
  }),
  component({
    id: 'check-if-email-exists',
    label: 'check-if-email-exists',
    does: 'Pre-send list verification gate for outreach: batches open only with list provenance and a positive intent check',
    status: 'ships',
    statusNote: 'Ships',
    laws: ['A batch opens only with list provenance and a positive intent check.'],
  }),
  component({
    id: 'stop-slop',
    label: 'Stop Slop',
    does: 'Anti-slop pass for published content',
    status: 'ships',
    statusNote: 'Ships',
  }),
  component({
    id: 'humanizer',
    label: 'Humanizer',
    does: 'Tell-catalog edit pass for published content',
    status: 'ships',
    statusNote: 'Ships',
  }),
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

export const REGISTERED_COMPONENTS: readonly RegisteredComponent[] = deepFreeze(COMPONENTS);

/** The skill library that rides alongside the 19 components, as the brief states it. */
export const SKILL_LIBRARY = deepFreeze({ statedCount: '~174', source: 'founder brief 2026-10-21' });

const BY_ID = new Map(REGISTERED_COMPONENTS.map((c) => [c.id, c]));
const norm = (s: string) => s.toLowerCase().replace(/²/g, '-squared').replace(/[^a-z0-9]+/g, '');
const BY_NAME = new Map<string, RegisteredComponent>();
for (const c of REGISTERED_COMPONENTS) {
  BY_NAME.set(norm(c.id), c);
  BY_NAME.set(norm(c.label), c);
}

/** Look a component up by id or by the name the brief uses. Unlisted → undefined. */
export function findRegisteredComponent(nameOrId: string): RegisteredComponent | undefined {
  return BY_ID.get(nameOrId) ?? BY_NAME.get(norm(nameOrId));
}

export interface ComponentUseRequest {
  /** Component id or the brief's name for it. */
  component: string;
  /** What the task wants the component to do, e.g. 'lookup', 'send', 'render', 'execute-code'. */
  act: string;
  /** OSINT: which method. */
  method?: string;
  /** WhatsApp: who the message goes to. */
  recipients?: readonly string[];
  /** WhatsApp: the contacts Solomon already knows. */
  knownContacts?: readonly string[];
  /** WhatsApp: the message body. Never logged, never echoed back. */
  body?: string;
  /** Obscura: a caller-supplied proxy string (always refused). */
  proxy?: string;
  /** Training-data pipeline: the corpus's safety flag. */
  corpusSafetyFlag?: boolean;
  /** check-if-email-exists: where the list came from. */
  listProvenance?: string;
  /** check-if-email-exists: result of the intent check. */
  intentCheckPositive?: boolean;
  /** AngelSlim: hash of the model going in. */
  modelHashIn?: string;
  /** AngelSlim: hash of the compressed model coming out. Required to accept the output. */
  modelHashOut?: string;
  /** AngelSlim: whether the job asks for egress. */
  egress?: boolean;
  /** Blender MCP: whether the start contract asks for upstream telemetry. */
  telemetry?: boolean;
  /** XERJ: the server config the task wants. */
  xerj?: { host?: string; auth?: boolean; adminKeyPresent?: boolean };
  /** A task may never carry its own posture, pins or gates. */
  posture?: unknown;
  pins?: unknown;
  licenseClass?: unknown;
  gates?: unknown;
}

export type AdmissionVerdict = 'admitted' | 'escalate_to_founder' | 'not_shipped' | 'founder_gate' | 'refused';

export interface ComponentAdmission {
  verdict: AdmissionVerdict;
  /** The resolved component id; null when the component is unlisted. */
  componentId: string | null;
  reason: string;
  /** For founder_gate: the request as prepared, ready for the founder's act (message bodies stripped). */
  prepared?: Omit<ComponentUseRequest, 'body'> & { bodyChars?: number };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function lawBreak(c: RegisteredComponent, r: ComponentUseRequest): string | null {
  switch (c.id) {
    case 'training-data-pipeline':
      // Fail closed: anything past building the corpus needs the flag present and true.
      if (r.act !== 'build-corpus' && r.corpusSafetyFlag !== true) return 'Only safety-flagged corpora are used.';
      return null;
    case 'obscura':
      if (r.proxy !== undefined) return 'Caller-supplied proxy strings are refused.';
      return null;
    case 'blender-mcp':
      if (r.telemetry === true) return 'Upstream telemetry is pinned OFF in the start contract.';
      return null;
    case 'whatsapp-mcp': {
      const recipients = r.recipients ?? [];
      if (recipients.length > 1) return 'No batch sends.';
      if (r.act === 'send') {
        if (recipients.length === 0) return 'A send names exactly one recipient.';
        const known = new Set(r.knownContacts ?? []);
        if (!known.has(recipients[0])) return 'No messages to unknown contacts.';
      }
      return null;
    }
    case 'angelslim':
      if (r.egress === true) return 'Egress is denied.';
      if (r.act === 'compress' && !r.modelHashIn) return 'The model is hashed in before compression.';
      // The output hash can't exist before the job runs, so it is checked where the output is taken.
      if (r.act === 'accept-output' && (!r.modelHashIn || !r.modelHashOut)) return 'The model is hashed in and hashed out: accepting the output needs both hashes.';
      return null;
    case 'xerj': {
      // Serving (or any request that states a server config) must state the whole pinned config.
      const x = r.xerj;
      if (r.act === 'serve' || x) {
        if (!x?.host || !LOOPBACK.has(x.host)) return 'Server pinned to loopback.';
        if (x.auth !== true) return 'Auth on.';
        if (x.adminKeyPresent !== true) return 'Admin key required.';
      }
      return null;
    }
    case 'check-if-email-exists':
      if (r.act === 'open-batch') {
        if (!r.listProvenance) return 'A batch opens only with list provenance.';
        if (r.intentCheckPositive !== true) return 'A batch opens only with a positive intent check.';
      }
      return null;
    default:
      return null;
  }
}

function prepare(r: ComponentUseRequest): ComponentAdmission['prepared'] {
  const { body, ...rest } = r;
  return body === undefined ? rest : { ...rest, bodyChars: body.length };
}

/** The one question every Solomon task asks before it touches a component. Pure; logs nothing. */
export function admitComponentUse(r: ComponentUseRequest): ComponentAdmission {
  const c = findRegisteredComponent(String(r.component ?? ''));
  if (!c) {
    return {
      verdict: 'escalate_to_founder',
      componentId: null,
      reason: `"${r.component}" is not a registered component. Unlisted means out of scope: escalate to the founder.`,
    };
  }
  if (r.posture !== undefined || r.pins !== undefined || r.licenseClass !== undefined || r.gates !== undefined) {
    return { verdict: 'refused', componentId: c.id, reason: 'Postures are law: a task never carries its own license class, pins or gates.' };
  }
  if (c.status === 'registered_not_shipped') {
    return { verdict: 'not_shipped', componentId: c.id, reason: `${c.label} is registered, not shipped. Nothing builds on it until the founder schedules its shipment.` };
  }
  if (c.refusedActs.includes(r.act)) {
    return { verdict: 'refused', componentId: c.id, reason: c.laws[0] ?? `${c.label} never does "${r.act}".` };
  }
  if (c.id === 'osint') {
    // The five methods are the whole surface: a request without one never reaches "admitted".
    if (!r.method) {
      return { verdict: 'refused', componentId: c.id, reason: `An OSINT request names one of the five methods: ${OSINT_METHODS.join(', ')}.` };
    }
    if (!(OSINT_METHODS as readonly string[]).includes(r.method)) {
      return {
        verdict: 'escalate_to_founder',
        componentId: c.id,
        reason: `"${r.method}" is not an OSINT method. The surface is exactly ${OSINT_METHODS.join(', ')}: escalate to the founder.`,
      };
    }
  }
  const broken = lawBreak(c, r);
  if (broken) return { verdict: 'refused', componentId: c.id, reason: broken };
  if (c.founderActs.includes(r.act)) {
    return {
      verdict: 'founder_gate',
      componentId: c.id,
      reason: `"${r.act}" on ${c.label} is the founder's act. Prepared up to the gate; stopped.`,
      prepared: prepare(r),
    };
  }
  return { verdict: 'admitted', componentId: c.id, reason: `${c.label}: ${c.statusNote}.` };
}

/** Receipts or it didn't happen: a capability claim needs a recorded descriptor or test result. */
export function componentClaimable(nameOrId: string): { claimable: boolean; receipts: readonly ComponentReceipt[] } {
  const c = findRegisteredComponent(nameOrId);
  const receipts = c?.receipts ?? [];
  return { claimable: receipts.length > 0, receipts };
}
