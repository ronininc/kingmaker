import type { DecisionRequest } from '../../../contracts/types.js';
import { processSolomonVoiceCommand } from './solomon-voice-orchestration-runtime.js';
import { scanSolomonOpportunities } from './opportunity-engine-runtime.js';

export type SolomonPipelineMode = 'TEXT' | 'VOICE';

export interface SolomonPipelineInput {
  tenantId: string;
  request: DecisionRequest & Record<string, unknown>;
  mode?: SolomonPipelineMode;
}

export interface SolomonPipelineOverlay {
  pipelineVersion: 'SOLOMON_PIPELINE_INTEGRATION_V1';
  pipelineMode: SolomonPipelineMode;
  tenantId: string;
  voice?: ReturnType<typeof processSolomonVoiceCommand>;
  opportunities?: ReturnType<typeof scanSolomonOpportunities>;
  recommendedNextAction: string;
  responsePlain: string;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requestText(request: Record<string, unknown>): string {
  return asString(request.query)
    || asString(request.prompt)
    || asString(request.message)
    || asString(request.text);
}

function shouldRunVoicePipeline(request: Record<string, unknown>, mode?: SolomonPipelineMode): boolean {
  if (mode === 'VOICE') return true;
  if (request.voice === true || request.voiceMode === true) return true;
  const text = requestText(request).toLowerCase();
  return /\b(solomon[, ]|hey solomon|voice command|let'?s work on|load project|open project)\b/.test(text);
}

function shouldRunOpportunityScan(request: Record<string, unknown>): boolean {
  if (request.opportunityScan === true || request.detectOpportunities === true) return true;
  const text = requestText(request).toLowerCase();
  return /\b(opportunit(?:y|ies)|leverage|highest[- ]leverage|what should i do next|next best action|blocked|unblock|ready for review)\b/.test(text);
}

export function buildSolomonPipelineOverlay(input: SolomonPipelineInput): SolomonPipelineOverlay | null {
  const text = requestText(input.request);
  const pipelineMode: SolomonPipelineMode = shouldRunVoicePipeline(input.request, input.mode) ? 'VOICE' : 'TEXT';
  const runVoice = pipelineMode === 'VOICE';
  const runOpportunities = shouldRunOpportunityScan(input.request) || runVoice;

  if (!runVoice && !runOpportunities) return null;

  const voice = runVoice
    ? processSolomonVoiceCommand({
        tenantId: input.tenantId,
        transcript: text,
        activeProjectName: asString(input.request.activeProjectName),
      })
    : undefined;

  const opportunities = runOpportunities
    ? scanSolomonOpportunities({
        tenantId: input.tenantId,
        focus: asString(input.request.focus) || voice?.command.projectName || text,
        maxOpportunities: 8,
      })
    : undefined;

  const recommendedNextAction = opportunities?.topOpportunity?.recommendedAction
    || voice?.nextActions?.[0]
    || 'Continue governed evaluation.';

  const responsePlain = [
    'Solomon Pipeline Overlay',
    `Mode: ${pipelineMode}`,
    voice ? `Voice intent: ${voice.command.intent}` : 'Voice intent: not invoked',
    opportunities ? `Opportunities detected: ${opportunities.opportunities.length}` : 'Opportunities detected: not scanned',
    `Recommended next action: ${recommendedNextAction}`,
  ].join('\n');

  return {
    pipelineVersion: 'SOLOMON_PIPELINE_INTEGRATION_V1',
    pipelineMode,
    tenantId: input.tenantId,
    voice,
    opportunities,
    recommendedNextAction,
    responsePlain,
  };
}

export function attachSolomonPipelineOverlay<T extends Record<string, unknown>>(
  result: T,
  overlay: SolomonPipelineOverlay | null,
): T & { solomonPipeline?: SolomonPipelineOverlay } {
  if (!overlay) return result;
  return {
    ...result,
    solomonPipeline: overlay,
  };
}
