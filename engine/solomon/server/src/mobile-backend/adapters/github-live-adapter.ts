import { preflightAdapterRequest, type AdapterExecutionRequest, type AdapterExecutionResult, type GovernedExecutionAdapter } from '../execution-adapter-framework.js';

interface GitHubPayload extends Record<string, unknown> {
  repositoryFullName?: string;
  branch?: string;
  path?: string;
  content?: string;
  commitMessage?: string;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function result(request: AdapterExecutionRequest<GitHubPayload>, status: AdapterExecutionResult['status'], truthfulState: string, proof?: Record<string, unknown>): AdapterExecutionResult {
  return {
    id: nowId('github_adapter'),
    tenantId: request.tenantId,
    family: request.capability.family,
    provider: request.capability.provider,
    method: request.capability.method,
    mode: request.mode,
    status,
    externalActionTaken: status === 'EXECUTED',
    truthfulState,
    proof,
    rollbackAvailable: status === 'EXECUTED',
    createdAt: new Date().toISOString(),
  };
}

function githubAccessConfigured(request: AdapterExecutionRequest<GitHubPayload>): boolean {
  return request.providerState?.status === 'CONNECTED'
    && request.providerState.scopes.some((scope) => scope === 'WRITE' || scope === 'DEPLOY' || scope === 'ADMIN');
}

function validatePayload(request: AdapterExecutionRequest<GitHubPayload>): string | null {
  const payload = request.payload ?? {};
  if (request.capability.method === 'CREATE_REPO') {
    if (!payload.repositoryFullName && !payload.name) return 'CREATE_REPO requires repositoryFullName or name.';
  }
  if (request.capability.method === 'COMMIT_CODE') {
    if (!payload.repositoryFullName) return 'COMMIT_CODE requires repositoryFullName.';
    if (!payload.path) return 'COMMIT_CODE requires path.';
    if (typeof payload.content !== 'string') return 'COMMIT_CODE requires content.';
    if (!payload.commitMessage) return 'COMMIT_CODE requires commitMessage.';
  }
  return null;
}

export const githubLiveAdapter: GovernedExecutionAdapter<GitHubPayload> = {
  family: 'DEVOPS',
  provider: 'GITHUB',
  methods: ['CREATE_REPO', 'COMMIT_CODE'],

  validate(request) {
    const blocked = preflightAdapterRequest(request);
    if (blocked) return blocked;
    if (!githubAccessConfigured(request)) return result(request, 'CONFIG_REQUIRED', 'GitHub provider state is not connected with write/deploy authority.');
    const payloadError = validatePayload(request);
    if (payloadError) return result(request, 'FAILED', payloadError);
    return result(request, 'VALID', 'GitHub request is valid for staging.', {
      method: request.capability.method,
      repositoryFullName: request.payload?.repositoryFullName ?? null,
    });
  },

  stage(request) {
    const validation = this.validate({ ...request, mode: 'VALIDATE' });
    if (validation.status !== 'VALID') return validation;
    return result(request, 'STAGED', 'GitHub action staged. No repository mutation performed.', {
      method: request.capability.method,
      repositoryFullName: request.payload?.repositoryFullName ?? null,
      branch: request.payload?.branch ?? 'main',
      path: request.payload?.path ?? null,
    });
  },

  async execute(request) {
    const blocked = preflightAdapterRequest({ ...request, mode: 'EXECUTE' });
    if (blocked) return blocked;
    if (!githubAccessConfigured(request)) return result(request, 'CONFIG_REQUIRED', 'GitHub provider state is not connected with write/deploy authority.');
    const payloadError = validatePayload(request);
    if (payloadError) return result(request, 'FAILED', payloadError);
    return result(request, 'BLOCKED', 'Live GitHub mutation is intentionally blocked in this runtime until API execution wiring is explicitly enabled.', {
      method: request.capability.method,
      repositoryFullName: request.payload?.repositoryFullName ?? null,
      safeToWireNext: true,
    });
  },

  async rollback(request) {
    return result(request, 'BLOCKED', 'GitHub rollback requires a stored commit SHA and has not been wired yet.');
  },

  async verify(request) {
    const blocked = preflightAdapterRequest({ ...request, mode: 'VERIFY' });
    if (blocked) return blocked;
    if (!githubAccessConfigured(request)) return result(request, 'CONFIG_REQUIRED', 'GitHub provider state is not connected with write/deploy authority.');
    return result(request, 'BLOCKED', 'Repository-level GitHub verification is not wired. Provider configuration alone is not execution proof.', {
      providerStatus: request.providerState?.status ?? 'UNKNOWN',
      scopes: request.providerState?.scopes ?? [],
    });
  },
};
