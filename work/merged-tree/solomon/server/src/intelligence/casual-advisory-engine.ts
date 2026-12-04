/**
 * Casual Advisory Engine -- Response builder for CASUAL_ADVISORY route path.
 *
 * Called when request-classifier routes to CASUAL_ADVISORY. Produces a
 * structured advisory response with no governance framing, no verdict cards,
 * no approval controls, and no action execution workflows.
 *
 * Output schema (CASUAL_ADVISORY path):
 *   - answer:     Direct advisory response appropriate to the question
 *   - confidence: Calibrated to query clarity (0.82-0.90)
 *   - rationale:  Brief explanation of the advisory framing
 *   - watchOuts:  Only when genuinely relevant (safety/allergy context)
 *
 * The verdict field is always 'CONDITIONS' -- not a governance verdict.
 * It is a technical requirement of the shared DecisionResponse type contract.
 * The UI suppresses governance chrome for this intentType via isAdvisoryMode.
 *
 * Determinism: content is template-derived from detected topic. Same query
 * always produces the same topic bucket and the same response shape.
 */

import type { DecisionRequest, ReasoningTrace } from '../../../contracts/types.js';

export interface CasualAdvisoryResult {
  framework:           string;
  confidence:          number;
  confidenceDrivers:   string[];
  verdict:             'CONDITIONS';
  providerDisplayName: string;
  executiveSummary:    string;
  nextSteps:           string[];
  keyRisks:            string[];
  changeMindFactors:   string[];
  reasoningTrace:      ReasoningTrace[];
  rawModel:            string;
  intentType:          'CASUAL_ADVISORY';
  topicLabel:          string;
}

// ── Topic detection ───────────────────────────────────────────────────────────

type CasualTopic =
  | 'FOOD_MEAL'
  | 'FITNESS'
  | 'CLOTHING'
  | 'TRAVEL'
  | 'ENTERTAINMENT'
  | 'PERSONAL_SCHEDULE'
  | 'GENERAL_LIFESTYLE';

function detectCasualTopic(q: string): CasualTopic {
  const lower = q.toLowerCase();
  if (/\b(?:eat|eating|dinner|lunch|breakfast|meal|food|cook|recipe|restaurant|snack)\b/.test(lower)) return 'FOOD_MEAL';
  if (/\b(?:workout|exercise|gym|fitness|yoga|diet|calories|weight)\b/.test(lower))                   return 'FITNESS';
  if (/\b(?:wear|outfit|clothes|clothing|dress|style|shoes)\b/.test(lower))                            return 'CLOTHING';
  if (/\b(?:vacation|holiday|travel|trip|sightseeing|hotel|flight)\b/.test(lower))                     return 'TRAVEL';
  if (/\b(?:movie|film|watch|show|netflix|streaming|book|game)\b/.test(lower))                         return 'ENTERTAINMENT';
  if (/\b(?:tonight|today|this\s+weekend|this\s+morning|this\s+evening|schedule|plans)\b/.test(lower)) return 'PERSONAL_SCHEDULE';
  return 'GENERAL_LIFESTYLE';
}

// ── Topic content templates ───────────────────────────────────────────────────

interface CasualContent {
  topicLabel:   string;
  framework:    string;
  summary:      string;
  guidance:     string[];
  watchOuts:    string[];
  conditions:   string[];
}

const TOPIC_CONTENT: Record<CasualTopic, CasualContent> = {
  FOOD_MEAL: {
    topicLabel: 'Meal / Food Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal food or meal question. I am built for institutional decision ' +
      'accountability, but here is a practical framing for this kind of personal choice: consider ' +
      'your current energy needs, any dietary preferences or restrictions, and what is convenient ' +
      'and actually available. The best meal decision is one that fits your real current context.',
    guidance: [
      'For time-sensitive meal decisions: prioritize what is already available over ordering out',
      'If choosing a restaurant: factor in wait time, dietary restrictions, and how hungry you are',
      'For cooking decisions: match recipe complexity to the time and energy you actually have right now',
      'When uncertain between options: choose the one with fewer steps -- decision fatigue is real',
    ],
    watchOuts: [
      'If you have food allergies or medical dietary restrictions, those constraints take precedence over all other considerations',
      'For late-night meal timing: heavy meals close to sleep can impact sleep quality',
    ],
    conditions: [
      'Specific dietary restrictions, allergies, or medical conditions may significantly change this guidance',
      'Social or cultural context of the meal (date, business dinner, solo) shifts the priorities',
    ],
  },

  FITNESS: {
    topicLabel: 'Fitness / Exercise Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal fitness or exercise question. The best fitness decisions balance ' +
      'your current energy level, recovery state, goals, and available time. Consistency ' +
      'over intensity is the primary driver of long-term fitness outcomes.',
    guidance: [
      'When tired: shorter moderate-intensity sessions preserve the habit without overtraining',
      'For nutrition questions: whole foods and adequate protein are reliable defaults for most goals',
      'Gym vs. home workout: effectiveness is largely equivalent at matched intensity',
      'Recovery matters: rest days are part of the plan, not deviations from it',
    ],
    watchOuts: [
      'If you have an injury or medical condition, consult a qualified professional before continuing',
      'Overtraining signals: persistent fatigue, declining performance, elevated resting heart rate',
    ],
    conditions: [
      'Specific health conditions or injury history changes the guidance significantly',
      'Training goals (weight loss vs. performance vs. general health) shift which variables matter most',
    ],
  },

  CLOTHING: {
    topicLabel: 'Clothing / Style Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal clothing or style question. The most reliable clothing decision ' +
      'framework: prioritize appropriateness for the context, then comfort, then personal preference. ' +
      'When uncertain for professional contexts, more formal is lower risk than less formal.',
    guidance: [
      'For context-appropriate dressing: match the formality level of the event or setting',
      'For weather decisions: layer appropriately rather than betting on temperature staying stable',
      'For style choices: wear what you feel confident in -- confidence reads well in most situations',
      'When packing for travel: versatile neutral pieces reduce decision fatigue on the road',
    ],
    watchOuts: [
      'Dress codes at specific events (black tie, business formal) override personal preference',
    ],
    conditions: [
      'Specific dress codes or cultural expectations change the calculus entirely',
    ],
  },

  TRAVEL: {
    topicLabel: 'Travel / Leisure Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal travel or leisure question. The best travel decisions align your ' +
      'actual energy and available time with the experience you want. Over-scheduling is the ' +
      'most common travel mistake -- building in buffer time consistently improves outcomes.',
    guidance: [
      'For destination selection: match trip intensity (relaxing vs. exploring) to your current energy',
      'For activity planning: identify 1-2 non-negotiable experiences and leave the rest flexible',
      'For logistics (hotels/flights): book time-sensitive elements early, leave flexible activities loose',
      'For travel uncertainty: travel insurance is low-cost protection against high-cost disruptions',
    ],
    watchOuts: [
      'For international travel: verify visa requirements, travel advisories, and health requirements first',
    ],
    conditions: [
      'Budget, time available, and who you are traveling with significantly change the priorities',
    ],
  },

  ENTERTAINMENT: {
    topicLabel: 'Entertainment Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal entertainment or media question. The best choice is what you ' +
      'genuinely want to experience given your current mood and available time. There is no ' +
      'objectively correct entertainment choice -- match it to where you are right now.',
    guidance: [
      'For movie/show selection: match the genre to your current mood rather than critical reputation',
      'For book selection: starting a highly-rated book in your preferred genre is a reliable default',
      'For time-limited windows: shorter-form content reduces commitment risk if you are uncertain',
    ],
    watchOuts: [],
    conditions: [
      'Watching with others means preferences need to be negotiated, not optimized for one person',
    ],
  },

  PERSONAL_SCHEDULE: {
    topicLabel: 'Personal Schedule Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal scheduling or planning question. The most effective personal scheduling ' +
      'framework: protect your highest-energy hours for your highest-priority activities, and ' +
      'batch low-energy tasks together. When time is scarce, do the item with the highest regret cost first.',
    guidance: [
      'Identify your peak energy window in the day and protect it for the highest-priority task',
      'Errands and low-cognitive tasks are best batched together to minimize context-switching',
      'For competing priorities: ask which item will cause the most regret if left undone today',
      'If overwhelmed: do the smallest, most completable task first to build momentum',
    ],
    watchOuts: [
      'Commitments to others should be honored before discretionary personal tasks',
    ],
    conditions: [
      'Deadlines and external commitments override personal preference in scheduling decisions',
    ],
  },

  GENERAL_LIFESTYLE: {
    topicLabel: 'Personal Advisory',
    framework:  'personal-lifestyle',
    summary:
      'This is a personal lifestyle question. I am optimized for institutional decision ' +
      'accountability, but for personal decisions the most reliable framework is: clarify what ' +
      'outcome you actually want, identify the real constraints you are working within, and ' +
      'choose the option that best satisfies both. There is rarely one objectively correct personal choice.',
    guidance: [
      'Clarify the actual goal: what outcome do you want from this decision?',
      'Identify hard constraints: time, budget, location, health, existing commitments',
      'Evaluate options against your actual priorities, not abstract ideals',
      'For reversible personal decisions: lower the bar for action -- you can adjust as you learn',
    ],
    watchOuts: [],
    conditions: [
      'Personal values, preferences, and constraints vary significantly -- this is a framework, not a prescription',
    ],
  },
};

// ── Main builder ──────────────────────────────────────────────────────────────

export function buildCasualAdvisoryResult(request: DecisionRequest): CasualAdvisoryResult {
  const topic = detectCasualTopic(request.query ?? '');
  const content = TOPIC_CONTENT[topic];

  const reasoningTrace: ReasoningTrace[] = [
    {
      step:       'Route Classification',
      reasoning:  'Request classified as CASUAL_ADVISORY by pre-governance router. ' +
                  'Lifestyle signals detected; no institutional governance signals present. ' +
                  'Governance stack bypassed. This response carries no approval authority.',
      confidence: 0.92,
    },
    {
      step:       'Topic Detection',
      reasoning:  `Personal topic identified: ${content.topicLabel}. ` +
                  'Routing to personal advisory template.',
      confidence: 0.88,
    },
    {
      step:       'Output Guard',
      reasoning:  'CASUAL_ADVISORY path: governance verdict (APPROVED/BLOCKED) is not applicable. ' +
                  'No approval controls, no execution workflows, no risk escalation applied. ' +
                  'Output is personal advisory guidance only.',
      confidence: 1.0,
    },
  ];

  const confidence = content.watchOuts.length > 0 ? 0.82 : 0.88;

  return {
    framework:           content.framework,
    confidence,
    confidenceDrivers: [
      `Topic: ${content.topicLabel}`,
      'Personal advisory framing -- not institutional governance',
      'Deterministic template content -- high reliability for topic category',
    ],
    verdict:             'CONDITIONS',
    providerDisplayName: 'Solomon Advisory',
    executiveSummary:    content.summary,
    nextSteps:           content.guidance,
    keyRisks:            content.watchOuts,
    changeMindFactors:   content.conditions,
    reasoningTrace,
    rawModel:            'solomon-advisory-v1',
    intentType:          'CASUAL_ADVISORY',
    topicLabel:          content.topicLabel,
  };
}

