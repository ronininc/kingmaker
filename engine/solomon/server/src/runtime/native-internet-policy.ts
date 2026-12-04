export type CoreRuntimeProviderMode =
  | 'NATIVE_DEVICE_INTERNET'
  | 'LOCAL_GOVERNED_REASONING'
  | 'LOCAL_MODEL_RUNTIME'
  | 'EXTERNAL_PROVIDER_CONFIG_HOLD'
  | 'EXTERNAL_PROVIDER_DISABLED'
  | 'UNSUPPORTED';

export type InternetAcquisitionMode =
  | 'NATIVE_DEVICE_INTERNET'
  | 'RONIN_ARMORED_EGRESS'
  | 'GOVERNED_EVIDENCE_ACQUISITION'
  | 'OPERATOR_APPROVAL_REQUIRED'
  | 'CONFIG_HOLD'
  | 'FAILED_CLOSED';

export type ProviderTokenPolicy =
  | 'NO_EXTERNAL_LLM_TOKENS_REQUIRED'
  | 'EXTERNAL_PROVIDER_KEYS_IGNORED_IN_CUSTOMER_RUNTIME'
  | 'EXTERNAL_PROVIDER_CONFIG_HOLD'
  | 'DEV_ONLY'
  | 'DISABLED';

export interface NativeInternetBoundaryContract {
  coreRuntimeModes: CoreRuntimeProviderMode[];
  internetAcquisitionModes: InternetAcquisitionMode[];
  providerTokenPolicy: ProviderTokenPolicy;
  retrievalPath: string[];
  outboundOnly: true;
  directLlmBrowsingAllowed: false;
  operatorApprovalRequiredForLiveProof: true;
  evidenceMetadataRequired: true;
  customerRuntimeRequiresExternalProviderKey: false;
  voiceRequiresExternalProviderKey: false;
  projectTwinRequiresExternalProviderKey: false;
  backBurnerRequiresExternalProviderKey: false;
  nativeInternetRequiresExternalProviderKey: false;
  roninArmoredEgressProductionProof: 'CONFIG_HOLD';
  disclosure: string;
}

export const NATIVE_INTERNET_BOUNDARY_CONTRACT: NativeInternetBoundaryContract = {
  coreRuntimeModes: [
    'NATIVE_DEVICE_INTERNET',
    'LOCAL_GOVERNED_REASONING',
    'LOCAL_MODEL_RUNTIME',
    'EXTERNAL_PROVIDER_CONFIG_HOLD',
    'EXTERNAL_PROVIDER_DISABLED',
    'UNSUPPORTED',
  ],
  internetAcquisitionModes: [
    'NATIVE_DEVICE_INTERNET',
    'RONIN_ARMORED_EGRESS',
    'GOVERNED_EVIDENCE_ACQUISITION',
    'OPERATOR_APPROVAL_REQUIRED',
    'CONFIG_HOLD',
    'FAILED_CLOSED',
  ],
  providerTokenPolicy: 'NO_EXTERNAL_LLM_TOKENS_REQUIRED',
  retrievalPath: [
    'Solomon',
    'Native Device Internet',
    'Ronin Armored Egress',
    'www.ronininc.org',
    'Governed Internet Acquisition',
    'Verified Evidence',
    'Solomon',
  ],
  outboundOnly: true,
  directLlmBrowsingAllowed: false,
  operatorApprovalRequiredForLiveProof: true,
  evidenceMetadataRequired: true,
  customerRuntimeRequiresExternalProviderKey: false,
  voiceRequiresExternalProviderKey: false,
  projectTwinRequiresExternalProviderKey: false,
  backBurnerRequiresExternalProviderKey: false,
  nativeInternetRequiresExternalProviderKey: false,
  roninArmoredEgressProductionProof: 'CONFIG_HOLD',
  disclosure: 'Native internet uses device fetch/http acquisition plus Ronin-mediated governed evidence metadata. External provider reasoning is disabled/config-held for this runtime path and LLM APIs are not allowed to browse.',
};

export function externalProviderConfigHoldDisclosure(): string {
  return 'External provider reasoning is disabled/config-held. Solomon uses local governed reasoning and native device internet for this runtime path.';
}

export function localModelRuntimeDisclosure(): string {
  return 'Local model runtime adapter using an OpenAI-compatible wire protocol; no OpenAI cloud token is required by default.';
}
