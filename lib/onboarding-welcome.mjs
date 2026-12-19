// Welcome email after the owner sets a password: confirmation, getting-started tutorial,
// embedded SVG diagrams, and CID PNG previews of the app window.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ONBOARDING_ASSET_DIR = join(ROOT, 'assets', 'onboarding');

export const WELCOME_SUBJECT = 'Welcome — thanks for setting your password';

export const TUTORIAL_SECTIONS = Object.freeze([
  { id: 'open', title: 'Open the Kingmaker window', body: 'Click the Ronin Inc logo in the menu bar, or say your wake word. The app window is where you type, talk, and review what Kingmaker proposes.' },
  { id: 'ask', title: 'Ask for one real thing', body: 'Type or say a single request, such as a note, a file search, or a first draft. Kingmaker works on this Mac with local models first.' },
  { id: 'approve', title: 'Approve anything that leaves the Mac', body: 'Sending, spending, installing, or changing a record waits for your word. Reply yes or no in the window. A job from another program can only propose.' },
  { id: 'permissions', title: 'Turn on the permissions you want', body: 'Microphone, Accessibility, and Screen Recording stay off until you grant them in macOS. Kingmaker never turns them on by itself.' },
  { id: 'tour', title: 'Take the first-run tour', body: 'The window can walk you through access, the wake word, and a first request. Ask for the tour again from the logo menu whenever you want it.' },
]);

function asset(name) {
  return readFileSync(join(ONBOARDING_ASSET_DIR, name));
}

export function welcomeAttachments() {
  return [
    { filename: 'architecture.svg', cid: 'km-architecture', contentType: 'image/svg+xml', content: asset('architecture.svg') },
    { filename: 'setup-flow.svg', cid: 'km-setup-flow', contentType: 'image/svg+xml', content: asset('setup-flow.svg') },
    { filename: 'app-window.png', cid: 'km-app-window', contentType: 'image/png', content: asset('app-window.png') },
    { filename: 'onboarding-email.png', cid: 'km-onboarding-email', contentType: 'image/png', content: asset('onboarding-email.png') },
    { filename: 'approval-gates.png', cid: 'km-approval-gates', contentType: 'image/png', content: asset('approval-gates.png') },
  ];
}

export function buildWelcomeEmail({ email } = {}) {
  const who = String(email || 'there');
  const text = [
    'Welcome — thanks for setting your password',
    '',
    `Your Kingmaker account (${who}) is active. Your password is set, and this Mac is signed in.`,
    '',
    'Getting Started Tutorial',
    ...TUTORIAL_SECTIONS.map((s, i) => `${i + 1}. ${s.title}\n${s.body}`),
    '',
    'How Kingmaker works: Local App → Governed Execution → Approval Gates.',
    'Setup flow: Enter email → 6-digit code → Set password → Welcome.',
    '',
    'Open the Kingmaker window to continue.',
  ].join('\n');

  const steps = TUTORIAL_SECTIONS.map((s, i) => `
      <tr>
        <td style="padding:14px 0;border-bottom:1px solid #2a2a30;vertical-align:top;width:36px;color:#d7d7db;font:600 15px/1.4 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">${i + 1}</td>
        <td style="padding:14px 0;border-bottom:1px solid #2a2a30;">
          <div style="color:#f2f2f4;font:600 16px/1.4 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">${s.title}</div>
          <div style="color:#a0a0a8;font:400 14px/1.55 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;margin-top:4px;">${s.body}</div>
        </td>
      </tr>`).join('');

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${WELCOME_SUBJECT}</title></head>
<body style="margin:0;background:#050506;color:#d7d7db;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#050506;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;background:#0b0b0d;border:1px solid #2a2a30;border-radius:18px;overflow:hidden;">
        <tr><td style="padding:28px 32px 8px;color:#f2f2f4;font:700 13px/1 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;letter-spacing:3px;">KINGMAKER</td></tr>
        <tr><td style="padding:8px 32px 0;color:#f2f2f4;font:700 26px/1.25 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Welcome — thanks for setting your password</td></tr>
        <tr><td style="padding:14px 32px 8px;color:#c8c8d0;font:400 15px/1.6 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">
          Your password is set and your account is active. You are signed in on this Mac as ${escapeHtml(who)}.
        </td></tr>
        <tr><td style="padding:18px 32px 6px;color:#f2f2f4;font:700 18px/1.3 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Getting Started Tutorial</td></tr>
        <tr><td style="padding:0 32px 8px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${steps}</table>
        </td></tr>
        <tr><td style="padding:22px 32px 8px;color:#f2f2f4;font:700 18px/1.3 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">How Kingmaker works</td></tr>
        <tr><td style="padding:8px 32px;"><img src="cid:km-architecture" alt="Local App to Governed Execution to Approval Gates" width="576" style="display:block;width:100%;max-width:576px;border:0;border-radius:12px;"></td></tr>
        <tr><td style="padding:18px 32px 8px;color:#f2f2f4;font:700 18px/1.3 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Setup flow</td></tr>
        <tr><td style="padding:8px 32px;"><img src="cid:km-setup-flow" alt="Enter email, 6-digit code, set password, welcome" width="576" style="display:block;width:100%;max-width:576px;border:0;border-radius:12px;"></td></tr>
        <tr><td style="padding:18px 32px 8px;color:#f2f2f4;font:700 18px/1.3 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">The app window</td></tr>
        <tr><td style="padding:8px 32px;"><img src="cid:km-app-window" alt="Kingmaker app window preview" width="576" style="display:block;width:100%;max-width:576px;border:0;border-radius:12px;"></td></tr>
        <tr><td style="padding:8px 32px;"><img src="cid:km-onboarding-email" alt="Onboarding email step preview" width="576" style="display:block;width:100%;max-width:576px;border:0;border-radius:12px;"></td></tr>
        <tr><td style="padding:8px 32px 24px;"><img src="cid:km-approval-gates" alt="Approval gates preview" width="576" style="display:block;width:100%;max-width:576px;border:0;border-radius:12px;"></td></tr>
        <tr><td style="padding:0 32px 28px;color:#8a8a92;font:400 12px/1.5 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Kingmaker stays on your machine. Approvals are your word.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject: WELCOME_SUBJECT, text, html, attachments: welcomeAttachments() };
}

export function buildVerificationEmail({ email, code }) {
  const subject = 'Your Kingmaker verification code';
  const text = [
    'Your Kingmaker verification code',
    '',
    `Use this 6-digit code to continue setting up ${email}:`,
    '',
    String(code),
    '',
    'The code expires in 10 minutes. If you did not ask for it, you can ignore this email.',
  ].join('\n');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${subject}</title></head>
<body style="margin:0;background:#050506;color:#d7d7db;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#050506;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="480" cellspacing="0" cellpadding="0" style="max-width:480px;background:#0b0b0d;border:1px solid #2a2a30;border-radius:18px;">
        <tr><td style="padding:28px 32px 8px;color:#f2f2f4;font:700 13px/1 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;letter-spacing:3px;">KINGMAKER</td></tr>
        <tr><td style="padding:8px 32px;color:#f2f2f4;font:700 22px/1.3 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Your verification code</td></tr>
        <tr><td style="padding:8px 32px;color:#c8c8d0;font:400 15px/1.6 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Enter this code in the Kingmaker window to continue.</td></tr>
        <tr><td style="padding:18px 32px;color:#f2f2f4;font:700 36px/1 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;letter-spacing:8px;">${escapeHtml(String(code))}</td></tr>
        <tr><td style="padding:0 32px 28px;color:#8a8a92;font:400 13px/1.5 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">Expires in 10 minutes. If you did not request this, ignore the email.</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { subject, text, html, attachments: [] };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
