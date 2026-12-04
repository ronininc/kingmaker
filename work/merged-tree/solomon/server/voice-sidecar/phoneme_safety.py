"""No word may vanish from Solomon's speech.

── THE DEFECT THIS EXISTS TO PREVENT ────────────────────────────────────────

misaki's G2P emits an unknown marker (default '❓') for a word it cannot
pronounce. '❓' is not among Kokoro's 114 vocabulary entries, and
kokoro_onnx.Tokenizer.tokenize is::

    [i for i in map(self.vocab.get, phonemes) if i is not None]

— a CHARACTER-level lookup that silently discards anything unmapped. So an
unknown word is not mispronounced, it is DELETED. Measured on real Solomon
speech::

    "I have not verified whether they agree."
        synthesises as
    "I have not whether they agree."

The meaning inverts. That is far worse than a clumsy pronunciation: a listener
corrects a mangled word automatically and cannot correct one they never heard.
espeak never did this because it has letter-to-sound rules; the permissive
replacement must earn that back rather than assume it.

── THE INVARIANT ────────────────────────────────────────────────────────────

Every non-empty word yields at least one phoneme, and EVERY EMITTED CHARACTER
IS IN THE VOCABULARY. The second half is the one that is easy to lose: a
"pronunciation" built from characters Kokoro does not know is deleted exactly
like the '❓' it replaced, so the fix would look right and change nothing.

Note ``ɡ`` (U+0261, LATIN SMALL LETTER SCRIPT G) is in the vocabulary and
ASCII ``g`` is NOT. Every table here is validated against the real vocabulary
at import time rather than trusted.

── WHY APPROXIMATE FIRST, THEN SPELL ────────────────────────────────────────

An approximate pronunciation of "Clover" is understood immediately. Spelling it
"C-L-O-V-E-R" is understood too, but it is jarring, and at the measured rate of
roughly one word in a hundred and sixty a jarring artefact is worse than a
slightly-off one. Spelling is the guaranteed floor, not the first resort.
"""

from __future__ import annotations

# Kokoro's unknown marker, and misaki's default `unk`.
UNKNOWN_MARKER = "❓"  # ❓

# Letter → an approximate SOUND, for pronouncing an unfamiliar word.
# Deliberately crude: it only has to be recognisable, and a crude rule that
# always produces something beats a clever one with gaps.
_LETTER_SOUND = {
    "a": "æ", "b": "b", "c": "k", "d": "d", "e": "ɛ", "f": "f",
    "g": "ɡ", "h": "h", "i": "ɪ", "j": "ʤ", "k": "k", "l": "l",
    "m": "m", "n": "n", "o": "ɑ", "p": "p", "q": "k", "r": "ɹ",
    "s": "s", "t": "t", "u": "ʌ", "v": "v", "w": "w", "x": "ks",
    "y": "i", "z": "z",
}

# Letter → its NAME, for spelling a word out loud. The guaranteed floor.
_LETTER_NAME = {
    "a": "ˈeɪ", "b": "bˈi", "c": "sˈi", "d": "dˈi", "e": "ˈi",
    "f": "ˈɛf", "g": "ʤˈi", "h": "ˈeɪʧ", "i": "ˈaɪ", "j": "ʤˈeɪ",
    "k": "kˈeɪ", "l": "ˈɛl", "m": "ˈɛm", "n": "ˈɛn", "o": "ˈoʊ",
    "p": "pˈi", "q": "kjˈu", "r": "ˈɑɹ", "s": "ˈɛs", "t": "tˈi",
    "u": "jˈu", "v": "vˈi", "w": "dˈʌbəljˌu", "x": "ˈɛks",
    "y": "wˈaɪ", "z": "zˈi",
}

# Digits, because "42" reaching G2P unexpanded must not disappear either.
_DIGIT_NAME = {
    "0": "zˈiɹoʊ", "1": "wˈʌn", "2": "tˈu", "3": "θɹˈi", "4": "fˈɔɹ",
    "5": "fˈaɪv", "6": "sˈɪks", "7": "sˈɛvən", "8": "ˈeɪt", "9": "nˈaɪn",
}

# The last-resort sound. A neutral vowel is always in the vocabulary and is
# always audible — the point is that SOMETHING is heard where a word was, so a
# listener knows a word was there at all.
_NEUTRAL = "ə"


def droppable_characters(phonemes: str, vocab) -> list:
    """Characters Kokoro's tokenizer would silently discard.

    The guard. Anything this returns is a word, or part of one, that the
    listener will never hear — so a caller can refuse, repair, or at minimum
    report, rather than shipping audio with a hole in it.
    """
    return sorted({c for c in str(phonemes or "") if c not in vocab})


def _in_vocab(text: str, vocab) -> bool:
    return all(c in vocab for c in text)


def spell_out(word: str, vocab) -> str:
    """Pronounce a word one letter at a time. The guaranteed floor.

    Any letter whose name is not fully in the vocabulary is skipped rather than
    emitted broken — but see ``pronounce``, which never lets the whole word come
    back empty.
    """
    parts = []
    for ch in str(word or "").lower():
        name = _LETTER_NAME.get(ch) or _DIGIT_NAME.get(ch)
        if name and _in_vocab(name, vocab):
            parts.append(name)
    return " ".join(parts)


def approximate(word: str, vocab) -> str:
    """Sound a word out with crude letter-to-sound rules.

    Returns "" when the word yields nothing usable, which hands the decision to
    ``pronounce`` rather than emitting something that would be dropped.
    """
    out = []
    for ch in str(word or "").lower():
        sound = _LETTER_SOUND.get(ch)
        if sound is None:
            sound = _DIGIT_NAME.get(ch)
            if sound:
                out.append(" " + sound + " ")
            continue
        if _in_vocab(sound, vocab):
            out.append(sound)
    text = "".join(out).strip()
    # A bare consonant run is not a syllable and reads as a click. Give it a
    # vowel so it is at least a sound a person registers as a word.
    if text and not any(c in "æɛɪɑʌiuoəeɔ" for c in text):
        text = text + _NEUTRAL
    return text


def pronounce(word: str, vocab) -> str:
    """Phonemes for a word Kokoro's dictionary does not know.

    NEVER returns empty for a non-empty word. Approximation first because it is
    less jarring, spelling as the floor, and a neutral vowel if even that fails
    — silence is the one outcome that is not allowed, because a word the
    listener never hears is a sentence they will act on wrongly.
    """
    word = str(word or "").strip()
    if not word:
        return ""

    for candidate in (approximate(word, vocab), spell_out(word, vocab)):
        if candidate and _in_vocab(candidate.replace(" ", ""), vocab):
            return candidate

    return _NEUTRAL if _NEUTRAL in vocab else next(iter(vocab))


def repair(phonemes: str, words, vocab, marker: str = UNKNOWN_MARKER):
    """Replace every unknown marker with something audible.

    ``words`` are the source words in the order G2P met them; markers are
    consumed in that order. When the caller cannot supply the word behind a
    marker, the marker still never survives into the output — it becomes a
    neutral sound, so the listener hears that a word was there.

    Returns (repaired_phonemes, [words that needed repairing]).
    """
    text = str(phonemes or "")
    if marker not in text:
        # The marker is the known case, not the only one — make_safe still
        # sweeps for anything else the tokenizer would discard.
        return text, []

    pending = [w for w in (words or []) if str(w).strip()]
    repaired_words = []
    out = []
    index = 0
    for ch in text:
        if ch != marker:
            out.append(ch)
            continue
        word = pending[index] if index < len(pending) else ""
        index += 1
        said = pronounce(word, vocab) if word else _NEUTRAL
        if word:
            repaired_words.append(word)
        out.append(said)
    return "".join(out), repaired_words


def make_safe(phonemes: str, words, vocab, marker: str = UNKNOWN_MARKER):
    """The one call a caller needs: repair markers, then prove nothing drops.

    Returns (phonemes, report). The report names what was repaired and what — if
    anything — would STILL be discarded, so a caller can log or refuse rather
    than emitting audio with a hole in it and calling it a success.
    """
    repaired, repaired_words = repair(phonemes, words, vocab, marker=marker)
    dropped = droppable_characters(repaired, vocab)
    if dropped:
        # Anything still unmappable is removed HERE, deliberately and visibly,
        # rather than being deleted invisibly inside the tokenizer.
        repaired = "".join(c for c in repaired if c in vocab)
    return repaired, {
        "repaired_words": repaired_words,
        "dropped_characters": dropped,
        "clean": not dropped and not repaired_words,
    }
