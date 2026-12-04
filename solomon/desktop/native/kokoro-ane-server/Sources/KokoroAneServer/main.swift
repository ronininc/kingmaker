import FluidAudio
import Foundation

// Protocol (one JSON object per line):
//   stdout on start:  {"event":"ready","loadMs":N}            or {"event":"fatal","reason":"..."}
//   stdin request:    {"id":"...","text":"...","out":"/path.wav","voice":"af_heart"}
//   stdout reply:     {"event":"synthesized","id":"...","out":"...","samples":N,"sampleRate":N,"ms":N}
//                     {"event":"error","id":"...","reason":"..."}
// Requests are served one at a time; the model stays resident for the life of the process.

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

let defaultVoice = ProcessInfo.processInfo.environment["SOLOMON_KOKORO_VOICE"] ?? "af_heart"
// Compute placement. The library default runs the noise and tail stages on the GPU, which whisper-server
// (Metal) and the app's renderer also use during a live turn. SOLOMON_KOKORO_COMPUTE selects:
//   allAne (default here) | default | cpuAndGpu | cpuOnly
let computeName = ProcessInfo.processInfo.environment["SOLOMON_KOKORO_COMPUTE"] ?? "allAne"
let computeUnits: KokoroAneComputeUnits
switch computeName {
case "default": computeUnits = .default
case "cpuAndGpu": computeUnits = .cpuAndGpu
case "cpuOnly": computeUnits = .cpuOnly
default: computeUnits = .allAne
}
let manager = KokoroAneManager(variant: .english, defaultVoice: defaultVoice, computeUnits: computeUnits)

let started = Date()
do {
    try await manager.initialize()
} catch {
    emit(["event": "fatal", "reason": "initialize_failed: \(error)"])
    exit(1)
}
emit(["event": "ready", "loadMs": Int(Date().timeIntervalSince(started) * 1000), "compute": computeName])

while let line = readLine(strippingNewline: true) {
    guard !line.isEmpty,
          let data = line.data(using: .utf8),
          let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
    let id = request["id"] as? String ?? ""
    guard let text = request["text"] as? String, !text.isEmpty,
          let out = request["out"] as? String, !out.isEmpty else {
        emit(["event": "error", "id": id, "reason": "bad_request"])
        continue
    }
    let voice = request["voice"] as? String ?? defaultVoice
    let t0 = Date()
    do {
        let detailed = try await manager.synthesizeDetailed(text: text, voice: voice, speed: 1.0)
        let wav = try AudioWAV.data(from: detailed.samples, sampleRate: Double(detailed.sampleRate), normalize: true)
        try wav.write(to: URL(fileURLWithPath: out))
        emit(["event": "synthesized", "id": id, "out": out, "samples": detailed.samples.count,
              "sampleRate": detailed.sampleRate, "ms": Int(Date().timeIntervalSince(t0) * 1000)])
    } catch {
        emit(["event": "error", "id": id, "reason": "synthesize_failed: \(error)"])
    }
}
