// WorkflowFeedView.swift — the lean workflow-box surface (Kingmaker 4.5.2, Step 1 item 3).
//
// One box per job in a vertical feed, newest at the top. A box says, in plain words:
// what was asked, where it stands (Working on it / Done / Didn't land — WorkflowJob.
// plainState), how long it has been going (a live clock while it runs), and a preview
// of the thing it made when there is one. Clicking a box opens it up in place: the full
// answer, the full artifact, and Open / Show in Finder for the file. Saying "open job
// two" (or "open the invoice one") does the same — WorkflowFeedUI.selectSpoken is the
// hook the bar's heard() path calls first; it consumes ONLY selection phrases and
// never a decision word, so an approval can never be smuggled through this surface.
//
// AppKit only, in the bar's own idiom (dark sheet, TopDownStack inside a scroll view —
// the same flipped stack the bar's Customize uses). No new dependencies, no SwiftUI.
// The panel is its own window, opened from the menu-bar menu ("Workflow Feed") or by
// voice; the bar itself is untouched apart from the patch points in INTEGRATION.md.

import AppKit
import Foundation

// ── Artifact preview: what a box shows for the thing a job made ──────────────────────

enum WorkflowArtifact {
  static let imageExts: Set<String> = ["png", "jpg", "jpeg", "heic", "gif", "webp", "tif", "tiff"]
  static let textExts: Set<String> = ["txt", "md", "html", "htm", "csv", "rtf", "json"]

  /// (kind, detail) for a path: image → thumbnail source; text → first-lines snippet;
  /// anything else → "name · size".
  static func describe(_ path: String) -> (kind: String, detail: String, bytes: Int) {
    let ext = (path as NSString).pathExtension.lowercased()
    let bytes = ((try? FileManager.default.attributesOfItem(atPath: path))?[.fileSize] as? Int) ?? 0
    if imageExts.contains(ext) { return ("image", (path as NSString).lastPathComponent, bytes) }
    if textExts.contains(ext), let text = try? String(contentsOfFile: path, encoding: .utf8) {
      let snippet = text.split(separator: "\n").prefix(3).joined(separator: " ")
      return ("text", String(snippet.prefix(220)), bytes)
    }
    return ("file", "\((path as NSString).lastPathComponent) · \(humanBytes(bytes))", bytes)
  }

  static func humanBytes(_ n: Int) -> String {
    if n < 1024 { return "\(n) B" }
    if n < 1024 * 1024 { return String(format: "%.0f KB", Double(n) / 1024) }
    if n < 1024 * 1024 * 1024 { return String(format: "%.1f MB", Double(n) / 1048576) }
    return String(format: "%.1f GB", Double(n) / 1073741824)
  }
}

// ── One box ──────────────────────────────────────────────────────────────────────────

final class WorkflowBoxView: NSView {
  var onToggle: ((String) -> Void)?
  private let askedLabel = NSTextField(wrappingLabelWithString: "")
  private let stateLabel = NSTextField(labelWithString: "")
  private let clockLabel = NSTextField(labelWithString: "")
  private let previewImage = NSImageView()
  private let previewLabel = NSTextField(wrappingLabelWithString: "")
  private let answerView = NSTextField(wrappingLabelWithString: "")
  private let openButton = NSButton(title: "Open the file", target: nil, action: nil)
  private let revealButton = NSButton(title: "Show in Finder", target: nil, action: nil)
  private var job: WorkflowJob?
  private var expanded = false

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = 12; layer?.cornerCurve = .continuous
    layer?.backgroundColor = NSColor.white.withAlphaComponent(0.06).cgColor
    layer?.borderWidth = 0.5; layer?.borderColor = NSColor.white.withAlphaComponent(0.14).cgColor
    askedLabel.font = .systemFont(ofSize: 13.5, weight: .semibold)
    askedLabel.maximumNumberOfLines = 2
    stateLabel.font = .systemFont(ofSize: 11.5, weight: .medium)
    clockLabel.font = .monospacedDigitSystemFont(ofSize: 11.5, weight: .regular)
    clockLabel.textColor = .secondaryLabelColor
    previewLabel.font = .systemFont(ofSize: 12); previewLabel.textColor = .secondaryLabelColor
    previewLabel.maximumNumberOfLines = 3
    answerView.font = .systemFont(ofSize: 12.5); answerView.maximumNumberOfLines = 0
    previewImage.imageScaling = .scaleProportionallyUpOrDown
    previewImage.wantsLayer = true; previewImage.layer?.cornerRadius = 8; previewImage.layer?.masksToBounds = true
    for b in [openButton, revealButton] {
      b.bezelStyle = .rounded; b.font = .systemFont(ofSize: 11.5); b.target = self
    }
    openButton.action = #selector(openArtifact)
    revealButton.action = #selector(revealArtifact)
    for v in [askedLabel, stateLabel, clockLabel, previewImage, previewLabel, answerView, openButton, revealButton] { addSubview(v) }
    let click = NSClickGestureRecognizer(target: self, action: #selector(tapped))
    addGestureRecognizer(click)
  }
  required init?(coder: NSCoder) { fatalError("not used") }

  @objc private func tapped() { if let id = job?.id { onToggle?(id) } }
  @objc private func openArtifact() { if let p = job?.artifactPath { NSWorkspace.shared.open(URL(fileURLWithPath: p)) } }
  @objc private func revealArtifact() { if let p = job?.artifactPath { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) } }

  /// Height this box needs at `width`, given the job and whether it is open.
  func configure(_ job: WorkflowJob, expanded: Bool, width: CGFloat, now: Date) -> CGFloat {
    self.job = job; self.expanded = expanded
    askedLabel.stringValue = job.asked
    stateLabel.stringValue = job.plainState
    stateLabel.textColor = job.state == .done ? NSColor.systemGreen : (job.state == .failed ? NSColor.systemRed : NSColor.systemOrange)
    clockLabel.stringValue = job.elapsed(now: now).map { WorkflowJob.clock($0) } ?? ""
    var y: CGFloat = 10
    let inner = width - 24
    func place(_ v: NSView, _ h: CGFloat) { v.frame = NSRect(x: 12, y: y, width: inner, height: h); y += h + 4 }
    askedLabel.frame = NSRect(x: 12, y: y, width: inner, height: 34); y += 36
    stateLabel.frame = NSRect(x: 12, y: y, width: inner - 70, height: 16)
    clockLabel.frame = NSRect(x: width - 82, y: y, width: 70, height: 16); clockLabel.alignment = .right; y += 20
    previewImage.isHidden = true; previewLabel.isHidden = true
    if let path = job.artifactPath {
      let a = WorkflowArtifact.describe(path)
      if a.kind == "image", let img = NSImage(contentsOfFile: path) {
        previewImage.image = img; previewImage.isHidden = false
        place(previewImage, expanded ? 220 : 90)
        previewLabel.stringValue = a.detail; previewLabel.isHidden = false; place(previewLabel, 16)
      } else {
        previewLabel.stringValue = a.detail
        previewLabel.isHidden = false; place(previewLabel, a.kind == "text" ? 34 : 16)
      }
    }
    answerView.isHidden = !expanded
    openButton.isHidden = !expanded || job.artifactPath == nil
    revealButton.isHidden = openButton.isHidden
    if expanded {
      answerView.stringValue = job.answer.isEmpty ? "(no answer yet)" : job.answer.joined(separator: "\n")
      let h = max(20, ceil(answerView.sizeThatFits(NSSize(width: inner, height: .greatestFiniteMagnitude)).height))
      place(answerView, min(h, 420))
      if job.artifactPath != nil {
        openButton.frame = NSRect(x: 12, y: y, width: 110, height: 24)
        revealButton.frame = NSRect(x: 130, y: y, width: 120, height: 24); y += 28
      }
      if let f = job.barLogFrom, let t = job.barLogTo {
        previewLabel.stringValue = "Evidence: bar.log bytes \(f)–\(t)"
        previewLabel.isHidden = false; place(previewLabel, 16)
      }
    }
    return y + 6
  }

  override var isFlipped: Bool { true }
}

// ── The feed ─────────────────────────────────────────────────────────────────────────

final class WorkflowFeedViewController: NSViewController {
  private let scroll = NSScrollView()
  private let stack = TopDownStack()
  private let emptyLabel = NSTextField(wrappingLabelWithString: "Nothing yet. Ask Kingmaker for something and it will show up here while it works.")
  private var expandedId: String?
  var onToggleJob: ((String) -> Void)?

  override func loadView() {
    let root = NSView(frame: NSRect(x: 0, y: 0, width: 460, height: 560))
    root.wantsLayer = true; root.layer?.backgroundColor = NSColor.black.cgColor
    scroll.frame = root.bounds; scroll.autoresizingMask = [.width, .height]
    scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true
    scroll.drawsBackground = false; scroll.borderType = .noBorder
    stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 10
    stack.edgeInsets = NSEdgeInsets(top: 14, left: 14, bottom: 14, right: 14)
    scroll.documentView = stack
    emptyLabel.font = .systemFont(ofSize: 12.5); emptyLabel.textColor = .secondaryLabelColor
    emptyLabel.preferredMaxLayoutWidth = 400
    root.addSubview(scroll)
    view = root
    WorkflowJobStore.shared.onChange = { [weak self] in self?.rebuild() }
    rebuild()
  }

  func expand(_ id: String) {
    expandedId = id
    rebuild()
    if let box = stack.arrangedSubviews.first(where: { ($0 as? WorkflowBoxView)?.accessibilityIdentifier() == id }) {
      box.scrollToVisible(box.bounds)
    }
  }

  func rebuild() {
    guard isViewLoaded else { return }
    let jobs = WorkflowJobStore.shared.jobs
    stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
    if jobs.isEmpty { stack.addArrangedSubview(emptyLabel); return }
    let width: CGFloat = 432
    let now = Date()
    for job in jobs {
      let box = WorkflowBoxView()
      box.setAccessibilityIdentifier(job.id)
      let h = box.configure(job, expanded: job.id == expandedId, width: width, now: now)
      box.translatesAutoresizingMaskIntoConstraints = false
      box.widthAnchor.constraint(equalToConstant: width).isActive = true
      box.heightAnchor.constraint(equalToConstant: h).isActive = true
      box.onToggle = { [weak self] id in
        guard let self else { return }
        self.expandedId = self.expandedId == id ? nil : id
        self.onToggleJob?(id)
        self.rebuild()
      }
      stack.addArrangedSubview(box)
    }
  }
}

// ── The panel + the spoken-selection entry point ─────────────────────────────────────

final class WorkflowFeedUI {
  static let shared = WorkflowFeedUI()
  private var panel: NSPanel?
  private let controller = WorkflowFeedViewController()

  func toggle() { panel?.isVisible == true ? panel?.orderOut(nil) : show() }

  func show() {
    WorkflowJobStore.shared.start()
    if panel == nil {
      let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 460, height: 560),
                      styleMask: [.titled, .closable, .resizable, .nonactivatingPanel],
                      backing: .buffered, defer: false)
      p.title = "Kingmaker — Work"
      p.contentViewController = controller
      p.isReleasedWhenClosed = false
      p.center()
      panel = p
    }
    panel?.orderFrontRegardless()
  }

  /// The bar's heard() hook: consume a spoken selection ("open job two", "show the
  /// invoice one") and act on it. Returns true only when a job was actually picked.
  /// Decision words are refused up front: picking a box is never an approval, and a
  /// bare "yes" / "send it" must fall through to the bar's own gates untouched.
  @discardableResult
  func selectSpoken(_ text: String) -> Bool {
    let t = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if ["yes", "no", "ok", "okay", "approve", "approved", "cancel", "send it", "go ahead", "do it", "stop"]
      .contains(where: { t == $0 || t.hasPrefix($0 + " ") || t.hasPrefix($0 + ",") }) { return false }
    guard t.hasPrefix("open ") || t.hasPrefix("show ") else { return false }
    guard let job = WorkflowJobStore.shared.job(matchingSpoken: t) else { return false }
    show()
    controller.expand(job.id)
    return true
  }
}
