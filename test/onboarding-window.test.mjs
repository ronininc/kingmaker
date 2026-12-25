// The sign-in's window itself, compiled and used on a Mac: it covers the bar only for a message it fully knows, and no step
// holds anybody. The engine's side of it is in onboarding-whole-console.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createOnboardingServer } from '../lib/onboarding-server.mjs';

const USE = `
func must(_ ok: Bool, _ what: String) { if !ok { print("FAIL \\(what)"); exit(1) } }
extension OnboardingOverlay {
  var at: String { step }
  var notNow: NSButton { later }
  /// Every text and button of this step: whole, inside the card, over nothing else.
  func look() {
    layoutSubtreeIfNeeded()
    let shown = card.subviews.filter { !$0.isHidden && !((($0 as? NSTextField)?.stringValue.isEmpty ?? false) && !(($0 as? NSTextField)?.isEditable ?? false)) }
    for (i, v) in shown.enumerated() {
      let name = (v as? NSButton)?.title ?? (v as? NSTextField)?.stringValue ?? "?", need = (v as! NSControl).sizeThatFits(NSSize(width: v.frame.width, height: 1000))
      must(card.bounds.contains(v.frame), "\\(step): “\\(name)” leaves the card")
      must(need.width <= v.frame.width + 0.5 && (v is NSButton || need.height <= v.frame.height + 0.5), "\\(step): “\\(name)” is cut off, \\(need) in \\(v.frame.size)")
      for other in shown[(i + 1)...] { must(!v.frame.intersects(other.frame), "\\(step): “\\(name)” lies over another") }
    }
  }
}
let page = CommandLine.arguments[1], mails = CommandLine.arguments[2]
let good: [String: Any] = ["cover": true, "mail": true, "complete": false, "step": "email", "url": page]
must(OnboardingOverlay.covers(good), "the engine's own message is not known")
for (key, value) in [("cover", false), ("mail", false), ("complete", true), ("step", "vault"), ("url", "https://example.com/"), ("url", NSNull()), ("newer", true)] as [(String, Any)] {
  var other = good; other[key] = value; must(!OnboardingOverlay.covers(other), "covers with \\(key) = \\(value)")
}
for key in good.keys { var less = good; less[key] = nil; must(!OnboardingOverlay.covers(less), "covers without \\(key)") }
must(!OnboardingOverlay.covers(["needed": true, "complete": false, "authenticated": false, "step": "email", "url": page]), "covers for an older engine")

NSApplication.shared.setActivationPolicy(.accessory)
let w = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 690, height: 410), styleMask: [.titled], backing: .buffered, defer: false)
let o = OnboardingOverlay(frame: w.contentView!.bounds)
var left = 0, finished = false
o.baseURL = URL(string: page); o.onLater = { left += 1 }; o.onFinished = { finished = true }
w.orderFront(nil); w.contentView!.addSubview(o); o.takeKeys()   // as in the bar: it comes into a window that is already up
func press(_ c: String, _ code: UInt16) {
  w.sendEvent(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: code)!)
}
func enter(_ s: String) {
  must(w.firstResponder is NSTextView, "\\(o.at): the keyboard is not in its box")
  (w.firstResponder as! NSTextView).insertText(s, replacementRange: NSRange(location: NSNotFound, length: 0))
}
func reach(_ step: String) {
  let end = Date() + 15; while o.at != step && Date() < end { RunLoop.main.run(until: Date() + 0.05) }
  must(o.at == step, "waited for \\(step), still at \\(o.at)")
  o.look()
  let before = left
  if step == "welcome" { must(o.notNow.isHidden, "nothing left to put off"); return }
  must(!o.notNow.isHidden && (o.notNow.accessibilityLabel() ?? "").hasPrefix("Not now"), "\\(step): no “Not now”")
  o.notNow.performClick(nil); press("\\u{1b}", 53)
  must(left == before + 2, "\\(step): “Not now” or Esc does nothing")
}
reach("email"); enter("someone@example.com"); press("\\r", 36)
reach("code")
let mail = try FileManager.default.contentsOfDirectory(atPath: mails).filter { $0.hasSuffix(".txt") }.map { try String(contentsOfFile: mails + "/" + $0, encoding: .utf8) }.joined()
enter(String(mail[mail.range(of: "[0-9]{6}", options: .regularExpression)!])); press("\\r", 36)
reach("password"); enter("a long password"); press("\\t", 48); enter("a long password"); press("\\r", 36)
reach("welcome"); press("\\r", 36)
must(finished, "Return on the last step does not finish")
print("PASS")
`;

test('the sign-in window covers only for a message it knows; every step has “Not now”, by click and by Esc', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-window-')), mails = join(dir, 'mails'), run = promisify(execFile);
  const server = createOnboardingServer({ state: join(dir, 'state'), env: { ONBOARDING_OUTBOX_DIR: mails } });
  t.after(async () => { await server.stop(); rmSync(dir, { recursive: true, force: true }); });
  const page = `http://127.0.0.1:${await server.start()}/onboarding`, app = readFileSync(new URL('../app/Kingmaker.swift', import.meta.url), 'utf8');
  writeFileSync(join(dir, 'main.swift'), `import AppKit\n${app.split('// BEGIN ONBOARDING_OVERLAY\n')[1].split('// END ONBOARDING_OVERLAY')[0]}${USE}`);
  await run('swiftc', ['main.swift', '-o', 'use'], { cwd: dir, timeout: 240_000 });
  const { stdout } = await run(join(dir, 'use'), [page, mails], { timeout: 90_000 }).catch((e) => e);
  assert.equal(stdout.trim(), 'PASS');
});
