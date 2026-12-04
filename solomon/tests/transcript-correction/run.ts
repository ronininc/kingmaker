import assert from 'node:assert/strict';

// Deterministic voice-transcript correction (handoff §3): a general, curated layer that repairs
// high-confidence STT domain mishearings before routing, preserves the raw transcript, and NEVER
// silently rewrites a turn carrying a name/amount/address/recipient/destructive command.
async function main() {
  const { correctVoiceTranscript } = await import('../../server/src/runtime/transcript-correction.js');

  // ── The observed Kentucky case: "life feeds" → "live feeds" on the voice path ──────────────────
  const ky = correctVoiceTranscript('Show me life feeds in Kentucky.', 'voice');
  assert.equal(ky.corrected, 'Show me live feeds in Kentucky.', 'life feeds → live feeds on voice');
  assert.equal(ky.changed, true);
  assert.equal(ky.guarded, false);
  assert.equal(ky.raw, 'Show me life feeds in Kentucky.', 'raw transcript preserved verbatim');
  assert.deepEqual(ky.corrections, [{ from: 'life feeds', to: 'live feeds', rule: 'live-video-noun' }]);

  // ── The live-video-noun family, still narrow ───────────────────────────────────────────────────
  assert.equal(correctVoiceTranscript('open the life view of the port', 'voice').corrected, 'open the live view of the port');
  assert.equal(correctVoiceTranscript('life cameras near downtown', 'voice').corrected, 'live cameras near downtown');
  assert.equal(correctVoiceTranscript('watch the life stream', 'voice').corrected, 'watch the live stream');
  assert.equal(correctVoiceTranscript('show me the life footage', 'voice').corrected, 'show me the live footage');
  // Group case preserved even though the fix is lower-case "live".
  assert.equal(correctVoiceTranscript('LIFE FEEDS in Ohio', 'voice').corrected, 'live FEEDS in Ohio');

  // ── Typed input is authoritative — never rewritten ─────────────────────────────────────────────
  const typed = correctVoiceTranscript('Show me life feeds in Kentucky.', 'text');
  assert.equal(typed.changed, false, 'typed transcript is never corrected');
  assert.equal(typed.corrected, typed.raw);
  assert.equal(typed.guarded, false);

  // ── "life" that is NOT before a live-video noun stays untouched (no over-reach) ────────────────
  const literal = correctVoiceTranscript('what is the meaning of life', 'voice');
  assert.equal(literal.changed, false, 'ordinary "life" is left alone');
  assert.equal(literal.corrections.length, 0);

  // ── STRUCTURAL safety: the rule fixes only the video-noun phrase; an adjacent NAME (even one that
  //    contains "cam") is never rewritten, whether or not a guard fired. ─────────────────────────
  const named = correctVoiceTranscript('pull the life feed for Cameron', 'voice');
  assert.equal(named.corrected, 'pull the live feed for Cameron', 'name preserved; only life feed → live feed');

  // ── HARD GUARD: destructive / side-effecting / financial / comms commands pass RAW, unchanged ──
  const guards: Array<[string, string]> = [
    ['send the life feed link to the team', 'DESTRUCTIVE_OR_SIDE_EFFECT'],
    ['delete the life feed recording', 'DESTRUCTIVE_OR_SIDE_EFFECT'],
    ['email the life view to the owner', 'DESTRUCTIVE_OR_SIDE_EFFECT'],
    ['pay 50 dollars for the life feed subscription', 'DESTRUCTIVE_OR_SIDE_EFFECT'],
    ['transfer the life stream to storage', 'DESTRUCTIVE_OR_SIDE_EFFECT'],
    ['the life feed costs $200', 'AMOUNT'],
    ['drive the life cameras to 123 Main Street', 'ADDRESS'],
    ['open the life feed at 742 Evergreen Terrace', 'ADDRESS'],
    ['the life feed is at 85226', 'ADDRESS'],
    ['route the life feed to ops@example.com', 'RECIPIENT'],
    ['put the life feed on +1 602 555 0100', 'RECIPIENT'],
  ];
  for (const [text, reason] of guards) {
    const r = correctVoiceTranscript(text, 'voice');
    assert.equal(r.guarded, true, `guarded: ${text}`);
    assert.equal(r.guardReason, reason, `guard reason for: ${text}`);
    assert.equal(r.corrected, r.raw, `RAW passthrough (no silent rewrite): ${text}`);
    assert.equal(r.changed, false, `no change under guard: ${text}`);
    assert.equal(r.corrections.length, 0);
  }

  // ── Empty / whitespace → passthrough, never a change ───────────────────────────────────────────
  for (const empty of ['', '   ', undefined as unknown as string]) {
    const r = correctVoiceTranscript(empty, 'voice');
    assert.equal(r.changed, false);
    assert.equal(r.guarded, false);
  }

  // ── Determinism: same input → same output ──────────────────────────────────────────────────────
  assert.deepEqual(
    correctVoiceTranscript('life feeds and life views', 'voice'),
    correctVoiceTranscript('life feeds and life views', 'voice'),
  );
  assert.equal(correctVoiceTranscript('life feeds and life views', 'voice').corrected, 'live feeds and live views');

  console.log('transcript-correction: all assertions passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
