// solomon-audio-activity — which OTHER apps are using the microphone and the speakers right now.
//
// The addressee check needs to know when the operator is on a call (Zoom, Meet in a browser,
// FaceTime, Teams, WhatsApp, Discord…): speech then is mostly for the other party. Every one of
// those apps runs audio INPUT and OUTPUT at the same time, so the signal is app-agnostic: a
// process other than Solomon that is capturing the microphone while playing audio.
//
// Core Audio process objects (macOS 14.2+). EVENT-DRIVEN: property listeners on the process
// list and on each process's input/output running state; one JSON line on stdout whenever the
// set changes, never a poll. Reads nothing but process ids, bundle ids and two booleans — no
// audio. Exits when stdin closes (the parent went away).
//
//   {"event":"audio_activity","processes":[{"pid":123,"bundle":"us.zoom.xos","input":true,"output":true}]}
//   {"event":"unsupported","reason":"..."}  — older macOS: the caller treats call state as unknown.

import CoreAudio
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
  print(line)
}

guard #available(macOS 14.2, *) else {
  emit(["event": "unsupported", "reason": "macos_older_than_14_2"])
  exit(0)
}

let system = AudioObjectID(kAudioObjectSystemObject)
let queue = DispatchQueue(label: "solomon.audio-activity")
var watched = Set<AudioObjectID>()
var lastLine = ""

func processObjects() -> [AudioObjectID] {
  var addr = address(kAudioHardwarePropertyProcessObjectList)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(system, &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(system, &addr, 0, nil, &size, &ids) == noErr else { return [] }
  return ids
}

func uint32(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
  var addr = address(selector)
  var value: UInt32 = 0
  var size = UInt32(MemoryLayout<UInt32>.size)
  return AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func pid(_ object: AudioObjectID) -> pid_t? {
  var addr = address(kAudioProcessPropertyPID)
  var value: pid_t = 0
  var size = UInt32(MemoryLayout<pid_t>.size)
  return AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func bundle(_ object: AudioObjectID) -> String {
  var addr = address(kAudioProcessPropertyBundleID)
  var value: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr, let string = value?.takeRetainedValue() else { return "" }
  return string as String
}

func report() {
  var rows: [[String: Any]] = []
  for object in processObjects() {
    let input = (uint32(object, kAudioProcessPropertyIsRunningInput) ?? 0) != 0
    let output = (uint32(object, kAudioProcessPropertyIsRunningOutput) ?? 0) != 0
    guard input || output, let p = pid(object) else { continue }
    rows.append(["pid": Int(p), "bundle": bundle(object), "input": input, "output": output])
  }
  rows.sort { ($0["pid"] as? Int ?? 0) < ($1["pid"] as? Int ?? 0) }
  let payload: [String: Any] = ["event": "audio_activity", "processes": rows]
  guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]), let line = String(data: data, encoding: .utf8) else { return }
  if line != lastLine { lastLine = line; print(line) }
}

func watch(_ object: AudioObjectID) {
  guard !watched.contains(object) else { return }
  watched.insert(object)
  for selector in [kAudioProcessPropertyIsRunningInput, kAudioProcessPropertyIsRunningOutput] {
    var addr = address(selector)
    AudioObjectAddPropertyListenerBlock(object, &addr, queue) { _, _ in report() }
  }
}

func refreshProcessList() {
  let current = Set(processObjects())
  for object in current { watch(object) }
  watched.formIntersection(current) // listeners on vanished objects die with the object
  report()
}

var listAddress = address(kAudioHardwarePropertyProcessObjectList)
AudioObjectAddPropertyListenerBlock(system, &listAddress, queue) { _, _ in refreshProcessList() }
queue.async { refreshProcessList() }

// The parent holds our stdin; when it closes, we are done.
Thread.detachNewThread {
  while readLine(strippingNewline: true) != nil {}
  exit(0)
}

dispatchMain()
