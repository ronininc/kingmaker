#!/usr/bin/env node
import { createHash } from 'node:crypto';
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
      cli.includes('intakeDemonstration({ reference, runtimeHome: paths.runtimeHome, resources: paths.resources })') &&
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
