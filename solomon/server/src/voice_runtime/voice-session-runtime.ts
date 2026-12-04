export type VoiceRuntimeState = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'interrupted' | 'error' | 'recovering';
export type VoiceRuntimeEvent = 'microphone_start' | 'microphone_stop' | 'listening_started' | 'speech_detected' | 'transcription_started' | 'transcription_completed' | 'transcription_empty' | 'transcription_failed' | 'evaluation_started' | 'evaluation_completed' | 'narration_started' | 'narration_completed' | 'narration_failed' | 'barge_in' | 'reconnect_started' | 'reconnect_completed' | 'session_ended' | 'narration_segment_started' | 'evidence_anchor_spoken' | 'source_focus_requested' | 'anchor_highlight_requested';

export interface VoiceTransitionLog {
  session_id: string;
  turn_index: number;
  previous_state: VoiceRuntimeState;
  next_state: VoiceRuntimeState;
  event: VoiceRuntimeEvent;
  reason: string;
  timestamp: string;
  error_code?: string;
  recovery_action?: string;
}

export class VoiceSessionRuntime {
  readonly session_id: string;
  state: VoiceRuntimeState = 'idle';
  turn_index = 0;
  logs: VoiceTransitionLog[] = [];
  context: string[] = [];
  recovery_message = '';
  lastEvidencePacket: unknown = null;

  constructor(sessionId = `voice_${Date.now().toString(36)}`) {
    this.session_id = sessionId;
  }

  transition(event: VoiceRuntimeEvent, next_state: VoiceRuntimeState, reason: string, meta: { error_code?: string; recovery_action?: string } = {}): VoiceTransitionLog {
    if (event === 'microphone_start' && this.state === 'idle') this.turn_index += 1;
    const log: VoiceTransitionLog = { session_id: this.session_id, turn_index: this.turn_index, previous_state: this.state, next_state, event, reason, timestamp: new Date().toISOString(), ...meta };
    this.logs.push(log);
    this.state = next_state;
    return log;
  }

  beginTurn(): void {
    this.transition('microphone_start', 'listening', 'turn started');
    this.transition('listening_started', 'listening', 'listening started');
  }

  transcribe(text: string): string | null {
    this.transition('transcription_started', 'transcribing', 'audio captured');
    if (!text.trim()) return this.fail('transcription_empty', 'STT_EMPTY', 'I could not transcribe that. Please repeat or type the request.', 'retry_or_type');
    this.context.push(`user:${text}`);
    this.transition('transcription_completed', 'thinking', 'transcript accepted');
    return text;
  }

  completeEvaluation(evidencePacket?: unknown): void {
    if (evidencePacket) this.lastEvidencePacket = evidencePacket;
    this.transition('evaluation_completed', 'speaking', 'evaluation completed');
  }

  speak(text: string): string | null {
    this.transition('narration_started', 'speaking', 'narration started');
    if (!text.trim()) return this.fail('narration_failed', 'TTS_EMPTY', 'I prepared an answer but could not narrate it. The text answer remains available.', 'display_text_answer');
    this.context.push(`solomon:${text}`);
    this.transition('narration_completed', 'idle', 'narration completed');
    return text;
  }

  interrupt(): void {
    this.transition('barge_in', 'interrupted', 'barge-in requested');
    this.transition('listening_started', 'listening', 'ready for replacement input');
  }

  fail(event: VoiceRuntimeEvent, code: string, message: string, recovery_action: string): null {
    this.transition(event, 'error', message, { error_code: code, recovery_action });
    this.recovery_message = message;
    this.transition('reconnect_started', 'recovering', message, { error_code: code, recovery_action });
    this.transition('reconnect_completed', 'idle', 'recovery fallback available');
    return null;
  }

  reconnect(): void {
    this.transition('reconnect_started', 'recovering', 'reconnection requested');
    this.transition('reconnect_completed', 'idle', 'session restored');
  }
}

export function validateVoiceRuntimeRecovery(): VoiceSessionRuntime {
  const rt = new VoiceSessionRuntime('validation');
  for (let i = 0; i < 10; i += 1) {
    rt.beginTurn();
    rt.transcribe(`turn ${i}`);
    rt.completeEvaluation({ turn: i });
    rt.speak(`answer ${i}`);
  }
  rt.beginTurn();
  rt.transcribe('');
  rt.beginTurn();
  rt.transcribe('after stt recovery');
  rt.fail('narration_failed', 'TTS_FAILURE', 'Narration failed; showing text fallback.', 'display_text_answer');
  rt.interrupt();
  return rt;
}
