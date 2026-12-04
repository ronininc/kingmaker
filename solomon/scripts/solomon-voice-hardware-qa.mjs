import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'voice-hardware-qa-report.json');
const requiredConfirmation = 'I_VERIFIED_SOLOMON_VOICE_HARDWARE_QA';

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const [key, ...rest] = arg.slice(2).split('=');
    args[key] = rest.length > 0 ? rest.join('=') : 'true';
  }
  return args;
}

function passed(value) {
  return String(value || '').trim().toLowerCase() === 'pass';
}

function writeReport(report) {
  fs.mkdirSync(proofDir, { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

const args = parseArgs(process.argv.slice(2));
const attestationRequested = args['attest-manual-pass'] === 'true';
let typedConfirmation = args.confirmation ?? process.env.SOLOMON_VOICE_QA_CONFIRMATION ?? '';
if (attestationRequested && !typedConfirmation && process.stdin.isTTY) {
  const rl = readline.createInterface({ input, output });
  typedConfirmation = await rl.question(`Type ${requiredConfirmation} to attest voice hardware QA: `);
  rl.close();
}
if (attestationRequested && !typedConfirmation && !process.stdin.isTTY) {
  typedConfirmation = await new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data.trim()));
    process.stdin.resume();
  });
}
const attestationAccepted = attestationRequested && typedConfirmation.trim() === requiredConfirmation;
const checks = [
  {
    id: 'wakePhraseConfigured',
    label: 'Configured wake phrase is visible in the packaged voice panel.',
    passed: attestationAccepted || passed(args['wake-phrase-configured']),
    evidence: args['wake-phrase-evidence'] ?? (attestationAccepted ? 'operator attested configured wake phrase visibility' : null),
  },
  {
    id: 'wakeActivationNoClick',
    label: 'Configured wake command activates Solomon without clicking Listen.',
    passed: attestationAccepted || passed(args['wake-activation']),
    evidence: args['wake-activation-evidence'] ?? (attestationAccepted ? 'operator attested wake command activation without click' : null),
  },
  {
    id: 'wakeListeningState',
    label: 'After wake activation, visible state changes to listening/request capture.',
    passed: attestationAccepted || passed(args['wake-listening-state']),
    evidence: args['wake-listening-state-evidence'] ?? (attestationAccepted ? 'operator attested visible wake/listening state' : null),
  },
  {
    id: 'microphonePermission',
    label: 'Microphone permission prompt appears and can be allowed.',
    passed: attestationAccepted || passed(args['microphone-permission']),
    evidence: args['microphone-permission-evidence'] ?? (attestationAccepted ? 'operator attested microphone permission path' : null),
  },
  {
    id: 'speechTranscription',
    label: 'Speech transcription captures a spoken test phrase correctly.',
    passed: attestationAccepted || passed(args['speech-transcription']),
    evidence: args['speech-transcription-evidence'] ?? (attestationAccepted ? 'operator attested transcription path' : null),
  },
  {
    id: 'voiceTextFallback',
    label: 'Text fallback remains available when speech APIs are unavailable or denied.',
    passed: attestationAccepted || passed(args['voice-text-fallback']),
    evidence: args['voice-text-fallback-evidence'] ?? (attestationAccepted ? 'operator attested text fallback path' : null),
  },
  {
    id: 'speechOutput',
    label: 'Speech output path works when speechSynthesis is available, or is truthfully reported unavailable.',
    passed: attestationAccepted || passed(args['speech-output']),
    evidence: args['speech-output-evidence'] ?? (attestationAccepted ? 'operator attested speech output or truthful unavailable state' : null),
  },
  {
    id: 'conversationSavedToHistory',
    label: 'Voice/text conversation turn is saved to governed history.',
    passed: attestationAccepted || passed(args['conversation-saved']),
    evidence: args['conversation-id'] ?? args['conversation-saved-evidence'] ?? (attestationAccepted ? 'operator attested saved governed conversation/session history turn' : null),
  },
  {
    id: 'governanceMetadata',
    label: 'Saved turn includes governance metadata.',
    passed: attestationAccepted || passed(args['governance-metadata']),
    evidence: args['governance-metadata-evidence'] ?? (attestationAccepted ? 'operator attested governance metadata on saved turn' : null),
  },
  {
    id: 'runtimeTruth',
    label: 'LOCAL_ONLY/ONLINE status is truthful in the voice panel.',
    passed: attestationAccepted || passed(args['runtime-truth']),
    evidence: args['runtime-truth-evidence'] ?? (attestationAccepted ? 'operator attested truthful runtime status in voice panel' : null),
  },
  {
    id: 'wakeGovernedEvaluation',
    label: 'Wake-captured non-destructive request automatically routes through governed evaluation.',
    passed: attestationAccepted || passed(args['wake-governed-evaluation']),
    evidence: args['wake-governed-evaluation-evidence'] ?? (attestationAccepted ? 'operator attested wake transcript -> governed evaluation -> evidence display' : null),
  },
];

const blockers = checks.filter((check) => !check.passed).map((check) => check.id);
const report = {
  status: blockers.length === 0 ? 'VOICE_MANUAL_QA_PASS' : 'VOICE_HARDWARE_QA_MANUAL_REQUIRED',
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  reportPath,
  operator: args.operator ?? null,
  attestationRequested,
  attestationAccepted,
  requiredConfirmation,
  doctrine: 'Hardware microphone, wake command, and speech synthesis QA requires operator-observed browser/OS permission proof. This script records manual evidence and refuses to mark pass without explicit pass flags or the exact operator attestation confirmation. Voice PASS is not valid unless the configured wake command activates the flow without primary click activation.',
  requiredCommandForPass: `npm run solomon:voice-hardware-qa -- --attest-manual-pass --confirmation=${requiredConfirmation}`,
  manualSteps: [
    'Open the packaged Solomon app.',
    'Open the Solomon voice panel.',
    'Confirm the configured wake command is visible. Default is "Hey Solomon" unless changed by the operator.',
    'Confirm the Solomon logo is visible and pulses while listening, processing, or responding.',
    'Do not click Listen for the primary test. Say the configured wake command.',
    'Confirm Solomon visibly changes to wake detected/listening/request capture state.',
    'After wake activates, speak: "What is the stock market doing this week?"',
    'Confirm transcription appears accurately or record TRANSCRIPTION_FAILED.',
    'Confirm safe non-destructive voice research begins automatically through the governed evaluation path.',
    'Confirm native internet retrieval, evidence workspace display, Truth Envelope, and audit metadata appear.',
    'Confirm a Solomon spoken/text response appears.',
    'Confirm speech output works when speechSynthesis is available, or that the panel truthfully reports unavailable output.',
    'Click Listen only as manual microphone fallback after the wake-command test has been recorded.',
    'Disable or deny microphone permission and confirm the text fallback is usable.',
    'Submit one fallback turn and verify the conversation is saved in History or the governance conversation endpoint.',
    'Open the saved turn and confirm governance metadata, confidence/change-mind fields, runtime status, and audit/session trace are present.',
    `Only then attest with: ${requiredConfirmation}.`,
  ],
  checks,
  blockers,
};

writeReport(report);

if (report.status === 'VOICE_MANUAL_QA_PASS') {
  console.log(`VOICE_MANUAL_QA_PASS: ${reportPath}`);
} else {
  console.log(`VOICE_HARDWARE_QA_MANUAL_REQUIRED: ${blockers.join(', ')}`);
  if (args['require-pass'] === 'true') process.exit(1);
}
