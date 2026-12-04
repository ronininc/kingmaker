#!/usr/bin/env python3
"""Event-contract test for wake_spotter.py — plain python3, no sherpa-onnx needed.

The three spoken CONTROL keywords (stop, go quiet, stand down) must reach the
desktop as wake.interrupt_detected {action}, never as an ordinary wake.accepted.
Before this fix only solomon_stop was mapped: solomon_go_quiet arrived as
wake.accepted, which the desktop treated as a NEW wake (it un-muted speech and
opened a session), and a stand-down keyword did not exist.

The keyword model is faked at the OS boundary (a stub spotter that yields the
keyword ids the real sherpa KeywordSpotter would return); the real _drain /
classify_event code runs unmodified.

Run: python3 server/voice-sidecar/test_wake_spotter_events.py   (exit 0 = pass)
"""
import io
import json
import os
import sys
import contextlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wake_spotter  # noqa: E402  (sherpa_onnx is imported lazily inside load())


class FakeKeywordSpotter:
    """Stands in for sherpa_onnx.KeywordSpotter: yields one keyword id per decode."""

    def __init__(self, results):
        self.results = list(results)

    def is_ready(self, _stream):
        return bool(self.results)

    def decode_stream(self, _stream):
        pass

    def get_result(self, _stream):
        return self.results.pop(0)

    def reset_stream(self, _stream):
        pass


def drain(results, audio_source="microphone", refractory_ms=1200):
    spotter = wake_spotter.WakeSpotter()
    spotter.spotter = FakeKeywordSpotter(results)
    spotter.refractory_ms = refractory_ms
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        spotter._drain(object(), audio_source)
    return [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]


failures = []


def check(name, cond, detail=""):
    if cond:
        print(f"PASS {name}")
    else:
        failures.append(name)
        print(f"FAIL {name} {detail}")


# WS-01: classify_event maps each control keyword to an interrupt with its action.
classify = getattr(wake_spotter, "classify_event", None)
check("WS-01 classify_event exists", callable(classify))
if callable(classify):
    for phrase, action in (("solomon_stop", "stop"), ("solomon_go_quiet", "go_quiet"), ("solomon_stand_down", "stand_down")):
        event, fields = classify(phrase, "microphone")
        check(f"WS-01 {phrase} -> wake.interrupt_detected{{{action}}}",
              event == "wake.interrupt_detected" and fields.get("action") == action, f"got {event} {fields}")
    event, fields = classify("hey_solomon", "microphone")
    check("WS-01 an ordinary wake stays wake.accepted", event == "wake.accepted" and "action" not in fields, f"got {event} {fields}")

# WS-02: the real drain loop emits interrupt events for all three controls.
for phrase, action in (("solomon_stop", "stop"), ("solomon_go_quiet", "go_quiet"), ("solomon_stand_down", "stand_down")):
    events = drain([phrase])
    check(f"WS-02 drain({phrase}) emits interrupt_detected{{{action}}}",
          len(events) == 1 and events[0]["event"] == "wake.interrupt_detected" and events[0].get("action") == action
          and events[0].get("phraseId") == phrase, f"got {events}")

# WS-03: Solomon's own playback never self-wakes, but every control keyword is
# still honoured through TTS-playback suppression (a stop must always stop).
events = drain(["hey_solomon"], audio_source="tts_playback")
check("WS-03 playback-origin wake is rejected", len(events) == 1 and events[0]["event"] == "wake.rejected"
      and events[0].get("reason") == "playback_origin_suppressed", f"got {events}")
for phrase in ("solomon_stop", "solomon_go_quiet", "solomon_stand_down"):
    events = drain([phrase], audio_source="tts_playback")
    check(f"WS-03 {phrase} is exempt from playback suppression",
          len(events) == 1 and events[0]["event"] == "wake.interrupt_detected", f"got {events}")

# WS-04: control keywords are not throttled by the wake refractory window, and an
# interrupt does not consume the refractory budget of the next real wake.
events = drain(["hey_solomon", "solomon_stop", "solomon_go_quiet", "hey_solomon"])
kinds = [e["event"] for e in events]
check("WS-04 controls bypass refractory; a second wake inside it is rejected",
      kinds == ["wake.accepted", "wake.interrupt_detected", "wake.interrupt_detected", "wake.rejected"], f"got {kinds}")

# WS-05: no event ever carries PCM or transcript text.
for e in drain(["hey_solomon", "solomon_stand_down"]):
    check(f"WS-05 {e['event']} carries no audio/text", not any(k in e for k in ("pcm", "text", "transcript", "audio")), f"keys {sorted(e)}")

if failures:
    print(f"\ntest_wake_spotter_events: {len(failures)} FAILED: {', '.join(failures)}")
    sys.exit(1)
print("\ntest_wake_spotter_events: all passed")
