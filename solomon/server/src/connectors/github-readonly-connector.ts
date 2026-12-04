import type { Connector, ConnectorConfiguration, ConnectorExecution, ConnectorManifest, ConnectorResource, ConnectorResult } from './connector-model.js';
import { DEMO_NO_TRANSPORT_BANNER, createHealth, demoNotice, demoResourceFields, demoResult, now, registerConnector } from './connector-sdk.js';

const GITHUB_CONNECTOR_ID = 'github_readonly';
const READ_ONLY_WRITE_PATTERN = /commit|push|merge|delete|modify|deploy|close[_-]?issue|close[_-]?pr|open[_-]?pr|write|update/i;

type GitHubFixtureFile = { path: string; content: string; language?: string; modified_at?: string };
type GitHubFixtureIssue = { number: number; title: string; body: string; state?: string; labels?: string[] };
type GitHubFixturePullRequest = { number: number; title: string; body: string; state?: string; base?: string; head?: string };
type GitHubRepositoryFixture = {
  owner: string; repo: string; default_branch?: string; description?: string; private?: boolean;
  branches?: string[]; commits?: Array<{ sha: string; message: string; author?: string; committed_at?: string }>;
  files?: GitHubFixtureFile[]; issues?: GitHubFixtureIssue[]; pull_requests?: GitHubFixturePullRequest[];
  releases?: Array<{ tag_name: string; name: string; body?: string }>; tags?: string[]; discussions?: Array<{ id: string; title: string }>;
};

type AnchorBlueprint = { region_type: 'heading' | 'paragraph' | 'code_block' | 'code_symbol'; text_span: string; row_index?: number; heading_path?: string[]; code_symbol?: string; confidence?: number };

function version() { return { version: '1.0.0', runtime_api_version: 'connector-sdk-v1', released_at: '2026-07-04T00:00:00.000Z' }; }
function repositorySlug(repo: GitHubRepositoryFixture): string { return `${repo.owner}/${repo.repo}`; }
function ref(repo: GitHubRepositoryFixture, suffix = ''): string { return `github://${repositorySlug(repo)}${suffix}`; }
function asRepository(input: Record<string, unknown>): GitHubRepositoryFixture { return (input.repository as GitHubRepositoryFixture | undefined) ?? demoRepository(); }
function lineCount(content: string): number { return content.split('\n').length; }
function resourceId(type: string, stable: string): string { return `${GITHUB_CONNECTOR_ID}_${type}_${stable.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 120)}`; }
function contentType(path: string): string { if (/readme/i.test(path)) return 'readme'; if (/license/i.test(path)) return 'license'; if (/\.mdx?$/i.test(path)) return 'markdown'; return 'file'; }
function objectType(type: string) { if (['file'].includes(type)) return 'code_file'; if (['markdown','readme','license','wiki_page'].includes(type)) return 'document'; if (['repository','directory','tree'].includes(type)) return 'api_reference'; return 'document'; }
function dirs(files: GitHubFixtureFile[]): string[] { return [...new Set(files.map((file) => file.path.split('/').slice(0, -1).join('/')).filter(Boolean))].sort(); }
function imports(content: string): string[] { return content.split('\n').map((line) => line.trim()).filter((line) => /^(import|export)\b|require\(/.test(line)).slice(0, 50); }
function symbols(content: string): string[] { return extractGitHubCodeAnchors('symbol_scan', 'scan.ts', content).filter((anchor) => anchor.region_type === 'code_symbol').map((anchor) => anchor.code_symbol ?? anchor.text_span); }
function observationsForFile(file: GitHubFixtureFile): string[] {
  const observations: string[] = [];
  for (const [index, line] of file.content.split('\n').entries()) {
    if (/TODO/i.test(line)) observations.push(`TODO at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/FIXME/i.test(line)) observations.push(`FIXME at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/deprecated/i.test(line)) observations.push(`Deprecated marker at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/experimental/i.test(line)) observations.push(`Experimental marker at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/BREAKING CHANGE|breaking/i.test(line)) observations.push(`Breaking-change marker at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/process\.env|ENV\[|import\.meta\.env/.test(line)) observations.push(`Environment variable reference at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/SELECT\s+|INSERT\s+|UPDATE\s+|DELETE\s+FROM/i.test(line)) observations.push(`SQL reference at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/password|secret|token|api[_-]?key/i.test(line)) observations.push(`Security-sensitive token reference at ${file.path}:${index + 1}: ${line.trim()}`);
    if (/performance|latency|slow|cache/i.test(line)) observations.push(`Performance observation at ${file.path}:${index + 1}: ${line.trim()}`);
  }
  return observations;
}
function markdownAnchors(content: string): AnchorBlueprint[] {
  const anchors: AnchorBlueprint[] = [];
  for (const [index, line] of content.split('\n').entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) anchors.push({ region_type: 'heading', text_span: trimmed, row_index: index + 1, heading_path: [trimmed.replace(/^#{1,6}\s+/, '')], confidence: 0.95 });
    else if (/^[-*]\s+/.test(trimmed) || /^\|.*\|$/.test(trimmed)) anchors.push({ region_type: 'paragraph', text_span: trimmed, row_index: index + 1, confidence: 0.8 });
    else anchors.push({ region_type: 'paragraph', text_span: trimmed, row_index: index + 1, confidence: 0.75 });
  }
  return anchors.slice(0, 120);
}

export function extractGitHubCodeAnchors(twinId: string, path: string, content: string): AnchorBlueprint[] {
  const anchors: AnchorBlueprint[] = [];
  const isMarkdown = /\.mdx?$/i.test(path) || /readme|license|changelog|contributing/i.test(path);
  if (isMarkdown) return markdownAnchors(content);
  for (const [index, line] of content.split('\n').entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const lineNo = index + 1;
    const functionMatch = trimmed.match(/(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/) ?? trimmed.match(/(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/);
    const classMatch = trimmed.match(/(?:export\s+)?class\s+([A-Za-z0-9_$]+)/);
    const interfaceMatch = trimmed.match(/(?:export\s+)?interface\s+([A-Za-z0-9_$]+)/);
    const enumMatch = trimmed.match(/(?:export\s+)?enum\s+([A-Za-z0-9_$]+)/);
    const constantMatch = trimmed.match(/(?:export\s+)?(?:const|let|var)\s+([A-Z0-9_]{3,})\b/);
    const symbol = functionMatch?.[1] ?? classMatch?.[1] ?? interfaceMatch?.[1] ?? enumMatch?.[1] ?? constantMatch?.[1];
    if (symbol) anchors.push({ region_type: 'code_symbol', text_span: trimmed, row_index: lineNo, code_symbol: symbol, confidence: 0.92 });
    if (/^(import|export)\b|require\(/.test(trimmed)) anchors.push({ region_type: 'code_block', text_span: trimmed, row_index: lineNo, code_symbol: trimmed.startsWith('import') ? 'import' : 'export', confidence: 0.88 });
    if (/TODO|FIXME/i.test(trimmed)) anchors.push({ region_type: 'code_block', text_span: trimmed, row_index: lineNo, code_symbol: /FIXME/i.test(trimmed) ? 'FIXME' : 'TODO', confidence: 0.95 });
    if (/^\/\/|^\/\*|^\*/.test(trimmed)) anchors.push({ region_type: 'code_block', text_span: trimmed, row_index: lineNo, code_symbol: 'comment', confidence: 0.74 });
  }
  if (!anchors.length) anchors.push({ region_type: 'code_block', text_span: `${path} lines 1-${lineCount(content)}`, row_index: 1, code_symbol: 'file', confidence: 0.6 });
  return anchors.slice(0, 160);
}

// Every resource this connector emits is built from a fixture object, so the demo
// marker is stamped here rather than at each of the dozen call sites below. A
// resource is persisted and mapped into a DigitalTwinObject, outliving the call
// that produced it, so it has to carry its own provenance.
function resource(repo: GitHubRepositoryFixture, tenantId: string, resource_type: string, display_name: string, source_reference: string, content: string, metadata: Record<string, unknown> = {}): ConnectorResource {
  // display_name stays the untouched fixture identity: downstream briefs, graphs
  // and entity extraction match on it, so the marker goes in the structured
  // fields and the content instead of corrupting the name.
  return { resource_id: resourceId(resource_type, source_reference), connector_id: GITHUB_CONNECTOR_ID, tenant_id: tenantId, ...demoResourceFields(), resource_type, display_name, source_reference, content: `${DEMO_NO_TRANSPORT_BANNER}\n${content}`, metadata: { ...metadata, demo: true, transport: 'NONE_DEMO_FIXTURE', fetched_from_github: false }, discovered_at: now(), updated_at: now() };
}

function buildResources(config: ConnectorConfiguration): ConnectorResource[] {
  const repo = asRepository(config.settings);
  const tenant = config.tenant_id;
  const files = repo.files ?? [];
  const branchNames = repo.branches ?? [repo.default_branch ?? 'main'];
  const commits = repo.commits ?? [{ sha: 'fixture', message: 'Fixture repository snapshot', committed_at: now() }];
  const repositoryGraph = { repository: repositorySlug(repo), directories: dirs(files), files: files.map((file) => file.path), imports: Object.fromEntries(files.map((file) => [file.path, imports(file.content)])), symbols: Object.fromEntries(files.map((file) => [file.path, symbols(file.content)])) };
  const resources: ConnectorResource[] = [resource(repo, tenant, 'repository', repositorySlug(repo), ref(repo), `Repository ${repositorySlug(repo)}\n${repo.description ?? ''}`, { repository_graph: repositoryGraph, private: repo.private === true, default_branch: repo.default_branch ?? 'main' })];
  resources.push(...branchNames.map((branch) => resource(repo, tenant, 'branch', branch, ref(repo, `/branch/${branch}`), `Branch ${branch} in ${repositorySlug(repo)}`, { branch, repository: repositorySlug(repo) })));
  resources.push(...commits.map((commit) => resource(repo, tenant, 'commit', commit.sha, ref(repo, `/commit/${commit.sha}`), `${commit.sha}\n${commit.message}`, { ...commit, repository: repositorySlug(repo) })));
  resources.push(resource(repo, tenant, 'tree', `${repositorySlug(repo)} tree`, ref(repo, '/tree'), JSON.stringify(repositoryGraph, null, 2), { repository_graph: repositoryGraph }));
  resources.push(...dirs(files).map((dir) => resource(repo, tenant, 'directory', dir, ref(repo, `/tree/${dir}`), `Directory ${dir}\nFiles:\n${files.filter((file) => file.path.startsWith(`${dir}/`)).map((file) => file.path).join('\n')}`, { directory: dir, child_files: files.filter((file) => file.path.startsWith(`${dir}/`)).map((file) => file.path) })));
  resources.push(...files.map((file) => {
    const type = contentType(file.path);
    const anchor_blueprints = type === 'file' ? extractGitHubCodeAnchors('', file.path, file.content) : markdownAnchors(file.content);
    return resource(repo, tenant, type, file.path, ref(repo, `/blob/${repo.default_branch ?? 'main'}/${file.path}`), file.content, { path: file.path, language: file.language, line_count: lineCount(file.content), imports: imports(file.content), symbols: symbols(file.content), engineering_observations: observationsForFile(file), anchor_blueprints, modified_at: file.modified_at, render_surrogate: type === 'file' ? 'code' : 'markdown' });
  }));
  resources.push(...(repo.issues ?? []).map((issue) => resource(repo, tenant, 'issue', `#${issue.number} ${issue.title}`, ref(repo, `/issues/${issue.number}`), `${issue.title}\n${issue.body}`, { ...issue, anchor_blueprints: markdownAnchors(`${issue.title}\n${issue.body}`) })));
  resources.push(...(repo.pull_requests ?? []).map((pr) => resource(repo, tenant, 'pull_request', `PR #${pr.number} ${pr.title}`, ref(repo, `/pull/${pr.number}`), `${pr.title}\n${pr.body}`, { ...pr, anchor_blueprints: markdownAnchors(`${pr.title}\n${pr.body}`) })));
  resources.push(...(repo.releases ?? []).map((release) => resource(repo, tenant, 'release', release.name, ref(repo, `/releases/${release.tag_name}`), `${release.name}\n${release.body ?? ''}`, release)));
  resources.push(...(repo.tags ?? []).map((tag) => resource(repo, tenant, 'tag', tag, ref(repo, `/tags/${tag}`), `Tag ${tag}`, { tag })));
  resources.push(...(repo.discussions ?? []).map((discussion) => resource(repo, tenant, 'discussion', discussion.title, ref(repo, `/discussions/${discussion.id}`), `Discussion metadata: ${discussion.title}`, discussion)));
  return resources;
}

export function buildEngineeringExecutiveBrief(resources: ConnectorResource[]) {
  const files = resources.filter((resource) => ['file','markdown','readme','license'].includes(resource.resource_type));
  const observations = files.flatMap((resource) => Array.isArray(resource.metadata.engineering_observations) ? resource.metadata.engineering_observations.map(String) : []);
  const todo_count = observations.filter((observation) => /TODO/i.test(observation)).length;
  const fixme_count = observations.filter((observation) => /FIXME/i.test(observation)).length;
  const large_files = files.filter((resource) => Number(resource.metadata.line_count ?? 0) > 300).map((resource) => resource.display_name);
  const high_dependency_files = files.filter((resource) => Array.isArray(resource.metadata.imports) && resource.metadata.imports.length >= 5).map((resource) => resource.display_name);
  const docs = files.filter((resource) => ['markdown','readme','license'].includes(resource.resource_type)).map((resource) => resource.display_name.toLowerCase());
  return {
    brief_type: 'engineering_executive_brief',
    repository: resources.find((resource) => resource.resource_type === 'repository')?.display_name,
    high_risk_files: files.filter((resource) => observationsForResource(resource).some((observation) => /security|FIXME|deprecated/i.test(observation))).map((resource) => resource.display_name),
    recently_changed_files: files.filter((resource) => Boolean(resource.metadata.modified_at)).map((resource) => resource.display_name),
    todo_count,
    fixme_count,
    deprecated_code: observations.filter((observation) => /deprecated/i.test(observation)),
    large_files,
    high_dependency_files,
    orphaned_files: files.filter((resource) => Array.isArray(resource.metadata.imports) && resource.metadata.imports.length === 0 && !/readme|license/i.test(resource.display_name)).map((resource) => resource.display_name),
    documentation_gaps: [docs.some((doc) => doc.includes('readme')) ? '' : 'README missing', docs.some((doc) => doc.includes('license')) ? '' : 'LICENSE missing'].filter(Boolean),
    security_observations: observations.filter((observation) => /security|secret|token|api/i.test(observation)),
    suggested_investigation: ['Review high-risk files before execution planning.', 'Verify TODO/FIXME items against active issues and PRs.', 'Confirm environment-variable and security-sensitive references are intentional.'],
    related_digital_twins: resources.map((resource) => resource.digital_twin_id).filter(Boolean),
  };
}
function observationsForResource(resource: ConnectorResource): string[] { return Array.isArray(resource.metadata.engineering_observations) ? resource.metadata.engineering_observations.map(String) : []; }

function demoRepository(): GitHubRepositoryFixture {
  return { owner: 'solomon', repo: 'demo-engineering-pack', default_branch: 'main', description: 'Demo GitHub read-only connector repository fixture.', branches: ['main'], tags: ['v0.1.0'], files: [
    { path: 'README.md', language: 'markdown', content: '# Demo Engineering Pack\n\nThis README documents the read-only GitHub connector.\n\n## API\n\n- GET /api/runtime executes governed runtime requests.' },
    { path: 'src/index.ts', language: 'typescript', content: "import { createServer } from './server';\n\nexport const FEATURE_GITHUB_READONLY = true;\n\n// TODO: add production GitHub API pagination.\nexport function startRuntime() {\n  return createServer();\n}\n" },
    { path: 'src/security.ts', language: 'typescript', content: "// FIXME: verify token scopes before launch.\nexport function redactedToken(token: string) {\n  return token.slice(0, 4);\n}\n" },
  ], issues: [{ number: 7, title: 'Verify GitHub connector indexing', body: 'Track repository indexing, anchors, and read-only policy.' }], pull_requests: [{ number: 12, title: 'Add read-only connector smoke', body: 'Indexes files and denies write attempts.', state: 'open', base: 'main', head: 'github-readonly' }], releases: [{ tag_name: 'v0.1.0', name: 'Connector fixture release', body: 'Initial fixture.' }], discussions: [{ id: 'D_kw_fixture', title: 'Read-only connector launch readiness' }] };
}

const manifest: ConnectorManifest = {
  id: GITHUB_CONNECTOR_ID,
  name: 'GitHub Read-Only Engineering Intelligence (DEMO)',
  vendor: 'Solomon Engineering Intelligence Pack',
  lane: 'demo',
  transport: 'NONE_DEMO_FIXTURE',
  demo: true,
  demo_notice: demoNotice('GitHub Read-Only Engineering Intelligence'),
  version: version(),
  description: 'DEMO — maps a built-in repository FIXTURE (not a real repository) into Digital Twin resources. No GitHub API call is ever made: nothing is cloned, fetched, indexed or written.',
  supported_resources: ['repository','branch','commit','tree','directory','file','markdown','issue','pull_request','release','tag','discussion','readme','license','wiki_page'],
  supported_operations: ['read','search','observe','verify','render','construct','commit','push','merge','delete','modify','deploy','close_issue','open_pr'].map((operation) => ({ operation_id: `${GITHUB_CONNECTOR_ID}_${operation}`, connector_id: GITHUB_CONNECTOR_ID, operation_type: operation, capability: READ_ONLY_WRITE_PATTERN.test(operation) ? 'Execute' : operation === 'search' ? 'Search' : operation === 'observe' ? 'Observe' : operation === 'verify' ? 'Verify' : 'Read', resource_type: 'repository', description: `GitHub read-only ${operation}`, requires_approval: READ_ONLY_WRITE_PATTERN.test(operation), rollback_supported: false, verification_required: true })),
  authentication_types: ['None','BearerToken','OAuth2'],
  required_permissions: [{ permission_id: 'github_readonly_read', name: 'Read GitHub repositories', description: 'Read/search/observe/verify GitHub resources without external writes.', required: true }],
  capabilities: ['Read','Search','Observe','Verify'],
  digital_twin_mappings: ['repository','branch','commit','tree','directory','file','markdown','issue','pull_request','release','tag','discussion','readme','license','wiki_page'].map((type) => ({ resource_type: type, object_type: objectType(type), source_type: GITHUB_CONNECTOR_ID, content_fields: ['content'], anchor_fields: ['content','path','title'] })),
  verification_hooks: ['exists_in_repository','referenced_by_import_graph','referenced_by_documentation','referenced_by_readme','implemented','deprecated_marker','modified_recently','referenced_by_issue','referenced_by_pr'],
  execution_hooks: ['read_only_dry_run_denial'],
  rollback_hooks: ['not_applicable_read_only'],
  health_checks: ['repository_reachable','authentication','rate_limit','branches_indexed','files_indexed','anchors_indexed','issues_indexed','prs_indexed','last_sync','latency'],
  rate_limits: [{ window: '1h', max: 5000 }],
  schemas: [{ schema_id: 'github_repository_fixture', resource_type: 'repository', fields: { owner: 'string', repo: 'string', files: 'array', issues: 'array', pull_requests: 'array' }, required_fields: ['owner','repo'] }],
};

export function githubReadOnlyConnector(): Connector {
  return registerConnector(manifest, {
    canHandle: (candidate) => /^github:|^https:\/\/github\.com\//.test(String(candidate.source_reference ?? '')) || String(candidate.resource_type ?? '').includes('github'),
    authenticate: async (config) => createHealth({ connector_id: manifest.id, tenant_id: config.tenant_id, version: manifest.version.version, lane: 'demo', transport: 'NONE_DEMO_FIXTURE', diagnostics: ['No GitHub authentication is attempted: a configured credential_ref is neither read nor sent.'] }),
    health: async (config) => {
      const started = Date.now();
      // Counts describe the in-memory FIXTURE this call just built. The previous
      // wording ("repository reachable: true", a live last_sync and a 5000-request
      // rate-limit budget) described a GitHub API session that never existed.
      const resources = buildResources(config);
      const files = resources.filter((resource) => ['file','markdown','readme','license'].includes(resource.resource_type));
      const anchors = files.reduce((sum, resource) => sum + (Array.isArray(resource.metadata.anchor_blueprints) ? resource.metadata.anchor_blueprints.length : 0), 0);
      return createHealth({ connector_id: manifest.id, tenant_id: config.tenant_id, version: manifest.version.version, lane: 'demo', transport: 'NONE_DEMO_FIXTURE', latency_ms: Date.now() - started, diagnostics: ['github.com requests issued: 0', 'repository contacted: no — every count below is fixture data built in memory', `fixture branches indexed: ${resources.filter((resource) => resource.resource_type === 'branch').length}`, `fixture files indexed: ${files.length}`, `fixture anchors indexed: ${anchors}`, `fixture issues indexed: ${resources.filter((resource) => resource.resource_type === 'issue').length}`, `fixture prs indexed: ${resources.filter((resource) => resource.resource_type === 'pull_request').length}`] });
    },
    discover: async (config) => buildResources(config),
    observe: async (config) => buildResources(config),
    // A read operation here builds fixture data and a write operation is refused
    // by the read-only pattern. Neither reaches GitHub, so neither may report 'ok'
    // with verified: true — that is a completed, verified governed operation.
    execute: async (input: ConnectorExecution): Promise<ConnectorResult> => READ_ONLY_WRITE_PATTERN.test(input.operation_id)
      ? { ...demoResult({ execution: input, action: 'github_write_denied', output: { read_only: true, operation_id: input.operation_id, denied_write: true, parameters: input.parameters } }), status: 'blocked', no_work_reason: 'Write operations are denied by the read-only policy, and this demo connector has no transport to GitHub in any case.' }
      : demoResult({ execution: input, action: 'github_read', output: { read_only: true, operation_id: input.operation_id, denied_write: false, parameters: input.parameters } }),
    rollback: async (input: ConnectorExecution): Promise<ConnectorResult> => ({ ...demoResult({ execution: input, action: 'github_rollback_denied', output: { read_only: true, rollback_supported: false } }), status: 'blocked', no_work_reason: 'Rollback is not supported by this read-only demo connector, and it has no transport to GitHub.' }),
  });
}
