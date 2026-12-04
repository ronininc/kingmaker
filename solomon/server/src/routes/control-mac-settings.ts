// /api/control-mac — readiness and the typed enable path for governed Mac + browser control (WP3, E3).
//
//   GET  /readiness  honest readiness: platform, ghost-os (configured / live / pin), the osascript
//                    Accessibility lane, OCR, screen capture, and the mac/browser provider states
//                    (LIVE / DISABLED / CONFIG_HOLD / UNSUPPORTED) for this tenant.
//   GET  /settings   the tenant's enables (both OFF by default) + the legacy env override state.
//   POST /settings   {macEnabled?, browserEnabled?} — operator_typed ONLY (requireOperatorTyped: the
//                    desktop nonce or a real bearer session; never voice, never a local script). Every
//                    change is ledgered. No verifier registered → 503 (fail closed).
// Tenant: requireBoundTenantIdFromRequest (the local owner is the 'primary' guest tenant).
import { Router, type Request, type Response } from 'express';
import { platform as osPlatform } from 'node:os';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import {
  CS_KEYS, getControlService, listToolProviders, requireOperatorTyped,
  type ControlEventBus, type ToolCatalog, type ToolProvider,
} from '../runtime/control-surface/contracts.js';
import { getMacSettings, legacyMacEnv, setMacSettings } from '../runtime/control-surface/providers/mac/settings-store.js';
import { probeGhostControl } from '../runtime/ghost-control-mcp-client.js';
import { OsascriptMacBackend } from '../runtime/control-surface/providers/mac/osascript-backend.js';
import { getNativeControlFoundationStatus } from '../runtime/native-control/macos-control-foundation.js';

export const controlMacSettingsRouter = Router();

function tenantOf(req: Request, res: Response): string | null {
  try { return requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT }); }
  catch (error) { if (!sendTenantAccessDenied(res, error)) res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' }); return null; }
}
function userOf(res: Response): string {
  return String((res.locals as { authSession?: { account?: { id?: string } } }).authSession?.account?.id ?? 'local-owner');
}

type StatusFn = (tenantId: string) => Promise<{ available: boolean; state: string; detail: string }>;
async function providerState(id: string, tenantId: string): Promise<{ state: string; available: boolean; detail: string }> {
  const p = listToolProviders().find((x) => x.providerId === id) as (ToolProvider & { statusFor?: StatusFn }) | undefined;
  if (!p) return { state: 'UNAVAILABLE', available: false, detail: 'provider not registered in this build' };
  try {
    const s = p.statusFor ? await p.statusFor(tenantId) : p.status ? await p.status() : null;
    return s ?? { state: 'UNAVAILABLE', available: false, detail: 'provider reports no status' };
  } catch (error) {
    return { state: 'UNAVAILABLE', available: false, detail: error instanceof Error ? error.message.slice(0, 200) : String(error) };
  }
}

controlMacSettingsRouter.get('/readiness', async (req, res, next) => {
  try {
    const tenantId = tenantOf(req, res);
    if (!tenantId) return;
    const platform = osPlatform();
    const [ghost, accessibility, mac, browser] = await Promise.all([
      probeGhostControl().catch((error) => ({ available: false, live: false, toolCount: 0, readTools: 0, committingTools: 0, pin: 'unpinned' as const, error: String(error) })),
      platform === 'darwin' ? new OsascriptMacBackend().available() : Promise.resolve({ ok: false, detail: 'unsupported_platform' }),
      providerState('mac', tenantId),
      providerState('browser', tenantId),
    ]);
    const foundation = getNativeControlFoundationStatus();
    const cap = (id: string) => foundation.capabilities.find((c) => c.id === id);
    res.json({
      ok: true,
      data: {
        tenantId, platform,
        providers: { mac, browser },
        ghost: { configured: ghost.available, live: ghost.live, toolCount: ghost.toolCount, pin: ghost.pin, error: ghost.error ?? null },
        accessibility: { effective: accessibility.ok, detail: accessibility.detail },
        ocr: { state: cap('optical_text_recall')?.state ?? 'UNSUPPORTED', reason: cap('optical_text_recall')?.reason ?? '' },
        screenCapture: { state: cap('screen_capture')?.state ?? 'UNSUPPORTED' },
        needsTheMac: platform !== 'darwin'
          ? 'Live Mac control can only be proven on macOS with Accessibility, Automation and Screen Recording granted to Solomon.'
          : null,
      },
    });
  } catch (error) { next(error); }
});

controlMacSettingsRouter.get('/settings', (req, res) => {
  const tenantId = tenantOf(req, res);
  if (!tenantId) return;
  const s = getMacSettings(tenantId);
  res.json({ ok: true, data: { ...s, legacyEnv: legacyMacEnv() } });
});

controlMacSettingsRouter.post('/settings', (req, res) => {
  const tenantId = tenantOf(req, res);
  if (!tenantId) return;
  const userId = userOf(res);
  const gate = requireOperatorTyped(req, { tenantId, userId });
  if (!gate.ok) return res.status(gate.status).json({ ok: false, error: gate.error });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: { macEnabled?: boolean; browserEnabled?: boolean } = {};
  for (const key of ['macEnabled', 'browserEnabled'] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') return res.status(400).json({ ok: false, error: 'invalid_settings', reason: `${key} must be true or false.` });
    patch[key] = body[key] as boolean;
  }
  if (!Object.keys(patch).length) return res.status(400).json({ ok: false, error: 'invalid_settings', reason: 'Send macEnabled and/or browserEnabled.' });
  let settings;
  try { settings = setMacSettings(tenantId, patch, gate.principal.userId || userId); }
  catch { return res.status(503).json({ ok: false, error: 'settings_unavailable', reason: 'The settings could not be recorded, so nothing changed.' }); }
  getControlService<ToolCatalog>(CS_KEYS.catalog)?.invalidate(tenantId);
  getControlService<ControlEventBus>(CS_KEYS.events)?.publish({ type: 'catalog.changed', tenantId, at: new Date().toISOString(), data: { providers: ['mac', 'browser'], ...patch } });
  return res.json({ ok: true, data: { ...settings, legacyEnv: legacyMacEnv() } });
});
