import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Resolve repo paths relative to THIS test file, not cwd — run-all runs suites
// from a different working directory.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = (p: string) => path.join(REPO_ROOT, p);

const APP = repo('app/src/App.tsx');
const appSource = readFileSync(APP, 'utf8');

function exactlyOneShell() {
  // The one persistent shell is mounted exactly once.
  const foundationImports = (appSource.match(/import \{[^}]*SolomonDashboardFoundation[^}]*\} from/g) || []).length;
  assert.ok(foundationImports >= 1, 'App imports the single SolomonDashboardFoundation shell');
  const mounts = (appSource.match(/<SolomonDashboardFoundation/g) || []).length;
  assert.equal(mounts, 1, `exactly one <SolomonDashboardFoundation> mounts, found ${mounts}`);
  console.log(`  App mounts exactly one shell (SolomonDashboardFoundation x${mounts})`);
}

function retiredDuplicateChrome() {
  // The 2452-line orphan and the mock-preview holographic shell are retired.
  for (const dead of [
    'app/src/components/SolomonOSShell.tsx',
    'app/src/dashboard/components/SolomonOSShell.tsx',
    'app/src/dashboard/components/VoiceCommandDock.tsx',
  ]) {
    assert.ok(!existsSync(repo(dead)), `retired duplicate chrome must not exist: ${dead}`);
  }
  // App no longer imports or mounts the mock shell, nor keeps its toggle state.
  assert.ok(!/import \{[^}]*\bSolomonOSShell\b[^}]*\} from/.test(appSource), 'App must not import SolomonOSShell');
  assert.ok(!appSource.includes('<SolomonOSShell'), 'App must not mount SolomonOSShell');
  assert.ok(!appSource.includes('holographicOpen'), 'App must not keep the mock-preview toggle state');
  console.log('  retired: orphan shell, mock-preview holographic shell, VoiceCommandDock (one of the 4 voice surfaces)');
}

function oneVoiceDock() {
  // The ONE persistent voice+command dock is the global command composer,
  // tagged data-testid="solomon-voice-dock". It owns capture (via the shared
  // hook), transcript review, narration, and the command environment.
  const composer = readFileSync(repo('app/src/dashboard/components/GlobalSolomonCommandComposer.tsx'), 'utf8');
  assert.ok(composer.includes('data-testid="solomon-voice-dock"'), 'the one dock is the command composer tagged solomon-voice-dock');
  assert.ok(composer.includes('useSolomonVoiceCapture('), 'the one dock owns capture via the shared hook');

  // The retired parallel voice surfaces (floating panel, decision-mode runtime
  // panel, and the orphan SolomonVoiceDock component) must NOT be imported or
  // mounted anywhere — dead voice authorities must not linger, even behind an
  // import kept only for a stale architecture assertion.
  const appSrc = readFileSync(repo('app/src/App.tsx'), 'utf8');
  const dashboardContent = readFileSync(repo('app/src/dashboard/components/SolomonDashboardContent.tsx'), 'utf8');
  assert.ok(!/import[^\n]*SolomonVoicePanel/.test(appSrc), 'App must not import the retired SolomonVoicePanel');
  assert.ok(!/import[^\n]*SolomonVoiceDock\b/.test(appSrc), 'App must not import the orphan SolomonVoiceDock component');
  assert.ok(!appSrc.includes('<SolomonVoicePanel'), 'App must not mount SolomonVoicePanel');
  assert.ok(!/import[^\n]*SolomonVoiceRuntimePanel/.test(dashboardContent), 'Decision content must not import the retired SolomonVoiceRuntimePanel');
  assert.ok(!dashboardContent.includes('<SolomonVoiceRuntimePanel'), 'Decision content must not mount SolomonVoiceRuntimePanel');
  console.log('  one persistent voice dock (command composer, data-testid=solomon-voice-dock); retired parallel voice surfaces are not imported or mounted');
}

function runtimeMountCountEvidence() {
  // The screenshot harness records the DOM mount-count (one shell frame + one
  // nav, idle and after route changes; no mock-preview FAB or mock chrome). If a
  // recent run exists, assert it; otherwise note it is produced by the harness.
  const report = repo('.test-runtime/proofs/shell-screenshots/observed-states.json');
  if (!existsSync(report)) {
    console.log('  (runtime mount-count evidence produced by npm run solomon:shell-screenshots)');
    return;
  }
  const shell = JSON.parse(readFileSync(report, 'utf8')).shell;
  if (!shell) { console.log('  (no shell block in the latest harness report — re-run the harness)'); return; }
  assert.equal(shell.idleFrameCount, 1, 'DOM: exactly one shell frame at idle');
  assert.equal(shell.idleNavCount, 1, 'DOM: exactly one nav at idle');
  assert.equal(shell.afterRoutesFrameCount, 1, 'DOM: still one shell frame after route changes');
  assert.equal(shell.afterRoutesNavCount, 1, 'DOM: still one nav after route changes');
  assert.equal(shell.advancedPreviewFab, false, 'DOM: retired Advanced-preview FAB is absent');
  assert.equal(shell.holographicMockShell, false, 'DOM: mock holographic chrome is absent');
  // One central workspace, one right rail, one command environment.
  if (shell.workspaceCount !== undefined) {
    assert.equal(shell.workspaceCount, 1, 'DOM: exactly one central workspace surface');
    assert.equal(shell.rightRailCount, 1, 'DOM: exactly one right rail');
    assert.equal(shell.commandEnvCount, 1, 'DOM: exactly one command environment');
    // Deep-link / refresh persistence: still one shell + nav after a reload.
    assert.equal(shell.afterRefreshFrameCount, 1, 'DOM: one shell frame after refresh');
    assert.equal(shell.afterRefreshNavCount, 1, 'DOM: one nav after refresh');
    // Keyboard + focus + accessibility.
    assert.equal(shell.keyboardFocusTag, 'BUTTON', 'keyboard focus lands on a focusable nav button');
    assert.ok(shell.ariaLabelledCount >= 1 && shell.navButtonCount >= 1, 'aria-labelled regions + nav buttons present');
    console.log(`  DOM: 1 shell/nav/workspace/rail/command-env across routes + refresh; keyboard focus=${shell.keyboardFocusTag}; aria=${shell.ariaLabelledCount}`);
    // Exactly ONE primary voice dock (the command environment tagged
    // solomon-voice-dock). The floating panel, decision-mode runtime panel, and
    // the redundant evidence dock are retired; capture is guarded by the
    // register-once invariant on useSolomonVoiceCapture.
    if (shell.voiceCaptureSurfaces !== undefined) {
      assert.equal(shell.voiceCaptureSurfaces, 1, 'DOM: exactly one primary voice dock across routes');
      console.log(`  voice: exactly one voice dock (data-testid=solomon-voice-dock) across routes + refresh`);
    }
  }
}

function main() {
  exactlyOneShell();
  retiredDuplicateChrome();
  oneVoiceDock();
  runtimeMountCountEvidence();
  console.log('single-shell test passed');
}

try { main(); } catch (e) { console.error(e); process.exitCode = 1; }
