#!/usr/bin/env tsx
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function read(relativePath: string): string {
  return readFileSync(join(process.cwd(), '..', relativePath), 'utf8');
}

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CORE INPUT VALIDATION');
  console.log('============================================================\n');

  const corePromptInput = read('app/src/components/CorePromptInput.tsx');
  const chatConsole = read('app/src/components/ChatConsole.tsx');
  const fabricationConsole = read('app/src/components/FabricationConsole.tsx');
  const codegenConsole = read('app/src/components/CodegenConsole.tsx');
  const nodeConsole = read('app/src/components/NodeCapabilityConsole.tsx');

  const surfaces = [
    { name: 'chat', source: chatConsole, input: 'chat-query-input', submit: 'chat-evaluate', voice: 'chat-voice-input' },
    { name: 'fabrication', source: fabricationConsole, input: 'fabrication-query-input', submit: 'fabrication-submit', voice: 'fabrication-voice-input' },
    { name: 'codegen', source: codegenConsole, input: 'codegen-query-input', submit: 'codegen-submit', voice: 'codegen-voice-input' },
    { name: 'node', source: nodeConsole, input: 'node-query-input', submit: 'node-submit', voice: 'node-voice-input' },
  ];

  check(
    'CIN-01 all governed prompt surfaces reuse the shared core input component',
    surfaces.every((surface) => surface.source.includes("import CorePromptInput from './CorePromptInput';") && surface.source.includes('<CorePromptInput')),
    `surfaces=${surfaces.filter((surface) => surface.source.includes('<CorePromptInput')).map((surface) => surface.name).join(',')}`,
  );

  check(
    'CIN-02 governed prompt surfaces expose distinct shared-input action hooks (input + submit + voice-launch context id)',
    surfaces.every((surface) =>
      surface.source.includes(`inputAction="${surface.input}"`)
      && surface.source.includes(`submitAction="${surface.submit}"`)
      // voiceAction is now the launch CONTEXT id carried to the voice dock (not a
      // per-surface recorder). It must still be distinct so the dock returns the
      // transcript to the right prompt context.
      && surface.source.includes(`voiceAction="${surface.voice}"`),
    ),
    surfaces.map((surface) => `${surface.name}:${surface.input}/${surface.submit}/${surface.voice}`).join(' | '),
  );

  check(
    'CIN-03 no governed prompt surface keeps its own textarea path after the shared-input migration',
    surfaces.every((surface) => !surface.source.includes('<textarea')),
    `textarea-free=${surfaces.filter((surface) => !surface.source.includes('<textarea')).map((surface) => surface.name).join(',')}`,
  );

  check(
    'CIN-04 shared input submits the visible textarea value through the one governed onSubmit',
    corePromptInput.includes('submitWith(value, promptOrigin)')
      && corePromptInput.includes('await onSubmit({ text, promptOrigin: origin })'),
    'visible-text submission flows through the single governed onSubmit path',
  );

  check(
    'CIN-05 Enter sends and Shift+Enter remains newline inside the one shared input model',
    corePromptInput.includes("if (event.key === 'Enter' && !event.shiftKey)")
      && corePromptInput.includes('event.preventDefault();')
      && !corePromptInput.includes("if (event.key === 'Enter' && event.shiftKey)"),
    'Enter intercepted only when Shift is not held',
  );

  // --- Behavioral voice-ownership assertions (replace the old source-marker
  // "…-voice-input" expectations). The prompt box is a LAUNCHER, never a capture
  // path: exactly one owner of capture/recorder/STT/transcript-review lives in
  // the dock, and the prompt delegates to it. ---

  check(
    'CIN-06 the prompt box constructs NO local recognizer / recorder / STT stream',
    !corePromptInput.includes('SpeechRecognition')
      && !corePromptInput.includes('webkitSpeechRecognition')
      && !corePromptInput.includes('MediaRecorder')
      && !corePromptInput.includes('getUserMedia')
      && !corePromptInput.includes('recognition.start')
      && !/new\s+SpeechCtor|new\s+Ctor\b/.test(corePromptInput),
    'no independent capture implementation in CorePromptInput',
  );

  check(
    'CIN-07 the mic affordance delegates to the canonical VoiceRuntimeController + dock',
    corePromptInput.includes("from '../dashboard/voice/voiceRuntimeController'")
      && corePromptInput.includes('requestVoiceCapture(')
      && corePromptInput.includes('data-voice-role="launcher"')
      && corePromptInput.includes('data-voice-delegates-to="solomon-voice-dock"'),
    'mic button dispatches voice.requestCapture to the single dock owner',
  );

  check(
    'CIN-08 the capture request preserves originating context (workspace, prompt target, return focus)',
    corePromptInput.includes('contextId: voiceAction')
      && corePromptInput.includes('workspace,')
      && corePromptInput.includes('promptTarget: inputAction')
      && corePromptInput.includes('returnFocus:')
      && corePromptInput.includes('onAccepted:'),
    'requestVoiceCapture carries workspace/promptTarget/returnFocus + accept callback',
  );

  check(
    'CIN-09 spoken transcript returns to the SAME governed submit as typed input',
    // Both the typed path and the returned voice transcript funnel through the
    // single submitWith → onSubmit call. onAccepted delivers with a 'voice' origin.
    corePromptInput.includes("submitWithRef.current(text, 'voice')")
      && (corePromptInput.match(/await onSubmit\(/g) || []).length === 1,
    'typed + spoken input converge on one governed onSubmit',
  );

  check(
    'CIN-10 the prompt box registers NO voice owner (capture authority stays with the dock)',
    !corePromptInput.includes('registerVoiceOwner'),
    'launcher never claims capture/recorder/narration/command-environment ownership',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  CORE INPUT: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
