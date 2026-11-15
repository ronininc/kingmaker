import Foundation
import CryptoKit
@main struct Tests {
 static func main() throws {
 let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
 try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
 defer { try? FileManager.default.removeItem(at: root) }
 let dir = root.appendingPathComponent("run")
 try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
 let file = dir.appendingPathComponent("asset.png")
 let data = Data("safe fixture".utf8); try data.write(to: file)
 let hash = SHA256.hash(data: data).map { String(format:"%02x",$0) }.joined()
 func artifact(_ url: URL = file, _ sha: String = hash, _ size: Int = data.count) -> CreationArtifact {
  CreationArtifact(url: url, root: dir, sha256: sha, bytes: size, kind: "image")
 }
 precondition(artifact().verifiedURL() != nil)
 precondition(artifact(URL(string:"https://example.com/asset.png")!).verifiedURL() == nil)
 precondition(artifact(file,"bad").verifiedURL() == nil)
 precondition(artifact(file,hash,data.count + 1).verifiedURL() == nil)
 precondition(artifact(file,hash,257*1024*1024).verifiedURL() == nil)
 precondition(artifact(dir).verifiedURL() == nil)
 let outside = root.appendingPathComponent("outside"); try data.write(to:outside)
 precondition(artifact(outside).verifiedURL() == nil)
 let link = dir.appendingPathComponent("escape")
 try FileManager.default.createSymbolicLink(at:link,withDestinationURL:outside)
 precondition(artifact(link).verifiedURL() == nil)
 try Data("evil fixture".utf8).write(to:file)
 precondition(artifact().verifiedURL() == nil)
 try FileManager.default.removeItem(at:file)
 precondition(artifact().verifiedURL() == nil)
 print("10 artifact validation checks passed")
 }
}
