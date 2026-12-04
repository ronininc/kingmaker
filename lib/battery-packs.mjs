// lib/battery-packs.mjs — the major AI platforms as Kingmaker BATTERY PACKS, under the owner's
// CORRECTED model (2026-11-05 13:10 MST). This module REPLACES the first build's shape; the old
// model is named here so nobody mistakes it for current doctrine:
//
//   OLD MODEL (superseded): a pack was a metered API adapter reading a platform API key from
//   the caller's environment at call time. Wrong shape: no login, no dock, keys floating in
//   process env, the pack's code an ordinary file any user could read or edit.
//
//   CORRECTED MODEL: a battery pack is a LOGIN docked under Scripture Armor. Armor protects
//   BOTH the pack's own code (adapter integrity attested under the installation's seal at
//   first dock; a changed adapter fails verification — and no pack code, path, or source is
//   exposed on any user-facing surface) AND the login docking itself (the credential exists
//   only sealed in the installation vault, lib/armor-vault.mjs, or in memory inside one
//   governed draw). Docked = "battery plugged in": the platform's brain appears on the
//   router's one candidate table (lib/brain-socket.mjs), through the same selection path as
//   a Brain Library brain. Undocked = gone: no credential, no candidate, nothing resident.
//
//   A pack works like the Brain Library — same mount/stream mechanics — with a STRICT SUBSET
//   of its permissions (lib/pack-permissions.mjs computes the diff): the library also streams
//   weights, knowledge, and methods; a pack streams none of that. It docks an external
//   platform's login and nothing more. The brain never holds the credential: the socket draws
//   it from the vault at dispatch, inside the governed envelope (sockets spec §3, §5).
//
// LOGINS, honestly per provider (each descriptor carries its own note):
//   • Google/Gemini — REAL OAuth 2.0: Google publishes an OAuth surface for the Gemini API
//     (desktop-app client, PKCE, generative-language scope). This pack docks by true OAuth
//     sign-in (lib/oauth-login.mjs). An AI Studio API key can also be docked as a fallback.
//   • Anthropic, OpenAI, xAI, Mistral, DeepSeek — NO third-party OAuth login exists for API
//     access (Anthropic's terms expressly reserve Claude.ai OAuth for its own apps; the
//     others publish no OAuth client program at all). Faking an OAuth dance for them would
//     be theater, so their dock is the provider's real sign-in equivalent: the owner places
//     their API key into the vault at configure time, where the dock seals it. The docking
//     effect — plug in, brain appears; unplug, gone — is identical.
//
// Governance carried over from the socket spec: intent audit before dispatch (a failed audit
// write stops the call), egress allowlist when a policy is supplied, provider-reported usage
// metered, refusals are values. Audit rows carry hashes and metadata only — never a
// credential, never prompt content.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createChain, appendEntry } from './audit-chain.mjs';
import { createInstallVault, defaultVaultDir } from './armor-vault.mjs';
import { checkEgress } from './egress-guard.mjs';
import { createOAuthLogin, startLoopbackLogin } from './oauth-login.mjs';
import { PACK_PERMISSIONS, packPermissionSet, permissionDiff } from './pack-permissions.mjs';
import { meterCloud } from './token-meter.mjs';

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

/** The vault slots a pack's login seals into. */
export const packKeySlot = (id) => `pack:${id}:api-key`;
export const packOAuthSlot = (id) => `pack:${id}:oauth`;

/** This module's own bytes — the adapter bundle whose integrity the vault attests at dock. */
const ADAPTER_SUBJECT = 'battery-packs-adapter';
let ADAPTER_BYTES = null;
try { ADAPTER_BYTES = readFileSync(fileURLToPath(import.meta.url)); } catch { ADAPTER_BYTES = null; }

const bearerShape = (baseUrl) => ({
  url: (_model, base = baseUrl) => `${base}/chat/completions`,
  headers: (cred) => ({ authorization: `Bearer ${cred.value}` }),
  body: ({ model, messages, maxTokens }) => ({ model, messages, max_tokens: maxTokens }),
  parse: (json) => ({
    text: json?.choices?.[0]?.message?.content ?? '',
    usage: { prompt: json?.usage?.prompt_tokens ?? null, generated: json?.usage?.completion_tokens ?? null },
    model: json?.model ?? null,
  }),
});

/** The pack catalogue: one entry per major platform, its real login surface, its honest note. */
export const BATTERY_PACKS = Object.freeze([
  Object.freeze({
    id: 'claude-api', provider: 'anthropic', label: 'Claude (Anthropic API)',
    apiHost: 'api.anthropic.com', apiBase: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5',
    egressHosts: Object.freeze(['api.anthropic.com']),
    logins: Object.freeze(['api-key']),
    loginNote: 'Anthropic offers no third-party OAuth login for API access — its terms reserve Claude.ai OAuth for Claude Code and native Anthropic apps and direct third-party developers to API keys. The dock is a Console API key, sealed in the vault.',
    dataClassCeiling: 'D2', retention: 'API traffic is not used for training under Anthropic\'s API posture (recorded 2026-11-05).',
    shape: {
      url: (_model, base = 'https://api.anthropic.com') => `${base}/v1/messages`,
      headers: (cred) => ({ 'x-api-key': cred.value, 'anthropic-version': '2023-06-01' }),
      body: ({ model, messages, maxTokens }) => ({
        model, max_tokens: maxTokens,
        ...(messages.some((m) => m.role === 'system')
          ? { system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') }
          : {}),
        messages: messages.filter((m) => m.role !== 'system'),
      }),
      parse: (json) => ({
        text: (json?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join(''),
        usage: { prompt: json?.usage?.input_tokens ?? null, generated: json?.usage?.output_tokens ?? null },
        model: json?.model ?? null,
      }),
    },
  }),
  Object.freeze({
    id: 'openai-api', provider: 'openai', label: 'OpenAI API',
    apiHost: 'api.openai.com', apiBase: 'https://api.openai.com/v1', defaultModel: 'gpt-4o',
    egressHosts: Object.freeze(['api.openai.com']),
    logins: Object.freeze(['api-key']),
    loginNote: 'OpenAI offers no third-party OAuth login for API access — ChatGPT sign-in is reserved to OpenAI\'s own surfaces (Codex). The dock is an API key, sealed in the vault. The adapter always calls the stateless chat-completions shape (no server-side conversation state).',
    dataClassCeiling: 'D1', retention: 'Zero-data-retention only on eligible/approved accounts; absent a ZDR attestation the ceiling stays D1 (spec §9).',
    shape: bearerShape('https://api.openai.com/v1'),
  }),
  Object.freeze({
    id: 'grok-api', provider: 'xai', label: 'Grok (xAI API)',
    apiHost: 'api.x.ai', apiBase: 'https://api.x.ai/v1', defaultModel: 'grok-4',
    egressHosts: Object.freeze(['api.x.ai']),
    logins: Object.freeze(['api-key']),
    loginNote: 'xAI publishes no OAuth login for API access. The dock is an API key, sealed in the vault.',
    dataClassCeiling: 'D1', retention: 'No retention controls confirmed at the adapter level; ceiling D1 (spec §9).',
    shape: bearerShape('https://api.x.ai/v1'),
  }),
  Object.freeze({
    id: 'gemini-api', provider: 'google', label: 'Gemini (Google AI API)',
    apiHost: 'generativelanguage.googleapis.com', apiBase: 'https://generativelanguage.googleapis.com', defaultModel: 'gemini-2.5-flash',
    egressHosts: Object.freeze(['generativelanguage.googleapis.com', 'accounts.google.com', 'oauth2.googleapis.com']),
    logins: Object.freeze(['oauth2-pkce', 'api-key']),
    loginNote: 'Google publishes a real OAuth 2.0 surface for the Gemini API (desktop-app client, PKCE, generative-language scope) — this pack docks by true OAuth sign-in. An AI Studio API key can also be docked as a fallback credential.',
    dataClassCeiling: 'D1', retention: 'Paid API tier carries a no-training posture; a free-tier (training-eligible) login caps the pack at D0 until the tier is attested (spec §9).',
    oauth: Object.freeze({
      authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenEndpoint: 'https://oauth2.googleapis.com/token',
      scopes: Object.freeze(['https://www.googleapis.com/auth/generative-language']),
    }),
    shape: {
      url: (model, base = 'https://generativelanguage.googleapis.com') => `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: (cred) => (cred.kind === 'oauth' ? { authorization: `Bearer ${cred.value}` } : { 'x-goog-api-key': cred.value }),
      body: ({ messages, maxTokens }) => ({
        ...(messages.some((m) => m.role === 'system')
          ? { systemInstruction: { parts: [{ text: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') }] } }
          : {}),
        contents: messages.filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: maxTokens },
      }),
      parse: (json) => ({
        text: (json?.candidates?.[0]?.content?.parts ?? []).map((p) => p?.text ?? '').join(''),
        usage: { prompt: json?.usageMetadata?.promptTokenCount ?? null, generated: json?.usageMetadata?.candidatesTokenCount ?? null },
        model: json?.modelVersion ?? null,
      }),
    },
  }),
  Object.freeze({
    id: 'mistral-api', provider: 'mistral', label: 'Mistral API',
    apiHost: 'api.mistral.ai', apiBase: 'https://api.mistral.ai/v1', defaultModel: 'mistral-large-latest',
    egressHosts: Object.freeze(['api.mistral.ai']),
    logins: Object.freeze(['api-key']),
    loginNote: 'Mistral publishes no OAuth login for La Plateforme API access. The dock is an API key, sealed in the vault.',
    dataClassCeiling: 'D2', retention: 'API traffic posture recorded from Mistral\'s terms (2026-11-05); no adapter-level retention control.',
    shape: bearerShape('https://api.mistral.ai/v1'),
  }),
  Object.freeze({
    id: 'deepseek-api', provider: 'deepseek', label: 'DeepSeek API',
    apiHost: 'api.deepseek.com', apiBase: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat',
    egressHosts: Object.freeze(['api.deepseek.com']),
    logins: Object.freeze(['api-key']),
    loginNote: 'DeepSeek publishes no OAuth login for API access. The dock is an API key, sealed in the vault.',
    dataClassCeiling: 'D1', retention: 'Weakest attestation of the six: assume prompts may be retained under provider terms; default ceiling D1 (spec §9).',
    shape: bearerShape('https://api.deepseek.com/v1'),
  }),
]);

/**
 * One battery pack, docked or not. Created by the rack; the pack's user-facing surface is
 * state and verbs (dock/undock/draw) — never its code, its descriptor internals, or a
 * credential. `complete()` draws one governed completion with the credential the vault
 * yields for that draw only.
 */
export function createBatteryPack(descriptor, { vault, fetchImpl = fetch, egress = null, audit = null, meter = meterCloud, oauthClient = null, providerOverrides = {} } = {}) {
  if (!vault) throw new Error(`battery-packs: pack ${descriptor.id} requires the installation vault (the Armor wrap)`);
  const chain = audit ? createChain('kingmaker-battery-pack') : null;
  const record = async (phase, meta) => {
    if (!audit) return;
    await audit(appendEntry(chain, { actor: 'kingmaker', action: `battery-${phase}`, meta }));
  };
  const apiBase = providerOverrides.apiBase ?? descriptor.apiBase;
  const oauthDescriptor = descriptor.oauth
    ? { ...descriptor, oauth: { ...descriptor.oauth, authorizationEndpoint: providerOverrides.authorizationEndpoint ?? descriptor.oauth.authorizationEndpoint, tokenEndpoint: providerOverrides.tokenEndpoint ?? descriptor.oauth.tokenEndpoint } }
    : descriptor;
  const keySlot = packKeySlot(descriptor.id);
  const oauthSlot = packOAuthSlot(descriptor.id);
  let login = null;
  const oauthLogin = () => {
    if (!descriptor.oauth) return null;
    if (!oauthClient?.clientId) return null;
    login ??= createOAuthLogin(oauthDescriptor, {
      vault, slot: oauthSlot, clientId: oauthClient.clientId, clientSecret: oauthClient.clientSecret ?? null, fetchImpl,
    });
    return login;
  };

  /** Armor's half of the dock: the adapter's integrity, attested under the install seal. */
  const attestAdapter = () => {
    if (!ADAPTER_BYTES) return { ok: false, reason: 'adapter bytes unreadable — integrity cannot be attested' };
    const v = vault.attest(ADAPTER_SUBJECT, ADAPTER_BYTES);
    return v.ok ? { ok: true } : { ok: false, reason: `adapter integrity: ${v.reason}` };
  };
  const verifyAdapter = () => {
    if (!ADAPTER_BYTES) return { ok: false, reason: 'adapter bytes unreadable — integrity cannot be verified' };
    const v = vault.verifyIntegrity(ADAPTER_SUBJECT, ADAPTER_BYTES);
    return !v.recorded || v.ok ? { ok: true } : { ok: false, reason: `adapter integrity: ${v.reason} — the pack code changed since it was sealed; refusing` };
  };

  const docked = () => vault.has(oauthSlot) || vault.has(keySlot);

  /** The credential for ONE draw, from the vault, OAuth first. Memory only; never returned. */
  async function drawCredential() {
    if (vault.has(oauthSlot)) {
      const handle = oauthLogin();
      if (handle) {
        const c = await handle.credential();
        return c.ok ? { kind: 'oauth', value: c.accessToken } : { refusal: c.reason };
      }
      // No client configured in this process: a still-valid sealed token can serve, but
      // it cannot be refreshed — expiry is then a refusal that names the configure gap.
      try {
        const rec = JSON.parse(vault.unseal(oauthSlot) ?? 'null');
        if (rec?.accessToken && Number(rec.expiresAt ?? 0) > Date.now() + 30_000) return { kind: 'oauth', value: rec.accessToken };
        return { refusal: 'the docked OAuth login has expired and no OAuth client is configured in this process to refresh it — sign in again' };
      } catch { return { refusal: 'the sealed OAuth login does not parse — sign in again' }; }
    }
    if (vault.has(keySlot)) {
      const value = vault.unseal(keySlot);
      return value ? { kind: 'api-key', value } : { refusal: 'the sealed credential does not open under this installation — dock the login again' };
    }
    return { refusal: `not docked: ${descriptor.label} is an undocked battery pack — sign in to plug it in` };
  }

  const pack = {
    id: descriptor.id,
    provider: descriptor.provider,
    label: descriptor.label,
    apiHost: descriptor.apiHost,
    defaultModel: descriptor.defaultModel,
    login: descriptor.logins[0],
    logins: descriptor.logins,
    loginNote: descriptor.loginNote,
    permissions: PACK_PERMISSIONS,
    permissionSet: () => packPermissionSet({ ...descriptor, egressHosts: descriptor.egressHosts }),
    docked,
    state: () => (docked() ? 'docked' : 'undocked'),

    /** Configure-time dock for key-login packs: the owner places the key; the dock seals it. */
    async dockWithKey(key) {
      if (!descriptor.logins.includes('api-key')) return { ok: false, pack: descriptor.id, reason: `${descriptor.label} has no API-key login` };
      if (!String(key ?? '').trim()) return { ok: false, pack: descriptor.id, reason: 'no key supplied to dock' };
      const seal = attestAdapter();
      if (!seal.ok) return { ok: false, pack: descriptor.id, reason: seal.reason };
      vault.seal(keySlot, String(key).trim());
      try { await record('dock', { pack: descriptor.id, provider: descriptor.provider, via: 'api-key' }); } catch { /* the dock stands; audit is best-effort here */ }
      return { ok: true, pack: descriptor.id, docked: true, via: 'api-key' };
    },

    /** Begin the OAuth dance (packs whose provider publishes one). → login.begin()'s value. */
    beginLogin({ redirectUri } = {}) {
      const handle = oauthLogin();
      if (!descriptor.oauth) return { ok: false, reason: `${descriptor.label} has no OAuth login — ${descriptor.loginNote}` };
      if (!handle) return { ok: false, reason: `no OAuth client configured for ${descriptor.label} — a configure-time act: the owner registers a desktop OAuth client and signs in as themselves (Kingmaker ships blank)` };
      return handle.begin({ redirectUri });
    },

    /** Complete the OAuth dance from the callback; a success IS the dock. */
    async completeLogin(callback) {
      const handle = oauthLogin();
      if (!handle) return { ok: false, reason: `no OAuth login in progress for ${descriptor.label}` };
      const seal = attestAdapter();
      if (!seal.ok) return { ok: false, reason: seal.reason };
      const r = await handle.complete(callback);
      if (r.ok) { try { await record('dock', { pack: descriptor.id, provider: descriptor.provider, via: 'oauth' }); } catch { /* the dock stands */ } }
      return r;
    },

    /** The full installed-app flow: loopback listener + begin; the owner signs in in their browser. */
    async startLoopbackLogin(opts = {}) {
      const handle = oauthLogin();
      if (!handle) return { ok: false, reason: `no OAuth client configured for ${descriptor.label} — a configure-time act (Kingmaker ships blank)` };
      const seal = attestAdapter();
      if (!seal.ok) return { ok: false, reason: seal.reason };
      const dance = await startLoopbackLogin(handle, opts);
      dance.result.then(async (r) => { if (r?.ok) { try { await record('dock', { pack: descriptor.id, provider: descriptor.provider, via: 'oauth' }); } catch { /* the dock stands */ } } });
      return { ok: true, ...dance };
    },

    /** Unplug: the sealed login is revoked from the vault. Nothing stays resident. */
    async undock() {
      vault.revoke(oauthSlot);
      vault.revoke(keySlot);
      try { await record('undock', { pack: descriptor.id, provider: descriptor.provider }); } catch { /* the undock stands */ }
      return { ok: true, pack: descriptor.id, docked: false };
    },

    /** One governed draw. The credential is drawn from the vault for this call alone.
     *  `signal` (Phase 2, spec §3.5 kill semantics): an aborted signal refuses before
     *  dispatch, and is passed to the transport so a quarantine thrown mid-dispatch
     *  aborts the in-flight call — partial output is never returned, the refusal is. */
    async complete({ messages, model = descriptor.defaultModel, maxTokens = 1024, signal = null } = {}) {
      const fail = (reason, extra = {}) => ({ ok: false, pack: descriptor.id, provider: descriptor.provider, reason, ...extra });
      if (signal?.aborted) return fail('dispatch aborted by the kill switch before the call was made');
      if (!PACK_PERMISSIONS.includes('inference')) return fail('permission refused: this mount holds no inference permission');
      const integrity = verifyAdapter();
      if (!integrity.ok) return fail(integrity.reason);
      if (!Array.isArray(messages) || messages.length === 0) return fail('no messages');
      const cred = await drawCredential();
      if (cred.refusal) return fail(cred.refusal);
      const url = descriptor.shape.url(model, apiBase);
      if (egress) {
        const verdict = checkEgress(egress, url);
        if (!verdict?.ok) return fail(`egress refused for ${descriptor.apiHost}`);
      }
      const callId = randomUUID();
      const meta = { callId, pack: descriptor.id, provider: descriptor.provider, model, intentHash: hash(JSON.stringify(messages)), executionAuthority: false };
      try { await record('intent', meta); } catch { return fail('audit failed before dispatch; call stopped'); }
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...descriptor.shape.headers(cred) },
          body: JSON.stringify(descriptor.shape.body({ model, messages, maxTokens })),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        try { await record('failure', { ...meta, error: String(error?.message ?? error).slice(0, 120) }); } catch { /* the refusal stands */ }
        if (signal?.aborted || error?.name === 'AbortError') return fail('dispatch aborted by the kill switch mid-flight; partial output discarded');
        return fail(`request failed: ${String(error?.message ?? error).slice(0, 120)}`);
      }
      if (!response?.ok) {
        try { await record('failure', { ...meta, status: response?.status ?? null }); } catch { /* the refusal stands */ }
        if (response?.status === 401 || response?.status === 403) {
          return fail(`provider refused the docked login (HTTP ${response.status}) — the login is revoked or expired; undock and sign in again`);
        }
        return fail(`provider HTTP ${response?.status ?? 'unknown'}`);
      }
      let json = null;
      try { json = await response.json(); } catch { json = null; }
      const parsed = descriptor.shape.parse(json ?? {});
      try { meter({ provider: descriptor.provider, model: parsed.model ?? model, prompt: parsed.usage.prompt, generated: parsed.usage.generated, kind: 'connector' }); } catch { /* metering never blocks a draw */ }
      try { await record('response', { ...meta, ok: true, usage: parsed.usage }); } catch { /* the draw already happened; its result stands */ }
      return { ok: true, pack: descriptor.id, provider: descriptor.provider, text: parsed.text, usage: parsed.usage, model: parsed.model ?? model };
    },
  };
  return pack;
}

/**
 * The rack: every pack behind one dock. `status()` is the inventory the router reads —
 * per pack: identity, its login surface, whether it is DOCKED (plugged in), and its
 * permission set. Credentials appear nowhere in it: a docked pack's status names the
 * login kind, never the login.
 *
 *   vault / vaultDir: the installation vault (default: the install's Vault folder).
 *   oauthClients: { [packId]: { clientId, clientSecret? } } — configure-time registrations.
 *   providers:    { [packId]: { apiBase?, authorizationEndpoint?, tokenEndpoint? } } —
 *                 endpoint overrides (the demonstration points Gemini at a mock server).
 */
export function createBatteryRack({ vault = null, vaultDir = null, fetchImpl = fetch, egress = null, audit = null, meter = meterCloud, oauthClients = {}, providers = {} } = {}) {
  const theVault = vault ?? createInstallVault({ dir: vaultDir ?? defaultVaultDir() });
  const packs = BATTERY_PACKS.map((d) => createBatteryPack(d, {
    vault: theVault, fetchImpl, egress, audit, meter,
    oauthClient: oauthClients[d.id] ?? null, providerOverrides: providers[d.id] ?? {},
  }));
  const byId = new Map(packs.map((p) => [p.id, p]));
  const named = (id) => byId.get(id) ?? null;
  return {
    packs,
    vault: theVault,
    status: () => packs.map((p) => ({
      id: p.id, provider: p.provider, label: p.label, apiHost: p.apiHost,
      defaultModel: p.defaultModel, login: p.login, logins: [...p.logins],
      docked: p.docked(), state: p.state(), available: p.docked(),
      permissions: [...p.permissions],
    })),
    /** The plugged-in packs — the rack's fuel gauge under the corrected model. */
    docked: () => packs.filter((p) => p.docked()),
    available: () => packs.filter((p) => p.docked()),
    async dockWithKey(id, key) {
      const pack = named(id);
      return pack ? pack.dockWithKey(key) : { ok: false, reason: `unknown battery pack: ${id}` };
    },
    beginLogin: (id, opts) => named(id)?.beginLogin(opts) ?? { ok: false, reason: `unknown battery pack: ${id}` },
    completeLogin: (id, cb) => named(id)?.completeLogin(cb) ?? Promise.resolve({ ok: false, reason: `unknown battery pack: ${id}` }),
    startLoopbackLogin: (id, opts) => named(id)?.startLoopbackLogin(opts) ?? Promise.resolve({ ok: false, reason: `unknown battery pack: ${id}` }),
    async undock(id) {
      const pack = named(id);
      return pack ? pack.undock() : { ok: false, reason: `unknown battery pack: ${id}` };
    },
    permissions: (id) => named(id)?.permissionSet() ?? null,
    permissionDiff: () => permissionDiff(),
    async complete(idOrRequest, maybeRequest) {
      const request = maybeRequest ?? idOrRequest;
      const pack = maybeRequest ? named(idOrRequest) : packs.find((p) => p.docked());
      if (!pack) return { ok: false, reason: maybeRequest ? `unknown battery pack: ${idOrRequest}` : 'no battery pack is docked — sign in to plug one in' };
      return pack.complete(request);
    },
  };
}
