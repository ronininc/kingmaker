#!/usr/bin/env python3
"""NO WORD MAY VANISH FROM SOLOMON'S SPEECH.

misaki emits '❓' for a word it cannot pronounce. '❓' is not in Kokoro's
114-entry vocabulary, and the tokenizer is a CHARACTER-level lookup that
silently discards anything unmapped — so the word is not mispronounced, it is
deleted. Measured on real Solomon speech:

    "I have not verified whether they agree."
        became
    "I have not whether they agree."

The meaning inverts. A listener repairs a mangled word automatically and cannot
repair one they never heard.

These tests run against the REAL Kokoro vocabulary, not a fixture — the whole
defect is characters that are absent from it, so a stand-in would test nothing.
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server" / "voice-sidecar"))

from phoneme_safety import (  # noqa: E402
    UNKNOWN_MARKER, approximate, droppable_characters, make_safe,
    pronounce, repair, spell_out,
)

VOCAB_PATH = (
    ROOT / ".solomon-upstreams" / "venv-kokoro-onnx" / "lib" / "python3.14"
    / "site-packages" / "kokoro_onnx" / "config.json"
)


def load_vocab():
    if not VOCAB_PATH.exists():
        print(f"SKIP — real Kokoro vocab not present at {VOCAB_PATH}")
        sys.exit(0)
    return json.load(open(VOCAB_PATH, encoding="utf-8"))["vocab"]


def main() -> int:
    vocab = load_vocab()
    passed = 0

    # PS-01: The premise. '❓' really is absent, so the deletion is real.
    assert UNKNOWN_MARKER not in vocab, "the whole defect depends on this"
    assert droppable_characters(UNKNOWN_MARKER, vocab) == [UNKNOWN_MARKER]
    print("PASS PS-01 the unknown marker is genuinely absent from the vocabulary")
    passed += 1

    # PS-02: THE TRAP THAT MAKES A FIX LOOK LIKE A FIX. The vocabulary has ɡ
    # (U+0261) and NOT ascii g — a table written with the wrong glyph would be
    # deleted exactly like the marker it replaced.
    assert "ɡ" in vocab, "script g must be present"
    assert "g" not in vocab, "ascii g must be absent — this is the trap"
    print("PASS PS-02 ascii 'g' is absent and script 'ɡ' is present — the silent-drop trap")
    passed += 1

    # PS-03: EVERY LETTER AND DIGIT IS FULLY PRONOUNCEABLE. Asserted against the
    # real vocabulary rather than trusted, because one bad glyph anywhere in the
    # tables reintroduces the bug for every word containing that letter.
    for ch in "abcdefghijklmnopqrstuvwxyz0123456789":
        said = pronounce(ch, vocab)
        assert said, f"{ch!r} produced nothing"
        assert not droppable_characters(said, vocab), (
            f"{ch!r} -> {said!r} contains {droppable_characters(said, vocab)}"
        )
    print("PASS PS-03 every letter and digit pronounces with only in-vocabulary characters")
    passed += 1

    # PS-04: THE INVARIANT. No non-empty word ever yields nothing.
    words = [
        "Solomon", "Clover", "Toast", "ronin", "Kokoro", "SKU", "API",
        "verified", "Vito", "zzzzz", "xyzzy", "Q", "42", "b2b", "ŷŷŷ", "!!!",
    ]
    for w in words:
        said = pronounce(w, vocab)
        assert said, f"{w!r} vanished — the exact bug this prevents"
        assert not droppable_characters(said, vocab), f"{w!r} -> {said!r}"
    print(f"PASS PS-04 all {len(words)} words produce audible, in-vocabulary phonemes")
    passed += 1

    # PS-05: Even a word of pure punctuation, or one in another script, yields a
    # sound rather than silence — the listener must know something was there.
    for w in ("!!!", "ŷŷŷ", "日本語", "———"):
        assert pronounce(w, vocab), f"{w!r} produced silence"
    print("PASS PS-05 punctuation and non-Latin words still produce a sound")
    passed += 1

    # PS-06: THE MEASURED FAILURE, REPAIRED. This is the exact sentence from the
    # probe, with the exact word that disappeared.
    phonemes = f"ˈaɪ hˈæv nˈɑt {UNKNOWN_MARKER} wˈɛðɚ ðˈeɪ ɐɡɹˈi"
    safe, report = make_safe(phonemes, ["verified"], vocab)
    assert UNKNOWN_MARKER not in safe, "the marker survived"
    assert not droppable_characters(safe, vocab), droppable_characters(safe, vocab)
    assert report["repaired_words"] == ["verified"]
    assert len(safe) > len(phonemes) - 1, "the repair added sound rather than removing it"
    print(f"PASS PS-06 the measured deletion is repaired: {safe[:58]!r}...")
    passed += 1

    # PS-07: Several unknown words in one utterance are matched to their own
    # words in order, not collapsed onto the first.
    multi = f"{UNKNOWN_MARKER} ænd {UNKNOWN_MARKER}"
    safe2, report2 = make_safe(multi, ["Clover", "Toast"], vocab)
    assert UNKNOWN_MARKER not in safe2
    assert report2["repaired_words"] == ["Clover", "Toast"]
    assert pronounce("Clover", vocab) in safe2
    assert pronounce("Toast", vocab) in safe2
    print("PASS PS-07 multiple unknown words are repaired in order, each with its own sound")
    passed += 1

    # PS-08: A marker with NO word behind it still never survives. Losing track
    # of which word it was is not a licence to emit silence.
    orphan, report3 = make_safe(f"hˈɛloʊ {UNKNOWN_MARKER}", [], vocab)
    assert UNKNOWN_MARKER not in orphan
    assert not droppable_characters(orphan, vocab)
    print("PASS PS-08 a marker with no known word still becomes a sound, never silence")
    passed += 1

    # PS-09: THE GUARD REPORTS RATHER THAN HIDING. Anything still unmappable is
    # removed visibly and named, so a caller can refuse instead of shipping
    # audio with a hole in it.
    dirty, report4 = make_safe("hˈɛloʊ ZZZ", [], vocab)
    assert report4["dropped_characters"], "Z is not in the vocabulary and must be reported"
    assert not droppable_characters(dirty, vocab), "and removed here, not silently inside tokenize"
    assert report4["clean"] is False
    print(f"PASS PS-09 residual unmappable characters are reported: {report4['dropped_characters']}")
    passed += 1

    # PS-10: Clean input is passed through untouched and reported clean — the
    # safety net must not become a source of drift on the 99.4% that was fine.
    clean_in = "ˈaɪ hˈæv nˈɑt vˈɛɹɪfaɪd"
    clean_out, report5 = make_safe(clean_in, [], vocab)
    assert clean_out == clean_in, "clean phonemes must pass through byte-identical"
    assert report5["clean"] is True
    print("PASS PS-10 clean phonemes pass through byte-identical and report clean")
    passed += 1

    # PS-11: Approximation is preferred to spelling — at roughly one word in a
    # hundred and sixty, a jarring artefact is worse than a slightly-off one.
    approx = approximate("Clover", vocab)
    spelled = spell_out("Clover", vocab)
    assert approx and spelled and approx != spelled
    assert pronounce("Clover", vocab) == approx, "approximation should win when it works"
    assert len(approx) < len(spelled), "and it is the shorter, less jarring one"
    print(f"PASS PS-11 approximation is preferred over spelling: {approx!r} not {spelled!r}")
    passed += 1

    # PS-12: A consonant-only word still gets a vowel — a bare consonant run is
    # not a syllable and reads as a click rather than a word.
    for w in ("SKU", "zzz", "SMS"):
        said = pronounce(w, vocab)
        assert any(c in "æɛɪɑʌiuoəeɔ" for c in said), f"{w!r} -> {said!r} has no vowel"
    print("PASS PS-12 a consonant-only word still gets a vowel, so it reads as a word")
    passed += 1

    # PS-13: repair() is a no-op when there is nothing to repair, so the common
    # path costs nothing.
    untouched, repaired = repair("hˈɛloʊ", ["hello"], vocab)
    assert untouched == "hˈɛloʊ" and repaired == []
    print("PASS PS-13 repair is a no-op when no marker is present")
    passed += 1

    print(f"\nphoneme-safety {passed}/13")
    return 0 if passed == 13 else 1


if __name__ == "__main__":
    sys.exit(main())
