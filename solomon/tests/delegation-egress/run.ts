// Proof of delegation EGRESS — consent-gated pseudonymization so real business context reaches a brain
// safely. Hermetic; touches the consent runtime, so env-first + dynamic imports.
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('delegation-egress-');
process.env.SOLOMON_FRONTIER_CONSENT_REQUIRED = '1'; // enforce consent so the refusal path is real
const h = createResultsHarness('DELEGATION EGRESS (governed business data)');
h.start();

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { scanForCustomerData } = await import('../../server/src/runtime/egress-firewall.js');
  const { pseudonymize, rehydrate, prepareBusinessContext } = await import('../../server/src/runtime/delegation-egress.js');
  initDb();
  try { createTenant('primary', 'Egress Test Tenant'); } catch { /* exists */ }

  const raw = 'Reply to Maria Lopez at maria@lacarreta.com, call 602-555-1212, re: the Cultura Mia catering order.';

  // EG-01 pseudonymize clears the firewall
  const ps = pseudonymize(raw);
  h.check('EG-01 pseudonymized text has NO customer data left', scanForCustomerData(ps.text).length === 0, JSON.stringify(scanForCustomerData(ps.text)));
  h.check('EG-01b email/phone/name became tokens', /EMAIL_1/.test(ps.text) && /PHONE_1/.test(ps.text) && /PERSON_1/.test(ps.text), ps.text);
  h.check('EG-01c the map carries the real values', Object.values(ps.map).some((v) => v === 'maria@lacarreta.com') && Object.values(ps.map).some((v) => v.includes('602')), '');

  // EG-02 stable tokens: the same value → the same token
  const twice = pseudonymize('maria@lacarreta.com and again maria@lacarreta.com');
  const emailTokens = [...twice.text.matchAll(/EMAIL_\d+/g)].map((m) => m[0]);
  h.check('EG-02 same value → same token', emailTokens.length === 2 && emailTokens[0] === emailTokens[1], JSON.stringify(emailTokens));

  // EG-03 rehydrate restores exactly (the operator sees real values; the brain never did)
  h.check('EG-03 rehydrate restores the original', rehydrate(ps.text, ps.map) === raw, rehydrate(ps.text, ps.map));

  // EG-04 a Luhn card is fully removed
  const withCard = pseudonymize('charge card 4111 1111 1111 1111 for the order');
  h.check('EG-04 a card is tokenized and the text is clean', scanForCustomerData(withCard.text).length === 0 && /CARD_1/.test(withCard.text), withCard.text);

  // EG-05 prepareBusinessContext — consented → allowed + clean
  const allowed = prepareBusinessContext(raw, { tenantId: 'primary', consentGranted: true });
  h.check('EG-05 consented → egressAllowed, clean context', allowed.egressAllowed && scanForCustomerData(allowed.context).length === 0, JSON.stringify({ ok: allowed.egressAllowed, hits: scanForCustomerData(allowed.context).length }));
  h.check('EG-05b the map is returned for rehydration', Object.keys(allowed.map).length > 0, '');

  // EG-06 not consented (enforcement on, no grant, no opt-in) → refused, no context leaves
  const refused = prepareBusinessContext(raw, { tenantId: 'primary', consentGranted: false });
  h.check('EG-06 not consented → egressAllowed false, empty context', refused.egressAllowed === false && refused.context === '', refused.reason);

  h.finish();
}
void main();
