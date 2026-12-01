#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [app, previousPath, removalsPath] = process.argv.slice(2);
if (!app || !previousPath) throw Error('Usage: candidate-capability-inventory.mjs APP PREVIOUS_INVENTORY_OR_--initial [REMOVALS_JSON]');
const resources = join(app, 'Contents', 'Resources');
const swift = readFileSync(new URL('../app/Kingmaker.swift', import.meta.url), 'utf8');
const cli = readFileSync(join(resources, 'sol-ghost', 'lib', 'cli.mjs'), 'utf8');
const binary = readFileSync(join(app, 'Contents', 'MacOS', 'Kingmaker'));
const getHash = bytes => createHash('sha256').update(bytes).digest('hex');
const checks = [
  ['window.maximize-and-restore', 'control', swift, ['#selector(fillTapped)', 'beforeFill']],
  ['window.resize-and-restore', 'control', swift, ['.resizable', 'windowDidEndLiveResize', '"km.size"']],
  ['window.proportions', 'control', swift, ['#selector(showProportions)', '#selector(adjustProportions', '"km.navigationWidth"', '"km.outputWidth"']],
  ['sidebar.resize', 'control', swift, ['OutputDivider', 'resizeOutput(by:', '"km.outputWidth"']],
  ['sidebar.move', 'control', swift, ['#selector(moveOutputPane)', '"km.outputLeft"']],
  ['sidebar.collapse', 'control', swift, ['#selector(toggleOutputPane)', 'outputCollapsed']],
  ['sidebar.artifact-preview', 'behavior', swift, ['openChatArtifact', 'PDFDocument', 'AVPlayerView', 'outputHost.addSubview(content)']],
  ['chat.image-attachment-preview', 'behavior', swift, ['attachmentImagesPresent', 'chip.image = image', 'maxHeight: attached ?']],
  ['queue.duplicate-refusal', 'behavior', swift, ['queued.contains(where:', 'Duplicate discarded.']],
  ['queue.cancel', 'control', swift, ['#selector(cancelQueuedRequest', 'cancel-turn ']],
  ['k-browser.multi-window', 'control', swift, ['#selector(addBrowserWindow)', '#selector(closeBrowserWindow)', 'browserViews']],
  ['k-browser.restore', 'behavior', swift, ['restoreBrowserWindows()', 'WKWebsiteDataStore(forIdentifier:', '"km.browserWindows"']],
  ['k-browser.native-search', 'behavior', cli, ['kBrowserSearch:', 'kBrowserNewWindow:']],
  ['k-browser.seat-dispatch', 'behavior', cli, ['createOpenJevBrowserDock', 'routeBrowserTask(t, text)', 'kBrowserTask:', 'k-browser-reply']],
  ['k-browser.seat-reply-framing', 'behavior', cli, ['result.answer, { print: false, plain: true }']],
  ['routing.intent-journal', 'behavior', cli, ["log('request_intent'", 'classifyInbound']],
  ['routing.local-spanish-capabilities', 'behavior', cli, ["handler: 'local-capabilities'"]],
];
const capabilities = checks.map(([id, kind, source, anchors]) => ({
  id, kind, present: anchors.every(anchor => source.includes(anchor)),
}));
const decoder = join(resources, 'bin', 'video-decode');
const decoderPin = decoder + '.sha256';
if (existsSync(decoder) || existsSync(decoderPin)) {
  capabilities.push({
    id: 'acquisition.leashed-video-decode', kind: 'behavior',
    present: existsSync(decoder) && existsSync(decoderPin) &&
      getHash(readFileSync(decoder)) === readFileSync(decoderPin, 'utf8').trim() &&
      cli.includes('intakeDemonstration({ reference, runtimeHome: paths.runtimeHome,') &&
      cli.includes('state: paths.state, resources: paths.resources, resolverLauncher })') &&
      existsSync(join(resources, 'sol-ghost', 'lib', 'video-frame-decode.mjs')),
  });
}
const resolverPin = join(resources, 'bin', 'named-source-resolver-admission.json');
const resolver = join(resources, 'sol-ghost', 'lib', 'named-source-resolver.mjs');
if (existsSync(resolverPin) || existsSync(resolver)) {
  const admission = existsSync(resolverPin) ? JSON.parse(readFileSync(resolverPin, 'utf8')) : {};
  capabilities.push({ id: 'acquisition.named-source-resolver', kind: 'behavior',
    present: existsSync(resolver) && admission.verdict === 'pass' &&
      admission.sha256 === getHash(readFileSync(resolver)) });
}
const headscaleDir = join(resources, 'sol-ghost', 'vendor', 'headscale');
if (existsSync(headscaleDir)) {
  const pin = JSON.parse(readFileSync(join(headscaleDir, 'pin.json'), 'utf8'));
  const entry = pin.platforms['darwin-arm64'];
  const admission = JSON.parse(readFileSync(join(headscaleDir, 'admission.json'), 'utf8'));
  const scan = readFileSync(join(headscaleDir, 'armor-receipt.json'));
  capabilities.push({
    id: 'transport.headscale-darwin-arm64', kind: 'asset',
    name: 'Headscale', version: pin.version, sha256: entry.sha256,
    present: entry.file === 'headscale-darwin-arm64' &&
      getHash(readFileSync(join(headscaleDir, entry.file))) === entry.sha256 &&
      admission.sha256 === entry.sha256 && admission.scan.sha256 === getHash(scan) &&
      JSON.parse(scan).target_sha256 === entry.sha256,
  });
}
const attribution = join(resources, 'bin', 'kingmaker-resolver-owner');
if (existsSync(attribution)) {
  const signature = spawnSync('/usr/bin/codesign', ['--verify', '--strict',
    '-R=identifier "org.ronininc.kingmaker.resolver-owner" and certificate leaf = H"7C46AC00FB169434B0C74C10AFBA16D43FFC4716"', attribution]);
  capabilities.push({ id: 'resolver.window-socket-attribution', kind: 'asset',
    present: signature.status === 0, sha256: getHash(readFileSync(attribution)) });
}
const aeadDir = join(resources, 'sol-ghost', 'vendor', 'armor-crypto');
if (existsSync(aeadDir)) {
  const pin = JSON.parse(readFileSync(join(aeadDir, 'pin.json'), 'utf8'));
  const admission = JSON.parse(readFileSync(join(aeadDir, 'admission.json'), 'utf8'));
  const receipt = readFileSync(join(aeadDir, 'armor-receipt.json'));
  const binary = join(aeadDir, 'kingmaker-armor-aead');
  const signature = spawnSync('/usr/bin/codesign', ['--verify', '--strict',
    '-R=identifier "org.ronininc.kingmaker.armor-aead" and certificate leaf = H"7C46AC00FB169434B0C74C10AFBA16D43FFC4716"', binary]);
  capabilities.push({ id: 'crypto.armor-chacha20-poly1305-worker', kind: 'asset',
    sha256: pin.sha256, present: signature.status === 0 &&
      admission.decision === 'admitted' && admission.sha256 === pin.sha256 &&
      getHash(readFileSync(binary)) === pin.sha256 && getHash(receipt) === admission.scanSha256 &&
      JSON.parse(receipt).target_sha256 === pin.sha256 });
}
const mediaPolicy = join(resources, 'sol-ghost', 'lib', 'sentinel-media-policy.mjs');
if (existsSync(mediaPolicy)) {
  const directory = join(resources, 'sol-ghost', 'lib');
  const admission = JSON.parse(readFileSync(join(directory, 'sentinel-media-policy-admission.json'), 'utf8'));
  const scan = readFileSync(join(directory, 'sentinel-media-policy-armor.json'));
  capabilities.push({ id: 'resolver.sentinel-mp4-av1-structure', kind: 'behavior',
    present: admission.sha256 === getHash(readFileSync(mediaPolicy)) &&
      admission.scanSha256 === getHash(scan) && JSON.parse(scan).verdict === 'pass' &&
      JSON.parse(scan).target_sha256 === admission.sha256 });
}
const nwsRegistration = join(resources, 'sol-ghost', 'catalog', 'docks', 'nws-release-registration.json');
const nwsDock = join(resources, 'sol-ghost', 'lib', 'nws-dock.mjs');
if (existsSync(nwsRegistration) || (existsSync(nwsDock) && readFileSync(nwsDock, 'utf8').includes('readReleaseRegistration'))) {
  const registration = existsSync(nwsRegistration) ? readFileSync(nwsRegistration) : null;
  const dock = existsSync(nwsDock) ? readFileSync(nwsDock, 'utf8') : '';
  const parsed = registration ? JSON.parse(registration) : null;
  const verified = new Set(parsed?.verification?.actions?.filter(action => action.state === 'verified')
    .map(action => action.action) ?? []);
  capabilities.push({
    id: 'weather.nws-release-registration', kind: 'behavior', verifiedActions: verified.size,
    present: Boolean(registration && dock.includes(getHash(registration)) &&
      parsed?.schema === 'kingmaker.nws-local-share/1' && parsed?.declaration?.id === 'nws' &&
      verified.size > 0 && dock.includes('readReleaseRegistration')),
  });
}
const previous = previousPath === '--initial' ? null : JSON.parse(readFileSync(previousPath, 'utf8'));
if (previous && (previous.schema !== 'kingmaker.candidate-capabilities/1' || !Array.isArray(previous.capabilities))) {
  throw Error('Previous candidate inventory is invalid');
}
const decisions = removalsPath ? JSON.parse(readFileSync(removalsPath, 'utf8')) : {};
const current = new Set(capabilities.filter(item => item.present).map(item => item.id));
const before = new Set(previous?.capabilities.filter(item => item.present).map(item => item.id));
const removed = [...before].filter(id => !current.has(id)).map(id => ({
  id, reason: typeof decisions[id] === 'string' ? decisions[id].trim() || null : null,
}));
const unapproved = removed.filter(item => !item.reason).map(item => item.id);
const missing = capabilities.filter(item => !item.present && !removed.some(r => r.id === item.id && r.reason)).map(item => item.id);
const inventory = {
  schema: 'kingmaker.candidate-capabilities/1',
  evidence: 'Source and packaged entry-point anchors. Live behavior acceptance is separate.',
  executableSha256: getHash(binary),
  swiftSourceSha256: getHash(swift),
  packagedCliSha256: getHash(cli),
  capabilities,
  comparison: {
    previousExecutableSha256: previous?.executableSha256 ?? null,
    state: previous ? 'compared' : 'initial-baseline',
    added: [...current].filter(id => !before.has(id)),
    removed,
    unapproved,
    missing,
  },
};
writeFileSync(join(resources, 'candidate-capabilities.json'), JSON.stringify(inventory, null, 2) + '\n');
if (unapproved.length || missing.length) {
  console.error('Candidate capability regression: ' + [...new Set([...unapproved, ...missing])].join(', '));
  process.exitCode = 1;
} else {
  console.log(`Candidate capability inventory: ${current.size} present, ${removed.length} declared removals (${inventory.comparison.state}).`);
}
