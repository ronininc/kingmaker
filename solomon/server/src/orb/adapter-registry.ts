// Solomon — Orb Adapter Registry
// Registers and resolves execution adapters for governed orb tool orchestration.

import {
  type OrbExecutionAdapter,
  type OrbExecutionAdapterStatus,
} from '../../../contracts/orb-execution-adapter.js';

export interface AdapterResolutionInput {
  toolId: string;
  capabilityId: string;
}

export interface AdapterResolutionResult {
  adapter: OrbExecutionAdapter | null;
  found: boolean;
  ready: boolean;
  summaryPlain: string;
}

export interface AdapterHealthSnapshot {
  adapterId: string;
  toolId: string;
  status: OrbExecutionAdapterStatus;
  localCapable: boolean;
  externalDependency: boolean;
  supportedCapabilityIds: string[];
  summaryPlain: string;
}

export class OrbAdapterRegistry {
  private adapters: OrbExecutionAdapter[] = [];

  constructor(initialAdapters: OrbExecutionAdapter[] = []) {
    this.adapters = [...initialAdapters];
  }

  register(adapter: OrbExecutionAdapter): void {
    this.adapters = [
      ...this.adapters.filter((candidate) => candidate.id !== adapter.id),
      adapter,
    ];
  }

  unregister(adapterId: string): void {
    this.adapters = this.adapters.filter((candidate) => candidate.id !== adapterId);
  }

  list(): OrbExecutionAdapter[] {
    return [...this.adapters];
  }

  resolve(input: AdapterResolutionInput): AdapterResolutionResult {
    const adapter = this.adapters.find((candidate) => {
      return candidate.toolId === input.toolId
        && candidate.supportedCapabilityIds.includes(input.capabilityId);
    }) ?? null;

    if (!adapter) {
      return {
        adapter: null,
        found: false,
        ready: false,
        summaryPlain: `No adapter registered for ${input.toolId}/${input.capabilityId}.`,
      };
    }

    return {
      adapter,
      found: true,
      ready: adapter.status === 'READY',
      summaryPlain: adapter.status === 'READY'
        ? `${adapter.id} is ready for ${input.toolId}/${input.capabilityId}.`
        : `${adapter.id} is registered but not ready. Current status: ${adapter.status}.`,
    };
  }

  health(): AdapterHealthSnapshot[] {
    return this.adapters.map((adapter) => ({
      adapterId: adapter.id,
      toolId: adapter.toolId,
      status: adapter.status,
      localCapable: adapter.localCapable,
      externalDependency: adapter.externalDependency,
      supportedCapabilityIds: [...adapter.supportedCapabilityIds],
      summaryPlain: adapter.describe(),
    }));
  }

  clearForTests(): void {
    this.adapters = [];
  }
}

export const orbAdapterRegistry = new OrbAdapterRegistry();
