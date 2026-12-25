// The app-window onboarding page: Enter Email → 6-digit code → Set password → Welcome.
export function onboardingPageHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kingmaker — Set up</title>
<style>
  :root { --bg:#070709; --card:#101014; --line:#2a2a31; --ink:#f2f2f4; --dim:#9a9aa3; --silver:#d7d7db; --err:#ff6b6b; --ok:#9ad7b0; }
  * { box-sizing:border-box; }
  html, body { margin:0; min-height:100%; background:var(--bg); color:var(--ink);
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",Helvetica,Arial,sans-serif; }
  body { display:flex; align-items:center; justify-content:center; padding:28px 16px; }
  .card { width:420px; max-width:100%; background:linear-gradient(180deg,#141418,#0d0d10); border:1px solid var(--line);
    border-radius:22px; padding:28px 26px 24px; box-shadow:0 20px 60px rgba(0,0,0,.45); }
  .brand { letter-spacing:3.4px; font-size:11px; font-weight:700; color:var(--silver); }
  h1 { font-size:26px; line-height:1.2; margin:12px 0 8px; font-weight:650; }
  p { margin:0 0 18px; color:var(--dim); font-size:14px; line-height:1.5; }
  label { display:block; font-size:12px; color:var(--silver); margin:0 0 6px; }
  input { width:100%; height:44px; border-radius:12px; border:1px solid #3a3a44; background:#0a0a0d; color:var(--ink);
    padding:0 12px; font-size:16px; outline:none; }
  input:focus { border-color:#c8c8d0; }
  .row { display:flex; gap:10px; margin-top:16px; }
  button { appearance:none; border:0; border-radius:12px; height:44px; padding:0 16px; font-size:15px; font-weight:600; cursor:pointer; }
  .primary { flex:1; background:#ececf0; color:#111; }
  .primary:disabled { opacity:.45; cursor:default; }
  .ghost { background:transparent; color:var(--silver); border:1px solid #3a3a44; }
  .status { min-height:20px; margin-top:14px; font-size:13px; color:var(--dim); }
  .status.err { color:var(--err); }
  .status.ok { color:var(--ok); }
  .steps { display:flex; gap:6px; margin:16px 0 18px; }
  .steps span { flex:1; height:3px; border-radius:99px; background:#2a2a31; }
  .steps span.on { background:#d7d7db; }
  .hidden { display:none; }
  .hint { font-size:12px; color:#7a7a84; margin-top:8px; }
</style>
</head>
<body>
  <main class="card" id="card">
    <div class="brand">KINGMAKER</div>
    <div class="steps" aria-hidden="true"><span id="s1" class="on"></span><span id="s2"></span><span id="s3"></span><span id="s4"></span></div>
    <section id="step-email">
      <h1>Enter your email</h1>
      <p>We’ll send a 6-digit code to confirm your email. You can use Kingmaker without this.</p>
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" placeholder="you@example.com">
      <div class="row"><button class="primary" id="sendCode">Send code</button></div>
    </section>
    <section id="step-code" class="hidden">
      <h1>Enter the 6-digit code</h1>
      <p id="codeLead">Check your email for the verification code. It expires in 10 minutes.</p>
      <label for="code">Verification code</label>
      <input id="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000">
      <div class="row">
        <button class="ghost" id="resend">Resend code</button>
        <button class="primary" id="verify">Verify</button>
      </div>
    </section>
    <section id="step-password" class="hidden">
      <h1>Set app password</h1>
      <p>Choose a password of at least 12 characters.</p>
      <label for="password">Password</label>
      <input id="password" type="password" autocomplete="new-password">
      <div class="hint">Minimum 12 characters.</div>
      <label for="confirm" style="margin-top:12px;">Confirm password</label>
      <input id="confirm" type="password" autocomplete="new-password">
      <div class="row"><button class="primary" id="savePassword">Save password</button></div>
    </section>
    <section id="step-login" class="hidden">
      <h1>Sign in</h1>
      <p>Enter the owner email and password for this Mac.</p>
      <label for="loginEmail">Email</label>
      <input id="loginEmail" type="email" autocomplete="username">
      <label for="loginPassword" style="margin-top:12px;">Password</label>
      <input id="loginPassword" type="password" autocomplete="current-password">
      <div class="row"><button class="primary" id="loginBtn">Sign in</button></div>
    </section>
    <section id="step-welcome" class="hidden">
      <h1>Welcome</h1>
      <p>Your password is set and your account is active. You’re signed in. A getting-started tutorial is on its way to your email.</p>
      <div class="row"><button class="primary" id="continueBtn">Continue to Kingmaker</button></div>
    </section>
    <div class="status" id="status" role="status"></div>
  </main>
<script>
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
let email = '';
let setupToken = '';
function show(step) {
  for (const id of ['step-email','step-code','step-password','step-login','step-welcome']) $(id).classList.add('hidden');
  $('step-' + step).classList.remove('hidden');
  const order = { email:1, code:2, password:3, login:3, welcome:4 };
  const n = order[step] || 1;
  for (let i = 1; i <= 4; i++) $('s'+i).classList.toggle('on', i <= n);
}
function setStatus(text, kind) {
  statusEl.textContent = text || '';
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
}
async function api(path, body) {
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type':'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const json = await res.json().catch(() => ({ ok:false, error:'BAD_RESPONSE' }));
  return { res, json };
}
function done() {
  try { window.webkit?.messageHandlers?.onboarding?.postMessage({ done:true }); } catch {}
  setStatus('Signed in. You can continue in the Kingmaker window.', 'ok');
}
async function refresh() {
  const { json } = await api('/api/onboarding/status');
  if (json.authenticated && json.complete) { show('welcome'); return; }
  if (json.complete) { show('login'); if (json.email) $('loginEmail').value = json.email; return; }
  if (json.step === 'password' && setupToken) { show('password'); return; }   // a page loaded again has lost it: a new code gives another
  if (json.step === 'code') { show('code'); email = json.email || email; return; }
  show('email');
}
$('sendCode').onclick = async () => {
  email = $('email').value.trim();
  setStatus('Sending code…');
  const { json } = await api('/api/onboarding/request-code', { email });
  if (!json.ok) { setStatus(json.message || json.error || 'Could not send the code.', 'err'); return; }
  $('codeLead').textContent = 'We sent a code to ' + email + '. It expires in 10 minutes.';
  show('code'); setStatus('Code sent.', 'ok');
};
$('resend').onclick = async () => {
  setStatus('Sending a new code…');
  const { json } = await api('/api/onboarding/request-code', { email: email || $('email').value.trim() });
  if (!json.ok) { setStatus(json.message || json.error || 'Could not resend.', 'err'); return; }
  setStatus('A new code is on its way.', 'ok');
};
$('verify').onclick = async () => {
  setStatus('Checking code…');
  const { json } = await api('/api/onboarding/verify-code', { email, code: $('code').value.trim() });
  if (!json.ok) { setStatus(json.message || json.error || 'That code did not match.', 'err'); return; }
  setupToken = json.setupToken;
  show('password'); setStatus('Code verified.', 'ok');
};
$('savePassword').onclick = async () => {
  const password = $('password').value;
  if (password !== $('confirm').value) { setStatus('The passwords do not match.', 'err'); return; }
  setStatus('Saving password…');
  const { json } = await api('/api/onboarding/set-password', { setupToken, password });
  if (!json.ok) { setStatus(json.message || json.error || 'Could not save the password.', 'err'); return; }
  show('welcome'); setStatus('Account active.', 'ok');
};
$('loginBtn').onclick = async () => {
  setStatus('Signing in…');
  const { json } = await api('/api/onboarding/login', { email: $('loginEmail').value.trim(), password: $('loginPassword').value });
  if (!json.ok) { setStatus(json.message || json.error || 'Sign-in failed.', 'err'); return; }
  show('welcome'); setStatus('Signed in.', 'ok');
};
$('continueBtn').onclick = done;
refresh().catch(() => setStatus('Could not reach Kingmaker onboarding.', 'err'));
</script>
</body>
</html>`;
}
