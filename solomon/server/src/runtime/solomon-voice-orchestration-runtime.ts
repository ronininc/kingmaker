import { listBuildPrograms } from './build-program-queue-runtime.js';
import { evaluateObjectiveCompletion } from './objective-completion-runtime.js';

export type SolomonVoiceIntent =
  | 'LOAD_PROJECT'
  | 'CREATE_PROJECT'
  | 'ASK_BRIEFING'
  | 'REQUEST_RESEARCH'
  | 'REQUEST_DECISION'
  | 'CHECK_COMPLETION'
  | 'UNKNOWN';

export type SolomonVoiceAuthority = 'CUSTOMER_SAFE' | 'REQUIRES_CONFIRMATION' | 'BLOCKED';

export interface SolomonVoiceInput {
  tenantId?: string;
  transcript: string;
  activeProjectName?: string;
}

export interface SolomonVoiceCommand {
  intent: SolomonVoiceIntent;
  authority: SolomonVoiceAuthority;
  projectName: string | null;
  objectiveTitle: string | null;
  requestedAction: string;
  confidence: number;
}

export interface SolomonVoiceResponse {
  tenantId: string;
  transcript: string;
  command: SolomonVoiceCommand;
  responsePlain: string;
  nextActions: string[];
  auditSummary: string;
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for voice orchestration.');
  return raw;
}

function clean(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function extractAfter(transcript: string, markers: string[]): string | null {
  const lower = transcript.toLowerCase();
  for (const marker of markers) {
    const index = lower.indexOf(marker);
    if (index >= 0) {
      const value = clean(transcript.slice(index + marker.length));
      return value || null;
    }
  }
  return null;
}

function inferIntent(transcript: string): SolomonVoiceIntent {
  const lower = transcript.toLowerCase();
  if (/\b(create|start|new)\b.*\b(project|program|workspace)\b/.test(lower)) return 'CREATE_PROJECT';
  // [WP5] "open"/"continue" alone is not a project request ("open Notes", "continue the song"):
  // LOAD_PROJECT requires the noun project, program, workspace or repo.
  if (/\b(load|open|continue|work on|resume|switch to)\b/.test(lower) && /\b(project|program|workspace|repo|repository)\b/.test(lower)) return 'LOAD_PROJECT';
  if (/\b(brief|briefing|status|where are we|summarize)\b/.test(lower)) return 'ASK_BRIEFING';
  if (/\b(research|look into|investigate|find out)\b/.test(lower)) return 'REQUEST_RESEARCH';
  if (/\b(decide|decision|recommend|what should)\b/.test(lower)) return 'REQUEST_DECISION';
  if (/\b(done|complete|finished|completion|are we done)\b/.test(lower)) return 'CHECK_COMPLETION';
  return 'UNKNOWN';
}

function inferProjectName(transcript: string, activeProjectName?: string): string | null {
  const explicit = extractAfter(transcript, ['project called ', 'project named ', 'work on ', 'continue ', 'load ', 'open ']);
  if (explicit) return explicit.replace(/[?.!]$/g, '').trim();
  return activeProjectName?.trim() || null;
}

function classifyAuthority(intent: SolomonVoiceIntent): SolomonVoiceAuthority {
  if (intent === 'UNKNOWN') return 'REQUIRES_CONFIRMATION';
  if (intent === 'CREATE_PROJECT' || intent === 'REQUEST_RESEARCH' || intent === 'REQUEST_DECISION') return 'REQUIRES_CONFIRMATION';
  return 'CUSTOMER_SAFE';
}

function buildCommand(input: SolomonVoiceInput): SolomonVoiceCommand {
  const transcript = clean(input.transcript);
  const intent = inferIntent(transcript);
  const projectName = inferProjectName(transcript, input.activeProjectName);
  const objectiveTitle = projectName ?? extractAfter(transcript, ['objective ', 'goal ', 'task ']);
  const confidence = intent === 'UNKNOWN' ? 35 : projectName ? 82 : 64;
  return {
    intent,
    authority: classifyAuthority(intent),
    projectName,
    objectiveTitle,
    requestedAction: transcript,
    confidence,
  };
}

function findProjectBriefing(tenantId: string, projectName: string | null): string | null {
  if (!projectName) return null;
  const programs = listBuildPrograms(tenantId);
  const match = programs.find((program) => program.projectName.toLowerCase().includes(projectName.toLowerCase()) || projectName.toLowerCase().includes(program.projectName.toLowerCase()));
  if (!match) return null;
  const completion = evaluateObjectiveCompletion({ tenantId, objectiveTitle: match.projectName });
  return [
    `Project loaded: ${match.projectName}`,
    `Status: ${match.status}`,
    `Objective verdict: ${completion.verdict}`,
    `Completion: ${completion.completionPercent}%`,
    `Recommended action: ${completion.recommendedAction}`,
  ].join('\n');
}

export function processSolomonVoiceCommand(input: SolomonVoiceInput): SolomonVoiceResponse {
  const tenantId = normalizeTenantId(input.tenantId);
  const transcript = clean(input.transcript);
  if (!transcript) throw new Error('FAIL_CLOSED: Voice transcript is required.');

  const command = buildCommand({ ...input, transcript });
  const nextActions: string[] = [];
  let responsePlain = '';

  if (command.intent === 'CREATE_PROJECT') {
    if (!command.projectName) {
      responsePlain = 'I can create a project, but I need the project name first.';
      nextActions.push('Ask user for project name.');
    } else {
      responsePlain = [
        `Project request captured: ${command.projectName}`,
        'Confirmation is required before Solomon creates or mutates a build program.',
        'Authority: planning classification only. No project, outreach, purchase, deployment, or external execution was performed.',
      ].join('\n');
      nextActions.push('Confirm project creation scope.');
      nextActions.push('Review governance gates before creating a build program.');
    }
  } else if (command.intent === 'LOAD_PROJECT' || command.intent === 'ASK_BRIEFING') {
    const briefing = findProjectBriefing(tenantId, command.projectName);
    responsePlain = briefing ?? 'No matching Solomon project was found. Create or select a project first.';
    nextActions.push(briefing ? 'Ask whether to continue the recommended action.' : 'Create/select project.');
  } else if (command.intent === 'CHECK_COMPLETION') {
    const objectiveTitle = command.objectiveTitle ?? command.projectName;
    if (!objectiveTitle) {
      responsePlain = 'I can check completion, but I need an objective or project name first.';
      nextActions.push('Ask user for objective.');
    } else {
      const completion = evaluateObjectiveCompletion({ tenantId, objectiveTitle, currentDiscussion: transcript });
      responsePlain = completion.responsePlain;
      nextActions.push(completion.recommendedAction);
    }
  } else if (command.intent === 'REQUEST_RESEARCH') {
    responsePlain = 'Research request captured. Confirmation required before queueing external or connector-backed research.';
    nextActions.push('Confirm research scope.');
    nextActions.push('Run governance review.');
  } else if (command.intent === 'REQUEST_DECISION') {
    responsePlain = 'Decision request captured. Solomon should produce a governed decision package before any execution.';
    nextActions.push('Collect context.');
    nextActions.push('Generate decision package.');
  } else {
    responsePlain = 'I heard the command, but I need confirmation before mapping it to a Solomon workflow.';
    nextActions.push('Ask clarifying question.');
  }

  return {
    tenantId,
    transcript,
    command,
    responsePlain,
    nextActions,
    auditSummary: `SOLOMON_VOICE_COMMAND intent=${command.intent} authority=${command.authority} confidence=${command.confidence}`,
  };
}
