// Seed the operator's REAL client roster into the merchant registry + CRM-wall pins.
// Data entry, not fabrication: these are the actual Orosolu clients; statuses mirror each
// engagement's real state (LIVE site => ACTIVE, staged/proposal/dev => ONBOARDING).
// Idempotent: createMerchantAccount keys on the slug, setMerchantWallPin upserts.
//   node --import tsx scripts/seed-merchant-roster.mjs
process.env.SOLOMON_RUNTIME_ROOT ??= process.cwd();

const { initDb } = await import('../server/src/storage/db.ts');
const { createMerchantAccount, bindMerchantConnector } = await import('../server/src/runtime/merchant-portfolio.ts');
const { setMerchantWallPin } = await import('../server/src/runtime/crm-wall.ts');
initDb();

const TENANT = 'primary';
const ACTOR = 'operator-seed';

const ROSTER = [
  { slug: 'cultura-mia',        name: 'Cultura Mía',              city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'amc',                name: 'AMC',                      city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'la-barquita',        name: 'La Barquita',              city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'long-wongs-28th',    name: "Long Wong's 28th St",      city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'sushi-to',           name: 'Sushi-To',                 city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'twoo-sweet',         name: 'Twoo Sweet',               city: 'Phoenix',    status: 'ONBOARDING' },
  { slug: 'slik-hardscape',     name: 'SLIK Hardscape',           city: 'Phoenix',    status: 'ACTIVE' },
  { slug: 'valley-titans',      name: 'Valley Titans',            city: 'Mesa',       status: 'ACTIVE' },
  { slug: 'la-tiendita',        name: 'La Tiendita Colombian',    city: 'Mesa',       status: 'ACTIVE' },
  { slug: 'don-jose-birrieria', name: 'Don José Birriería',       city: 'Mesa',       status: 'ACTIVE' },
  { slug: 'midnight-taco',      name: 'Midnight Taco',            city: 'Gilbert',    status: 'ONBOARDING' },
  { slug: 'solitude-salon',     name: 'Solitude Boutique Salon',  city: 'Goodyear',   status: 'ONBOARDING' },
];

// Connector bindings are the OPERATOR'S to make, never the seed's (operator directive after an
// unauthorized SLIK↔clover seed binding was reverted). This list stays empty; bind through
// POST /api/merchant-portfolio/:merchantId/connectors when a relationship is real and yours.
const CONNECTOR_BINDINGS = [];

let seeded = 0;
const idBySlug = new Map();
for (const client of ROSTER) {
  const account = createMerchantAccount({
    tenantId: TENANT,
    actorId: ACTOR,
    idempotencyKey: `roster-${client.slug}`,
    accountType: 'INDEPENDENT',
    operatingModel: 'GENERAL',
    displayName: client.name,
    status: client.status,
    timezone: 'America/Phoenix',
  });
  setMerchantWallPin(TENANT, account.merchantId, client.city);
  idBySlug.set(client.slug, account.merchantId);
  seeded += 1;
  console.log(`${account.merchantId}  ${client.city.padEnd(9)} ${client.status.padEnd(11)} ${client.name}`);
}
for (const binding of CONNECTOR_BINDINGS) {
  const merchantId = idBySlug.get(binding.slug);
  if (!merchantId) continue;
  const bound = bindMerchantConnector({
    tenantId: TENANT, merchantId, actorId: ACTOR,
    connectorId: binding.connectorId, role: binding.role,
  });
  console.log(`BOUND ${binding.connectorId} (${binding.role}) → ${binding.slug}: ${bound.status}`);
}
console.log(`ROSTER SEEDED: ${seeded}/${ROSTER.length}`);
