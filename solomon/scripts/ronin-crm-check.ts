#!/usr/bin/env tsx
// Is Solomon connected to the operator's CRM (ronininc.org)? One lightweight check — no server boot.
// Loads Solomon's own env (server/.env), reads the Solomon CRM token from the credentials vault (sealed by
// the key handoff — "connect my CRM"; RONIN_CRM_MCP_TOKEN is only a dev override), then makes two read-only
// MCP calls: situation_report and list_leads(3). Prints counts and names only; the token is never printed.
//   npm run solomon:crm-check
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnvironment } from '../server/src/config/load-env.js';
import { RONIN_CRM_CONNECT_HINT, isRoninCrmConfigured, resolveRoninCrm, roninCrmOwnerTenant } from '../server/src/runtime/ronin-crm-mcp.js';
import { wireRoninCrmVaultReader } from '../server/src/connectors/live-capability-probes.js';
import { vaultDatabaseFile } from '../server/src/storage/credentials-vault.js';

async function main(): Promise<void> {
  // fileURLToPath, not URL.pathname: pathname keeps %20 for spaces and yields "/C:/…" on Windows.
  loadEnvironment(fileURLToPath(new URL('../server/', import.meta.url)));
  // The vault is read only if it exists — this check never creates one.
  if (existsSync(vaultDatabaseFile())) wireRoninCrmVaultReader();
  if (!isRoninCrmConfigured()) {
    console.log('NOT CONNECTED — no Solomon CRM token is in the vault.');
    console.log(RONIN_CRM_CONNECT_HINT);
    process.exitCode = 2;
    return;
  }
  console.log(`CRM token: ${(process.env.RONIN_CRM_MCP_TOKEN ?? '').trim() ? 'dev override (RONIN_CRM_MCP_TOKEN)' : 'in the vault'}`);
  const channels = (process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS ?? '').split(',').map((s) => s.trim());
  if (!channels.includes('crm')) console.log('WARNING: "crm" is not in SOLOMON_APPROVED_OUTBOUND_CHANNELS — the network policy will refuse the call.');
  const crm = resolveRoninCrm(roninCrmOwnerTenant());
  if (!crm) { console.log('NOT CONNECTED — no CRM client for this tenant.'); process.exitCode = 2; return; }
  try {
    const s = await crm.situationReport();
    const open = s.pipeline.filter((p) => !/^(won|lost)$/i.test(p.name));
    console.log(`CONNECTED. Contacts: ${s.contacts_by_status.map((c) => `${c.n} ${c.status}`).join(', ') || 'none'}; open deals: ${open.reduce((n, p) => n + Number(p.n || 0), 0)}.`);
    const leads = await crm.listLeads({ limit: 3 });
    console.log(`Newest leads: ${leads.map((l) => `${l.name} (${l.status})`).join('; ') || 'none'}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.log(`REACHED CONFIG BUT THE CALL FAILED: ${msg}`);
    if (/FAIL_CLOSED/.test(msg)) console.log('→ The network policy refused it: Online Mode must be on (or SOLOMON_ALLOW_EXTERNAL_NETWORK=1 for the dev server) and "crm" approved.');
    else if (/401|403|expired|not a Solomon operator token/i.test(msg)) console.log(`→ The CRM rejected the token (90-day default expiry). ${RONIN_CRM_CONNECT_HINT}`);
    process.exitCode = 1;
  }
}
main();
