const account = document.getElementById('account');
const status = document.getElementById('status');
const connect = document.getElementById('connect');
const helperBoxes = ['claude', 'openai'].map(id => document.getElementById(id));
const disconnect = document.getElementById('disconnect');
if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.storage?.local) {
  account.disabled = connect.disabled = disconnect.disabled = true;
  helperBoxes.forEach(box => { box.disabled = true; });
  status.textContent = 'This is a regular file tab, not the installed extension. In Chrome → Extensions → Manage Extensions, enable Developer mode, choose Load unpacked, and select the Solomon Chrome Connector FOLDER (not popup.html). Then click Chrome’s puzzle-piece icon → Solomon Chrome Connector to connect.';
} else {
  const showStatus = value => {
    if (!value.account) { status.textContent = 'Disconnected.'; return; }
    const state = value.nativeStatus;
    status.textContent = (state?.connected && Date.now() - state.at < 10000
      ? 'Connected directly to Solomon. You can close the localhost Chrome tab. Ask Solomon to summarize your Google Workspace.'
      : state?.reason || 'Account saved. Click Connect to check the desktop bridge.') + (value.updateNotice ? ` ${value.updateNotice}` : '');
  };
  chrome.storage.local.get(['account', 'nativeStatus', 'helpers', 'updateNotice']).then(value => {
    account.value = value.account || '';
    helperBoxes.forEach(box => { box.checked = (value.helpers || []).includes(box.id); });
    showStatus(value);
  }).catch(() => { status.textContent = 'Chrome could not read the extension settings. Reopen this popup from the puzzle-piece menu.'; });
  chrome.storage.onChanged.addListener(() => {
    void chrome.storage.local.get(['account', 'nativeStatus', 'updateNotice']).then(showStatus);
  });
  connect.onclick = async () => {
    if (!account.validity.valid || !account.value.trim()) { status.textContent = 'Enter the Google account email.'; return; }
    try {
      await chrome.storage.local.set({ account: account.value.trim().toLowerCase(), helpers: helperBoxes.filter(box => box.checked).map(box => box.id) });
      status.textContent = 'Connecting to Solomon…';
      await chrome.runtime.sendMessage({ kind: 'connect' });
    } catch { status.textContent = 'Chrome could not save the account. Reopen this popup from the puzzle-piece menu and try again.'; }
  };
  disconnect.onclick = async () => {
    try { await chrome.storage.local.remove('account'); await chrome.runtime.sendMessage({ kind: 'disconnect' }); status.textContent = 'Disconnected.'; }
    catch { status.textContent = 'Chrome could not disconnect. Disable the extension in Manage Extensions.'; }
  };
}
