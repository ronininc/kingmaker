import type { ProviderModule } from '../contracts.js';

const authFields = [
  {
    key: 'apiKey',
    label: 'API Key',
    secret: true,
    required: true,
    placeholder: 'pplx-...',
    description: 'Perplexity API key used for governed retrieval.',
  },
] as const;

export const perplexityDescriptor: ProviderModule['descriptor'] = {
  type: 'perplexity',
  connectorType: 'llm',
  label: 'Perplexity Retrieval',
  description: 'Governed retrieval connector used only for evidence gathering before Solomon adjudicates the final result.',
  defaultModel: 'sonar',
  supportsModel: true,
  supportsEndpoint: true,
  supportsBaseUrl: true,
  defaultAuthType: 'api_key',
  allowedAuthTypes: ['api_key'],
  capabilities: {
    declared: ['retrieval'],
    textGeneration: false,
    structuredJson: true,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: 32_000,
  },
  defaultCapabilities: ['retrieval'],
  supportedCapabilities: ['retrieval'],
  authFields,
  authFieldMap: { api_key: authFields },
  configFields: [
    {
      key: 'maxCitations',
      label: 'Max Citations',
      type: 'number',
      required: false,
      placeholder: '5',
      description: 'Caps how many cited retrieval sources Solomon keeps from Perplexity.',
    },
    {
      key: 'searchDomain',
      label: 'Search Domain',
      type: 'text',
      required: false,
      placeholder: 'finance, market, regulation',
      description: 'Optional retrieval domain hint used to keep searches bounded.',
    },
  ],
  routeFields: [],
  metadataFields: [
    {
      key: 'retrievalRole',
      label: 'Retrieval Role',
      type: 'text',
      required: false,
      placeholder: 'subordinate_only',
      description: 'Visible marker that this connector is retrieval-only and never the final decision engine.',
    },
  ],
  healthCheckDescription: 'Live ping against the Perplexity retrieval endpoint with strict timeout enforcement.',
};


