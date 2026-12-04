// Ronin / Solomon — Adaptive Guided Execution Contract v1
// Solomon meets the user at their current understanding, teaches upward, and converts vague intent into governed plans.

export type UserUnderstandingLevel = 'UNKNOWN' | 'NOVICE' | 'PRACTICAL' | 'ADVANCED' | 'EXPERT';

export type GuidanceMode =
  | 'DISCOVERY'
  | 'CLARIFICATION'
  | 'EDUCATION'
  | 'OPTION_SELECTION'
  | 'VISUAL_CONFIRMATION'
  | 'RESEARCH_AND_PLANNING'
  | 'MANUFACTURING_HANDOFF';

export type VisualSupportMode = 'NONE' | 'REFERENCE_IMAGES' | 'GENERATED_RENDER' | 'CODAGEN_RENDER' | 'PLAN_DIAGRAM';

export interface GuidedQuestionV1 {
  schemaVersion: '1.0';
  questionId: string;
  promptPlain: string;
  purposePlain: string;
  raisesUnderstanding: boolean;
  expectedAnswerType: 'TEXT' | 'CHOICE' | 'NUMBER' | 'YES_NO' | 'VISUAL_SELECTION';
  optionsPlain?: string[];
}

export interface GuidedExecutionSessionV1 {
  schemaVersion: '1.0';
  sessionId: string;
  userId: string;
  objectiveId?: string;
  requestPlain: string;
  inferredIntentPlain: string;
  userUnderstandingLevel: UserUnderstandingLevel;
  guidanceMode: GuidanceMode;
  visualSupportMode: VisualSupportMode;
  questionsAsked: GuidedQuestionV1[];
  answersPlain: string[];
  currentHypothesisPlain: string;
  nextQuestion?: GuidedQuestionV1;
  createdAt: string;
  updatedAt: string;
}

export interface GuidedPlanPreviewV1 {
  schemaVersion: '1.0';
  previewId: string;
  sessionId: string;
  summaryPlain: string;
  renderPromptPlain?: string;
  userConfirmed: boolean;
  estimatedPlanningTimePlain?: string;
  nextStepPlain: string;
}

export function createGuidedExecutionSession(input: {
  sessionId: string;
  userId: string;
  objectiveId?: string;
  requestPlain: string;
  inferredIntentPlain: string;
  userUnderstandingLevel?: UserUnderstandingLevel;
  createdAt: string;
}): GuidedExecutionSessionV1 {
  return {
    schemaVersion: '1.0',
    sessionId: input.sessionId,
    userId: input.userId,
    objectiveId: input.objectiveId,
    requestPlain: input.requestPlain,
    inferredIntentPlain: input.inferredIntentPlain,
    userUnderstandingLevel: input.userUnderstandingLevel ?? 'UNKNOWN',
    guidanceMode: 'DISCOVERY',
    visualSupportMode: 'NONE',
    questionsAsked: [],
    answersPlain: [],
    currentHypothesisPlain: 'Solomon is discovering the user goal before planning.',
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

export function addGuidedAnswer(input: {
  session: GuidedExecutionSessionV1;
  question: GuidedQuestionV1;
  answerPlain: string;
  updatedAt: string;
  nextQuestion?: GuidedQuestionV1;
  currentHypothesisPlain: string;
  guidanceMode?: GuidanceMode;
  visualSupportMode?: VisualSupportMode;
  userUnderstandingLevel?: UserUnderstandingLevel;
}): GuidedExecutionSessionV1 {
  return {
    ...input.session,
    questionsAsked: [...input.session.questionsAsked, input.question],
    answersPlain: [...input.session.answersPlain, input.answerPlain],
    currentHypothesisPlain: input.currentHypothesisPlain,
    nextQuestion: input.nextQuestion,
    guidanceMode: input.guidanceMode ?? input.session.guidanceMode,
    visualSupportMode: input.visualSupportMode ?? input.session.visualSupportMode,
    userUnderstandingLevel: input.userUnderstandingLevel ?? input.session.userUnderstandingLevel,
    updatedAt: input.updatedAt,
  };
}

export function createGuidedPlanPreview(input: {
  previewId: string;
  sessionId: string;
  summaryPlain: string;
  renderPromptPlain?: string;
  estimatedPlanningTimePlain?: string;
  nextStepPlain: string;
}): GuidedPlanPreviewV1 {
  return {
    schemaVersion: '1.0',
    previewId: input.previewId,
    sessionId: input.sessionId,
    summaryPlain: input.summaryPlain,
    renderPromptPlain: input.renderPromptPlain,
    userConfirmed: false,
    estimatedPlanningTimePlain: input.estimatedPlanningTimePlain,
    nextStepPlain: input.nextStepPlain,
  };
}

export function confirmGuidedPlanPreview(preview: GuidedPlanPreviewV1): GuidedPlanPreviewV1 {
  return {
    ...preview,
    userConfirmed: true,
  };
}
