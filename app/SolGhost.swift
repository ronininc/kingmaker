// Sol Ghost.app — no window, no Dock icon. One menu bar symbol says whether it can hear you; macOS's own
// orange microphone dot shows on top of it. It starts Solomon headless (lib/cli.mjs start --agent) on the
// runtime this bundle carries (Contents/MacOS/Solomon, built by TSS `npm run package:ghost`), reads its
// "@@ghost {json}" state lines, and stops it on quit. A thin dev build (scripts/build-app.sh) carries no
// runtime and borrows the installed Solomon.app's. Approvals are never a click here: they are your word.

import AppKit
import ApplicationServices

final class GhostApp: NSObject, NSApplicationDelegate {
  private var item: NSStatusItem!
  private var proc: Process?
  private var stdinPipe: Pipe?
  private var buffer = Data()
  private var state = "starting"
  private var lastLine = ""
  private let stateItem = NSMenuItem(title: "Starting Solomon…", action: nil, keyEquivalent: "")
  private let lastItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
  private let accessItem = NSMenuItem(title: "Allow Sol Ghost to control apps (Accessibility)…", action: #selector(openAccessibility), keyEquivalent: "")

  private let solomonApp = ProcessInfo.processInfo.environment["SOL_GHOST_SOLOMON_APP"] ?? "/Applications/Solomon.app"
  /// The Node runtime to run the CLI with: this bundle's own (no Solomon.app needed), else the installed app's.
  private var runtimeBinary: (path: String, bundled: Bool) {
    let own = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/Solomon").path
    let runtime = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/solomon-runtime").path
    if FileManager.default.isExecutableFile(atPath: own) && FileManager.default.fileExists(atPath: runtime) { return (own, true) }
    return ("\(solomonApp)/Contents/MacOS/Solomon", false)
  }
  private var stateDir: URL {
    URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support/sol-ghost", isDirectory: true)
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let menu = NSMenu()
    stateItem.isEnabled = false
    lastItem.isEnabled = false
    lastItem.isHidden = true
    menu.addItem(stateItem)
    menu.addItem(lastItem)
    menu.addItem(.separator())
    accessItem.target = self
    menu.addItem(accessItem)
    let settings = NSMenuItem(title: "Open Solomon settings in the browser", action: #selector(openSettings), keyEquivalent: ",")
    settings.target = self
    menu.addItem(settings)
    let quit = NSMenuItem(title: "Quit Sol Ghost", action: #selector(quitGhost), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
    item.menu = menu
    refreshAccessibility()
    render()
    launch()
  }

  private func look(_ s: String) -> (symbol: String, label: String) {
    switch s {
    case "asleep": return ("moon.zzz", "Asleep: listening only for “Ghost, wake up”")
    case "awake": return ("ear", "Awake: I can hear you")
    case "hearing": return ("waveform", "Hearing you…")
    case "thinking": return ("ellipsis.circle", "Working on it…")
    case "speaking": return ("speaker.wave.2", "Speaking (talk over me to stop)")
    case "waiting": return ("exclamationmark.bubble", "Waiting for your word")
    case "down": return ("exclamationmark.triangle", "Not listening")
    default: return ("hourglass", "Starting Solomon…")
    }
  }

  private func render() {
    let (symbol, label) = look(state)
    let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
    image?.isTemplate = true
    item.button?.image = image
    item.button?.toolTip = "Sol Ghost: \(label)"
    stateItem.title = label
    lastItem.isHidden = lastLine.isEmpty
    lastItem.title = lastLine.count > 90 ? String(lastLine.prefix(89)) + "…" : lastLine
  }

  private func refreshAccessibility() {
    accessItem.isHidden = AXIsProcessTrusted()
  }

  private func launch() {
    let (binary, bundled) = runtimeBinary
    guard FileManager.default.isExecutableFile(atPath: binary), let resources = Bundle.main.resourceURL else {
      state = "down"
      lastLine = bundled ? "This Sol Ghost.app is missing its runtime. Rebuild it (TSS: npm run package:ghost)." : "No Solomon runtime: this build carries none and Solomon.app isn't at \(solomonApp)."
      render(); return
    }
    let cli = resources.appendingPathComponent("sol-ghost/lib/cli.mjs").path
    let extra = (ProcessInfo.processInfo.environment["SOL_GHOST_ARGS"] ?? "").split(separator: " ").map(String.init)
    let p = Process()
    p.executableURL = URL(fileURLWithPath: binary)
    p.arguments = [cli, "start", "--agent"] + extra
    var env = ProcessInfo.processInfo.environment
    env["ELECTRON_RUN_AS_NODE"] = "1"
    p.environment = env
    let out = Pipe()
    let input = Pipe()
    p.standardOutput = out
    p.standardInput = input
    try? FileManager.default.createDirectory(at: stateDir.appendingPathComponent("logs"), withIntermediateDirectories: true)
    let logURL = stateDir.appendingPathComponent("logs/app.log")
    FileManager.default.createFile(atPath: logURL.path, contents: nil)
    p.standardError = (try? FileHandle(forWritingTo: logURL)) ?? FileHandle.nullDevice
    out.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let chunk = handle.availableData
      if chunk.isEmpty { return }
      DispatchQueue.main.async { self?.consume(chunk) }
    }
    p.terminationHandler = { [weak self] proc in
      DispatchQueue.main.async {
        guard let self else { return }
        self.state = "down"
        if self.lastLine.isEmpty || proc.terminationStatus != 0 { self.lastLine = "Solomon stopped (exit \(proc.terminationStatus)). Log: ~/Library/Application Support/sol-ghost/logs" }
        self.render()
      }
    }
    do { try p.run(); proc = p; stdinPipe = input } catch {
      state = "down"; lastLine = "Couldn't start Solomon: \(error.localizedDescription)"; render()
    }
  }

  private func consume(_ chunk: Data) {
    buffer.append(chunk)
    while let nl = buffer.firstIndex(of: 0x0A) {
      let lineData = buffer.subdata(in: buffer.startIndex..<nl)
      buffer.removeSubrange(buffer.startIndex...nl)
      guard let line = String(data: lineData, encoding: .utf8)?.trimmingCharacters(in: .whitespaces), !line.isEmpty else { continue }
      if line.hasPrefix("@@ghost "), let json = line.dropFirst(8).data(using: .utf8),
         let obj = try? JSONSerialization.jsonObject(with: json) as? [String: Any] {
        if let s = obj["state"] as? String { state = s }
        if let spoken = obj["line"] as? String { lastLine = spoken }
        if let reason = obj["reason"] as? String { lastLine = reason }
      } else if line.hasPrefix("✗") || line.hasPrefix("Rules:") || line.hasPrefix("Hands:") {
        lastLine = line
      }
      refreshAccessibility()
      render()
    }
  }

  @objc private func openAccessibility() {
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(options)
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
  }

  @objc private func openSettings() {
    let port = ProcessInfo.processInfo.environment["SOL_GHOST_PORT"] ?? "3001"
    if let url = URL(string: "http://127.0.0.1:\(port)/") { NSWorkspace.shared.open(url) }
  }

  @objc private func quitGhost() {
    stopSolomon()
    NSApp.terminate(nil)
  }

  func applicationWillTerminate(_ notification: Notification) { stopSolomon() }

  private func stopSolomon() {
    guard let p = proc, p.isRunning else { return }
    stdinPipe?.fileHandleForWriting.write("quit\n".data(using: .utf8)!)
    // Solomon gets up to 25 s to finish writing, then it is stopped.
    let deadline = Date().addingTimeInterval(25)
    while p.isRunning && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
    if p.isRunning { p.terminate() }
  }
}

let app = NSApplication.shared
let delegate = GhostApp()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
