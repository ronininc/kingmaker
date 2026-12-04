// A5/A6 — the configure-time LIVE KEY TEST (sockets spec §5/S1), owner sitting only.
// For each pack the owner configures, this script performs the one minimal
// authenticated draw the spec requires before configuration counts as complete,
// through the UNCHANGED governed path (vault draw → rack complete → provider).
// A key that fails is reported HERE, at configure time — not mid-task.
//
// OWNER FLOW (see proof/A5-A6-PACK.md for the full sitting):
//   • Key packs (claude-api, openai-api, grok-api, mistral-api, deepseek-api):
//     the owner sets the key in THIS shell only, e.g.
//       read -s KM_KEY; export KM_KEY        (the key is never typed as an argument)
//       KM_PACK=grok-api node scripts/a5-a6-live-key-test.mjs
//     The script seals the key into the install vault (dockWithKey), unsets nothing
//     itself (the owner closes the shell after), and draws once. The key is never
//     printed, logged, or written anywhere except the sealed vault slot.
//   • Gemini (gemini-api): no key — the script starts the real OAuth loopback flow;
//     the owner signs in as themselves in their browser; the tokens seal into the
//     vault; one draw proves the dock.
// Env: KM_PACK (required) · KM_KEY (key packs) · GOOGLE_OAUTH_CLIENT_ID /
//      GOOGLE_OAUTH_CLIENT_SECRET (gemini, from the owner's own Cloud project) ·
//      KM_VAULT_DIR (default: the install's Vault folder).
import { createBatteryRack } from '../lib/battery-packs.mjs';

const out = (o) => console.log(JSON.stringify(o));
const packId = process.env.KM_PACK;
if (!packId) { out({ ok: false, reason: 'set KM_PACK to the pack being configured (claude-api | openai-api | grok-api | gemini-api | mistral-api | deepseek-api)' }); process.exit(1); }

const rack = createBatteryRack({
  vaultDir: process.env.KM_VAULT_DIR || undefined,
  oauthClients: process.env.GOOGLE_OAUTH_CLIENT_ID
    ? { 'gemini-api': { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID, clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || null } }
    : {},
});
const status = rack.status().find((s) => s.id === packId);
if (!status) { out({ ok: false, reason: `unknown pack: ${packId}` }); process.exit(1); }
out({ step: 'pack', pack: packId, provider: status.provider, login: status.login, loginNote: status.loginNote, dockedBefore: status.docked });

if (packId === 'gemini-api') {
  const dance = await rack.startLoopbackLogin('gemini-api');
  if (!dance.ok) { out({ step: 'oauth', ok: false, reason: dance.reason }); process.exit(1); }
  out({ step: 'oauth', action: 'OWNER: open this URL in your browser and sign in as yourself', url: dance.url });
  const settled = await dance.result;
  out({ step: 'oauth', ok: settled.ok, reason: settled.ok ? 'signed in — the login is sealed in the vault' : settled.reason });
  if (!settled.ok) process.exit(1);
} else if (!status.docked) {
  const key = process.env.KM_KEY;
  if (!key) { out({ step: 'dock', ok: false, reason: 'KM_KEY is not set in this shell — set it (read -s KM_KEY; export KM_KEY) and re-run; the key is sealed into the vault and never printed' }); process.exit(1); }
  const docked = await rack.dockWithKey(packId, key);
  out({ step: 'dock', ok: docked.ok, reason: docked.ok ? 'key sealed into the install vault' : docked.reason });
  if (!docked.ok) process.exit(1);
}

// The live key test itself: one minimal governed draw.
const r = await rack.complete(packId, { messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 16 });
out({ step: 'live-key-test', pack: packId, ok: r.ok, model: r.model ?? null, usage: r.usage ?? null, textPreview: r.ok ? String(r.text).slice(0, 80) : null, reason: r.ok ? 'the docked login drew live through the governed path — configuration complete for this pack' : r.reason });
process.exit(r.ok ? 0 : 1);
