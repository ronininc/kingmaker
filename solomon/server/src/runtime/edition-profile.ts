import type { CoreSubsystemSummary, RuntimeEditionId } from '../../../contracts/types.js';

export interface RuntimeEditionProfile {
  editionId: RuntimeEditionId;
  displayName: string;
  summaryPlain: string;
  coreSubsystems: CoreSubsystemSummary[];
  downloadableNodeKinds: Array<'projection' | 'business_extension' | 'decision'>;
}

const PAID_CORE_PROFILE: RuntimeEditionProfile = {
  editionId: 'PAID_CORE',
  displayName: 'Solomon Paid Core',
  summaryPlain: 'Paid Solomon includes CRM and Fabrication as governed core subsystems. Downloadable nodes extend projection, business, and decision capability only.',
  coreSubsystems: [
    {
      subsystemId: 'crm',
      displayName: 'CRM Core',
      alwaysPresent: true,
      governed: true,
      summaryPlain: 'CRM is always present in the paid Solomon core and keeps capture, waitlist, history, and governed messaging inside audited runtime control.',
    },
    {
      subsystemId: 'fabrication',
      displayName: 'Fabrication Core',
      alwaysPresent: true,
      governed: true,
      summaryPlain: 'Fabrication planning is built into the paid Solomon core. It is governed, audited, and not installed as a downloadable node pack.',
    },
    {
      subsystemId: 'code_generation',
      displayName: 'Code Generation Core',
      alwaysPresent: true,
      governed: true,
      summaryPlain: 'Code generation is built into Solomon core and must prove artifact validation truth instead of claiming success without checks.',
    },
  ],
  downloadableNodeKinds: ['projection', 'business_extension', 'decision'],
};

const FABRICATION_ONLY_PROFILE: RuntimeEditionProfile = {
  editionId: 'FABRICATION_ONLY',
  displayName: 'Solomon Fabrication Edition',
  summaryPlain: 'Fabrication-only Solomon keeps governed fabrication capability without claiming CRM or paid business-core capabilities.',
  coreSubsystems: [
    {
      subsystemId: 'fabrication',
      displayName: 'Fabrication Core',
      alwaysPresent: true,
      governed: true,
      summaryPlain: 'Fabrication is the primary governed subsystem in the fabrication-only edition.',
    },
    {
      subsystemId: 'code_generation',
      displayName: 'Code Generation Core',
      alwaysPresent: true,
      governed: true,
      summaryPlain: 'Code generation remains available in Fabrication Edition as a governed local build-output subsystem.',
    },
  ],
  downloadableNodeKinds: [],
};

function normalizeEditionId(value: string | undefined): RuntimeEditionId {
  const normalized = (value ?? '').trim().toUpperCase();
  return normalized === 'FABRICATION_ONLY' ? 'FABRICATION_ONLY' : 'PAID_CORE';
}

export function getRuntimeEditionProfile(): RuntimeEditionProfile {
  const editionId = normalizeEditionId(process.env.SOLOMON_RUNTIME_EDITION);
  return editionId === 'FABRICATION_ONLY' ? FABRICATION_ONLY_PROFILE : PAID_CORE_PROFILE;
}

export function listCoreSubsystems(): CoreSubsystemSummary[] {
  return getRuntimeEditionProfile().coreSubsystems;
}

export function hasCoreSubsystem(subsystemId: CoreSubsystemSummary['subsystemId']): boolean {
  return listCoreSubsystems().some((subsystem) => subsystem.subsystemId === subsystemId);
}

export function isDownloadableNodeKind(kind: string): kind is RuntimeEditionProfile['downloadableNodeKinds'][number] {
  return getRuntimeEditionProfile().downloadableNodeKinds.includes(kind as RuntimeEditionProfile['downloadableNodeKinds'][number]);
}

export function isFabricationOnlyEdition(): boolean {
  return getRuntimeEditionProfile().editionId === 'FABRICATION_ONLY';
}

export function hasDownloadableNodes(): boolean {
  return getRuntimeEditionProfile().downloadableNodeKinds.length > 0;
}

export function supportsCrmCore(): boolean {
  return hasCoreSubsystem('crm');
}

export function supportsFabricationCore(): boolean {
  return hasCoreSubsystem('fabrication');
}

