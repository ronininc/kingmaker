// One on-demand local AVSpeechSynthesizer. NDJSON stdin/stdout; no audio playback,
// network, transcript logs, or retained files. Parent bounds requests and lifetime.
import Foundation
import AVFoundation

func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}
func wav(_ pcm: Data, rate: UInt32) -> Data {
    var out = Data()
    func ascii(_ text: String) { out.append(text.data(using: .ascii)!) }
    func u16(_ value: UInt16) { var v = value.littleEndian; withUnsafeBytes(of: &v) { out.append(contentsOf: $0) } }
    func u32(_ value: UInt32) { var v = value.littleEndian; withUnsafeBytes(of: &v) { out.append(contentsOf: $0) } }
    ascii("RIFF"); u32(UInt32(pcm.count) + 36); ascii("WAVEfmt "); u32(16)
    u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
    ascii("data"); u32(UInt32(pcm.count)); out.append(pcm)
    return out
}
final class SpeechWorker {
    var synth = AVSpeechSynthesizer()
    var busy = false
    var activeId: Int? = nil
    func cancel(_ id: Int) {
        guard activeId == id else { return }
        activeId = nil; busy = false
        synth.stopSpeaking(at: .immediate)
        // AVSpeechSynthesizer can retain a stopped write operation internally.
        // Replace the synthesizer, keeping the native process and voice cache.
        synth = AVSpeechSynthesizer()
    }
    func speak(_ request: [String: Any]) {
        let id = request["id"] as? Int ?? -1
        guard !busy, let text = request["text"] as? String, !text.isEmpty, text.count <= 6000 else {
            emit(["id": id, "ok": false, "reason": "invalid_or_busy"]); return
        }
        busy = true
        activeId = id
        let utterance = AVSpeechUtterance(string: text)
        let name = request["voice"] as? String ?? ""
        let language = request["language"] as? String ?? "en-US"
        if !name.isEmpty {
            guard let voice = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name == name || $0.identifier == name }) else {
                busy = false; emit(["id": id, "ok": false, "reason": "voice_unavailable"]); return
            }
            utterance.voice = voice
        } else { utterance.voice = AVSpeechSynthesisVoice(language: language) }
        let speed = request["speed"] as? Double ?? 1
        utterance.rate = Float(min(1, max(0.25, 0.5 * speed)))
        let started = Date()
        var pcm = Data(); var finished = false; var rate: UInt32 = 22050
        synth.write(utterance) { buffer in
            guard let audio = buffer as? AVAudioPCMBuffer else { return }
            DispatchQueue.main.async {
                guard !finished, self.activeId == id else { return }
                if audio.frameLength == 0 {
                    finished = true; self.busy = false
                    guard !pcm.isEmpty else { emit(["id": id, "ok": false, "reason": "no_audio"]); return }
                    let bytes = wav(pcm, rate: rate)
                    emit(["id": id, "ok": true, "audioBase64": bytes.base64EncodedString(),
                          "sampleRate": rate, "bytes": bytes.count, "durationMs": Double(pcm.count) / Double(rate * 2) * 1000,
                          "latencyMs": Date().timeIntervalSince(started) * 1000])
                    return
                }
                guard let samples = audio.floatChannelData?[0], pcm.count + Int(audio.frameLength) * 2 <= 16 * 1024 * 1024 else {
                    finished = true; self.busy = false; self.synth.stopSpeaking(at: .immediate)
                    emit(["id": id, "ok": false, "reason": "audio_format_or_size"]); return
                }
                rate = UInt32(audio.format.sampleRate)
                for index in 0..<Int(audio.frameLength) {
                    let sample = samples[index].isFinite ? samples[index] : 0
                    var value = Int16(max(-32768, min(32767, sample * 32767))).littleEndian
                    withUnsafeBytes(of: &value) { pcm.append(contentsOf: $0) }
                }
            }
        }
    }
}
let worker = SpeechWorker()
DispatchQueue.global().async {
    while let line = readLine() {
        guard line.utf8.count < 50000, let data = line.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async {
            if let id = request["cancel"] as? Int { worker.cancel(id) }
            else { worker.speak(request) }
        }
    }
    // Parent exit closes stdin: never orphan a resident synthesizer.
    exit(0)
}
RunLoop.main.run()
