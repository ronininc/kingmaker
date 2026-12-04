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

/**
 * The noncommercial developer edition (Kingmaker). Feature gating is PAID_CORE's, subsystem for subsystem and pack
 * kind for pack kind: it is built from PAID_CORE_PROFILE so the two can never drift. Only the edition id and the
 * labels differ. Surfaces (merchant / operator / root) are resolved separately and are not changed by the edition.
 */
const DEV_NONCOMMERCIAL_PROFILE: RuntimeEditionProfile = {
  ...PAID_CORE_PROFILE,
  editionId: 'DEV_NONCOMMERCIAL',
  displayName: 'Solomon Dev Edition (noncommercial)',
  summaryPlain: 'The noncommercial developer edition: the same governed core as Paid Solomon (CRM, Fabrication, Code Generation, downloadable nodes), for individual developers. Commercial use needs a written licence from Ronin Inc.',
  coreSubsystems: PAID_CORE_PROFILE.coreSubsystems.map((subsystem) => ({ ...subsystem })),
  downloadableNodeKinds: [...PAID_CORE_PROFILE.downloadableNodeKinds],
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

/** Editions that carry the full core (everything PAID_CORE gates in). */
export const FULL_CORE_EDITIONS: readonly RuntimeEditionId[] = Object.freeze(['PAID_CORE', 'DEV_NONCOMMERCIAL']);

/** True for PAID_CORE and the noncommercial dev edition: every full-core check must accept both. */
export function isFullCoreEdition(editionId: string | undefined | null): boolean {
  return FULL_CORE_EDITIONS.includes(String(editionId ?? '').trim().toUpperCase() as RuntimeEditionId);
}

/** Unknown or empty values stay PAID_CORE, exactly as before. */
export function normalizeEditionId(value: string | undefined): RuntimeEditionId {
  const normalized = (value ?? '').trim().toUpperCase();
  if (normalized === 'FABRICATION_ONLY') return 'FABRICATION_ONLY';
  if (normalized === 'DEV_NONCOMMERCIAL') return 'DEV_NONCOMMERCIAL';
  return 'PAID_CORE';
}

export function profileForEdition(editionId: RuntimeEditionId): RuntimeEditionProfile {
  if (editionId === 'FABRICATION_ONLY') return FABRICATION_ONLY_PROFILE;
  if (editionId === 'DEV_NONCOMMERCIAL') return DEV_NONCOMMERCIAL_PROFILE;
  return PAID_CORE_PROFILE;
}

export function getRuntimeEditionProfile(): RuntimeEditionProfile {
  return profileForEdition(normalizeEditionId(process.env.SOLOMON_RUNTIME_EDITION));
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

