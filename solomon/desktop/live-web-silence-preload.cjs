// Governed live-web views (the embedded Ronin CRM, Gmail, Shopify, key pages) must be SILENT and
// must NOT listen inside Solomon: Solomon's own single voice (main-process Kokoro) is the only thing
// allowed to speak. The CRM's companion.js / admin.js use speechSynthesis + webkitSpeechRecognition;
// Chromium's speechSynthesis goes through the OS speech engine, which webContents.setAudioMuted does
// NOT silence — so the page's speech APIs are neutered in its main world before any page script runs.
// Sandboxed preload: exposes NOTHING to the page (no bridge, no IPC).
'use strict';

function silenceSpeechApis() {
  var noop = function () {};
  var synth = {
    speak: noop, cancel: noop, pause: noop, resume: noop,
    getVoices: function () { return []; },
    speaking: false, pending: false, paused: false, onvoiceschanged: null,
    addEventListener: noop, removeEventListener: noop, dispatchEvent: function () { return false; },
  };
  try { Object.defineProperty(window, 'speechSynthesis', { get: function () { return synth; }, configurable: false }); } catch (e) { /* already locked */ }
  ['SpeechRecognition', 'webkitSpeechRecognition', 'SpeechGrammarList', 'webkitSpeechGrammarList'].forEach(function (name) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch (e) { /* already locked */ }
  });
  return true;
}

try {
  var electron = require('electron');
  if (electron.contextBridge && typeof electron.contextBridge.executeInMainWorld === 'function') {
    electron.contextBridge.executeInMainWorld({ func: silenceSpeechApis });
  } else if (electron.webFrame) {
    electron.webFrame.executeJavaScript('(' + silenceSpeechApis.toString() + ')()');
  }
} catch (e) { /* the view stays audio-muted and permission-denied regardless */ }

if (typeof module !== 'undefined') module.exports = { silenceSpeechApis: silenceSpeechApis };
