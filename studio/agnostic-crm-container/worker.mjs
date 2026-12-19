import { checkedGrant, loadJSON, tenantAuthority, previewReceipt, stdinJSON } from './protocol.mjs';
try {
  const authority=tenantAuthority(loadJSON('/run/studio-crm/authority.json'));
  const g=checkedGrant(await stdinJSON(),authority);
  process.stdout.write(JSON.stringify(previewReceipt(g))+'\n');
} catch {
  console.error('CRM job refused or unavailable.');
  process.exitCode=1;
}
