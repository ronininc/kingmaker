// DEVICE KEYS → THE VAULT — the owner console's one governed write for API keys already on this Mac (Sol Ghost's
// device scan) and for a key the owner just pasted into Sol Ghost's hidden paste box or copied ("save it").
//
//   IMPORT   importDeviceKeys: each key is shape-checked (never a password, a private key, a card number or a seed
//            phrase; a free-tier catalog provider's own key shape when it is one), then sealed in the credentials
//            vault: a key-handoff catalog provider (GitHub, Stripe, Ronin CRM) into the row its connector reads,
//            everything else into a 'device-key' row named for the env var Solomon's lane reads. ONE audit event is
//            the receipt for the whole call (names, providers, rows: never a value or a fingerprint).
//   USE      applyDeviceKeysToEnv: the lanes that read an env var (Tavily search, Groq, Gemini, NIM, …) get the
//            vault's key in this process's environment when nothing else set it: at boot and right after an import.
//            Each release from the vault is the vault's own audited injection read.
//   PROVE    probeDeviceKey: a READ-ONLY request to the provider (list models, who-am-I) when the catalog names one,
//            GitHub's own connector probe for GitHub; otherwise it says there is no probe, never "live".
//   STATUS   deviceKeyStatus: which free-tier providers already have a key (vault or environment), so a key is asked
//            for once per vault. The vault lives outside every app bundle (the secure root), so reinstalling or
//            rebuilding Solomon or Sol Ghost keeps it.
//
// HARD BOUNDARY: a key value enters through importDeviceKeys only, goes to the vault, and is never returned, logged,
// spoken, put in an event or an error. Errors are fixed codes.

import { appendAuditEvent } from '../storage/db.js';
import { getCredentialForInjection, listCredentialMetadata, storeCredential } from '../storage/credentials-vault.js';
import { apiKeyHandoffProvider } from '../connectors/api-key-handoff-catalog.js';
import { FREE_TIER_API_CATALOG, freeTierApi, freeTierApiForEnv, matchesKeyShape, type FreeTierApi } from '../connectors/free-tier-api-catalog.js';
import { isGithubConfigured, probeGithubRead } from '../connectors/live-capability-probes.js';
import { logger } from '../utils/logging.js';

export const DEVICE_KEY_SERVICE = 'device-key';
export const DEVICE_KEYS_IMPORTED = 'deviceKeys.imported';
export const DEVICE_KEY_IMPORT_MAX = 64;

export interface DeviceKeyInput { provider: string; envName: string; source?: string; secret: string }
export interface DeviceKeyImported { envName: string; provider: string; row: string }
export interface DeviceKeyRefused { envName: string; reason: string }
export interface DeviceKeyProbe { provider: string; state: 'LIVE' | 'REJECTED' | 'UNREACHABLE' | 'NO_PROBE'; detail: string }
export interface DeviceKeyImportResult {
  receiptId: string | null;
  imported: DeviceKeyImported[];
  refused: DeviceKeyRefused[];
  appliedToEnv: string[];
  probes: DeviceKeyProbe[];
  clearTextReturned: false;
}

/** Names that are never an API key, whatever the value looks like. */
const NOT_A_KEY_NAME = /(?:^|_)(?:PASSWORD|PASSWD|PASS|PWD|PASSPHRASE)(?:_|$)|PRIVATE_KEY|(?:^|_)SEED(?:_|$)|MNEMONIC|(?:^|_)(?:CARD|CVV|CVC|PAN)(?:_|$)|(?:^|_)PIN(?:_|$)|SSN|IBAN|ACCOUNT_NUMBER|ROUTING|NONCE|ATTESTATION|HANDOFF|SEALING|VAULT_KEY|MASTER_KEY|SESSION_SECRET|JWT_SECRET|COOKIE_SECRET|WEBHOOK_SECRET|ENCRYPTION/;
/** Solomon's own launch secrets are never imported (they are minted per launch, not keys for an API). */
const OWN_SECRET = /^SOLOMON_(?:DESKTOP_CONTROL_NONCE|VOICE_ATTESTATION_KEY|KEY_HANDOFF_TOKEN|SEALING_KEY|VAULT_KEY|WORKER_|KS_JOIN|PUBLIC_INGRESS|LIVE_WEB_CONTROL)/;

function luhnDigits(value: string): boolean {
  if (!/^\d{13,19}$/.test(value)) return false;
  let sum = 0; let dbl = false;
  for (let i = value.length - 1; i >= 0; i -= 1) {
    let d = value.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Pure: the reason this value is not an API key, or null. Never says anything about the value itself. */
export function notAnApiKey(secret: string): string | null {
  if (typeof secret !== 'string' || secret.length < 12) return 'NOT_A_KEY';
  if (secret.length > 4096) return 'NOT_A_KEY';
  if (secret.includes('-----BEGIN')) return 'PRIVATE_KEY_REFUSED';
  if (luhnDigits(secret)) return 'PAYMENT_CARD_REFUSED';
  if (/\s/.test(secret)) return /^(?:[a-z]+\s){11,23}[a-z]+$/.test(secret.trim()) ? 'SEED_PHRASE_REFUSED' : 'NOT_A_KEY';
  if (!/^[\x21-\x7e]+$/.test(secret) || /["'\\]/.test(secret)) return 'NOT_A_KEY';
  if (secret.includes('://')) return 'NOT_A_KEY';
  return null;
}

function envOf(name: string): string { return String(process.env[name] ?? '').trim(); }

/**
 * The env vars a Solomon lane reads a provider key from (the free-tier catalog's, and the model / search / mail /
 * commerce lanes' own). Only these are ever put in the environment; any other imported key stays sealed in the vault
 * (usable through vault references) so a key meant for another tool (a deploy token in a shell profile) never starts
 * steering Solomon's children. No money key is here: Stripe, Clover and the rest keep their own vault rows.
 */
export const LANE_ENV_NAMES: ReadonlySet<string> = new Set([
  ...FREE_TIER_API_CATALOG.flatMap((p) => [p.envName, ...(p.envAliases ?? [])]),
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY', 'DEEPSEEK_API_KEY', 'XAI_API_KEY', 'COHERE_API_KEY', 'NIM_API_KEY',
  'KIMI_API_KEY', 'MOONSHOT_API_KEY', 'SOLOMON_OLLAMA_API_KEY', 'POE_API_KEY', 'SENDGRID_API_KEY', 'RESEND_API_KEY', 'MAILCHANNELS_API_KEY',
  'CJ_API_KEY', 'CJ_ACCESS_TOKEN', 'SOLOMON_OPENALEPH_API_KEY',
]);

/** The env names one stored row feeds (its own, and the catalog's aliases for the same key), lanes' names only. */
function envNamesFor(envName: string): string[] {
  const row = freeTierApiForEnv(envName);
  return [...new Set([envName, ...(row ? [row.envName, ...(row.envAliases ?? [])] : [])])].filter((n) => LANE_ENV_NAMES.has(n));
}

/**
 * Give the lanes that read env vars the vault's keys, where nothing else set them. Returns the names applied (never
 * a value). `onlyEnvNames` limits it to the rows just imported.
 */
export function applyDeviceKeysToEnv(onlyEnvNames?: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const applied: string[] = [];
  let rows: ReturnType<typeof listCredentialMetadata> = [];
  try { rows = listCredentialMetadata(DEVICE_KEY_SERVICE).filter((r) => !r.revokedAt); } catch { return applied; }
  for (const row of rows) {
    if (onlyEnvNames && !onlyEnvNames.includes(row.account)) continue;
    const targets = envNamesFor(row.account).filter((n) => !String(env[n] ?? '').trim());
    if (!targets.length) continue;
    try {
      const released = getCredentialForInjection({ service: DEVICE_KEY_SERVICE, account: row.account, actorId: 'device-key-env', purpose: `env for the lanes that read ${row.account}` });
      for (const n of targets) { env[n] = released.secret; applied.push(n); }
    } catch { /* an unreadable row is skipped; the vault audits the attempt */ }
  }
  if (applied.length) logger.info('device-key-import', 'Vault keys applied to the environment', { names: applied }); // names only
  return applied;
}

/** Which free-tier providers already have a key: in the vault, or in this process's environment. */
export function deviceKeyStatus(tenantId: string): Array<{ id: string; stored: boolean; storedIn: 'vault' | 'env' | null }> {
  let rows: string[] = [];
  try { rows = listCredentialMetadata(DEVICE_KEY_SERVICE).filter((r) => !r.revokedAt).map((r) => r.account); } catch { rows = []; }
  return FREE_TIER_API_CATALOG.map((p) => {
    const names = [p.envName, ...(p.envAliases ?? [])];
    let inVault = names.some((n) => rows.includes(n));
    if (!inVault && p.handoff === 'github') { try { inVault = isGithubConfigured(tenantId); } catch { inVault = false; } }
    const inEnv = names.some((n) => envOf(n));
    return { id: p.id, stored: inVault || inEnv, storedIn: inVault ? 'vault' : inEnv ? 'env' : null };
  });
}

/**
 * Seal the keys in the vault: one receipt for the call. Values are never returned; refusals are fixed codes.
 * `apply` puts them in this process's environment for the lanes that read one (default on).
 */
export function importDeviceKeys(input: { tenantId: string; keys: DeviceKeyInput[]; actorId?: string; apply?: boolean }): Omit<DeviceKeyImportResult, 'probes'> {
  const actorId = input.actorId ?? 'owner-console';
  const imported: DeviceKeyImported[] = [];
  const refused: DeviceKeyRefused[] = [];
  const keys = Array.isArray(input.keys) ? input.keys.slice(0, DEVICE_KEY_IMPORT_MAX) : [];
  const seen = new Set<string>();
  for (const k of keys) {
    const envName = String(k?.envName ?? '').trim();
    const provider = String(k?.provider ?? '').trim().toLowerCase();
    const secret = typeof k?.secret === 'string' ? k.secret.trim() : '';
    if (!/^[A-Za-z_][A-Za-z0-9_]{1,80}$/.test(envName) || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(provider)) { refused.push({ envName: envName.slice(0, 80) || '?', reason: 'BAD_NAME' }); continue; }
    if (seen.has(envName)) { refused.push({ envName, reason: 'DUPLICATE' }); continue; }
    seen.add(envName);
    if (NOT_A_KEY_NAME.test(envName.toUpperCase()) || OWN_SECRET.test(envName.toUpperCase())) { refused.push({ envName, reason: 'NOT_AN_API_KEY_NAME' }); continue; }
    const why = notAnApiKey(secret);
    if (why) { refused.push({ envName, reason: why }); continue; }
    const free = freeTierApi(provider);
    if (free && !free.handoff && !matchesKeyShape(free.shape, secret)) { refused.push({ envName, reason: 'NOT_THIS_PROVIDERS_KEY_SHAPE' }); continue; }
    try {
      const handoff = apiKeyHandoffProvider(free?.handoff ?? provider);
      if (handoff) {
        if (!handoff.validate(secret).ok) { refused.push({ envName, reason: 'NOT_THIS_PROVIDERS_KEY_SHAPE' }); continue; }
        handoff.seal({ tenantId: input.tenantId, secret, actorId });
        imported.push({ envName, provider: handoff.id, row: handoff.vaultService });
        continue;
      }
      storeCredential({
        service: DEVICE_KEY_SERVICE, account: envName, displayName: `${free?.label ?? provider} (${envName})`,
        username: envName, secret, secretKind: 'api_key',
        metadata: { provider, envName, feedsEnv: envNamesFor(envName), source: String(k?.source ?? 'device').slice(0, 20), importedBy: actorId },
      });
      imported.push({ envName, provider, row: DEVICE_KEY_SERVICE });
    } catch {
      refused.push({ envName, reason: 'VAULT_WRITE_FAILED' });
    }
  }
  let receiptId: string | null = null;
  if (imported.length || refused.length) {
    const proof = appendAuditEvent({
      tenantId: input.tenantId, userId: actorId, mutationType: DEVICE_KEYS_IMPORTED, entityType: 'device_keys', entityId: `import-${Date.now()}`,
      payload: { imported, refused, valuesIncluded: false },
    });
    receiptId = proof.eventId;
  }
  const appliedToEnv = input.apply === false ? [] : applyDeviceKeysToEnv(imported.filter((i) => i.row === DEVICE_KEY_SERVICE).map((i) => i.envName));
  logger.audit('device-key-import', 'Device keys sealed in the vault', { receiptId, imported: imported.map((i) => i.envName), refused: refused.map((r) => `${r.envName}:${r.reason}`) }); // names only
  return { receiptId, imported, refused, appliedToEnv, clearTextReturned: false };
}

/**
 * A read-only proof that the stored key works, when the provider has one. Uses the vault's key (an audited
 * injection read) and never lets it into the result or an error.
 */
export async function probeDeviceKey(tenantId: string, provider: string, deps: { fetchImpl?: typeof fetch } = {}): Promise<DeviceKeyProbe> {
  const p: FreeTierApi | null = freeTierApi(provider);
  if (p?.handoff === 'github' || provider === 'github') {
    const r = await probeGithubRead(tenantId, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
    return { provider: 'github', state: r.verdict === 'ok' ? 'LIVE' : r.verdict === 'blocked' ? 'REJECTED' : 'UNREACHABLE', detail: r.verdict === 'ok' ? 'GitHub answered for the key' : r.dimension === 'auth' ? 'GitHub rejected the key' : 'GitHub did not answer' };
  }
  if (!p) return { provider, state: 'NO_PROBE', detail: 'no read-only check is known for this provider' };
  if (!p.probe) return { provider: p.id, state: 'NO_PROBE', detail: `${p.label} has no read-only check; the key is used on the next ${p.lane} request` };
  let secret = '';
  try { secret = getCredentialForInjection({ service: DEVICE_KEY_SERVICE, account: p.envName, actorId: 'device-key-probe', purpose: `read-only check of the ${p.label} key` }).secret; } catch {
    const alias = (p.envAliases ?? []).find((n) => { try { return listCredentialMetadata(DEVICE_KEY_SERVICE).some((r) => r.account === n && !r.revokedAt); } catch { return false; } });
    if (!alias) return { provider: p.id, state: 'UNREACHABLE', detail: 'no stored key to check' };
    try { secret = getCredentialForInjection({ service: DEVICE_KEY_SERVICE, account: alias, actorId: 'device-key-probe', purpose: `read-only check of the ${p.label} key` }).secret; } catch { return { provider: p.id, state: 'UNREACHABLE', detail: 'no stored key to check' }; }
  }
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'Solomon-Key-Check' };
  if (p.probe.auth === 'bearer') headers.authorization = `Bearer ${secret}`; else headers[String(p.probe.header ?? 'x-api-key')] = secret;
  try {
    const res = await (deps.fetchImpl ?? fetch)(p.probe.url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(8_000) });
    try { await res.body?.cancel?.(); } catch { /* nothing to drain */ }
    if (res.status >= 200 && res.status < 300) return { provider: p.id, state: 'LIVE', detail: `${p.label} accepted the key` };
    // 400 too: Google answers "API key not valid" with a 400 on a read that needs nothing else.
    if (res.status === 400 || res.status === 401 || res.status === 403) return { provider: p.id, state: 'REJECTED', detail: `${p.label} rejected the key (HTTP ${res.status})` };
    return { provider: p.id, state: 'UNREACHABLE', detail: `${p.label} answered HTTP ${res.status}` };
  } catch {
    return { provider: p.id, state: 'UNREACHABLE', detail: `${p.label} did not answer` };
  } finally {
    secret = '';
  }
}
