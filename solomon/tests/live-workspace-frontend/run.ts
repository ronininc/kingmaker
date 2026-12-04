import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const component = readFileSync('app/src/components/LiveWorkspaceRuntime.tsx', 'utf8');
const styles = readFileSync('app/src/styles.css', 'utf8');

// SSE transport: the authed fetch reader (an EventSource cannot send the session bearer; see
// app/src/dashboard/authedEventStream.ts and tests/login-mode-feeds LMF-06/07).
assert.ok(/openAuthedEventStream\(`\/api\/runtime\/sessions\/\$\{encodeURIComponent\(sessionId\)\}\/workspace-stream\?tenantId=/.test(component) && component.includes("addEventListener('workspace_event'") && component.includes("addEventListener('snapshot'"), 'SSE transport must be wired');
assert.ok(!/new\s+EventSource\s*\(/.test(component), 'the workspace stream carries the session bearer (no plain EventSource)');
assert.ok(component.includes('workspace-events?tenantId'), 'polling fallback must be wired');
assert.ok(component.includes('live-workspace?tenantId'), 'recovery snapshot endpoint must be wired');
assert.ok(component.includes('setActiveSequence'), 'timeline replay/scrub state must be available');
assert.ok(component.includes("PaneMode = 'docked' | 'split' | 'floating' | 'maximized'"), 'window manager modes must exist');
assert.ok(component.includes('active_anchor_id') && component.includes('live-workspace__highlight'), 'anchor synchronization UI must exist');
assert.ok(component.includes('graph_updates') && component.includes('live-workspace__graph'), 'graph visualization state must be rendered');
assert.ok(component.includes('Search twins, graph, evidence, repair, capacity, timeline'), 'workspace search must span operational surfaces');
// (The retired SolomonVoicePanel no longer hosts the live workspace; the
// LiveWorkspaceRuntime component itself remains the validated surface above.)
assert.ok(styles.includes('.live-workspace__statusbar') && styles.includes('.live-workspace__pane--maximized') && styles.includes('.live-workspace__event--anchor_highlighted'), 'production workspace styles must cover status, panes, and highlighting');
console.log('live workspace frontend validation passed');
