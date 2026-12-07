import AVFoundation
import Foundation
import Vision

struct Observation: Codable {
    let seconds: Double
    let labels: [String]
    let visibleText: [String]
}

struct WatchResult: Codable {
    let schema: String
    let durationSeconds: Double
    let frames: [Observation]
    let audioTrackPresent: Bool
    let transcript: String
}

@main
struct VideoWatch {
    static func main() async throws {
        let args = CommandLine.arguments
        guard args.count == 3 else { throw CocoaError(.fileReadInvalidFileName) }
        let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
        let duration = try await asset.load(.duration).seconds
        guard duration.isFinite, duration > 0, duration <= 900 else { throw CocoaError(.fileReadCorruptFile) }
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 768, height: 432)
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.2, preferredTimescale: 600)
        var frames: [Observation] = []
        for fraction in [0.1, 0.3, 0.5, 0.7, 0.9] {
            let (image, actual) = try await generator.image(at: CMTime(seconds: duration * fraction, preferredTimescale: 600))
            let ocr = VNRecognizeTextRequest()
            ocr.recognitionLevel = .fast
            ocr.usesLanguageCorrection = false
            let classify = VNClassifyImageRequest()
            try VNImageRequestHandler(cgImage: image).perform([ocr, classify])
            let visible = (ocr.results ?? []).prefix(16).compactMap { $0.topCandidates(1).first?.string }
            let labels = (classify.results ?? []).prefix(5).map(\.identifier)
            frames.append(Observation(seconds: actual.seconds, labels: Array(labels), visibleText: Array(visible)))
        }
        let audio = try await asset.loadTracks(withMediaType: .audio)
        let receipt = WatchResult(schema: "kingmaker.video-watch/1", durationSeconds: duration,
                                  frames: frames, audioTrackPresent: !audio.isEmpty, transcript: "not-analyzed")
        try JSONEncoder().encode(receipt).write(to: URL(fileURLWithPath: args[2]))
    }
}
