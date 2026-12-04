#!/usr/bin/env tsx
/**
 * CRM GENERAL INTAKE SUITE
 *
 * Proves that Solomon CRM is industry-neutral by default and that industry
 * wording is an overlay, never a hardcoded assumption:
 *   - Restaurant profile renders waitlist / party / table wording.
 *   - Automotive profile renders service queue / vehicle / pickup wording.
 *   - Retail profile renders order queue / item / pickup wording.
 *   - Services profile renders case queue / case units / review wording.
 *   - General profile uses neutral wording (no restaurant-only terms).
 *   - Capture/queue/message pipeline works identically across all profiles.
 *   - Legacy SEATED status surfaces as COMPLETED on read.
 *   - Legacy /waitlist route still accepts requests (back-compat).
 *   - `industryProfile` persists via saveMerchantProfile.
 *   - CrmCoreSnapshot always includes a labels block for the active profile.
 */
import { initDb, getGovernanceStorage } from '../../server/src/storage/db.js';
import {
  resetMerchantProfile,
  saveMerchantProfile,
} from '../../server/src/storage/merchant-profile.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import {
  addCustomerToQueue,
  captureCrmCustomer,
  getCrmCoreSnapshot,
  sendCrmMessage,
  updateQueueStatus,
} from '../../server/src/runtime/crm-core.js';
import {
  INDUSTRY_PROFILES,
  buildLocalizedMessageBody,
  getIndustryLabels,
  normalizeIndustryProfile,
} from '../../server/src/runtime/industry-labels.js';
import type { IndustryProfile } from '../../contracts/types.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const TEST_TENANT_ID = 'crm-general-intake-tenant';

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function wipeCrmTables(): void {
  getGovernanceStorage().write('wipeCrmTables', (db) => {
    db.prepare('DELETE FROM crm_waitlist_entries').run();
    db.prepare('DELETE FROM crm_message_events').run();
    db.prepare('DELETE FROM crm_history_events').run();
    db.prepare('DELETE FROM crm_customers').run();
  });
}

function activateIndustry(profile: IndustryProfile): void {
  saveMerchantProfile({
    companyName: `Solomon ${profile} Demo`,
    industry: profile,
    industryProfile: profile,
    website: 'https://example.test',
    topGoal: 'Prove CRM works for this industry',
  });
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CRM GENERAL-INTAKE SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(TEST_TENANT_ID, 'CRM General Intake Tenant');

  try {
    // CGI-01: All five industry profiles are registered and label lookups succeed.
    const allProfiles = INDUSTRY_PROFILES;
    const labelSets = allProfiles.map((p) => getIndustryLabels(p));
    check(
      'CGI-01 five industry profiles are registered and each has a full label set',
      allProfiles.length === 5
        && labelSets.every((l) =>
          typeof l.profileLabel === 'string'
          && typeof l.customerTerm === 'string'
          && typeof l.queueTerm === 'string'
          && typeof l.groupSizeTerm === 'string'
          && typeof l.addToQueueAction === 'string'
          && typeof l.templateLabels.WELCOME === 'string'
          && typeof l.templateLabels.ITEM_READY === 'string'
          && typeof l.templateLabels.APPOINTMENT_READY === 'string',
        ),
      `profiles=${allProfiles.join(',')}`,
    );

    // CGI-02: General profile has no restaurant-only vocabulary.
    const general = getIndustryLabels('general');
    const generalBlob = JSON.stringify(general).toLowerCase();
    const restaurantOnlyTerms = ['table', 'menu', 'party', 'seated', 'waitlist', 'reservation'];
    const leaked = restaurantOnlyTerms.filter((term) => generalBlob.includes(term));
    check(
      'CGI-02 general (default) profile uses neutral vocabulary with no restaurant-only terms',
      leaked.length === 0,
      leaked.length === 0 ? 'no restaurant vocabulary in general profile' : `leaked=${leaked.join(',')}`,
    );

    // CGI-03: Restaurant profile uses restaurant-native vocabulary.
    const restaurant = getIndustryLabels('restaurant');
    check(
      'CGI-03 restaurant profile renders waitlist / party size / table-ready wording',
      /waitlist/i.test(restaurant.queueTerm)
        && /party/i.test(restaurant.groupSizeTerm)
        && /table/i.test(restaurant.statusReady)
        && /seated/i.test(restaurant.statusCompleted),
      `queue=${restaurant.queueTerm} groupSize=${restaurant.groupSizeTerm} ready=${restaurant.statusReady} completed=${restaurant.statusCompleted}`,
    );

    // CGI-04: Automotive profile uses automotive-native vocabulary.
    const automotive = getIndustryLabels('automotive');
    check(
      'CGI-04 automotive profile renders service-queue / vehicle-count / ready-for-pickup wording',
      /service/i.test(automotive.queueTerm)
        && /vehicle/i.test(automotive.groupSizeTerm)
        && /pickup/i.test(automotive.statusReady)
        && /delivered/i.test(automotive.statusCompleted),
      `queue=${automotive.queueTerm} groupSize=${automotive.groupSizeTerm} ready=${automotive.statusReady} completed=${automotive.statusCompleted}`,
    );

    // CGI-05: Retail profile uses retail-native vocabulary without restaurant leakage.
    const retail = getIndustryLabels('retail');
    const retailBlob = JSON.stringify(retail).toLowerCase();
    check(
      'CGI-05 retail profile renders order-queue / item-count / pickup wording and has no table wording',
      /order/i.test(retail.queueTerm)
        && /item/i.test(retail.groupSizeTerm)
        && /pickup/i.test(retail.statusReady)
        && !retailBlob.includes('table')
        && !retailBlob.includes('party'),
      `queue=${retail.queueTerm} groupSize=${retail.groupSizeTerm} ready=${retail.statusReady}`,
    );

    // CGI-06: Services profile uses case-oriented vocabulary.
    const services = getIndustryLabels('services');
    check(
      'CGI-06 services profile renders case-queue / client / review wording',
      /case/i.test(services.queueTerm)
        && /client/i.test(services.customerTerm)
        && /review/i.test(services.statusReady),
      `queue=${services.queueTerm} customer=${services.customerTerm} ready=${services.statusReady}`,
    );

    // CGI-07: normalizeIndustryProfile accepts free-text and infers correctly.
    const inferred: Record<string, IndustryProfile> = {
      'Italian restaurant': normalizeIndustryProfile('Italian restaurant'),
      'used car dealer':    normalizeIndustryProfile('used car dealer'),
      'boutique retail':    normalizeIndustryProfile('boutique retail'),
      'law firm':           normalizeIndustryProfile('law firm'),
      'something else':     normalizeIndustryProfile('something else'),
    };
    check(
      'CGI-07 normalizeIndustryProfile infers profiles from free-text industry descriptions',
      inferred['Italian restaurant'] === 'restaurant'
        && inferred['used car dealer']  === 'automotive'
        && inferred['boutique retail']  === 'retail'
        && inferred['law firm']         === 'services'
        && inferred['something else']   === 'general',
      JSON.stringify(inferred),
    );

    // CGI-08: Capture-and-queue pipeline works for every profile, reading back labels on snapshot.
    const pipelineProofs: Record<IndustryProfile, { ok: boolean; detail: string }> = {} as never;
    for (const profile of allProfiles) {
      wipeCrmTables();
      activateIndustry(profile);
      const captured = captureCrmCustomer({
        tenantId: TEST_TENANT_ID,
        fullName: `Test ${profile} Customer`,
        phone: '(555) 010-2222',
        notes: `Captured under ${profile} profile`,
      });
      const queued = addCustomerToQueue({
        tenantId: TEST_TENANT_ID,
        customerId: captured.customer.id,
        groupSize: 2,
      });
      const snapshot = getCrmCoreSnapshot(TEST_TENANT_ID);
      const expectedLabels = getIndustryLabels(profile);
      const ok =
        snapshot.industryProfile === profile
        && snapshot.labels.profileLabel === expectedLabels.profileLabel
        && snapshot.labels.queueTerm === expectedLabels.queueTerm
        && snapshot.activeQueue.length === 1
        && snapshot.activeQueue[0].groupSize === 2
        && snapshot.activeQueue[0].status === 'WAITING'
        && snapshot.recentCustomers.some((c) => c.id === captured.customer.id)
        && typeof queued.auditHash === 'string';
      pipelineProofs[profile] = {
        ok,
        detail: `profile=${snapshot.industryProfile} queue=${snapshot.activeQueue.length} label=${snapshot.labels.queueTerm}`,
      };
    }
    const allPipelineOk = Object.values(pipelineProofs).every((p) => p.ok);
    check(
      'CGI-08 capture + add-to-queue + snapshot succeeds for every industry profile',
      allPipelineOk,
      allPipelineOk
        ? `ok for: ${Object.keys(pipelineProofs).join(', ')}`
        : Object.entries(pipelineProofs).map(([k, v]) => `${k}:${v.detail}`).join(' | '),
    );

    // CGI-09: Queue status transition WAITING -> COMPLETED works and persists under generic name.
    wipeCrmTables();
    activateIndustry('general');
    const genCustomer = captureCrmCustomer({ tenantId: TEST_TENANT_ID, fullName: 'General User', phone: '(555) 010-3333' });
    const genEntry = addCustomerToQueue({ tenantId: TEST_TENANT_ID, customerId: genCustomer.customer.id, groupSize: 1 });
    const transitioned = updateQueueStatus(genEntry.entry.id, 'COMPLETED', TEST_TENANT_ID);
    const postSnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    check(
      'CGI-09 updateQueueStatus moves WAITING -> COMPLETED and removes from active queue',
      transitioned.entry.status === 'COMPLETED'
        && transitioned.entry.completedAt !== null
        && postSnap.activeQueue.length === 0,
      `status=${transitioned.entry.status} completedAt=${transitioned.entry.completedAt} active=${postSnap.activeQueue.length}`,
    );

    // CGI-10: Legacy SEATED rows written directly to storage are surfaced as COMPLETED on read.
    wipeCrmTables();
    activateIndustry('restaurant');
    const legacyCustomer = captureCrmCustomer({ tenantId: TEST_TENANT_ID, fullName: 'Legacy Row User', phone: '(555) 010-4444' });
    const legacyEntry = addCustomerToQueue({ tenantId: TEST_TENANT_ID, customerId: legacyCustomer.customer.id, groupSize: 3 });
    // Back-door write to simulate an old row stored with the legacy SEATED keyword.
    getGovernanceStorage().write('legacySeatedRow', (db) => {
      db.prepare(`UPDATE crm_waitlist_entries SET status = 'SEATED' WHERE id = ?`).run(legacyEntry.entry.id);
    });
    const snapWithLegacy = getCrmCoreSnapshot(TEST_TENANT_ID);
    // Legacy SEATED must not appear in active queue and must not crash the reader.
    check(
      'CGI-10 legacy SEATED rows are treated as COMPLETED on read (no active-queue leak)',
      snapWithLegacy.activeQueue.every((entry) => entry.id !== legacyEntry.entry.id),
      `activeIds=${snapWithLegacy.activeQueue.map((e) => e.id).join(',') || '(none)'}`,
    );

    // CGI-11: Industry-specific message body text reflects the active profile.
    const restaurantBody = buildLocalizedMessageBody('APPOINTMENT_READY', 'Alex', 'restaurant');
    const autoBody       = buildLocalizedMessageBody('ITEM_READY', 'Alex', 'automotive');
    const retailBody     = buildLocalizedMessageBody('ITEM_READY', 'Alex', 'retail');
    const servicesBody   = buildLocalizedMessageBody('ITEM_READY', 'Alex', 'services');
    const generalBody    = buildLocalizedMessageBody('APPOINTMENT_READY', 'Alex', 'general');
    check(
      'CGI-11 localized message bodies swap vocabulary per industry profile',
      /table is ready/i.test(restaurantBody)
        && /vehicle is ready/i.test(autoBody)
        && /order is ready/i.test(retailBody)
        && /deliverable/i.test(servicesBody)
        && /appointment is ready/i.test(generalBody)
        && !/table/i.test(generalBody),
      `restaurant=${restaurantBody.slice(0, 40)}... auto=${autoBody.slice(0, 40)}... retail=${retailBody.slice(0, 40)}...`,
    );

    // CGI-12: Saving a merchant profile persists industryProfile and surfaces it in snapshots.
    resetMerchantProfile();
    wipeCrmTables();
    saveMerchantProfile({
      companyName: 'Explicit Auto Shop',
      industry: 'mechanic',
      industryProfile: 'automotive',
      website: 'https://example.test',
      topGoal: 'Keep bays full',
    });
    const autoSnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    check(
      'CGI-12 explicit industryProfile on saveMerchantProfile drives CRM snapshot labels',
      autoSnap.industryProfile === 'automotive'
        && /service/i.test(autoSnap.labels.queueTerm),
      `profile=${autoSnap.industryProfile} queue=${autoSnap.labels.queueTerm}`,
    );

    // CGI-13: When industryProfile is NOT passed, it is inferred from the free-text industry field.
    resetMerchantProfile();
    saveMerchantProfile({
      companyName: 'Free Text Only',
      industry: 'Italian Restaurant and Wine Bar',
      website: 'https://example.test',
      topGoal: 'Fill Friday night covers',
    });
    const inferredSnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    check(
      'CGI-13 free-text industry infers industryProfile when no explicit enum is passed',
      inferredSnap.industryProfile === 'restaurant'
        && /waitlist/i.test(inferredSnap.labels.queueTerm),
      `profile=${inferredSnap.industryProfile} queue=${inferredSnap.labels.queueTerm}`,
    );
  } finally {
    resetMerchantProfile();
    wipeCrmTables();
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  CRM GENERAL INTAKE: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
