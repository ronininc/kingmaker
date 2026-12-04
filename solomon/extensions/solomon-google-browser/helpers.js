// Fixed chat operations only. No model response is ever executed as a command.
function helperPage(brain, action, prompt) {
  const host = brain === 'claude' ? 'claude.ai' : 'chatgpt.com';
  if (location.hostname !== host) return { ok: false, reason: 'Sign-in or verification is required.' };
  const visible = el => el && el.getClientRects().length;
  const editor = document.querySelector(brain === 'claude' ? '[data-testid="chat-input"][contenteditable="true"]' : '#prompt-textarea');
  const account = document.querySelector(brain === 'claude' ? '[data-testid="user-menu-button"]' : '[data-testid="accounts-profile-button"]');
  if (!visible(editor) || !visible(account)) return { ok: false, reason: 'A signed-in chat composer could not be verified. Open the website and complete sign-in.' };
  if (action === 'prepare') {
    if (editor.innerText.trim() || editor.value?.trim()) return { ok: false, reason: 'The new chat composer is not empty; nothing was replaced.' };
    editor.focus();
    if (!document.execCommand('insertText', false, prompt)) return { ok: false, reason: 'The website did not accept text insertion.' };
    return { ok: true };
  }
  if (action === 'send') {
    const actual = (editor.innerText || editor.value || '').trim();
    if (actual !== prompt.trim()) return { ok: false, reason: 'The prepared prompt changed; it was not sent.' };
    const send = document.querySelector(brain === 'claude' ? '[data-testid="chat-input-send"]' : '[data-testid="send-button"]');
    if (!visible(send) || send.disabled) return { ok: false, reason: 'The website Send button is unavailable.' };
    send.click(); return { ok: true };
  }
  if (action === 'read') {
    const stopping = [...document.querySelectorAll('button')].some(el => visible(el) && /^(stop response|stop generating|stop streaming)$/i.test(el.getAttribute('aria-label') || ''));
    const replies = [...document.querySelectorAll(brain === 'claude' ? '[data-testid="assistant-message"], .font-claude-response' : '[data-message-author-role="assistant"]')].filter(visible);
    if (stopping || !replies.length) return { ok: false, waiting: true };
    const output = replies.at(-1).innerText.trim();
    if (!output) return { ok: false, waiting: true };
    if (output.length > 16000) return { ok: false, reason: 'The reply exceeded the bounded response size.' };
    return { ok: true, output, url: location.href };
  }
  return { ok: false, reason: 'Unsupported helper operation.' };
}
let helperBusy = false;
async function runBrowserHelper(job) {
  const { helpers = [] } = await chrome.storage.local.get('helpers');
  if (helperBusy || !['claude', 'openai'].includes(job?.brain) || !helpers.includes(job.brain) || typeof job.prompt !== 'string' || !job.prompt.trim() || job.prompt.length > 12000) return { ok: false, reason: 'Helper is disabled, busy, or the task is too large.' };
  helperBusy = true;
  let tab;
  const deadline = Date.now() + 80000;
  const host = job.brain === 'claude' ? 'claude.ai' : 'chatgpt.com';
  const execute = async action => {
    const current = await chrome.tabs.get(tab.id);
    if (current.url && new URL(current.url).origin !== `https://${host}`) return { ok: false, reason: 'The helper left its approved website. Complete sign-in directly.' };
    const result = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: helperPage, args: [job.brain, action, job.prompt] });
    return result[0]?.result || { ok: false, reason: 'Helper page could not be inspected.' };
  };
  try {
    tab = await chrome.tabs.create({ url: job.brain === 'claude' ? 'https://claude.ai/new' : 'https://chatgpt.com/', active: false });
    // Inspect the actual composer instead of waiting on all network resources.
    // A completed document load is not proof that a React composer hydrated.
    let prepared;
    const readyBy = Math.min(deadline, Date.now() + 45000);
    do {
      try { prepared = await execute('prepare'); }
      catch { prepared = {ok:false,reason:'A signed-in chat composer could not be verified yet.'}; }
      if (prepared.ok || !/composer could not be verified/.test(prepared.reason || '')) break;
      await new Promise(r => setTimeout(r, 750));
    } while (Date.now() < readyBy);
    if (!prepared.ok) return prepared;
    await new Promise(r => setTimeout(r, 400));
    const sent = await execute('send'); if (!sent.ok) return sent;
    const until = Math.min(deadline, Date.now() + 60000);
    let previous = '', stable = 0;
    while (Date.now() < until) {
      await new Promise(r => setTimeout(r, 1500));
      const reply = await execute('read');
      if (!reply.ok && !reply.waiting) return reply;
      if (reply.ok) {
        stable = reply.output === previous ? stable + 1 : 0; previous = reply.output;
        if (stable >= 2) return reply;
      } else { stable = 0; }
    }
    return { ok: false, reason: 'No complete reply before the deadline. Check the website for usage limits or a stalled response.' };
  } catch { return { ok: false, reason: 'Chrome helper connection failed. No reply was assumed.' }; }
  finally { helperBusy = false; if (tab?.id) await Promise.race([chrome.tabs.remove(tab.id).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]); }
}
