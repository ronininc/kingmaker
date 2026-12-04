// swift-tools-version: 6.0
// Persistent Kokoro-on-Neural-Engine server for Solomon's reply voice.
// The FluidAudio CLI reloads the CoreML model for every reply (6-11s under a live turn on the 8GB M3);
// this process loads it once and serves JSON-line requests on stdin.
import Foundation
import PackageDescription

// The pinned FluidAudio checkout lives in the upstream root the voice build resolved
// (SOLOMON_UPSTREAM_ROOT, passed by scripts/solomon-build-voice-runtime.mjs), else <repo>/.solomon-upstreams.
// A path counted from this folder's position in one developer's tree broke every other checkout.
let upstreamRoot = ProcessInfo.processInfo.environment["SOLOMON_UPSTREAM_ROOT"] ?? "../../../.solomon-upstreams"

let package = Package(
    name: "KokoroAneServer",
    platforms: [.macOS(.v14)],
    dependencies: [
        // Pinned local checkout (scripts/solomon-bootstrap-northstar-tools.mjs pins fluid-audio 5390df9).
        .package(path: "\(upstreamRoot)/fluid-audio"),
    ],
    targets: [
        .executableTarget(
            name: "KokoroAneServer",
            dependencies: [.product(name: "FluidAudio", package: "fluid-audio")],
            path: "Sources/KokoroAneServer"
        ),
    ]
)
