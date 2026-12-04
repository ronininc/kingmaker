// Kingmaker app icons from the master jester lockup. The company marks use the Ronin crest.
//   swift scripts/make-icons.swift            → writes every icon below (commit the results)
//
//   app/Resources/AppIcon.icns                Kingmaker.app: the jester on its black field
//   app/Resources/MenuBarLogo.png (+@2x)      the menu bar mark: the crest's shield and eye, as a template image
//   app/Resources/MenuBarOutline.png (+@2x)   the same shield as a thin outline (the RGB ring while listening)
//   installer/Resources/InstallerIcon.icns    Kingmaker Installer.app: the same jester
//   installer/Resources/RoninCrest.png        the crest for the installer window
//
// Only macOS's own frameworks and tools (CoreGraphics, ImageIO, iconutil): no Homebrew needed.

import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let root = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : FileManager.default.currentDirectoryPath)
let crestURL = root.appendingPathComponent("assets/ronin-inc-crest.png")
guard let crestSource = CGImageSourceCreateWithURL(crestURL as CFURL, nil), let crest = CGImageSourceCreateImageAtIndex(crestSource, 0, nil) else {
  FileHandle.standardError.write("no crest at \(crestURL.path)\n".data(using: .utf8)!); exit(1)
}

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor { CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: a) }

func context(_ w: Int, _ h: Int) -> CGContext {
  CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
}

func writePNG(_ image: CGImage, _ url: URL) {
  try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, image, nil)
  guard CGImageDestinationFinalize(dest) else { fatalError("could not write \(url.path)") }
}

// The 1600 × 1600 master places the mark above the wordmark.
let jesterURL = root.appendingPathComponent(".github/kingmaker-logo.webp")
guard let jesterSource = CGImageSourceCreateWithURL(jesterURL as CFURL, nil),
      let lockup = CGImageSourceCreateImageAtIndex(jesterSource, 0, nil),
      lockup.width == 1600, lockup.height == 1600,
      let jester = lockup.cropping(to: CGRect(x: 352, y: 352, width: 896, height: 896)) else {
  fatalError("could not crop the 1600 × 1600 jester master at \(jesterURL.path)")
}

func shieldPath(in r: CGRect) -> CGPath {
  let p = CGMutablePath()
  func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: r.minX + x * r.width, y: r.minY + y * r.height) }
  p.move(to: pt(0.5, 1.0))
  p.addCurve(to: pt(1.0, 0.90), control1: pt(0.70, 0.985), control2: pt(0.86, 0.96))
  p.addCurve(to: pt(0.5, 0.0), control1: pt(1.0, 0.45), control2: pt(0.80, 0.16))
  p.addCurve(to: pt(0.0, 0.90), control1: pt(0.20, 0.16), control2: pt(0.0, 0.45))
  p.addCurve(to: pt(0.5, 1.0), control1: pt(0.14, 0.96), control2: pt(0.30, 0.985))
  p.closeSubpath()
  return p
}

/// The menu bar mark at `px` px square: the filled shield with the crest's eye (and its chevron) knocked out.
func menuBarMark(_ px: Int) -> CGImage {
  let s = CGFloat(px)
  let ctx = context(px, px)
  let h = s * 0.94, w = h * 0.80
  let box = CGRect(x: (s - w) / 2, y: (s - h) / 2, width: w, height: h)
  ctx.addPath(shieldPath(in: box)); ctx.setFillColor(rgba(0, 0, 0)); ctx.fillPath()
  ctx.setBlendMode(.clear)
  // The eye: an almond, its iris and pupil left solid.
  let eye = CGMutablePath(), cy = box.minY + box.height * 0.60, ex = box.width * 0.36, ey = box.height * 0.15
  eye.move(to: CGPoint(x: box.midX - ex, y: cy))
  eye.addQuadCurve(to: CGPoint(x: box.midX + ex, y: cy), control: CGPoint(x: box.midX, y: cy + ey * 1.6))
  eye.addQuadCurve(to: CGPoint(x: box.midX - ex, y: cy), control: CGPoint(x: box.midX, y: cy - ey * 1.6))
  eye.closeSubpath()
  ctx.addPath(eye); ctx.fillPath()
  // The chevron under the eye (the crest's pyramid), as a knocked-out V.
  ctx.setLineWidth(max(1.2, s * 0.075)); ctx.setLineJoin(.miter); ctx.setLineCap(.butt)
  ctx.move(to: CGPoint(x: box.minX + box.width * 0.24, y: box.minY + box.height * 0.40))
  ctx.addLine(to: CGPoint(x: box.midX, y: box.minY + box.height * 0.20))
  ctx.addLine(to: CGPoint(x: box.minX + box.width * 0.76, y: box.minY + box.height * 0.40))
  ctx.strokePath()
  ctx.setBlendMode(.normal)
  let iris = box.width * 0.13
  ctx.setFillColor(rgba(0, 0, 0)); ctx.fillEllipse(in: CGRect(x: box.midX - iris, y: cy - iris, width: 2 * iris, height: 2 * iris))
  return ctx.makeImage()!
}

/// The same shield as a thin outline, a little outside the mark (the listening ring rides on it).
func menuBarOutline(_ px: Int) -> CGImage {
  let s = CGFloat(px)
  let ctx = context(px, px)
  let h = s * 0.94, w = h * 0.80
  let box = CGRect(x: (s - w) / 2, y: (s - h) / 2, width: w, height: h).insetBy(dx: s * 0.02, dy: s * 0.02)
  ctx.addPath(shieldPath(in: box)); ctx.setStrokeColor(rgba(0, 0, 0)); ctx.setLineWidth(max(1, s * 0.07)); ctx.strokePath()
  return ctx.makeImage()!
}

func scaled(_ image: CGImage, _ px: Int) -> CGImage {
  let ctx = context(px, px)
  ctx.interpolationQuality = .high
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: px, height: px))
  return ctx.makeImage()!
}

func icns(_ master: CGImage, to url: URL) {
  let set = FileManager.default.temporaryDirectory.appendingPathComponent("kingmaker-\(UUID().uuidString).iconset")
  try! FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
  for base in [16, 32, 128, 256, 512] {
    writePNG(scaled(master, base), set.appendingPathComponent("icon_\(base)x\(base).png"))
    writePNG(scaled(master, base * 2), set.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
  }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
  p.arguments = ["-c", "icns", "-o", url.path, set.path]
  try! p.run(); p.waitUntilExit()
  try? FileManager.default.removeItem(at: set)
  guard p.terminationStatus == 0 else { fatalError("iconutil failed for \(url.path)") }
}

icns(jester, to: root.appendingPathComponent("app/Resources/AppIcon.icns"))
icns(jester, to: root.appendingPathComponent("installer/Resources/InstallerIcon.icns"))
writePNG(menuBarMark(18), root.appendingPathComponent("app/Resources/MenuBarLogo.png"))
writePNG(menuBarMark(36), root.appendingPathComponent("app/Resources/MenuBarLogo@2x.png"))
writePNG(menuBarOutline(18), root.appendingPathComponent("app/Resources/MenuBarOutline.png"))
writePNG(menuBarOutline(36), root.appendingPathComponent("app/Resources/MenuBarOutline@2x.png"))
let crestPx = 512
let crestCtx = context(crestPx, Int(CGFloat(crestPx) * CGFloat(crest.height) / CGFloat(crest.width)))
crestCtx.interpolationQuality = .high
crestCtx.draw(crest, in: CGRect(x: 0, y: 0, width: crestCtx.width, height: crestCtx.height))
writePNG(crestCtx.makeImage()!, root.appendingPathComponent("installer/Resources/RoninCrest.png"))
if ProcessInfo.processInfo.environment["KINGMAKER_ICON_PREVIEW"] == "1" {
  for size in [32, 512, 1024] {
    writePNG(scaled(jester, size), root.appendingPathComponent("dist/jester-icon-\(size).png"))
  }
}
print("icons written under \(root.path)")
