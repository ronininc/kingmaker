// Explicit, owner-operated terminal entry for first-party inventory enrollment;
// never called by the assistant, daemon, old mesh pairing or local onboarding.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { hostname } from 'node:os';
import { enrollNodeInventory, listNodeInventory, validDeviceName, NodeInventoryError } from './node-inventory.mjs';
import { createInventoryKeyStore } from './node-inventory-key.mjs';

const safeDisplay = (s) => String(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
const usage = 'Usage: kingmaker node status | enroll (interactive terminal; no credentials or other arguments).';
const platformName = { darwin: 'macos', linux: 'linux', win32: 'windows' };
const stopped = () => new NodeInventoryError('NODE_INVENTORY_CANCELLED');

export function createInventoryPrompt(input, output) {
  // Readline echoes through its output. Suppress ALL of that output during
  // the password question rather than exposing typed secrets or accepting a pipe.
  let hidden = false;
  const terminal = new Writable({
    write(chunk, encoding, callback) {
      if (hidden) callback();
      else output.write(chunk, encoding, callback);
    },
  });
  terminal.isTTY = true;
  terminal.columns = output.columns || 80;
  const readline = createInterface({ input, output: terminal, terminal: true, historySize: 0 });
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    readline.close();
  };
  readline.on('SIGINT', cancel);
  readline.on('close', () => controller.abort());
  async function ask(question) {
    if (controller.signal.aborted) throw stopped();
    try { return await readline.question(question, { signal: controller.signal }); }
    catch { throw stopped(); }
  }
  return {
    ask,
    async credentials() {
      const email = await ask('Registered Ronin account email: ');
      output.write('Ronin account password (hidden): ');
      hidden = true;
      try { return { email, password: await ask('') }; }
      finally { hidden = false; output.write('\n'); }
    },
    cancelled: () => controller.signal.aborted,
    cancel,
    close: () => readline.close(),
  };
}

export async function cmdNodeInventory(args, { input = process.stdin, output = process.stdout, error = process.stderr } = {}) {
  const action = args[0];
  if (args.length === 1 && ['help', '--help'].includes(action)) { output.write(usage + '\nInventory only. No home-node assignment, subscription or device-control grant.\n'); return 0; }
  if (args.length !== 1 || !['status', 'enroll'].includes(action)) { error.write(usage + '\n'); return 64; }
  if (!input.isTTY || !output.isTTY) { error.write('Node inventory requires an interactive terminal; piped credentials are refused.\n'); return 64; }
  if (action === 'enroll' && !['darwin', 'linux'].includes(process.platform)) {
    error.write('Persistent standalone inventory identity is not available on this OS. No enrollment attempted.\n'); return 78;
  }
  const prompt = createInventoryPrompt(input, output);
  const onInterrupt = () => prompt.cancel();
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onInterrupt);
  try {
    const options = {
      credentials: prompt.credentials,
      cancelled: prompt.cancelled,
      onSessionUnconfirmed: () => error.write('Ronin account logout could not be confirmed. No session token was stored.\n'),
    };
    if (action === 'status') {
      const status = await listNodeInventory(options);
      output.write('Verified Ronin account inventory (read only):\n');
      for (const t of status.tenants) {
        output.write('Tenant ' + t.tenantId + ' (' + t.role + '), existing home reference: ' + (t.homeNodeId ?? 'none') + '\n');
        for (const n of t.nodes) output.write('  ' + safeDisplay(n.name) + ' [' + n.platform + '] — ' + n.nodeId + '\n');
      }
      if (!status.tenants.length) output.write('No tenant inventory found.\n');
      output.write('No device-control authority is available from the inventory service.\n');
      return status.logoutConfirmed ? 0 : 1;
    }
    const fallbackName = hostname().trim();
    const proposedName = await prompt.ask('Inventory device name' + (validDeviceName(fallbackName) ? ' [' + safeDisplay(fallbackName) + ']' : '') + ': ');
    const deviceName = proposedName.trim() || fallbackName;
    if (!validDeviceName(deviceName)) throw new NodeInventoryError('NODE_INVENTORY_DEVICE_INVALID');
    const outcome = await enrollNodeInventory({
      ...options, deviceName, platform: platformName[process.platform],
      async selectTenant(inventory) {
        output.write('Verified owner tenant(s) (inventory only):\n');
        const ownerTenants = inventory.tenants.filter(t => t.role === 'owner');
        ownerTenants.forEach((t, i) => output.write(`  ${i + 1}. ${t.tenantId}\n`));
        output.write('  P. Create a personal tenant (asks for confirmation)\n  Q. Cancel\n');
        const selection = (await prompt.ask('Select: ')).trim();
        if (selection.toUpperCase() === 'P') return { kind: 'personal' };
        if (!/^[1-9]\d*$/.test(selection)) return { kind: 'cancel' };
        const tenant = ownerTenants[Number(selection) - 1];
        return tenant ? { kind: 'existing', tenantId: tenant.tenantId } : { kind: 'cancel' };
      },
      async confirm(details) {
        if (details.type === 'create-personal') {
          return await prompt.ask('Create a personal tenant in Ronin account ' + details.accountId + '? Type CREATE PERSONAL TENANT: ') === 'CREATE PERSONAL TENANT';
        }
        output.write('Register only this installation in inventory:\n  Account: ' + details.accountId +
          '\n  Tenant: ' + details.tenantId + '\n  Device: ' + safeDisplay(details.deviceName) +
          ' (' + details.platform + ')\n  Installation: ' + details.installationId +
          '\nNo home-node election or device control will be granted.\n');
        return await prompt.ask('Type REGISTER NODE to authorize this proof: ') === 'REGISTER NODE';
      },
      // No Keychain/filesystem use until after verified account/tenant selection.
      prepareKey(scope) { return createInventoryKeyStore().prepare(scope); },
    });
    if (outcome.state === 'cancelled') output.write('Inventory enrollment cancelled; no node proof granted.\n');
    if (outcome.state === 'inventory-registered') output.write('Inventory-only node registration confirmed: ' + outcome.nodeId +
      '\nHome node: not assigned by this operation. Device control: unavailable.\n');
    return outcome.logoutConfirmed ? 0 : 1;
  } catch (e) {
    // Never print raw server messages, credentials, tokens, or stacks.
    const code = e instanceof NodeInventoryError ? e.code : 'NODE_INVENTORY_UNAVAILABLE';
    error.write('Node inventory stopped (' + code + '). No device-control authority granted. For an unconfirmed registration, check node status.\n');
    return 1;
  } finally {
    prompt.close();
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onInterrupt);
  }
}
