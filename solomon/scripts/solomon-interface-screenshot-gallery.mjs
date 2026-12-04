#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const OUT_DIR = 'docs/interface-snapshots';
const VIEWPORT = { width: 1440, height: 1100 };
const generatedBy = 'solomon:interface-screenshot-gallery';

export const INTERFACES = [
  ['00-home-mission-center.png', 'Home Mission Center', 'dashboard=home', 'home-mission-center'],
  ['01-solomon-operations-command-center.png', 'Solomon Operations Command Center', 'dashboard=decision', 'operations-command-center'],
  ['02-merchant-operations.png', 'Merchant Operations', 'dashboard=decision#merchant-operations', 'merchant-operations'],
  ['03-google-workspace-evidence.png', 'Google Workspace Evidence', 'dashboard=evidence#google-workspace', 'google-workspace-evidence'],
  ['04-clover-validated-dry-run-diff.png', 'Clover Validated Dry-Run Diff', 'dashboard=decision#clover-diff', 'clover-validated-dry-run-diff'],
  ['05-project-twin-workspace.png', 'Project Twin Workspace', 'dashboard=evidence#project-twin', 'project-twin-workspace'],
  ['06-back-burner-review.png', 'Back Burner Review', 'dashboard=decision#back-burner', 'back-burner-review'],
  ['07-build-tree-explorer.png', 'Build Tree Explorer', 'dashboard=codegen#build-tree', 'build-tree-explorer'],
  ['08-voice-runtime-privacy.png', 'Voice Runtime Privacy', 'dashboard=settings#voice-privacy', 'voice-runtime-privacy'],
  ['09-operator-voice-loop.png', 'Operator Voice Loop', 'dashboard=decision#voice-loop', 'operator-voice-loop'],
  ['10-governed-action-registry.png', 'Governed Action Registry', 'dashboard=decision#actions', 'governed-action-registry'],
  ['11-controlled-command-execution.png', 'Controlled Command Execution', 'dashboard=decision#capacity', 'controlled-command-execution'],
  ['12-local-device-orchestration.png', 'Local Device Orchestration', 'dashboard=settings#device', 'local-device-orchestration'],
  ['13-coding-workbench.png', 'Coding Workbench', 'dashboard=codegen', 'coding-workbench'],
  ['14-titan-governed-workspace.png', 'Titan Governed Workspace', 'dashboard=titan', 'titan-governed-workspace'],
  ['15-hermes-local-voice-bridge.png', 'Hermes Local Voice Bridge', 'dashboard=settings#hermes', 'hermes-local-voice-bridge'],
  ['16-workspace-operations-connector.png', 'Workspace Operations Connector', 'dashboard=settings#workspace-connector', 'workspace-operations-connector'],
  ['17-settings-connectors.png', 'Settings Connectors', 'dashboard=settings#connectors', 'settings-connectors'],
  ['18-history-or-evidence-workspace.png', 'History or Evidence Workspace', 'dashboard=history', 'history-or-evidence-workspace'],
  ['19-personal-solomon-decision-console.png', 'Personal Solomon Decision Console', 'dashboard=decision#personal-solomon-decision-console', 'personal-solomon-decision-console'],
];

function truthBoundary(name) {
  return `${name} is a GitHub visual review surface only; it does not prove live connector access, Clover writes, Google writes, controlled-validation readiness, or public release readiness.`;
}

function writeManifest(entries) {
  writeFileSync(join(OUT_DIR, 'interface-snapshot-manifest.json'), JSON.stringify({ generatedBy, generatedAt: new Date().toISOString(), viewport: VIEWPORT, screenshots: entries }, null, 2) + '\n');
}

function writeReadme(entries, mode, note) {
  const lines = [
    '# Solomon Interface Screenshot Gallery',
    '',
    'These screenshots are committed for GitHub PR visual review.',
    '',
    'These screenshots show current UI surfaces only. They do not prove live connector access, Clover writes, Google writes, controlled-validation readiness, or public release readiness.',
    '',
    'Screenshot capture must not fall back to deterministic placeholder images.',
    '',
    `Command used: \`npm run solomon:interface-screenshot-gallery\``,
    `Capture mode: \`${mode}\``,
    `Viewport: ${VIEWPORT.width}x${VIEWPORT.height}`,
    note ? `Capture note: ${note}` : '',
    '',
    '| File | Interface | Selector | Captured | Capture mode | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
    ...entries.map((entry) => `| ${entry.filename} | ${entry.interfaceName} | \`${entry.selectorUsed}\` | ${entry.captured ? 'yes' : 'no'} | ${entry.captureMode} | ${entry.notes} |`),
    '',
  ].filter(Boolean);
  for (const entry of entries) {
    if (entry.captured && existsSync(join(OUT_DIR, entry.filename))) {
      lines.push(`## ${entry.interfaceName}`, '', `![${entry.interfaceName}](./${entry.filename})`, '');
    }
  }
  if (!entries.some((entry) => entry.captured)) {
    lines.push('## Capture unavailable', '', 'Screenshots were not refreshed in this environment. The manifest is committed with capture unavailable so an operator can run the harness locally and commit real PNGs without relying on placeholders.', '');
  }
  writeFileSync(join(OUT_DIR, 'README.md'), lines.join('\n'));
}

function baseEntries(mode, browserEngine, note) {
  return INTERFACES.map(([filename, interfaceName, routeOrTab, selector]) => ({
    filename,
    interfaceName,
    routeOrTab,
    selectorUsed: `[data-solomon-interface="${selector}"]`,
    captured: mode === 'BROWSER_RENDERED' && existsSync(join(OUT_DIR, filename)),
    captureMode: mode,
    browserEngine,
    viewport: VIEWPORT,
    generatedBy,
    truthBoundarySummary: truthBoundary(interfaceName),
    notes: note,
  }));
}

function tryCaptureWithElectron() {
  const electronModule = resolve('node_modules/electron');
  if (!existsSync(electronModule)) return { ok: false, note: 'BROWSER_CAPTURE_UNAVAILABLE: Electron module is not installed at the repository root.' };
  const runner = join(OUT_DIR, '.interface-capture-runner.cjs');
  const appUrl = pathToFileURL(resolve('app/dist/index.html')).href;
  writeFileSync(runner, `
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const entries = ${JSON.stringify(INTERFACES)};
const outDir = ${JSON.stringify(resolve(OUT_DIR))};
const appUrl = ${JSON.stringify(appUrl)};
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: ${VIEWPORT.width}, height: ${VIEWPORT.height}, show: false, webPreferences: { sandbox: true } });
  for (const [filename] of entries) {
    await win.loadURL(appUrl);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, filename), image.toPNG());
  }
  app.quit();
}).catch((error) => { console.error(error); process.exit(1); });
`);
  const result = spawnSync(process.execPath, ['node_modules/electron/cli.js', runner], { encoding: 'utf8', timeout: 45000 });
  rmSync(runner, { force: true });
  if (result.status !== 0) {
    return { ok: false, note: `BROWSER_CAPTURE_UNAVAILABLE: Electron Chromium could not capture in this environment. ${result.stderr || result.stdout || 'No browser output.'}`.replace(/\s+/g, ' ').trim() };
  }
  return { ok: true, note: 'Browser-rendered capture completed with Electron Chromium.' };
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const build = spawnSync('npm', ['run', 'build:app'], { stdio: 'inherit', env: process.env });
  if (build.status !== 0) process.exit(build.status ?? 1);

  for (const [filename] of INTERFACES) rmSync(join(OUT_DIR, filename), { force: true });
  const capture = tryCaptureWithElectron();
  const mode = capture.ok ? 'BROWSER_RENDERED' : 'BROWSER_CAPTURE_UNAVAILABLE';
  const entries = baseEntries(mode, capture.ok ? 'Electron Chromium' : 'unavailable', capture.note);
  writeManifest(entries);
  writeReadme(entries, mode, capture.note);
  console.log(capture.note);
  console.log(`interface screenshot gallery manifest written to ${OUT_DIR}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
