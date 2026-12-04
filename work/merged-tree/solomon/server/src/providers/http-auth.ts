import type { ProviderConnectorConfig } from './contracts.js';

function encodeBasic(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

export function buildAuthHeaders(connector: ProviderConnectorConfig): Record<string, string> {
  switch (connector.authType) {
    case 'api_key': {
      const apiKey = connector.auth.apiKey ?? '';
      const headerName = connector.auth.headerName ?? 'x-api-key';
      return apiKey ? { [headerName]: apiKey } : {};
    }
    case 'bearer_token': {
      const token = connector.auth.token ?? '';
      return token ? { Authorization: `Bearer ${token}` } : {};
    }
    case 'basic_auth': {
      const username = connector.auth.username ?? '';
      const password = connector.auth.password ?? '';
      return username || password
        ? { Authorization: `Basic ${encodeBasic(`${username}:${password}`)}` }
        : {};
    }
    case 'custom_header': {
      const headerName = connector.auth.headerName ?? '';
      const headerValue = connector.auth.headerValue ?? '';
      return headerName && headerValue ? { [headerName]: headerValue } : {};
    }
    default:
      return {};
  }
}

