// UIStoreMigration.swift — the bar's UI-store migration (Kingmaker 4.5.2, Step 1 item 4).
//
// WHY THIS FILE EXISTS (the 4.5.1 defect): KingmakerBar.loadChats() used to be
//   (try? JSONDecoder().decode([BarChat].self, from: Data(contentsOf: chatsURL))) ?? []
// which cannot tell "no file yet" (a true first install) from "a file is there but did
// not decode" (an upgrade whose whole history is in that file). BarChat is strict
// Codable — one legacy entry with a missing title, a non-string line element, an
// envelope-shaped file, or a torn write fails the WHOLE decode. The bar then started
// from [], and the first new chat's saveChats() atomically overwrote the pre-upgrade
// chats.json with just that chat. The data folder was never wiped (bar.log, tasks/,
// methods/, second-brain/, connectors.json all survived — the installer does not touch
// chats.json); the history died at the bar's first save, silently, with no backup.
//
// THE CONTRACT (the same rules as lib/ui-store-migration.mjs, which runs at engine
// start before the bar can save; this is the bar's own half, for its own load path):
//   1. A missing file is a first install: load [], write nothing.
//   2. A file that strictly decodes is carried forward untouched.
//   3. A file that does not strictly decode is NEVER dropped and NEVER overwritten
//      blind: its bytes are first copied to chats.json.pre-migration-<stamp>.bak
//      (0600), then every recoverable chat is salvaged per-entry and the repaired
//      store is written back (atomic, 0600), so the next strict load succeeds.
//   4. Stores found at probe locations (the active-profile state dir, when a profile
//      pointer redirects state) are merged in by id, newest `at` wins — a store is
//      carried forward, never shadowed by an emptier canonical file.
//   5. The workflow spaces (projects) are restored as the union of the defaults list
//      (km.projects — where empty projects live) and every project a chat names.
//   6. saveChats() may not overwrite a non-empty on-disk store with an empty list
//      unless the owner deleted every chat this session (noteIntentionalEmpty()).
//
// Foundation only; BarChat is the bar's own type (app/Kingmaker.swift, same module).

import Foundation

enum UIStoreMigration {
  /// Set by the bar's delete paths when the owner really did remove every chat:
  /// only then may an empty save land.
  private(set) static var intentionalEmpty = false
  static func noteIntentionalEmpty() { intentionalEmpty = true }

  static var stateDir: URL {
    URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support/sol-ghost", isDirectory: true)
  }
  static var chatsURL: URL { stateDir.appendingPathComponent("chats.json") }

  /// Other state dirs a store may live in: the active profile's, when the pointer
  /// (~/Library/Application Support/Kingmaker/active-profile.json) redirects state.
  /// KingmakerBar.chatsURL has always been the canonical dir above; the engine's
  /// stateDir honours the pointer — a store left there must be carried forward.
  static var probeDirs: [URL] {
    let pointer = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support/Kingmaker/active-profile.json")
    guard let data = try? Data(contentsOf: pointer),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let state = obj["state"] as? String, !state.isEmpty else { return [] }
    let dir = URL(fileURLWithPath: state, isDirectory: true)
    return dir.standardizedFileURL == stateDir.standardizedFileURL ? [] : [dir]
  }

  // ── loading, with migration ──────────────────────────────────────────────────────

  /// The bar's chats, migrated. Replaces the old one-line loadChats().
  static func loadChats() -> [BarChat] {
    var stores: [[BarChat]] = []
    var canonicalNeedsRepair = false
    if let data = try? Data(contentsOf: chatsURL) {
      if let strict = try? JSONDecoder().decode([BarChat].self, from: data) {
        stores.append(strict)
      } else {
        backup(data, stamp: stampNow())
        let salvaged = salvage(data)
        stores.append(salvaged)
        canonicalNeedsRepair = true
        if !salvaged.isEmpty { writeChats(salvaged) }   // repair in place, from the backup's safety
      }
    }
    for dir in probeDirs {
      let url = dir.appendingPathComponent("chats.json")
      guard let data = try? Data(contentsOf: url) else { continue }
      if let strict = try? JSONDecoder().decode([BarChat].self, from: data) { stores.append(strict) }
      else { stores.append(salvage(data)) }
    }
    let merged = merge(stores)
    // A probe held chats the canonical store lacks: carry them forward now.
    if !canonicalNeedsRepair, let canonical = stores.first, merged.count > canonical.count { writeChats(merged) }
    return merged
  }

  /// Merge by id (newest `at` wins), newest first — the bar's own ordering.
  static func merge(_ stores: [[BarChat]]) -> [BarChat] {
    var byId: [String: BarChat] = [:]
    for store in stores { for c in store { if let cur = byId[c.id], cur.at > c.at { continue }; byId[c.id] = c } }
    return byId.values.sorted { $0.at > $1.at }
  }

  // ── the workflow spaces (projects) ───────────────────────────────────────────────

  /// km.projects (defaults) ∪ every project the chats name, defaults order first.
  /// Restores a space whose chats survived but whose defaults entry was lost, and
  /// keeps empty projects (they live only in the defaults list).
  static func restoredProjects(chats: [BarChat], defaults: UserDefaults = .standard) -> [String] {
    var out: [String] = []
    for p in (defaults.stringArray(forKey: "km.projects") ?? []) + chats.compactMap({ $0.project }) {
      if !p.isEmpty && !out.contains(p) { out.append(p) }
    }
    return out
  }

  // ── the save guard ───────────────────────────────────────────────────────────────

  /// True when writing `chats` (empty) over the on-disk store would destroy history
  /// the bar never loaded. The bar's saveChats() refuses then (and says so in the log).
  static func wouldDestroyHistory(writing chats: [BarChat], to url: URL = chatsURL) -> Bool {
    guard chats.isEmpty, !intentionalEmpty, let data = try? Data(contentsOf: url) else { return false }
    if let strict = try? JSONDecoder().decode([BarChat].self, from: data) { return !strict.isEmpty }
    return !salvage(data).isEmpty
  }

  // ── salvage: tolerant per-entry recovery (mirrors lib/ui-store-migration.mjs) ────

  static func salvage(_ data: Data) -> [BarChat] {
    guard let obj = try? JSONSerialization.jsonObject(with: data) else { return [] }
    let raw: [Any]
    if let arr = obj as? [Any] { raw = arr }
    else if let env = obj as? [String: Any], let arr = env["chats"] as? [Any] { raw = arr }
    else { return [] }
    return raw.compactMap { salvageEntry($0) }
  }

  private static func salvageEntry(_ raw: Any) -> BarChat? {
    guard let e = raw as? [String: Any] else { return nil }
    var lines: [[String]] = []
    if let rawLines = e["lines"] as? [Any] {
      for l in rawLines {
        if let pair = l as? [Any] {
          let texts = pair.compactMap { ($0 as? String) ?? (($0 as? NSNumber)?.stringValue) }
          if texts.count >= 2 { lines.append([texts[0], texts[1]]) }
          else if texts.count == 1 { lines.append([texts[0], ""]) }
        } else if let s = l as? String, !s.isEmpty { lines.append(["Kingmaker", s]) }
      }
    }
    let id = (e["id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    guard id != nil || !lines.isEmpty else { return nil }
    var at: Double = 0
    if let n = e["at"] as? NSNumber { at = n.doubleValue }
    else if let s = e["at"] as? String, let d = ISO8601DateFormatter().date(from: s) { at = d.timeIntervalSince1970 }
    let title = ((e["title"] as? String).flatMap { $0.isEmpty ? nil : $0 })
      ?? lines.first(where: { $0[0] != "Kingmaker" })?[1] ?? lines.first?[1] ?? "Chat"
    return BarChat(id: id ?? "salvaged-\(Int(at * 1000))-\(lines.count)",
                   title: String(title.prefix(200)), at: at, lines: Array(lines.suffix(400)),
                   pinned: (e["pinned"] as? Bool) == true ? true : nil,
                   project: (e["project"] as? String).flatMap { $0.isEmpty ? nil : $0 })
  }

  // ── bytes ────────────────────────────────────────────────────────────────────────

  private static func stampNow() -> String {
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyyMMdd-HHmmss"
    return f.string(from: Date())
  }

  private static func backup(_ data: Data, stamp: String) {
    let url = stateDir.appendingPathComponent("chats.json.pre-migration-\(stamp).bak")
    try? data.write(to: url, options: .atomic)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
  }

  private static func writeChats(_ chats: [BarChat]) {
    guard let data = try? JSONEncoder().encode(chats) else { return }
    try? FileManager.default.createDirectory(at: stateDir, withIntermediateDirectories: true)
    try? data.write(to: chatsURL, options: .atomic)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: chatsURL.path)
  }
}
