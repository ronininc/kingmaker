import Foundation
import CryptoKit

// Native creation links never execute arbitrary files or load remote resources.
struct CreationArtifact {
  let url: URL
  let root: URL
  let sha256: String
  let bytes: Int
  let kind: String
  func verifiedURL() -> URL? {
    guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
          bytes > 0, bytes <= 256 * 1024 * 1024,
          sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
    let base = root.standardizedFileURL.resolvingSymlinksInPath()
    let file = url.standardizedFileURL.resolvingSymlinksInPath()
    guard file.path.hasPrefix(base.path + "/"), file.path != base.path,
          let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
          values.isRegularFile == true, values.fileSize == bytes,
          let handle = try? FileHandle(forReadingFrom: file) else { return nil }
    defer { try? handle.close() }
    var hash = SHA256()
    do {
      var count = 0
      while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
        count += chunk.count
        guard count <= bytes else { return nil }
        hash.update(data: chunk)
      }
      guard count == bytes, hash.finalize().map({ String(format: "%02x", $0) }).joined() == sha256 else { return nil }
      return file
    } catch { return nil }
  }
}
