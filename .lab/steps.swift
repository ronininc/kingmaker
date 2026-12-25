// ── What drives this copy of the app: the engine's own messages in, clicks and keys on the window, a picture at every stop. ──
extension KingmakerBar {
  var signIn: OnboardingOverlay? { onboardingOverlay }
  var keyboardInBox: Bool { ((panel.firstResponder as? NSTextView)?.delegate as AnyObject?) === field }
  var card: Bool { shareCard != nil }
  var row: String { signInNote.stringValue }
  var rowButton: Bool { !signInButton.isHidden && signInButton.isEnabled }
  var customize: NSPanel? { customizePanel }
  var inTheBar: Bool { sheetShown != nil }
  var touring: Bool { tourCtl != nil }
  func openRow() { openCustomize(tab: 0) }
  func pressRow() { signInButton.performClick(nil) }
  func backToChat() { closeSheet() }
  func setBox(_ s: String) { field.stringValue = s }
}
extension OnboardingOverlay {
  var at: String { step }
  var says: String { status.stringValue }
  var hasLater: Bool { !later.isHidden }
  var keyboardHere: Bool { let d = (window?.firstResponder as? NSTextView)?.delegate as AnyObject?; return d === field || d === secret || d === confirm || window?.firstResponder === self }
  func tapLater() { later.performClick(nil) }
  func tapPrimary() { primary.performClick(nil) }
  func tapResend() { secondary.performClick(nil) }
  /// What is cut off, outside the card or over something else on this step.
  var faults: [String] {
    layoutSubtreeIfNeeded(); var out: [String] = []
    let shown = card.subviews.filter { v in if v.isHidden { return false }; if let f = v as? NSTextField, !f.isEditable { return !f.stringValue.isEmpty }; return true }
    for (i, v) in shown.enumerated() {
      let name = (v as? NSButton)?.title ?? (v as? NSTextField)?.stringValue ?? "?", need = (v as! NSControl).sizeThatFits(NSSize(width: v.frame.width, height: 1000))
      if !card.bounds.contains(v.frame) { out.append("\(name): outside the card") }
      if need.width > v.frame.width + 0.5 || (!(v is NSButton) && need.height > v.frame.height + 0.5) { out.append("\(name): needs \(need), has \(v.frame.size)") }
      for o in shown[(i + 1)...] where v.frame.intersects(o.frame) { out.append("\(name): lies over another") }
    }
    if !bounds.contains(card.frame) { out.append("the card leaves the bar: \(card.frame) in \(bounds)") }
    return out
  }
}
let shots = ProcessInfo.processInfo.environment["PICTURES"]!
let servers = try! JSONSerialization.jsonObject(with: Data(ProcessInfo.processInfo.environment["SERVERS"]!.utf8)) as! [String: [String: Any]]
var sent: [String] = [], failures = 0
let bar = KingmakerBar()
bar.onCommand = { sent.append($0) }
@MainActor func must(_ ok: Bool, _ what: String) { print("\(ok ? "ok  " : "FAIL") \(what)"); fflush(stdout); if !ok { failures += 1 } }
@MainActor func rest(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1_000_000_000)) }
@MainActor func shot(_ name: String, _ w: NSWindow? = nil) async {
  await rest(0.7)
  if let o = bar.signIn { must(o.faults.isEmpty, "\(name): nothing cut off or overlapping \(o.faults)") }
  let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", "-o", "-l\((w ?? bar.panel).windowNumber)", "\(shots)/\(name).png"]
  try? p.run(); p.waitUntilExit()
}
@MainActor func press(_ c: String, _ code: UInt16) {
  bar.panel.sendEvent(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: bar.panel.windowNumber, context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: code)!)
}
@MainActor func enter(_ s: String) { (bar.panel.firstResponder as? NSTextView)?.insertText(s, replacementRange: NSRange(location: NSNotFound, length: 0)) }
@MainActor func until(_ what: String, _ ok: () -> Bool) async { for _ in 0..<150 { if ok() { break }; await rest(0.1) }; must(ok(), what) }
@MainActor func script() async {
  let first = servers["first"]!, second = servers["second"]!, failing = servers["failing"]!, mails = servers["firstMails"]!["at"] as! String
  let url = first["url"]!, none: [String: Any] = ["cover": false, "mail": false, "complete": false, "step": "email", "url": url]
  let card: [String: Any] = ["kind": "nightly", "title": "Last night's list", "body": "Three mails are ready to go.", "yes": "Send them", "no": "Not yet", "yesCommand": "list yes", "noCommand": "list no", "seeCommand": "list see"]
  bar.show(); await rest(1.5); bar.applyOnboarding(["cover": false]); must(bar.signIn == nil, "a bare message covers nothing")
  bar.applyOnboarding(["needed": true, "complete": false, "authenticated": false, "step": "email", "url": url])
  must(bar.signIn == nil && bar.keyboardInBox, "the message of an older engine covers nothing"); await shot("01-bar-older-engine")
  var newer = first; newer["reason"] = "new"; bar.applyOnboarding(newer); must(bar.signIn == nil, "the message of a newer engine covers nothing")
  bar.applyOnboarding(none); must(bar.signIn == nil && bar.keyboardInBox, "without a mail service nothing covers the bar"); await shot("02-bar-no-mail-service")
  bar.setBox("Write a thank"); bar.applyOnboarding(first); must(bar.signIn == nil, "it does not cut into a sentence being typed"); bar.setBox("")

  bar.applyOnboarding(first); must(bar.signIn != nil, "with a mail service it comes up")
  guard let o = bar.signIn else { return }
  await until("the keyboard is in its box, not in the bar under it") { o.keyboardHere && !bar.keyboardInBox }
  must(o.at == "email" && o.hasLater, "email step with “Not now”"); await shot("03-email")
  bar.showShareBox(card); must(!bar.card, "an approval waits while it is up")
  enter("someone"); press("\r", 36); await until("a wrong address is refused in words") { !o.says.isEmpty }; must(o.at == "email", "still at the email"); await shot("04-email-refused")
  press("a", 0); bar.panel.makeFirstResponder(nil); o.takeKeys(); (bar.panel.firstResponder as? NSTextView)?.selectAll(nil); enter("someone@example.com"); o.tapPrimary()
  await until("the code step") { o.at == "code" }; must(o.hasLater && o.keyboardHere, "code step with “Not now”"); await shot("05-code")
  enter("000000"); press("\r", 36); await until("a wrong code is refused in words") { o.says.contains("match") }; await shot("06-code-refused")
  o.tapResend(); await until("a second code at once is refused in words") { o.says.contains("Wait") }; await shot("07-code-resend")
  let files = (try? FileManager.default.contentsOfDirectory(atPath: mails)) ?? [], text = files.filter { $0.hasSuffix(".txt") }.compactMap { try? String(contentsOfFile: "\(mails)/\($0)", encoding: .utf8) }.joined()
  let code = text.range(of: "[0-9]{6}", options: .regularExpression).map { String(text[$0]) } ?? ""
  (bar.panel.firstResponder as? NSTextView)?.selectAll(nil); enter(code); press("\r", 36)
  await until("the password step") { o.at == "password" }; must(o.hasLater && o.keyboardHere, "password step with “Not now”"); await shot("08-password")
  enter("short"); press("\t", 48); enter("short"); press("\r", 36); await until("a short password is refused in words") { o.says.contains("12") }; await shot("09-password-refused")
  o.takeKeys(); (bar.panel.firstResponder as? NSTextView)?.selectAll(nil); enter("a long password"); press("\t", 48); (bar.panel.firstResponder as? NSTextView)?.selectAll(nil); enter("a long password"); press("\r", 36)
  await until("the welcome step") { o.at == "welcome" }; must(!o.hasLater, "nothing left to put off"); await shot("10-welcome")
  sent = []; press("\r", 36); must(sent == ["onboarding-done"] && bar.signIn == nil && bar.keyboardInBox, "Return finishes it: \(sent)"); await shot("11-bar-after")

  bar.applyOnboarding(second); must(bar.signIn != nil, "a second person's Mac")
  sent = []; press("\u{1b}", 53); must(sent == ["onboarding-later"] && bar.signIn == nil && bar.panel.isVisible && bar.keyboardInBox, "Esc = “Not now”, and the bar stays: \(sent)")
  sent = []; bar.applyOnboarding(second); must(sent == ["onboarding-later"] && bar.signIn == nil, "said while the engine was away: it is told again, and nothing covers the bar")
  await until("the approval comes when the sign-in is gone") { bar.card }; await shot("12-approval-after"); bar.closeApprovalBox("nightly")

  sent = []; bar.openRow(); must(sent.contains("onboarding-status"), "Customize asks what to write in the row: \(sent)")
  must(!bar.rowButton, "no button before the engine has answered"); bar.applyOnboarding(["mail": false, "complete": false, "step": "email", "url": url])
  must(!bar.rowButton && bar.row.contains("no working mail service"), "the row: \(bar.row)"); await shot("13-customize-no-mail-service", bar.inTheBar ? nil : bar.customize)
  bar.applyOnboarding(["mail": true, "complete": false, "step": "email", "url": url]); must(bar.rowButton && !bar.row.contains("mail service"), "the row: \(bar.row)")
  await shot("14-customize-can-start", bar.inTheBar ? nil : bar.customize)
  sent = []; bar.pressRow(); must(sent == ["onboarding-start"] && !bar.rowButton, "its button asks for it once: \(sent)")
  bar.applyOnboarding(failing); must(bar.signIn != nil && bar.customize?.isVisible != true, "asked for, it comes up again, in front"); 
  guard let f = bar.signIn else { return }
  await until("the keyboard is in its box") { f.keyboardHere }
  enter("someone@example.com"); press("\r", 36); await until("a mail that cannot be sent is said in words") { f.says.contains("could not be sent") }; await shot("15-mail-fails")
  sent = []; f.tapLater(); must(sent == ["onboarding-later"] && bar.signIn == nil, "“Not now” by click: \(sent)")
  bar.openRow(); bar.applyOnboarding(["complete": true, "step": "login", "url": url]); must(!bar.rowButton && bar.row.hasPrefix("Done"), "the row: \(bar.row)")
  await shot("16-customize-done", bar.inTheBar ? nil : bar.customize)
  if bar.inTheBar { bar.backToChat() } else { bar.customize?.orderOut(nil) }

  // The other size of the bar: small if it was large, large if it was small.
  let large = bar.panel.frame.height >= 560, area = (bar.panel.screen ?? NSScreen.main)!.visibleFrame
  bar.panel.setFrame(large ? NSRect(x: area.minX + 40, y: area.minY + 40, width: bar.panel.minSize.width, height: bar.panel.minSize.height) : area.insetBy(dx: 30, dy: 30), display: true); await rest(1)
  bar.applyOnboarding(failing); if bar.signIn == nil { bar.openRow(); bar.applyOnboarding(["mail": true, "complete": false, "step": "email", "url": url]); bar.pressRow(); bar.applyOnboarding(failing) }
  must(bar.signIn != nil, "at the other size, \(bar.panel.frame.size)"); await shot("17-other-size-window"); bar.signIn?.tapLater()
  if bar.inTheBar { bar.backToChat() }
  bar.openRow(); bar.applyOnboarding(["mail": false, "complete": false, "step": "email", "url": url]); await shot("18-other-size-customize", bar.inTheBar ? nil : bar.customize)
}
app.setActivationPolicy(.regular)
Task { @MainActor in await script(); print(failures == 0 ? "all held" : "\(failures) did not hold"); fflush(stdout); exit(failures == 0 ? 0 : 1) }
app.run()
