// APPENDAGE REGISTRY (SOLOMON_APPS STEP 1) — additive, read-only description of the Ronin apps as governed
// capability appendages. It reads a per-app `appendage.json` (committed in each app dir) and validates it
// into an AppendageManifest. It does NOT invoke anything: STEP 2 (governed appInvoke over a loopback lane)
// is a deliberate governance-posture change gated on the operator, so nothing here can drive an app.
//
// Fail-closed: a missing manifest means the app is simply not an appendage (skipped); a present-but-invalid
// manifest is reported UNAVAILABLE with the reason, never silently registered. An appendage's transport MUST
// be loopback — these are local FastAPI services, and Solomon deliberately treats loopback as a privileged,
// separately-governed lane (never the public-fetch path).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface AppendageFunction {
  functionId: string;
  summary: string;
  method: string;
  path: string;
  mode: 'read' | 'write';
  risk: string;
  input: Record<string, string>;
  job?: { pollPath: string; terminalStates: string[]; artifacts: string[] };
  evidence: string[];
  notes?: string;
}

export interface AppendageManifest {
  schemaVersion: 'solomon-appendage-v1';
  id: string;
  name: string;
  category: string;
  tier: string;
  description: string;
  transport: { kind: string; baseUrlEnv: string; defaultBaseUrl: string; healthPath: string };
  auth: { type: string; secretRef: string; [k: string]: unknown };
  standalone: boolean;
  functions: AppendageFunction[];
}

export interface AppendageValidation { valid: boolean; blockers: string[]; warnings: string[]; }
export interface RegisteredAppendage { manifest: AppendageManifest; sourceDir: string; validation: AppendageValidation; }
export interface UnavailableAppendage { dir: string; reason: string; }

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Validate a parsed appendage.json into a manifest. Never throws — returns blockers instead. */
export function validateAppendageManifest(raw: unknown): { manifest?: AppendageManifest; validation: AppendageValidation } {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const m = (raw ?? {}) as Record<string, unknown>;

  if (m.schemaVersion !== 'solomon-appendage-v1') blockers.push(`schemaVersion must be 'solomon-appendage-v1' (got ${JSON.stringify(m.schemaVersion)})`);
  for (const key of ['id', 'name', 'category', 'tier', 'description'] as const) {
    if (!isNonEmptyString(m[key])) blockers.push(`${key} is required`);
  }
  const transport = (m.transport ?? {}) as Record<string, unknown>;
  if (!isNonEmptyString(transport.defaultBaseUrl)) blockers.push('transport.defaultBaseUrl is required');
  else if (!LOOPBACK.test(String(transport.defaultBaseUrl))) blockers.push('transport.defaultBaseUrl must be loopback — an appendage is a LOCAL app reached over the privileged loopback lane, never a public URL');
  if (!isNonEmptyString(transport.healthPath)) blockers.push('transport.healthPath is required (for the standalone capability check)');

  const auth = (m.auth ?? {}) as Record<string, unknown>;
  if (!isNonEmptyString(auth.secretRef)) blockers.push('auth.secretRef is required');
  else if (!String(auth.secretRef).startsWith('sealed:')) blockers.push("auth.secretRef must be a sealed reference (sealed:...) — Solomon never holds the app's session secret in plaintext");

  const fns = Array.isArray(m.functions) ? (m.functions as Array<Record<string, unknown>>) : [];
  if (!fns.length) blockers.push('functions[] must declare at least one capability');
  fns.forEach((f, i) => {
    for (const key of ['functionId', 'method', 'path'] as const) {
      if (!isNonEmptyString(f[key])) blockers.push(`functions[${i}].${key} is required`);
    }
    if (f.mode !== 'read' && f.mode !== 'write') blockers.push(`functions[${i}].mode must be 'read' or 'write'`);
    // A write function that isn't governed/confirmed is exactly what STEP 2's gate must never auto-run.
    if (f.mode === 'write' && !/GOVERNED|CONFIRM|UNSAFE/i.test(String(f.risk ?? ''))) {
      warnings.push(`functions[${i}] (${String(f.functionId)}) is a write but its risk is not marked GOVERNED/CONFIRMATION_REQUIRED — a write appendage call must be operator-confirmed`);
    }
  });

  const valid = blockers.length === 0;
  return { manifest: valid ? (m as unknown as AppendageManifest) : undefined, validation: { valid, blockers, warnings } };
}

/** Where the app directories live. Overridable for tests / alternate layouts. */
export function appendageAppsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_APPS_DIR ? resolve(env.SOLOMON_APPS_DIR) : resolve(process.cwd(), 'apps');
}

/**
 * Discover and validate the appendages under appsRoot. A subdir with a valid appendage.json is REGISTERED;
 * one with an unparseable/invalid manifest is UNAVAILABLE (with the reason); a subdir without appendage.json
 * is not an appendage and is skipped. Read-only; registers nothing external and invokes nothing.
 */
export function loadAppendages(appsRoot: string = appendageAppsRoot()): { registered: RegisteredAppendage[]; unavailable: UnavailableAppendage[] } {
  const registered: RegisteredAppendage[] = [];
  const unavailable: UnavailableAppendage[] = [];
  let dirs: string[];
  try { dirs = readdirSync(appsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); }
  catch { return { registered, unavailable }; } // no apps dir → no appendages (standalone-Solomon or packaged)

  for (const name of dirs.sort()) {
    const dir = join(appsRoot, name);
    const manifestPath = join(dir, 'appendage.json');
    if (!existsSync(manifestPath)) continue; // not an appendage
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); }
    catch (error) { unavailable.push({ dir, reason: `unparseable appendage.json: ${error instanceof Error ? error.message : 'parse error'}` }); continue; }
    const { manifest, validation } = validateAppendageManifest(raw);
    if (manifest) registered.push({ manifest, sourceDir: dir, validation });
    else unavailable.push({ dir, reason: `invalid manifest: ${validation.blockers.join('; ')}` });
  }
  return { registered, unavailable };
}
