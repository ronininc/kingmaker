import type { IndustryProfile, MerchantProfile } from '../../../contracts/types.js';
import { normalizeIndustryProfile } from '../runtime/industry-labels.js';
import { getGovernanceStorage } from './db.js';
import { logger } from '../utils/logging.js';

const MERCHANT_PROFILE_ID = 'runtime';

interface MerchantProfileRow {
  id: string;
  companyName: string;
  industry: string;
  industryProfile: string | null;
  website: string;
  monthlyRevenue: number | null;
  activeCustomers: number | null;
  monthlyChurnRate: number | null;
  repeatPurchaseRate: number | null;
  topGoal: string;
  updatedAt: string | null;
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function ensureMerchantProfileRow(): void {
  getGovernanceStorage().write('ensureMerchantProfileRow', (db) => {
    db.prepare(`
      INSERT OR IGNORE INTO merchant_profile_state (
        id,
        companyName,
        industry,
        industryProfile,
        website,
        monthlyRevenue,
        activeCustomers,
        monthlyChurnRate,
        repeatPurchaseRate,
        topGoal,
        updatedAt
      )
      VALUES (?, '', '', 'general', '', NULL, NULL, NULL, NULL, '', NULL)
    `).run(MERCHANT_PROFILE_ID);
  });
}

function resolveIndustryProfile(row: MerchantProfileRow): IndustryProfile {
  // Prefer an explicit stored profile; otherwise infer from free-text `industry`.
  if (row.industryProfile) return normalizeIndustryProfile(row.industryProfile);
  return normalizeIndustryProfile(row.industry);
}

function mapRow(row: MerchantProfileRow): MerchantProfile {
  return {
    companyName: row.companyName,
    industry: row.industry,
    industryProfile: resolveIndustryProfile(row),
    website: row.website,
    monthlyRevenue: row.monthlyRevenue,
    activeCustomers: row.activeCustomers,
    monthlyChurnRate: row.monthlyChurnRate,
    repeatPurchaseRate: row.repeatPurchaseRate,
    topGoal: row.topGoal,
    updatedAt: row.updatedAt,
  };
}

export function getMerchantProfile(): MerchantProfile {
  ensureMerchantProfileRow();
  return getGovernanceStorage().read('getMerchantProfile', (db) => {
    const row = db.prepare(`
      SELECT *
      FROM merchant_profile_state
      WHERE id = ?
      LIMIT 1
    `).get(MERCHANT_PROFILE_ID) as MerchantProfileRow | undefined;
    if (!row) {
      throw new Error('FAIL_CLOSED: Merchant profile state is missing.');
    }
    return mapRow(row);
  });
}

export function merchantProfileReady(profile: MerchantProfile): boolean {
  return Boolean(profile.companyName.trim() && profile.industry.trim() && profile.topGoal.trim());
}

export function saveMerchantProfile(input: Partial<MerchantProfile>): MerchantProfile {
  ensureMerchantProfileRow();
  const current = getMerchantProfile();
  const nextIndustry = input.industry === undefined ? current.industry : normalizeText(input.industry);
  const nextIndustryProfile: IndustryProfile =
    input.industryProfile === undefined
      ? normalizeIndustryProfile(nextIndustry || current.industryProfile)
      : normalizeIndustryProfile(input.industryProfile);

  const profile = {
    ...current,
    companyName: input.companyName === undefined ? current.companyName : normalizeText(input.companyName),
    industry: nextIndustry,
    industryProfile: nextIndustryProfile,
    website: input.website === undefined ? current.website : normalizeText(input.website),
    monthlyRevenue: input.monthlyRevenue === undefined ? current.monthlyRevenue : normalizeNumber(input.monthlyRevenue),
    activeCustomers: input.activeCustomers === undefined ? current.activeCustomers : normalizeNumber(input.activeCustomers),
    monthlyChurnRate: input.monthlyChurnRate === undefined ? current.monthlyChurnRate : normalizeNumber(input.monthlyChurnRate),
    repeatPurchaseRate: input.repeatPurchaseRate === undefined ? current.repeatPurchaseRate : normalizeNumber(input.repeatPurchaseRate),
    topGoal: input.topGoal === undefined ? current.topGoal : normalizeText(input.topGoal),
    updatedAt: nowIso(),
  } satisfies MerchantProfile;

  if (!profile.companyName || !profile.industry || !profile.topGoal) {
    throw new Error('FAIL_CLOSED: Company name, industry, and top goal are required.');
  }
  if (profile.monthlyRevenue !== null && profile.monthlyRevenue < 0) {
    throw new Error('FAIL_CLOSED: Monthly revenue cannot be negative.');
  }
  if (profile.activeCustomers !== null && profile.activeCustomers < 0) {
    throw new Error('FAIL_CLOSED: Active customers cannot be negative.');
  }
  if (profile.monthlyChurnRate !== null && (profile.monthlyChurnRate < 0 || profile.monthlyChurnRate > 100)) {
    throw new Error('FAIL_CLOSED: Monthly churn rate must stay between 0 and 100.');
  }
  if (profile.repeatPurchaseRate !== null && (profile.repeatPurchaseRate < 0 || profile.repeatPurchaseRate > 100)) {
    throw new Error('FAIL_CLOSED: Repeat purchase rate must stay between 0 and 100.');
  }

  return getGovernanceStorage().transaction('saveMerchantProfile', (db) => {
    db.prepare(`
      UPDATE merchant_profile_state
      SET companyName = ?,
          industry = ?,
          industryProfile = ?,
          website = ?,
          monthlyRevenue = ?,
          activeCustomers = ?,
          monthlyChurnRate = ?,
          repeatPurchaseRate = ?,
          topGoal = ?,
          updatedAt = ?
      WHERE id = ?
    `).run(
      profile.companyName,
      profile.industry,
      profile.industryProfile,
      profile.website,
      profile.monthlyRevenue,
      profile.activeCustomers,
      profile.monthlyChurnRate,
      profile.repeatPurchaseRate,
      profile.topGoal,
      profile.updatedAt,
      MERCHANT_PROFILE_ID,
    );

    logger.audit('merchant-profile', 'Merchant profile saved', {
      companyName: profile.companyName,
      industry: profile.industry,
      industryProfile: profile.industryProfile,
      hasRevenue: profile.monthlyRevenue !== null,
      hasCustomerCount: profile.activeCustomers !== null,
      hasChurn: profile.monthlyChurnRate !== null,
      hasRepeatRate: profile.repeatPurchaseRate !== null,
    });

    return profile;
  });
}

export function resetMerchantProfile(): MerchantProfile {
  ensureMerchantProfileRow();
  const cleared: MerchantProfile = {
    companyName: '',
    industry: '',
    industryProfile: 'general',
    website: '',
    monthlyRevenue: null,
    activeCustomers: null,
    monthlyChurnRate: null,
    repeatPurchaseRate: null,
    topGoal: '',
    updatedAt: null,
  };

  return getGovernanceStorage().transaction('resetMerchantProfile', (db) => {
    db.prepare(`
      UPDATE merchant_profile_state
      SET companyName = '',
          industry = '',
          industryProfile = 'general',
          website = '',
          monthlyRevenue = NULL,
          activeCustomers = NULL,
          monthlyChurnRate = NULL,
          repeatPurchaseRate = NULL,
          topGoal = '',
          updatedAt = NULL
      WHERE id = ?
    `).run(MERCHANT_PROFILE_ID);

    logger.audit('merchant-profile', 'Merchant profile reset', {
      profileId: MERCHANT_PROFILE_ID,
    });

    return cleared;
  });
}

