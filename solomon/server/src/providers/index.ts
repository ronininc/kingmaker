import { logger } from '../utils/logging.js';
import { connectorAllowedByNetworkPolicy } from '../runtime/network-policy.js';
import type { ProviderAdapter } from './contracts.js';
import {
  getDefaultLocalProvider,
  getProvider as getPrimaryProvider,
  getProviderName as getRuntimeProviderName,
  getProviders as getConfiguredProviders,
  resetProviderRegistry,
  recordObservedConnectorHealth,
  getConnectorObservationGeneration,
} from './provider-registry.js';

let connectorActive: boolean | null = null;

export type ProviderName = string;
export type AIProvider = ProviderAdapter;

export async function getProviderName(): Promise<string> {
  return getRuntimeProviderName();
}

export async function getProvider(): Promise<AIProvider> {
  return getPrimaryProvider();
}

export async function getProviders(): Promise<AIProvider[]> {
  return getConfiguredProviders();
}

export async function getLocalFallbackProvider(): Promise<AIProvider> {
  return getDefaultLocalProvider();
}

export async function checkConnectorStatus(): Promise<boolean> {
  const generation = getConnectorObservationGeneration();
  try {
    const connectors = await getConfiguredProviders();
    if (connectors.length === 0) {
      connectorActive = true;
      return true;
    }

    const allowedConnectors = connectors.filter((connector) =>
      connectorAllowedByNetworkPolicy(connector.connector),
    );
    if (allowedConnectors.length === 0) {
      connectorActive = true;
      return true;
    }

    const states = await Promise.all(allowedConnectors.map((connector) => connector.isAvailable()));
    recordObservedConnectorHealth(states, generation);
    connectorActive = states.some((state) => state.state === 'ACTIVE');
    return connectorActive;
  } catch (error) {
    logger.warn('providers', 'Connector status check failed', error);
    connectorActive = false;
    return false;
  }
}

export function getCachedConnectorStatus(): boolean | null {
  return connectorActive;
}

export function resetProvider(): void {
  connectorActive = null;
  resetProviderRegistry();
}
