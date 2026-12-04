// Ronin / Solomon — Ambient Listening Runtime Contract v1
// Voice-first background awareness without uncontrolled task creation or permanent raw capture.
// Solomon listens for relevance, buffers briefly, asks for confirmation, then routes through governance.

export type AmbientListeningMode = 'OFF' | 'WAKE_WORD_ONLY' | 'AMBIENT_RELEVANCE' | 'ACTIVE_SESSION';

export type AmbientSignalClass =
  | 'IGNORE'
  | 'POSSIBLE_TASK'
  | 'POSSIBLE_OBJECTIVE'
  | 'RELEVANT_CONTEXT'
  | 'DIRECT_COMMAND'
  | 'WAKE_WORD'
  | 'SENSITIVE_CONTENT'
  | 'UNKNOWN';

export type AmbientPromptDecision = 'DO_NOTHING' | 'ASK_IF_TASK' | 'ASK_IF_CONTEXT' | 'OPEN_ACTIVE_SESSION' | 'DISCARD';

export type AmbientRetentionPolicy = 'NO_RETENTION' | 'SHORT_BUFFER_ONLY' | 'CONFIRMED_CONTEXT_ONLY' | 'AUDIT_EVENT_ONLY';

export interface AmbientListeningProfileV1 {
  schemaVersion: '1.0';
  profileId: string;
  userId: string;
  mode: AmbientListeningMode;
  wakeWordsPlain: string[];
  shortBufferSeconds: number;
  relevanceThreshold: number;
  requiresConfirmationBeforeTaskCreation: true;
  retentionPolicy: AmbientRetentionPolicy;
  updatedAt: string;
  notesPlain: string;
}

export interface AmbientInputFragmentV1 {
  schemaVersion: '1.0';
  fragmentId: string;
  profileId: string;
  capturedAt: string;
  transcriptPlain: string;
  signalClass: AmbientSignalClass;
  relevanceScore: number;
  taskConfidence: number;
  objectiveConfidence: number;
  containsSensitiveContent: boolean;
  retained: boolean;
  expiresAt?: string;
  reasonPlain: string;
}

export interface AmbientPromptV1 {
  schemaVersion: '1.0';
  promptId: string;
  fragmentId: string;
  userId: string;
  decision: AmbientPromptDecision;
  promptPlain: string;
  createdAt: string;
}

export function boundedAmbientScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function classifyAmbientFragment(input: {
  transcriptPlain: string;
  relevanceScore: number;
  taskConfidence: number;
  objectiveConfidence: number;
  containsSensitiveContent?: boolean;
}): AmbientSignalClass {
  const relevance = boundedAmbientScore(input.relevanceScore);
  const task = boundedAmbientScore(input.taskConfidence);
  const objective = boundedAmbientScore(input.objectiveConfidence);

  if (input.containsSensitiveContent) return 'SENSITIVE_CONTENT';
  if (task >= 75) return 'POSSIBLE_TASK';
  if (objective >= 75) return 'POSSIBLE_OBJECTIVE';
  if (relevance >= 65) return 'RELEVANT_CONTEXT';
  return 'IGNORE';
}

export function decideAmbientPrompt(input: {
  fragment: AmbientInputFragmentV1;
  profile: AmbientListeningProfileV1;
}): AmbientPromptDecision {
  if (input.profile.mode === 'OFF') return 'DO_NOTHING';
  if (input.fragment.containsSensitiveContent) return 'DISCARD';

  switch (input.fragment.signalClass) {
    case 'POSSIBLE_TASK':
    case 'POSSIBLE_OBJECTIVE':
      return 'ASK_IF_TASK';
    case 'RELEVANT_CONTEXT':
      return 'ASK_IF_CONTEXT';
    case 'DIRECT_COMMAND':
    case 'WAKE_WORD':
      return 'OPEN_ACTIVE_SESSION';
    default:
      return 'DO_NOTHING';
  }
}

export function createAmbientPrompt(input: {
  promptId: string;
  fragment: AmbientInputFragmentV1;
  profile: AmbientListeningProfileV1;
  createdAt: string;
}): AmbientPromptV1 {
  const decision = decideAmbientPrompt({ fragment: input.fragment, profile: input.profile });

  let promptPlain = '';
  if (decision === 'ASK_IF_TASK') {
    promptPlain = 'I may have heard a possible task or objective. Would you like me to create one from that?';
  } else if (decision === 'ASK_IF_CONTEXT') {
    promptPlain = 'I heard something that may be relevant to your current work. Should I attach it as context?';
  } else if (decision === 'OPEN_ACTIVE_SESSION') {
    promptPlain = 'I am listening. What would you like to do?';
  }

  return {
    schemaVersion: '1.0',
    promptId: input.promptId,
    fragmentId: input.fragment.fragmentId,
    userId: input.profile.userId,
    decision,
    promptPlain,
    createdAt: input.createdAt,
  };
}

export function shouldRetainAmbientFragment(fragment: AmbientInputFragmentV1): boolean {
  return fragment.retained === true && fragment.signalClass !== 'IGNORE' && fragment.signalClass !== 'SENSITIVE_CONTENT';
}
