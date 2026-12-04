export interface SolomonPersonalityContext {
  internetUsed: boolean;
  sourceProofIds: string[];
  memoryUsed: boolean;
  localAiStatus: string;
}

export function composeSolomonPersonalityReply(userText: string, context: SolomonPersonalityContext): {
  response: string;
  confidence: number;
  changeMindClause: string;
  governanceFlags: string[];
} {
  const text = userText.trim();
  const governanceFlags: string[] = ['NO_FAKE_INTERNET', 'NO_FAKE_MEMORY', 'DETERMINISTIC_FALLBACK_READY'];
  if (!context.internetUsed) governanceFlags.push('LOCAL_ONLY');
  if (context.localAiStatus.startsWith('AI_UNAVAILABLE')) governanceFlags.push('AI_UNAVAILABLE');

  const response = [
    text
      ? `I heard you. The clean next move is to route this through the governed decision path instead of guessing: "${text.slice(0, 180)}${text.length > 180 ? '...' : ''}".`
      : 'I did not receive a clear request yet.',
    context.internetUsed
      ? `Online proof is attached: ${context.sourceProofIds.join(', ')}.`
      : 'I am not using internet evidence for this turn.',
    context.memoryUsed
      ? 'I can use verified memory only when it is attached to the governed record.'
      : 'I do not have verified memory attached to this voice turn.',
    'Tell me the decision, the dollars, the constraint, or the artifact you want next, and I will keep the answer direct.',
  ].join(' ');

  return {
    response,
    confidence: text ? 0.72 : 0.35,
    changeMindClause: 'I would change this response if a governed session, source proof, uploaded file, or CRM record adds new verified context.',
    governanceFlags,
  };
}
