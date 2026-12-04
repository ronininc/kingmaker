// Proof of Task #18: the universal connector substrate.
//   (1) Vault -> service-connection registry bridge: an operator-added login (vault
//       METADATA only, never the secret) auto-appears as an AVAILABLE ServiceConnection.
//   (2) Universal-adapter descriptor + registry: a service with no official connector
//       gets a governed login-portal descriptor GENERATED and registered (auto-build),
//       persisted in a small isolated SQLite table. No browser is driven here.
//   (3) Agent-stacking mem-palace handoff: a newly-added service seeds one shared
//       governed room so stacked agents compound knowledge; what one agent writes,
//       another recalls.
// Hard boundary under test: the plaintext secret NEVER appears in any emitted object.
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-univ-connector-');

const SECRET = 'PLAINTEXT-SECRET-NEVER-EMITTED-9f8e7d6c5b';
const USERNAME = 'ultra-distinct-operator-42x9@example.com';
const NOVEL_SERVICE = 'notion';          // deliberately NOT an official Solomon connector
const OFFICIAL_SERVICE = 'clover';       // ships an official governed connector

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();

  const vault = await import('../../server/src/storage/credentials-vault.js');
  const descriptorMod = await import('../../server/src/runtime/universal-connector-descriptor.js');
  const bridge = await import('../../server/src/runtime/vault-service-registry-bridge.js');
  const handoff = await import('../../server/src/runtime/service-agent-mempalace-handoff.js');
  const { listServiceConnectionParticipationInventory } = await import('../../server/src/runtime/service-connections.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  // A second, real tenant that simply holds none of this service's shared knowledge.
  try { createTenant('tenant-b', 'Isolation Tenant B'); } catch { /* may already exist */ }

  const h = createResultsHarness('UNIVERSAL CONNECTOR SUBSTRATE');
  h.start();

  // ── ITEM 2: universal-adapter descriptor + registry (no browser) ──────────────
  const gen = descriptorMod.generateConnectorDescriptor('Notion', 'https://www.notion.so/login');
  h.check('UC-01 generateConnectorDescriptor yields a well-formed, browserless descriptor',
    gen.service === 'notion'
    && gen.host === 'www.notion.so'
    && /^https:\/\/www\.notion\.so\/login/.test(gen.loginUrl)
    && gen.fieldHints.usernameSelectors.length > 0
    && gen.fieldHints.passwordSelectors.length > 0
    && gen.fieldHints.submitSelectors.length > 0
    && gen.capabilities.includes('read') && gen.capabilities.includes('create')
    && !gen.capabilities.includes('delete') && !gen.capabilities.includes('bulkModify')
    && gen.origin === 'GENERATED',
    JSON.stringify({ service: gen.service, host: gen.host, caps: gen.capabilities }));

  descriptorMod.registerConnectorDescriptor(gen);
  const fetched = descriptorMod.getConnectorDescriptor('notion');
  const listed = descriptorMod.listConnectorDescriptors();
  h.check('UC-02 descriptor registry upserts + reads back the same descriptor',
    !!fetched && fetched.service === 'notion' && descriptorMod.hasConnectorDescriptor('NOTION')
    && listed.some((d) => d.service === 'notion'),
    `fetched=${!!fetched} count=${listed.length}`);

  const first = descriptorMod.ensureConnectorDescriptor('airtable', 'https://airtable.com/login');
  const second = descriptorMod.ensureConnectorDescriptor('airtable', 'https://airtable.com/login-CHANGED');
  h.check('UC-03 ensureConnectorDescriptor is idempotent (auto-build once, then reuse)',
    first.generated === true && second.generated === false && second.descriptor.loginUrl === first.descriptor.loginUrl,
    `gen1=${first.generated} gen2=${second.generated}`);

  // Persistence: drop the handle, reopen from the small SQLite table.
  descriptorMod.__closeConnectorDescriptorDbForTests();
  const afterReopen = descriptorMod.getConnectorDescriptor('notion');
  h.check('UC-04 descriptor survives a handle close (persisted in isolated SQLite)',
    !!afterReopen && afterReopen.service === 'notion', `reopened=${!!afterReopen}`);

  // ── ITEM 1: vault -> registry bridge (metadata only, secret never touched) ─────
  bridge.__resetVaultServiceRegistryForTests();
  // The novel service must genuinely have NO official connector, else the auto-build
  // path is not what we are proving.
  const officialIds = new Set(listServiceConnectionParticipationInventory().map((e) => e.id));
  h.check('UC-05a the novel service has no official connector; the official one does',
    !officialIds.has(NOVEL_SERVICE) && officialIds.has(OFFICIAL_SERVICE),
    `novelOfficial=${officialIds.has(NOVEL_SERVICE)} officialPresent=${officialIds.has(OFFICIAL_SERVICE)}`);

  // The operator stores logins (the vault is the writer; the test stands in for the operator).
  vault.storeCredential({ service: 'Notion', displayName: 'Notion', username: USERNAME, secret: SECRET, secretKind: 'password', loginUrl: 'https://www.notion.so/login' });
  vault.storeCredential({ service: 'Clover', displayName: 'Clover', username: 'merchant-1@clover.example', secret: 'clover-secret-abc', secretKind: 'api_key', loginUrl: 'https://www.clover.com/login' });

  const registered = bridge.registerVaultServicesIntoRegistry();
  const notionReg = registered.find((r) => r.serviceId === NOVEL_SERVICE);
  const cloverReg = registered.find((r) => r.serviceId === OFFICIAL_SERVICE);
  h.check('UC-05b stored logins auto-register as AVAILABLE service connections',
    !!notionReg && !!cloverReg
    && notionReg!.connection.status === 'READY_TO_CONNECT' && cloverReg!.connection.status === 'READY_TO_CONNECT'
    && notionReg!.connection.configured === true
    && notionReg!.connectorOrigin === 'GENERATED_ADAPTER'
    && cloverReg!.connectorOrigin === 'OFFICIAL_CONNECTOR',
    `notionOrigin=${notionReg?.connectorOrigin} cloverOrigin=${cloverReg?.connectorOrigin}`);

  h.check('UC-06 auto-build fired: a descriptor was generated for the connector-less service',
    descriptorMod.hasConnectorDescriptor(NOVEL_SERVICE)
    && (notionReg!.connection.capabilities.length > 0),
    `hasDescriptor=${descriptorMod.hasConnectorDescriptor(NOVEL_SERVICE)}`);

  // THE HARD BOUNDARY: nothing emitted by the bridge carries the plaintext secret or the
  // full username. Only the masked username may appear.
  const registeredStr = JSON.stringify(registered);
  h.check('UC-07 NO plaintext secret and NO full username leak into any registered object',
    !registeredStr.includes(SECRET) && !registeredStr.includes(USERNAME)
    && notionReg!.usernameMasked.includes('*') && !notionReg!.usernameMasked.includes(USERNAME),
    `secretLeak=${registeredStr.includes(SECRET)} userLeak=${registeredStr.includes(USERNAME)}`);

  // "Operator added an account => service auto-appears": it is now available + retrievable.
  const availableIds = bridge.availableRegisteredServiceIds();
  const gotNotion = bridge.getRegisteredVaultService(NOVEL_SERVICE, 'default');
  h.check('UC-08 the connector-less service now appears as available and is retrievable',
    availableIds.includes(NOVEL_SERVICE) && !!gotNotion && gotNotion!.serviceId === NOVEL_SERVICE,
    `available=[${availableIds.join(',')}]`);

  // Multi-account: two logins of one service each register as their own available store.
  vault.storeCredential({ service: 'airtable', account: 'teamA', username: 'a@airtable.example', secret: 'air-a-secret', secretKind: 'password', loginUrl: 'https://airtable.com/login' });
  vault.storeCredential({ service: 'airtable', account: 'teamB', username: 'b@airtable.example', secret: 'air-b-secret', secretKind: 'password', loginUrl: 'https://airtable.com/login' });
  bridge.registerVaultServicesIntoRegistry({ service: 'airtable' });
  const airA = bridge.getRegisteredVaultService('airtable', 'teamA');
  const airB = bridge.getRegisteredVaultService('airtable', 'teamB');
  h.check('UC-09 multi-account: each login registers as its own available store',
    !!airA && !!airB && airA!.account === 'teamA' && airB!.account === 'teamB' && airA!.vaultCredentialId !== airB!.vaultCredentialId,
    `A=${airA?.account} B=${airB?.account}`);

  // ── ITEM 3: agent-stacking mem-palace handoff ─────────────────────────────────
  const seeded = await handoff.handMemPalaceToService({ service: NOVEL_SERVICE, tenantId: 'primary', userId: 'operator', account: 'default' });
  h.check('UC-10 handoff seeds ONE shared governed room/drawer for stacked agents',
    seeded.seeded === true
    && seeded.room === `connector:${NOVEL_SERVICE}`
    && seeded.drawer === 'conductor'
    && seeded.entry.address.room === `connector:${NOVEL_SERVICE}`
    && seeded.entry.address.wing === 'primary'
    && seeded.connectorOrigin === 'GENERATED_ADAPTER',
    `room=${seeded.room} drawer=${seeded.drawer} origin=${seeded.connectorOrigin}`);

  // The seed pulled non-secret operating context from the registry (masked user + caps)
  // and NEVER the secret.
  const seedStr = JSON.stringify(seeded.entry);
  h.check('UC-11 the seed carries masked context (username + capabilities) but NO secret',
    seeded.entry.verbatim.includes(notionReg!.usernameMasked)
    && /read/.test(seeded.entry.verbatim)
    && !seedStr.includes(SECRET) && !seedStr.includes(USERNAME),
    `hasMasked=${seeded.entry.verbatim.includes(notionReg!.usernameMasked)}`);

  // Agent stacking: a SECOND stacked agent writes a shared note; a recall (as another
  // agent) surfaces it from the SAME room — knowledge compounds instead of resetting.
  const STACK_TOKEN = 'widgetflow-throughput-cap-seventeen';
  await handoff.recordServiceAgentNote({ service: NOVEL_SERVICE, tenantId: 'primary', userId: 'agent-b', note: `Observed ${STACK_TOKEN} while operating the connector.` });
  const recalled = await handoff.recallServiceKnowledge({ service: NOVEL_SERVICE, tenantId: 'primary', query: STACK_TOKEN, semantic: false });
  const recalledText = recalled.entries.map((e) => e.verbatim).join('\n');
  h.check('UC-12 agent stacking: what one stacked agent wrote, another recalls (shared room)',
    recalled.room === `connector:${NOVEL_SERVICE}` && recalledText.includes(STACK_TOKEN),
    `entries=${recalled.entries.length}`);

  // Tenant isolation: a different (real) tenant sees none of this service's shared knowledge.
  const crossTenant = await handoff.recallServiceKnowledge({ service: NOVEL_SERVICE, tenantId: 'tenant-b', query: STACK_TOKEN, semantic: false });
  h.check('UC-13 the shared room is tenant-isolated (no cross-tenant bleed)',
    crossTenant.entries.length === 0, `crossTenantEntries=${crossTenant.entries.length}`);

  descriptorMod.__closeConnectorDescriptorDbForTests();
  bridge.__resetVaultServiceRegistryForTests();
  h.finish();
  process.exit(0);
}

void main();
