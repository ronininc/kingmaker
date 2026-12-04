// taxonomy.mjs — task-class taxonomy DERIVED from the agents256 registry.
//
// Derivation method (reproducible; see scripts/derive-taxonomy.mjs, which
// runs this module over the real registry and emits taxonomy.generated.json
// + TAXONOMY.md with per-class counts and member lists):
//
//   1. Every desk's DOMAIN lives in its name once the generic role suffix
//      (-expert, -pro, -specialist, -engineer, ...) is stripped: the
//      remaining "core tokens" (coreTokens in text.mjs). E.g.
//      postgres-expert -> [postgres], kubernetes-specialist -> [kubernetes].
//   2. Classes are ordered keyword rules over those core tokens. The token
//      vocabularies below were read off the 256 names themselves (every
//      token that appears in a desk name was assigned to exactly one class
//      or deliberately left to a later step).
//   3. Desks whose core tokens name no domain (e.g. java-architect ->
//      [java]) fall to a role-suffix rule (-architect / -reviewer ->
//      architecture-and-review).
//   4. Desks still unclassed are matched on purpose keywords — the
//      registry's own `purpose` text, not an invented description.
//   5. Anything left lands in the catch-all `general-engineering`. The
//      catch-all is a documented outcome, never a silent one: the generated
//      taxonomy lists its members explicitly.
//
// The SAME ordered rules classify an incoming task (classifyTask): the
// task's tokens are matched against the same class vocabularies, so a
// task and the desks that serve it are classified in one vocabulary.

import { tokenize, coreTokens, nameTokens } from './text.mjs';

export const TAXONOMY = [
  {
    id: 'security-auth-and-compliance',
    title: 'Security, auth & compliance',
    nameTokens: ['security', 'owasp', 'jwt', 'oauth', 'oidc', 'auth0', 'keycloak', 'compliance', 'hardening'],
    purposeKeywords: ['security', 'authentication', 'authorization', 'vulnerabilit', 'owasp', 'compliance audit'],
  },
  {
    id: 'testing-and-qa',
    title: 'Testing & QA',
    nameTokens: ['test', 'cypress', 'selenium', 'jest', 'mocha', 'vitest', 'ava', 'jasmine', 'testcafe', 'puppeteer', 'qa', 'accessibility', 'debugger'],
    purposeKeywords: ['testing', 'test design', 'quality assurance', 'end-to-end test'],
  },
  {
    id: 'ai-and-ml',
    title: 'AI & machine learning',
    nameTokens: ['llm', 'ml', 'ai', 'nlp', 'pytorch', 'tensorflow', 'scikit', 'langchain', 'openai', 'prompt', 'machine', 'mlops'],
    purposeKeywords: ['machine learning', 'llm', 'model training', 'natural language', 'large language'],
  },
  {
    id: 'data-and-databases',
    title: 'Data & databases',
    nameTokens: ['postgres', 'mysql', 'mariadb', 'mssql', 'sqlite', 'mongodb', 'redis', 'cassandra', 'cockroachdb', 'dynamodb', 'neo4j', 'elasticsearch', 'opensearch', 'elk', 'database', 'sql', 'prisma', 'typeorm', 'sequelize', 'mongoose', 'knex', 'flyway', 'liquibase', 'vector', 'data', 'pandas', 'numpy'],
    purposeKeywords: ['database', 'data pipeline', 'analytics', 'dataset', 'query tuning'],
  },
  {
    id: 'devops-infra-and-cloud',
    title: 'DevOps, infrastructure & cloud',
    nameTokens: ['kubernetes', 'terraform', 'terragrunt', 'ansible', 'jenkins', 'github', 'gitlab', 'circleci', 'devops', 'sre', 'cloud', 'azure', 'platform', 'deployment', 'prometheus', 'grafana', 'loki', 'opentelemetry', 'pulumi', 'incident', 'error', 'network', 'infra', 'chaos', 'performance'],
    purposeKeywords: ['infrastructure', 'deployment', 'observability', 'incident', 'reliability', 'site reliability'],
  },
  {
    id: 'mobile-and-desktop',
    title: 'Mobile & desktop',
    nameTokens: ['android', 'ios', 'flutter', 'expo', 'tauri', 'electron', 'swiftui', 'mobile', 'native'],
    purposeKeywords: ['mobile app', 'desktop app', 'ios', 'android app'],
  },
  {
    id: 'frontend-and-ui',
    title: 'Frontend & UI/UX',
    nameTokens: ['react', 'vue', 'angular', 'angularjs', 'svelte', 'astro', 'nextjs', 'remix', 'solidjs', 'css', 'tailwind', 'html', 'jquery', 'frontend', 'ui', 'ux'],
    purposeKeywords: ['user interface', 'frontend', 'web design', 'user experience'],
  },
  {
    id: 'backend-and-apis',
    title: 'Backend & APIs',
    nameTokens: ['api', 'graphql', 'grpc', 'websocket', 'express', 'nestjs', 'fastapi', 'fastify', 'django', 'flask', 'rails', 'laravel', 'spring', 'aspnet', 'dotnet', 'phoenix', 'gin', 'fiber', 'actix', 'stripe', 'braintree', 'payment', 'backend', 'kafka', 'rabbitmq', 'nats', 'sqs', 'sns', 'celery', 'bullmq', 'sidekiq', 'trpc', 'rest', 'openapi', 'microservices'],
    purposeKeywords: ['api design', 'backend', 'server-side', 'microservice', 'payment integration'],
  },
  {
    id: 'architecture-and-review',
    title: 'Architecture & review',
    nameTokens: [],
    // Deliberately narrow: a bare "architecture" in a purpose (game
    // architecture, bundler architecture) is not this class. Membership
    // comes from the -architect / -reviewer role-suffix rule below.
    purposeKeywords: ['code review', 'pull request'],
  },
  {
    id: 'content-docs-and-research',
    title: 'Content, docs & research',
    nameTokens: ['technical', 'writer', 'documenter', 'docs', 'content', 'knowledge', 'market', 'trend', 'search'],
    purposeKeywords: ['documentation', 'technical writing', 'research', 'content'],
  },
  {
    id: 'project-product-and-ops',
    title: 'Project, product & operations',
    nameTokens: ['project', 'product', 'scrum', 'business', 'sales', 'customer', 'workflow', 'agent', 'task', 'ops', 'it'],
    purposeKeywords: ['project management', 'product management', 'coordination', 'workflow', 'operations'],
  },
  {
    id: 'language-and-runtime',
    title: 'Language & runtime experts',
    nameTokens: ['python', 'rust', 'go', 'golang', 'java', 'javascript', 'typescript', 'php', 'ruby', 'c', 'cpp', 'csharp', 'haskell', 'scala', 'elixir', 'erlang', 'clojure', 'lua', 'perl', 'dart', 'kotlin', 'swift', 'bash', 'powershell', 'nodejs', 'deno', 'bun'],
    purposeKeywords: ['language engineering', 'programming language'],
  },
  {
    id: 'general-engineering',
    title: 'General engineering (catch-all)',
    nameTokens: [],
    purposeKeywords: [],
  },
];

export const CLASS_IDS = TAXONOMY.map((c) => c.id);
const BY_ID = new Map(TAXONOMY.map((c) => [c.id, c]));

export function classById(id) { return BY_ID.get(id) ?? null; }

function matchByTokens(tokens, exclude = new Set()) {
  const set = new Set(tokens);
  for (const cls of TAXONOMY) {
    if (cls.id === 'general-engineering' || exclude.has(cls.id)) continue;
    const hit = cls.nameTokens.find((t) => set.has(t));
    if (hit) return { classId: cls.id, matched: hit };
  }
  return null;
}

function matchByPurpose(text) {
  const lower = String(text ?? '').toLowerCase();
  for (const cls of TAXONOMY) {
    if (cls.id === 'general-engineering') continue;
    const hit = cls.purposeKeywords.find((k) => lower.includes(k));
    if (hit) return { classId: cls.id, matched: hit };
  }
  return null;
}

/** Classify one registry desk. Returns { classId, via, matched }. */
export function classifyAgent(agent) {
  const core = coreTokens(agent.name);
  // Phase 1: domain classes win on core tokens — except language-and-runtime,
  // which is held back so the role-suffix rule can claim e.g.
  // java-architect and powershell-module-architect for architecture.
  const byName = matchByTokens(core, new Set(['language-and-runtime']));
  if (byName) return { classId: byName.classId, via: 'name-token', matched: byName.matched };

  const toks = nameTokens(agent.name);
  if (toks.includes('architect') || toks.includes('reviewer')) {
    return { classId: 'architecture-and-review', via: 'role-suffix', matched: toks.includes('architect') ? 'architect' : 'reviewer' };
  }

  const byLang = matchByTokens(core);
  if (byLang) return { classId: byLang.classId, via: 'name-token', matched: byLang.matched };

  const byPurpose = matchByPurpose(agent.purpose ?? agent.description ?? '');
  if (byPurpose) return { classId: byPurpose.classId, via: 'purpose-keyword', matched: byPurpose.matched };

  return { classId: 'general-engineering', via: 'catch-all', matched: null };
}

function matchPhrases(text, multiWordOnly) {
  const lower = ` ${String(text ?? '').toLowerCase()} `;
  for (const cls of TAXONOMY) {
    if (cls.id === 'general-engineering') continue;
    const hit = cls.purposeKeywords.find((k) => (!multiWordOnly || k.includes(' ')) && lower.includes(k));
    if (hit) return { classId: cls.id, matched: hit };
  }
  return null;
}

/**
 * Classify an incoming task request.
 * hints: { class?: string, domain?: string, keywords?: string[] }
 * Order: explicit hint -> multi-word purpose phrases ("pull request",
 * "code review" — phrases name an activity, and outrank a stray domain
 * word later in the sentence) -> the FIRST class token in text order
 * (a task leads with its subject: "React components … performance"
 * is a frontend task that mentions performance, not the reverse) ->
 * single-word purpose keywords -> catch-all.
 */
export function classifyTask(taskText, hints = {}) {
  if (hints.class && BY_ID.has(hints.class)) {
    return { classId: hints.class, via: 'hint', matched: hints.class };
  }
  const extra = [hints.domain ?? '', ...(hints.keywords ?? [])].join(' ');
  const fullText = `${taskText ?? ''} ${extra}`;

  const byPhrase = matchPhrases(fullText, true);
  if (byPhrase) return { classId: byPhrase.classId, via: 'task-phrase', matched: byPhrase.matched };

  for (const tok of tokenize(fullText)) {
    const hit = matchByTokens([tok]);
    if (hit) return { classId: hit.classId, via: 'task-token', matched: hit.matched };
  }

  const byPurpose = matchPhrases(fullText, false);
  if (byPurpose) return { classId: byPurpose.classId, via: 'task-phrase', matched: byPurpose.matched };
  return { classId: 'general-engineering', via: 'catch-all', matched: null };
}
