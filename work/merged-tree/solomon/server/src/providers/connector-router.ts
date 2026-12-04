import type {
  ConnectorAdapter,
  ConnectorCapability,
  ConnectorHealthResult,
  ConnectorRuntimeType,
} from './contracts.js';
import { getConnectors } from './provider-registry.js';
import {
  buildPolicyBlockedHealth,
  connectorAllowedByNetworkPolicy,
  networkPolicyBlockMessage,
} from '../runtime/network-policy.js';

export interface ConnectorRouteCriteria {
  capability?: ConnectorCapability;
  connectorType?: ConnectorRuntimeType;
  allowLocalOnly?: boolean;
}

export interface ConnectorRouteSkipped {
  adapter: ConnectorAdapter;
  reason: string;
  health?: ConnectorHealthResult;
}

export interface ConnectorRouteSelection {
  matched: ConnectorAdapter[];
  skipped: ConnectorRouteSkipped[];
  healthById: Map<string, ConnectorHealthResult>;
}

export async function selectConnectors(criteria: ConnectorRouteCriteria = {}): Promise<ConnectorRouteSelection> {
  const adapters = await getConnectors();
  const healthById = new Map<string, ConnectorHealthResult>();
  const matched: ConnectorAdapter[] = [];
  const skipped: ConnectorRouteSkipped[] = [];

  const healthResults = await Promise.all(adapters.map(async (adapter) => {
    if (!connectorAllowedByNetworkPolicy(adapter.connector)) {
      return buildPolicyBlockedHealth(
        adapter.connector,
        networkPolicyBlockMessage(adapter.connector, process.env, 'connector'),
      );
    }

    return adapter.isAvailable().catch((error) => ({
      connectorId: adapter.connector.id,
      adapterType: adapter.connector.type,
      connectorType: adapter.connector.connectorType,
      connectorLabel: adapter.connector.label,
      providerId: adapter.connector.id,
      providerType: adapter.connector.type,
      providerLabel: adapter.connector.label,
      state: 'OFFLINE' as const,
      checkedAt: new Date().toISOString(),
      message: error instanceof Error ? error.message : String(error),
    }));
  }));

  for (let index = 0; index < adapters.length; index++) {
    const adapter = adapters[index];
    const health = healthResults[index];
    healthById.set(adapter.connector.id, health);

    if (criteria.connectorType && adapter.connector.connectorType !== criteria.connectorType) {
      skipped.push({ adapter, reason: `Connector type ${adapter.connector.connectorType} does not match requested route ${criteria.connectorType}`, health });
      continue;
    }

    if (criteria.capability && !adapter.supportsCapability(criteria.capability)) {
      skipped.push({ adapter, reason: `Connector does not support capability ${criteria.capability}`, health });
      continue;
    }

    if (!criteria.allowLocalOnly && health.state !== 'ACTIVE') {
      skipped.push({ adapter, reason: `Connector is ${health.state.toLowerCase()}: ${health.message}`, health });
      continue;
    }

    matched.push(adapter);
  }

  return { matched, skipped, healthById };
}

