// WorkflowFeed.swift — the lean workflow feed's model + store (Kingmaker 4.5.2, Step 1 item 3).
//
// Kingmaker's OWN surface (owner ruling, 2026-11-15): a simplistic workflow-box feed —
// one box per job, plain words, a live clock while a job runs, the thing it made shown
// in the box, click (or say its name) to open it up. NOT Solomon's Machine board; this
// file knows nothing about Solomon and imports nothing beyond Foundation + AppKit.
//
// WHERE JOB RECORDS COME FROM (the shell's real sources, in the order this store reads):
//   1. chats.json — the bar's own store (~/Library/Application Support/sol-ghost/chats.json,
//      BarChat: id, title = what was asked, at, lines). Every bar turn AND every job handed
//      in through the job inbox becomes a chat (lib/job-inbox.mjs: a job "goes into the same
//      typed-turn line the bar sends… the bar shows it"), so the chats ARE the durable job
//      list on this Mac. Polled by mtime; loaded through UIStoreMigration so a poisoned
//      store can never present as "no jobs".
//   2. The job inbox (lib/job-inbox.mjs) — the record of record for automation jobs:
//      GET http://127.0.0.1:<port>/jobs/<id> → { id, state: queued|running|settling|done,
//      submittedMs, startedMs, endedMs, answer[], barLog{from,to}, artifactPath? } with the
//      port discovered from <state>/job-inbox.json (0600) and the Bearer bar-link.key —
//      the same discovery + secret `kingmaker job status` uses (docs/AUTOMATION-JOBS.md).
//      The inbox serves single jobs, not a list, so the store fetches records for ids it
//      is told about (registerInboxJob — the bar's typed-turn path and soak tooling) and
//      reads /health for the live queued/running counts. Chat-derived jobs cover the rest.
//   3. Live turn state the bar already receives as @@ghost lines: the AppDelegate forwards
//      state/said/turnComplete and image paths through the three note… hooks below, so the
//      open job's box ticks and lands its artifact the moment the engine speaks.
//
// A job's artifact: the record's own artifactPath when the engine provides one (the
// sibling fix), else an image path the bar was shown for that turn (@@ghost image),
// else none — the box then shows the answer text alone. Nothing is guessed.

import AppKit
import Foundation

// ── The inbox record, as GET /jobs/<id> (and `kingmaker job status <id> --json`) returns it ──

struct WorkflowJobRecord: Decodable {
  var id: String
  var state: String
  var conversation: String?
  var submittedMs: Double?
  var startedMs: Double?
  var endedMs: Double?
  var answer: [String] = []
  var barLogFrom: Int?
  var barLogTo: Int?
  var artifactPath: String?
  var asked: String?

  enum CodingKeys: String, CodingKey { case id, state, conversation, submittedMs, startedMs, endedMs, answer, barLog, artifactPath, artifact, asked, text }
  enum BarLogKeys: String, CodingKey { case from, to }
  enum ArtifactKeys: String, CodingKey { case path }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    state = try c.decode(String.self, forKey: .state)
    conversation = try? c.decode(String.self, forKey: .conversation)
    submittedMs = try? c.decode(Double.self, forKey: .submittedMs)
    startedMs = try? c.decode(Double.self, forKey: .startedMs)
    endedMs = try? c.decode(Double.self, forKey: .endedMs)
    answer = (try? c.decode([String].self, forKey: .answer)) ?? []
    asked = (try? c.decode(String.self, forKey: .asked)) ?? (try? c.decode(String.self, forKey: .text))
    if let log = try? c.nestedContainer(keyedBy: BarLogKeys.self, forKey: .barLog) {
      barLogFrom = try? log.decode(Int.self, forKey: .from)
      barLogTo = try? log.decode(Int.self, forKey: .to)
    }
    // The sibling fix's field, in either shape: "artifactPath": "/…" or "artifact": {"path": "/…"}.
    artifactPath = try? c.decode(String.self, forKey: .artifactPath)
    if artifactPath == nil, let a = try? c.nestedContainer(keyedBy: ArtifactKeys.self, forKey: .artifact) {
      artifactPath = try? a.decode(String.self, forKey: .path)
    }
  }
}

// ── One job, as a box shows it ───────────────────────────────────────────────────────

enum WorkflowJobState: String { case queued, running, settling, done, failed }

struct WorkflowJob: Identifiable {
  var id: String
  var asked: String                 // what was asked, in the owner's words (chat title / job text)
  var state: WorkflowJobState
  var submitted: Date?
  var started: Date?
  var ended: Date?
  var answer: [String]              // Kingmaker's lines, "Kingmaker: …" prefix stripped by the store
  var barLogFrom: Int?
  var barLogTo: Int?
  var artifactPath: String?
  var conversation: String?

  /// The state in plain words — the only state language the feed ever shows.
  var plainState: String {
    switch state {
    case .queued: return "Lined up — hasn't started yet"
    case .running: return "Working on it"
    case .settling: return "Wrapping up"
    case .done: return "Done"
    case .failed: return "Didn't land"
    }
  }

  var isLive: Bool { state == .running || state == .settling || state == .queued }

  /// Seconds on the clock: live jobs count from their start (or from when they were
  /// handed in); finished jobs show how long they took.
  func elapsed(now: Date) -> TimeInterval? {
    if let s = started ?? submitted {
      return max(0, (ended ?? now).timeIntervalSince(s))
    }
    return nil
  }

  static func clock(_ secs: TimeInterval) -> String {
    let s = Int(secs.rounded())
    if s < 3600 { return String(format: "%d:%02d", s / 60, s % 60) }
    return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
  }
}

// ── The store ────────────────────────────────────────────────────────────────────────

final class WorkflowJobStore {
  static let shared = WorkflowJobStore()

  private(set) var jobs: [WorkflowJob] = []
  /// Live counts from the inbox /health, when the engine is up: (queued, running).
  private(set) var inboxCounts: (queued: Int, running: Int)?
  var onChange: (() -> Void)?

  private var records: [String: WorkflowJobRecord] = [:]       // inbox records by id
  private var recordAsked: [String: String] = [:]               // what was asked, for inbox ids
  private var turnArtifacts: [String: String] = [:]             // requestId → image path (@@ghost image)
  private var liveRequestChat: [String: String] = [:]           // requestId → chat id
  private var liveStarted: [String: Date] = [:]                 // requestId → when its turn started
  private var engineBusy = false
  private var chatsMtime: Date?
  private var tickCount = 0
  private var timer: Timer?

  private var stateDir: URL { UIStoreMigration.stateDir }
  private var chatsURL: URL { UIStoreMigration.chatsURL }

  func start() {
    guard timer == nil else { return }
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.tick() }
  }
  func stop() { timer?.invalidate(); timer = nil }

  private func tick() {
    tickCount += 1
    if let m = (try? FileManager.default.attributesOfItem(atPath: chatsURL.path))?[.modificationDate] as? Date, m != chatsMtime {
      chatsMtime = m; refresh()
    } else if jobs.contains(where: { $0.isLive }) {
      onChange?()   // the clock moved; nothing else did
    }
    if tickCount % 3 == 0 { pollInbox() }
  }

  // ── Live hooks, called from the bar/AppDelegate patch points (see INTEGRATION.md) ──

  /// A typed/spoken turn was dispatched (KingmakerBar.dispatchTurn): its box is live.
  func noteTurnStarted(requestId: String, chatId: String?, asked: String) {
    liveStarted[requestId] = Date()
    if let chatId { liveRequestChat[requestId] = chatId }
    if let chatId { recordAsked[chatId] = asked }
    engineBusy = true
    refresh()
  }

  /// @@ghost {"image": {"path": …}} for the live turn: that image is the turn's artifact.
  func noteImage(path: String, requestId: String?) {
    if let requestId, let chat = liveRequestChat[requestId] { turnArtifacts[chat] = path; refresh() }
    else if let newest = jobs.first(where: { $0.isLive }) { turnArtifacts[newest.id] = path; refresh() }
  }

  /// @@ghost turnComplete: the live box lands.
  func noteTurnCompleted(requestId: String) {
    liveStarted.removeValue(forKey: requestId)
    liveRequestChat.removeValue(forKey: requestId)
    engineBusy = false
    refresh()
  }

  /// An automation job id to track through the inbox (soaks, `kingmaker job --no-wait`).
  func registerInboxJob(id: String, asked: String?) {
    if let asked { recordAsked[id] = asked }
    fetchRecord(id)
  }

  // ── Assembly: chats (durable) + inbox records (of record) ──

  func refresh() {
    let chats = UIStoreMigration.loadChats()
    var out: [WorkflowJob] = []
    let liveChatIds = Set(liveRequestChat.values)
    for (i, c) in chats.enumerated() {
      let asked = c.title.isEmpty ? (c.lines.first(where: { $0.first != "Kingmaker" })?[safe: 1] ?? "Chat") : c.title
      let answers = c.lines.filter { $0.first == "Kingmaker" }.map { $0[safe: 1] ?? "" }.filter { !$0.isEmpty }
      let isLive = liveChatIds.contains(c.id) || (i == 0 && engineBusy && liveStarted.values.contains(where: { Date().timeIntervalSince($0) < 3600 }))
      let failed = answers.last.map { $0.hasPrefix("Interrupted:") || $0.hasPrefix("Not sent:") } ?? false
      out.append(WorkflowJob(
        id: c.id, asked: asked,
        state: isLive ? .running : (failed ? .failed : .done),
        submitted: Date(timeIntervalSince1970: c.at),
        started: isLive ? liveStarted.first(where: { liveRequestChat[$0.key] == c.id })?.value : Date(timeIntervalSince1970: c.at),
        ended: isLive ? nil : Date(timeIntervalSince1970: c.at),
        answer: answers, barLogFrom: nil, barLogTo: nil,
        artifactPath: turnArtifacts[c.id], conversation: nil))
    }
    for (id, r) in records {
      let mapped = WorkflowJob(
        id: id, asked: r.asked ?? recordAsked[id] ?? "Job",
        state: WorkflowJobState(rawValue: r.state) ?? (r.state == "settling" ? .settling : .done),
        submitted: r.submittedMs.map { Date(timeIntervalSince1970: $0 / 1000) },
        started: r.startedMs.map { Date(timeIntervalSince1970: $0 / 1000) },
        ended: r.endedMs.map { Date(timeIntervalSince1970: $0 / 1000) },
        answer: r.answer.map { $0.replacingOccurrences(of: "Kingmaker: ", with: "", options: .anchored) },
        barLogFrom: r.barLogFrom, barLogTo: r.barLogTo,
        artifactPath: r.artifactPath, conversation: r.conversation)
      if let i = out.firstIndex(where: { $0.id == id }) { out[i] = mapped } else { out.append(mapped) }
    }
    jobs = out.sorted { ($0.started ?? $0.submitted ?? .distantPast) > ($1.started ?? $1.submitted ?? .distantPast) }
    onChange?()
  }

  // ── The inbox: discovery + fetch, exactly as `kingmaker job status` reaches it ──

  private func inboxEndpoint() -> (url: String, key: String)? {
    guard let infoData = try? Data(contentsOf: stateDir.appendingPathComponent("job-inbox.json")),
          let info = try? JSONSerialization.jsonObject(with: infoData) as? [String: Any],
          let url = info["url"] as? String, url.hasPrefix("http://127.0.0.1:"),
          let key = try? String(contentsOf: stateDir.appendingPathComponent("bar-link.key"), encoding: .utf8)
    else { return nil }
    return (url, key.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  private func pollInbox() {
    guard let ep = inboxEndpoint() else { if inboxCounts != nil { inboxCounts = nil; onChange?() }; return }
    get(ep, path: "/health") { [weak self] obj in
      guard let self, let obj else { return }
      let q = (obj["queued"] as? NSNumber)?.intValue, r = (obj["running"] as? NSNumber)?.intValue
      if let q, let r, self.inboxCounts?.queued != q || self.inboxCounts?.running != r { self.inboxCounts = (q, r); self.onChange?() }
    }
    for id in records.keys { fetchRecord(id) }
  }

  private func fetchRecord(_ id: String) {
    guard let ep = inboxEndpoint() else { return }
    var req = URLRequest(url: URL(string: "\(ep.url)/jobs/\(id)")!)
    req.setValue("Bearer \(ep.key)", forHTTPHeaderField: "Authorization")
    URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
      guard let self, let data, let rec = try? JSONDecoder().decode(WorkflowJobRecord.self, from: data) else { return }
      DispatchQueue.main.async { self.records[id] = rec; self.refresh() }
    }.resume()
  }

  private func get(_ ep: (url: String, key: String), path: String, done: @escaping ([String: Any]?) -> Void) {
    var req = URLRequest(url: URL(string: "\(ep.url)\(path)")!)
    req.setValue("Bearer \(ep.key)", forHTTPHeaderField: "Authorization")
    URLSession.shared.dataTask(with: req) { data, _, _ in
      let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
      DispatchQueue.main.async { done(obj) }
    }.resume()
  }

  // ── Spoken selection: "open job two", "show the first job", "open the invoice one" ──

  /// The job a spoken phrase points at, or nil. Selection only — this never answers,
  /// approves, or sends anything (the job inbox's own rule, kept on this surface too).
  func job(matchingSpoken text: String) -> WorkflowJob? {
    let t = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    guard t.contains("job") || t.hasPrefix("open the ") || t.hasPrefix("show the ") else { return nil }
    let words: [String: Int] = ["first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5,
                                "sixth": 6, "seventh": 7, "eighth": 8, "ninth": 9, "tenth": 10,
                                "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
                                "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10]
    for (w, n) in words where t.contains(w) { return jobs.indices.contains(n - 1) ? jobs[n - 1] : nil }
    if let m = t.range(of: #"\d+"#, options: .regularExpression), let n = Int(t[m]), jobs.indices.contains(n - 1) { return jobs[n - 1] }
    if t.contains("last") || t.contains("latest") || t.contains("newest") { return jobs.first }
    // "open the invoice one": match the words after "the" against what was asked.
    if let r = t.range(of: "the "), let e = t.range(of: " one", range: r.upperBound..<t.endIndex) {
      let needle = String(t[r.upperBound..<e.lowerBound]).trimmingCharacters(in: .whitespaces)
      if needle.count >= 3 { return jobs.first { $0.asked.lowercased().contains(needle) } }
    }
    return nil
  }
}

private extension Array {
  subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
