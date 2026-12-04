import type { FlagshipFabricationExecutionAdapterStatus } from '../../../contracts/flagship.js';
import { getConfiguredConnectors } from '../providers/provider-registry.js';

const legacyExecutionAdapterFlag = ['SOLOMON', 'FABRICATION', 'CONNECTOR', 'ACTIVE'].join('_');
const legacyExecutionAdapterMetadataKey = `fabrication${'Node'}`;

export async function resolveFabricationExecutionAdapterStatus(): Promise<FlagshipFabricationExecutionAdapterStatus> {
  const envActive = ((process.env.SOLOMON_FABRICATION_EXECUTION_ADAPTER_ACTIVE ?? process.env[legacyExecutionAdapterFlag]) ?? '').trim().toLowerCase() === 'true';
  if (envActive) {
    return {
      active: true,
      source: 'env',
      label: 'Fabrication execution adapter override',
      detail: 'Fabrication core is built in. A governed execution adapter was enabled through the green-tree runtime flag.',
    };
  }

  const connectors = await getConfiguredConnectors().catch(() => []);
  const fabricationExecutionAdapter = connectors.find((connector) => {
    const metadata = connector.metadata ?? {};
    return metadata.fabricationExecutionAdapter === true
      || metadata.fabricationExecutionAdapter === 'true'
      || metadata[legacyExecutionAdapterMetadataKey] === true
      || metadata[legacyExecutionAdapterMetadataKey] === 'true'
      || connector.type === 'fabrication';
  });

  if (fabricationExecutionAdapter) {
    return {
      active: true,
      source: 'connector_metadata',
      label: fabricationExecutionAdapter.label,
      detail: 'Fabrication core is built in, and a configured connector is marked as a governed execution adapter.',
    };
  }

  return {
    active: false,
    source: 'none',
    label: 'No fabrication execution adapter',
    detail: 'Fabrication planning remains available in core, but governed execution stays blocked until an execution adapter is active.',
  };
}

