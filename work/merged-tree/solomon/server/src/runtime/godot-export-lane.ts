// GODOT EXPORT LANE — turning a project into something a customer can buy.
//
// The render lane produces video. This produces the RUNNABLE ARTIFACT: a macOS,
// Windows, Linux or web build the customer downloads and owns.
//
// ── EXPORT TEMPLATES ARE A HARD PREREQUISITE ─────────────────────────────────
//
// Godot cannot export without templates matching its exact version — they are the
// engine binaries the game is packaged around, and they ship separately because
// they are about a gigabyte for all platforms. Checked on this machine: NOT
// installed. Godot 4.7.stable is present, the templates are not.
//
// That is a download, not a design problem, but it must be reported as a clear
// prerequisite rather than surfacing as a confusing export failure. This lane
// therefore checks first and names the exact version needed, because "export
// failed" would send someone debugging their project instead of installing a
// dependency.
//
// ── WHY EXPORT IS CHECKED SEPARATELY FROM RENDERING ──────────────────────────
//
// A project that renders video fine can still fail to export — different code
// path, different requirements. The render lane's success says nothing about
// whether a sellable build can be produced, so this never infers one from the
// other.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { homedir } from 'node:os';
import { resolveGodot } from './godot-render-lane.js';
import type { Platform, ReleaseArtifact } from './software-release-lane.js';
import { describeHeavyRefusal } from './heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';

/** Godot's export preset names, which must match its own platform strings. */
/**
 * Godot's own preset name and platform id, which differ — "Windows Desktop" is
 * the preset name, "Windows Desktop" the platform, and getting either wrong
 * produces an unhelpful error about a missing section.
 */
const PRESET_FOR: Record<Platform, { name: string; platform: string; extension: string; extra: string }> = {
  macos: {
    name: 'macOS', platform: 'macOS', extension: 'zip',
    // An unsigned, un-notarised build is fine for a direct download, but macOS
    // will warn the buyer on first launch. Declared here rather than discovered
    // by a customer.
    extra: [
      'application/bundle_identifier="org.ronininc.product"',
      'codesign/codesign=0',
      'notarization/notarization=0',
      'export/distribution_type=0',
    ].join('\n'),
  },
  windows: { name: 'Windows Desktop', platform: 'Windows Desktop', extension: 'exe', extra: '' },
  linux: { name: 'Linux', platform: 'Linux', extension: 'x86_64', extra: '' },
  web: { name: 'Web', platform: 'Web', extension: 'html', extra: '' },
};

export interface TemplateStatus {
  installed: boolean;
  godotVersion: string | null;
  templateDir: string;
  reason: string;
}

/**
 * Where Godot looks for its export templates on THIS OS (Godot's own editor-data locations):
 *   macOS   ~/Library/Application Support/Godot/export_templates
 *   Windows %APPDATA%\Godot\export_templates
 *   Linux   $XDG_DATA_HOME/godot/export_templates (default ~/.local/share/godot/export_templates)
 * It used to be the macOS path on every OS (and HOME-relative, which is unset on Windows), so the
 * lane reported templates missing on Linux/Windows even after the operator installed them.
 */
export function godotExportTemplateRoot(
  platformName: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || homedir(),
): string {
  if (platformName === 'darwin') return join(home, 'Library', 'Application Support', 'Godot', 'export_templates');
  if (platformName === 'win32') {
    const appData = String(env.APPDATA ?? '').trim() || win32Join(home, 'AppData', 'Roaming');
    return win32Join(appData, 'Godot', 'export_templates');
  }
  const dataHome = String(env.XDG_DATA_HOME ?? '').trim() || join(home, '.local', 'share');
  return join(dataHome, 'godot', 'export_templates');
}

const win32Join = win32.join;

function templateRoot(env: NodeJS.ProcessEnv = process.env): string {
  return godotExportTemplateRoot(process.platform, env);
}

async function godotVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(bin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.on('close', () => { clearTimeout(timer); resolve(out.trim().split('\n')[0]?.trim() || null); });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
  });
}

/**
 * Are export templates installed for THIS Godot? Version-exact by design: Godot
 * refuses templates from another build, and a near-miss produces an error that
 * reads like a project problem.
 */
export async function checkExportTemplates(env: NodeJS.ProcessEnv = process.env): Promise<TemplateStatus> {
  const bin = resolveGodot(env);
  const dir = templateRoot(env);
  if (!bin) {
    return { installed: false, godotVersion: null, templateDir: dir, reason: 'Godot itself was not found, so nothing can be exported.' };
  }
  const version = await godotVersion(bin);
  // Godot reports "4.7.stable.official.<hash>" and names the template folder
  // "4.7.stable" — the build metadata is not part of the directory name.
  //
  // Taking a fixed three segments was WRONG and the 4.7 -> 4.7.1 upgrade proved
  // it: "4.7.stable.official.x" gives "4.7.stable" correctly, but
  // "4.7.1.stable.official.x" gives "4.7.1" and loses the ".stable". The rule is
  // not a segment count, it is "everything before the build channel".
  const folder = String(version ?? '').replace(/\.(?:official|custom_build|mono)\b.*$/i, '').trim();
  const expected = join(dir, folder);

  if (!existsSync(dir)) {
    return {
      installed: false, godotVersion: version, templateDir: expected,
      reason: `Export templates are not installed. Godot ${version ?? 'unknown'} is present but cannot build a distributable without them. Install the templates for exactly this version — in the Godot editor, Editor > Manage Export Templates, or download the "export templates" archive for ${folder} from godotengine.org. They are roughly 1GB for all platforms.`,
    };
  }
  const present = readdirSync(dir).filter((e) => !e.startsWith('.'));
  if (!existsSync(expected)) {
    // Every not-installed path must carry the fix. An earlier version of this
    // branch reported the problem accurately and left the reader with nothing to
    // do about it, which is only marginally better than a silent failure.
    const found = present.length > 0
      ? `Installed versions: ${present.join(', ')}. Godot refuses templates from a different build, so the version must match exactly.`
      : `The template directory exists but is empty — Godot creates it on first run whether or not templates were downloaded, so an existing folder is not evidence of an install.`;
    return {
      installed: false, godotVersion: version, templateDir: expected,
      reason: `${found} Install templates for ${folder}: in the Godot editor use Editor > Manage Export Templates > Download and Install, or fetch the "export templates" archive for ${folder} from godotengine.org. Roughly 1GB for all platforms.`,
    };
  }
  // A directory can exist and still be useless. Godot ships one template file per
  // platform inside it; an empty or partial folder fails at export time with an
  // error that reads like a project fault.
  const files = readdirSync(expected).filter((e) => !e.startsWith('.'));
  if (files.length === 0) {
    return {
      installed: false, godotVersion: version, templateDir: expected,
      reason: `The ${folder} template folder exists but is empty, so no platform can be exported. Reinstall via Editor > Manage Export Templates, or download the export templates archive for ${folder} from godotengine.org.`,
    };
  }
  return { installed: true, godotVersion: version, templateDir: expected, reason: `Export templates for ${folder} are installed.` };
}

// ── Export ───────────────────────────────────────────────────────────────────

export interface ExportRequest {
  projectDir: string;
  outputDir: string;
  productName: string;
  platforms: Platform[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export type ExportResult =
  | { exported: true; artifacts: ReleaseArtifact[]; note: string }
  | { exported: false; code: 'NO_GODOT' | 'NO_TEMPLATES' | 'EXPORT_FAILED' | 'NO_ARTIFACT'; reason: string; artifacts: ReleaseArtifact[] };

/**
 * Write export presets. Godot needs these in the project before it will export,
 * and generating them means the operator never has to open the editor to sell a
 * build the runtime produced.
 */
export function writeExportPresets(projectDir: string, productName: string, platforms: Platform[]): void {
  const safe = productName.replace(/[^a-zA-Z0-9._-]/g, '-');
  const blocks = platforms.map((platform, index) => {
    const preset = PRESET_FOR[platform];
    // Godot reads these keys UNCONDITIONALLY and errors out if any is absent —
    // it has no defaults for them. A minimal-looking preset exports on some
    // platforms and fails on others, which is how macOS failed while Linux
    // succeeded from the same file.
    return `[preset.${index}]

name="${preset.name}"
platform="${preset.platform}"
runnable=true
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="${safe}.${preset.extension}"
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false
script_export_mode=2

[preset.${index}.options]

binary_format/embed_pck=true
${preset.extra}
`;
  }).join('\n');
  writeFileSync(join(projectDir, 'export_presets.cfg'), blocks, 'utf8');
}

/** Every file a web export writes, which together are the deliverable. */
function webSiblings(dir: string, base: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.startsWith(base)).sort().map((f) => join(dir, f));
  } catch {
    return [];
  }
}

function hashAll(files: string[]): string {
  const hash = createHash('sha256');
  for (const f of files.slice().sort()) if (existsSync(f)) hash.update(readFileSync(f));
  return hash.digest('hex');
}

function run(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    paceChild(child);
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    const timer = runningTimeout(child, timeoutMs, () => child.kill('SIGKILL'));
    child.on('close', (code) => { timer.clear(); resolve({ code, out }); });
    child.on('error', () => { timer.clear(); resolve({ code: -1, out }); });
  });
}

/**
 * Export the project to distributable builds. Reports a missing prerequisite as
 * a prerequisite, and hashes every artifact so a buyer can verify they received
 * what was sold.
 */
export async function exportProject(request: ExportRequest): Promise<ExportResult> {
  const env = request.env ?? process.env;
  const godot = resolveGodot(env);
  if (!godot) return { exported: false, code: 'NO_GODOT', reason: 'No Godot binary was found.', artifacts: [] };

  const templates = await checkExportTemplates(env);
  if (!templates.installed) {
    return { exported: false, code: 'NO_TEMPLATES', reason: templates.reason, artifacts: [] };
  }

  mkdirSync(request.outputDir, { recursive: true });
  writeExportPresets(request.projectDir, request.productName, request.platforms);

  const artifacts: ReleaseArtifact[] = [];
  const failures: string[] = [];
  for (const platform of request.platforms) {
    const preset = PRESET_FOR[platform];
    const safe = request.productName.replace(/[^a-zA-Z0-9._-]/g, '-');
    const output = join(request.outputDir, `${safe}.${preset.extension}`);
    // A headless Godot export is a GB-class spike: it arbitrates through the unified admission door, paced
    // (a busy Mac slows it, a full slot makes it wait; neither refuses it).
    const admitted = await runPacedHeavyJob(
      { kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender, owner: `godot-export:${platform}`, maxHoldMs: (request.timeoutMs ?? 600_000) + 60_000 },
      () => run(godot, ['--headless', '--path', request.projectDir, '--export-release', preset.name, output],
        request.projectDir, request.timeoutMs ?? 600_000),
    );
    if (!admitted.ok) {
      failures.push(`${platform}: not started — ${describeHeavyRefusal(admitted.refusal)}`);
      continue;
    }
    const result = admitted.value;

    if (result.code !== 0 || !existsSync(output)) {
      const godotSaid = result.out.split('\n').filter((l) => /error/i.test(l)).slice(0, 2).join(' ') || `exit ${result.code}`;
      // Godot reports macOS export validation failures as an unnamed
      // "configuration errors" in headless mode — only the editor's export
      // dialog lists the specific cause. Saying so beats echoing a message that
      // tells the reader nothing and sends them hunting in their project.
      const hint = platform === 'macos' && /configuration errors/i.test(result.out)
        ? ' Godot does not name macOS configuration errors in headless mode. Open the project in the Godot editor once (Project > Export > macOS) — the dialog lists the specific missing setting, and the corrected preset can then be reused headlessly.'
        : '';
      failures.push(`${platform}: ${godotSaid}${hint}`);
      continue;
    }
    // Web export writes SIBLING files — .js, .wasm, .pck, .png — beside the
    // .html, and the .html alone is a few KB. Measuring only that file reported
    // a 0MB "success" for a build whose actual payload is tens of megabytes,
    // which is the same confident-empty-artifact shape as the grey video.
    const siblings = platform === 'web' ? webSiblings(request.outputDir, safe) : [output];
    const bytes = siblings.reduce((total, f) => total + (existsSync(f) ? statSync(f).size : 0), 0);
    if (bytes === 0) { failures.push(`${platform}: produced a zero-byte file`); continue; }
    if (platform === 'web' && siblings.length < 3) {
      failures.push(`${platform}: only ${siblings.length} file(s) were written; a web export needs at least the html, the wasm and the pck.`);
      continue;
    }
    artifacts.push({
      platform, path: output, bytes,
      // Hashed so the buyer can check what they downloaded matches what was
      // sold. For web, every file in the bundle is hashed in path order, so the
      // hash covers the whole deliverable rather than its index page.
      sha256: hashAll(siblings),
    });
  }

  if (artifacts.length === 0) {
    return { exported: false, code: 'NO_ARTIFACT', reason: `No platform exported successfully. ${failures.join('; ')}`, artifacts: [] };
  }
  return {
    exported: true,
    artifacts,
    // Partial success is reported as partial, not rounded up to success — a
    // missing Windows build is something the operator needs to know before
    // listing the product for Windows.
    note: failures.length === 0
      ? `Exported ${artifacts.length} platform(s): ${artifacts.map((a) => a.platform).join(', ')}.`
      : `Exported ${artifacts.map((a) => a.platform).join(', ')}, but ${failures.length} platform(s) FAILED: ${failures.join('; ')}. Do not list the failed platforms for sale.`,
  };
}
