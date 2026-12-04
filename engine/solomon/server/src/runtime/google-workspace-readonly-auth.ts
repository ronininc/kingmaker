import { ConnectorOAuthRuntime } from './connector-oauth-runtime.js';
import { listManagedSecretMetadata, readManagedSecret } from './control-plane/secrets-layer.js';

export const GOOGLE_WORKSPACE_OAUTH_ADAPTER_ID = 'gmail';

export const GOOGLE_WORKSPACE_READONLY_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
] as const;

export const GOOGLE_WORKSPACE_CORE_READONLY_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
] as const;

export const GOOGLE_SERVICE_REQUIRED_SCOPES: Readonly<Record<string, readonly string[]>> = {
  gmail: ['https://www.googleapis.com/auth/gmail.readonly'],
  google_calendar: ['https://www.googleapis.com/auth/calendar.readonly'],
  google_contacts: ['https://www.googleapis.com/auth/contacts.readonly'],
  google_drive: ['https://www.googleapis.com/auth/drive.readonly'],
  google_docs: [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/documents.readonly',
  ],
  google_sheets: [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/spreadsheets.readonly',
  ],
  google_chat: [
    'https://www.googleapis.com/auth/chat.spaces.readonly',
    'https://www.googleapis.com/auth/chat.messages.readonly',
  ],
};

const WRITE_CAPABLE_GOOGLE_SCOPES = new Set([
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/chat.messages',
  'https://www.googleapis.com/auth/chat.spaces',
]);

const READ_SCOPE_ALTERNATIVES: Readonly<Record<string, readonly string[]>> = {
  'https://www.googleapis.com/auth/gmail.readonly': ['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'],
  'https://www.googleapis.com/auth/calendar.readonly': ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar'],
  'https://www.googleapis.com/auth/contacts.readonly': ['https://www.googleapis.com/auth/contacts'],
  'https://www.googleapis.com/auth/drive.readonly': ['https://www.googleapis.com/auth/drive'],
  'https://www.googleapis.com/auth/documents.readonly': ['https://www.googleapis.com/auth/documents'],
  'https://www.googleapis.com/auth/spreadsheets.readonly': ['https://www.googleapis.com/auth/spreadsheets'],
  'https://www.googleapis.com/auth/chat.spaces.readonly': ['https://www.googleapis.com/auth/chat.spaces'],
  'https://www.googleapis.com/auth/chat.messages.readonly': ['https://www.googleapis.com/auth/chat.messages'],
};

function scopeSatisfied(required: string, granted: readonly string[]): boolean {
  return granted.includes(required) || (READ_SCOPE_ALTERNATIVES[required] ?? []).some((alternative) => granted.includes(alternative));
}

const credentialScope = (tenantId: string) => `connector/${tenantId}/${GOOGLE_WORKSPACE_OAUTH_ADAPTER_ID}`;

function activeSecret(scope: string, secretType: string): boolean {
  return listManagedSecretMetadata(scope).some((item) => item.scope === scope && item.secretType === secretType && !item.revokedAt);
}

export interface GoogleWorkspaceVaultStatus {
  configured: boolean;
  accessTokenStored: boolean;
  refreshTokenStored: boolean;
  tokenEndpointValidated: boolean;
  accessTokenExpiresAt: string | null;
  grantedScopes: string[];
  missingScopes: string[];
  writeCapableScopes: string[];
  readOnly: boolean;
  connectionId: 'default';
  reason: string | null;
}

export function getGoogleWorkspaceVaultStatus(
  tenantId: string,
  requiredScopes: readonly string[] = GOOGLE_WORKSPACE_CORE_READONLY_SCOPES,
): GoogleWorkspaceVaultStatus {
  try {
    const status = new ConnectorOAuthRuntime().status(tenantId);
    const latest = status.sessions
      .filter((session) => session.adapterId === GOOGLE_WORKSPACE_OAUTH_ADAPTER_ID
        && session.connectionId === 'default'
        && session.status === 'TOKEN_VAULTED'
        && session.providerTokenEndpointValidated)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    const scope = credentialScope(tenantId);
    const accessTokenStored = activeSecret(scope, 'credential');
    const refreshTokenStored = activeSecret(scope, 'oauth_refresh_token');
    const grantedScopes = latest?.scopes ?? [];
    const missingScopes = requiredScopes.filter((required) => !scopeSatisfied(required, grantedScopes));
    const writeCapableScopes = grantedScopes.filter((granted) => WRITE_CAPABLE_GOOGLE_SCOPES.has(granted));
    const tokenEndpointValidated = latest?.providerTokenEndpointValidated === true;
    const readOnly = writeCapableScopes.length === 0;
    // Write-capable consent is no longer an account-wide failure. The exact
    // action still has to prove its own scope in connector orchestration; reads
    // remain callable when their required scope (or a documented superset) is
    // present. This prevents one upgraded capability from disabling every other
    // Google service sharing the same local vault.
    const configured = accessTokenStored && tokenEndpointValidated && missingScopes.length === 0;
    return {
      configured,
      accessTokenStored,
      refreshTokenStored,
      tokenEndpointValidated,
      accessTokenExpiresAt: latest?.accessTokenExpiresAt ?? null,
      grantedScopes,
      missingScopes,
      writeCapableScopes,
      readOnly,
      connectionId: 'default',
      reason: configured
        ? null
        : missingScopes.length
            ? `GOOGLE_READ_SCOPES_MISSING:${missingScopes.join(',')}`
            : !accessTokenStored
              ? 'GOOGLE_OAUTH_ACCESS_TOKEN_REQUIRED'
              : 'GOOGLE_OAUTH_TOKEN_ENDPOINT_NOT_VALIDATED',
    };
  } catch (error) {
    return {
      configured: false,
      accessTokenStored: false,
      refreshTokenStored: false,
      tokenEndpointValidated: false,
      accessTokenExpiresAt: null,
      grantedScopes: [],
      missingScopes: [...requiredScopes],
      writeCapableScopes: [],
      readOnly: true,
      connectionId: 'default',
      reason: error instanceof Error ? error.message : 'GOOGLE_OAUTH_STATUS_UNAVAILABLE',
    };
  }
}

export async function readGoogleWorkspaceAccessToken(input: {
  tenantId: string;
  serviceId: string;
  actorId: string;
}): Promise<string> {
  const requiredScopes = GOOGLE_SERVICE_REQUIRED_SCOPES[input.serviceId] ?? GOOGLE_WORKSPACE_CORE_READONLY_SCOPES;
  let status = getGoogleWorkspaceVaultStatus(input.tenantId, requiredScopes);
  if (!status.configured) throw new Error(status.reason ?? 'GOOGLE_CONFIGURATION_REQUIRED');

  const expiresAt = status.accessTokenExpiresAt ? Date.parse(status.accessTokenExpiresAt) : Number.POSITIVE_INFINITY;
  if (expiresAt <= Date.now() + 60_000) {
    if (!status.refreshTokenStored) throw new Error('GOOGLE_OAUTH_REFRESH_REQUIRED');
    await new ConnectorOAuthRuntime().refresh({
      tenantId: input.tenantId,
      adapterId: GOOGLE_WORKSPACE_OAUTH_ADAPTER_ID,
      connectionId: 'default',
      operatorConfirmed: true,
    });
    status = getGoogleWorkspaceVaultStatus(input.tenantId, requiredScopes);
    if (!status.configured) throw new Error(status.reason ?? 'GOOGLE_OAUTH_REFRESH_FAILED');
  }

  return readManagedSecret({
    scope: credentialScope(input.tenantId),
    secretType: 'credential',
    actorId: input.actorId,
  }).clearText;
}
