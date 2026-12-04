"""GPL-free grapheme-to-phoneme for Solomon's packaged Kokoro TTS.

WHY THIS EXISTS
---------------
kokoro-onnx (MIT) phonemises through phonemizer-fork + espeakng-loader, both
GPL-3.0-or-later, and both end up LINKED IN-PROCESS: kokoro_onnx/__init__.py
imports .tokenizer at module scope, that module imports phonemizer, and
Tokenizer.__init__ ctypes-loads libespeak-ng into the running process. Solomon
is a commercial product, so in-process GPL is not shippable.

This module replaces the whole phonemisation path with permissive components:

  * misaki 0.9.4 (Apache-2.0) English G2P, constructed with fallback=None so
    misaki/espeak.py is never touched.
  * spaCy + en_core_web_sm (MIT) for tokenisation and POS tagging, loaded from
    the bundled model directory BY PATH so `spacy.cli.download` can never fire.
  * solomon_num2words (ours) instead of the LGPL-2.1 num2words package.
  * a pure-vocab kokoro tokenizer installed into sys.modules BEFORE kokoro_onnx
    is imported, so `import kokoro_onnx` no longer drags phonemizer in at all.

Kokoro then runs with is_phonemes=True, i.e. it is handed phonemes and never
calls its own phonemiser.

THE ONE HAZARD THIS FILE GUARDS
-------------------------------
misaki with no fallback emits '❓' for a word it does not know. That character is
NOT in Kokoro's 114-entry vocab, and Kokoro's tokenizer silently DROPS unmapped
characters -- so an unknown word would VANISH from the audio ("I have not
verified whether they agree" -> "I have not whether they agree"), inverting the
meaning without any error. Silent deletion is the worst possible failure for a
governed assistant, so unknown words go through a layered permissive fallback:

  1. an explicit override table for product/brand nouns,
  2. morphological retries through misaki's own affix rules (-ied/-ies/-ed/-s),
  3. compound decomposition into known sub-words (onboarded, upsold, ...),
  4. last resort: spell the word out letter-by-letter via misaki's lexicon,
     which is always audible and never silently drops anything.

If a token still cannot be rendered at all -- a CJK menu item, an emoji in a
product name, a pasted symbol -- phonemize() does NOT raise. It degrades that
one token to an audible neutral sound via phoneme_safety and records what it
could not pronounce on `last_report`.

Raising there would fail the whole cue, and the operator would hear nothing.
From where they sit an utterance that never arrives IS the silent failure,
just a larger one: one odd character should cost one odd sound, not the entire
sentence. Solomon reads merchant data, so non-Latin tokens are ordinary input
rather than an edge case. `strict=True` restores the raise for callers that
would rather have nothing than an approximation.
"""

from __future__ import annotations

import importlib
import importlib.util
import os
import sys
from pathlib import Path

# Characters misaki uses to mark "I do not know this word".
UNK = '❓'

# GPL packages that must never be importable inside the shipped process. Listed
# as a hard runtime guard, not merely a PyInstaller --exclude-module, so that a
# transitive import fails loudly here instead of quietly re-linking GPL code.
FORBIDDEN_MODULES = ('phonemizer', 'phonemizer_fork', 'espeakng_loader', 'espeak', 'num2words')


class _ForbiddenImportGuard:
    """meta_path finder that refuses the copyleft phonemisation stack."""

    def find_spec(self, fullname, path=None, target=None):
        root = fullname.split('.')[0]
        if root in FORBIDDEN_MODULES and sys.modules.get(fullname) is None:
            raise ImportError(
                f'{fullname!r} is a copyleft/non-permissive dependency and is excluded from '
                'the Solomon voice runtime. Phonemisation must go through solomon_g2p.'
            )
        return None


def install_import_guard() -> None:
    if not any(isinstance(f, _ForbiddenImportGuard) for f in sys.meta_path):
        sys.meta_path.insert(0, _ForbiddenImportGuard())


def install_permissive_num2words() -> None:
    """Satisfy misaki's `from num2words import num2words` without the LGPL package."""
    if 'num2words' in sys.modules and getattr(sys.modules['num2words'], '__solomon__', False):
        return
    import solomon_num2words
    solomon_num2words.__solomon__ = True
    sys.modules['num2words'] = solomon_num2words


# --------------------------------------------------------------------------
_VOCAB_CACHE = None


def _kokoro_vocab():
    """Kokoro's phoneme vocabulary, read WITHOUT importing kokoro_onnx.

    `from kokoro_onnx.config import DEFAULT_VOCAB` executes kokoro_onnx/__init__,
    which imports phonemizer and trips the copyleft import guard unless the
    pure-vocab tokenizer happens to have been installed first. Reading the MIT
    config.json by path removes that ordering dependency entirely — the safety
    floor must not itself depend on the very import order it exists to protect.
    """
    global _VOCAB_CACHE
    if _VOCAB_CACHE is None:
        import json as _json
        spec = importlib.util.find_spec('kokoro_onnx')
        base = Path(spec.origin).parent
        with open(base / 'config.json', encoding='utf-8') as fp:
            _VOCAB_CACHE = _json.load(fp)['vocab']
    return _VOCAB_CACHE


# Pure-vocab kokoro tokenizer (no espeak, no phonemizer)
# --------------------------------------------------------------------------

def install_pure_vocab_tokenizer() -> None:
    """Register a phoneme-only kokoro_onnx.tokenizer BEFORE kokoro_onnx loads.

    kokoro_onnx/__init__.py does `from .tokenizer import Tokenizer` at module
    scope and Kokoro.__init__ constructs Tokenizer() unconditionally, so the
    only way to keep espeak out of the process is to make sure the real
    submodule is never executed. Pre-seeding sys.modules does exactly that;
    the import system finds our module and never touches tokenizer.py.

    tokenize() is a pure vocab lookup -- identical to upstream's, which is
    `[i for i in map(self.vocab.get, phonemes) if i is not None]`.
    """
    if 'kokoro_onnx' in sys.modules:
        raise RuntimeError(
            'kokoro_onnx was imported before the pure-vocab tokenizer was installed; '
            'the GPL espeak path would already be linked into this process.'
        )
    if getattr(sys.modules.get('kokoro_onnx.tokenizer'), '__solomon__', False):
        return

    import types

    module = types.ModuleType('kokoro_onnx.tokenizer')
    module.__solomon__ = True

    class Tokenizer:
        """Drop-in for kokoro_onnx.tokenizer.Tokenizer, minus espeak."""

        def __init__(self, espeak_config=None, vocab=None):
            from kokoro_onnx.config import DEFAULT_VOCAB, MAX_PHONEME_LENGTH
            self.vocab = vocab or DEFAULT_VOCAB
            self.max_phoneme_length = MAX_PHONEME_LENGTH

        @staticmethod
        def normalize_text(text) -> str:
            return text.strip()

        def tokenize(self, phonemes):
            if len(phonemes) > self.max_phoneme_length:
                raise ValueError(
                    f'text is too long, must be less than {self.max_phoneme_length} phonemes'
                )
            return [i for i in map(self.vocab.get, phonemes) if i is not None]

        def known(self, phonemes: str) -> str:
            # kokoro-onnx 0.5's create()/create_streaming() call this to align word
            # timings with the tokens that survive tokenize(); the stub predates that
            # API and the shipped lane died on its absence. Same semantics as upstream:
            # the phoneme string filtered to what the vocab can carry.
            return ''.join(p for p in phonemes if p in self.vocab)

        def phonemize(self, text, lang='en-us', norm=True) -> str:
            raise RuntimeError(
                'kokoro-onnx phonemisation is disabled (it requires GPL espeak-ng). '
                'Call Kokoro.create(..., is_phonemes=True) with solomon_g2p output.'
            )

    module.Tokenizer = Tokenizer
    sys.modules['kokoro_onnx.tokenizer'] = module


# --------------------------------------------------------------------------
# spaCy model, loaded by path so nothing can reach the network
# --------------------------------------------------------------------------

def install_spacy_cli_stub() -> None:
    """Keep spaCy's command-line surface out of the shipped binary.

    spacy/__init__.py needs exactly one name from it (`from .cli.info import
    info`), but importing the real spacy.cli drags in typer, weasel, requests,
    httpx, jinja2, rich, click and certifi — ~7 MB, a slower cold start, and a
    pile of extra licence obligations for code a TTS sidecar never runs. Seeding
    the stub lets the build --exclude-module all of it. Anything that actually
    tries to use the CLI (e.g. spacy.cli.download reaching for the network)
    raises instead of silently working.
    """
    if 'spacy' in sys.modules:
        # Too late to help, and replacing a live spacy.cli would be destructive.
        return

    import types

    def _unavailable(*_args, **_kwargs):
        raise RuntimeError(
            'the spaCy CLI is excluded from the Solomon voice runtime '
            '(offline sidecar: models are bundled, never downloaded)'
        )

    cli = types.ModuleType('spacy.cli')
    cli.__path__ = []
    cli.__solomon__ = True
    info = types.ModuleType('spacy.cli.info')
    info.__solomon__ = True
    info.info = _unavailable
    cli.info = info
    cli.download = _unavailable
    sys.modules['spacy.cli'] = cli
    sys.modules['spacy.cli.info'] = info


def _spacy_model_dir() -> Path:
    """Locate the bundled en_core_web_sm data directory.

    Search order: explicit env override, the PyInstaller extraction root, the
    executable's own directory, then the importable package (dev venv).
    """
    candidates = []
    override = os.environ.get('SOLOMON_SPACY_MODEL', '').strip()
    if override:
        candidates.append(Path(override))
    meipass = getattr(sys, '_MEIPASS', '')
    if meipass:
        candidates.append(Path(meipass) / 'en_core_web_sm')
    candidates.append(Path(sys.executable).resolve().parent / 'en_core_web_sm')
    spec = importlib.util.find_spec('en_core_web_sm')
    if spec is not None and spec.origin:
        candidates.append(Path(spec.origin).parent)

    for base in candidates:
        if not base.exists():
            continue
        if (base / 'config.cfg').is_file():
            return base
        for child in sorted(base.iterdir()):
            if child.is_dir() and (child / 'config.cfg').is_file():
                return child
    raise RuntimeError(
        'bundled spaCy model en_core_web_sm not found; looked in: '
        + ', '.join(str(c) for c in candidates)
    )


def _patch_spacy_for_offline(model_dir: Path):
    import spacy

    original_load = spacy.load

    def load(name, **kwargs):
        # The serialized tokenizer cache is the one piece of the bundled model this
        # wheelhouse cannot read back: with the shipped preshed/murmurhash pairing,
        # Tokenizer.from_bytes dies in _flush_specials with "OverflowError: Python int
        # too large to convert to C ssize_t" (the specials' hashes come back unsigned,
        # past SSIZE_MAX) — the failure that silenced BOTH TTS lanes in the 4.3 gauntlet.
        # Excluding 'tokenizer' rebuilds it from the model config (the English rules in
        # spaCy's code) while every trained pipe — tagger, parser, lemmatizer, NER —
        # loads whole from disk; tokenisation and POS tags verified against the model.
        exclude = list(kwargs.get('exclude') or [])
        if 'tokenizer' not in exclude:
            kwargs['exclude'] = [*exclude, 'tokenizer']
        return original_load(model_dir, **kwargs)

    def is_package(_name):
        return True

    spacy.load = load
    spacy.util.is_package = is_package
    return original_load


# --------------------------------------------------------------------------
# Permissive fallback for out-of-dictionary words
# --------------------------------------------------------------------------

# Product / brand nouns misaki's 365k-entry lexicon does not carry. Values are
# phoneme strings in Kokoro's own compressed vocab (A=eɪ, O=oʊ, I=aɪ, W=aʊ,
# Y=ɔɪ; ˈ primary stress, ˌ secondary). Every entry here is verified by
# synthesising it and transcribing the audio back -- see the proof script.
BRAND_PHONEMES = {
    'kokoro': 'kˈOkəɹO',
    'orosolu': 'ˌɔɹOsˈOlu',
    'onnx': 'ˈɑnəks',
    'ronin': 'ɹˈOnɪn',
    'ronininc': 'ɹˈOnɪn ˈɪŋk',
    'yordan': 'jˈɔɹdən',
    'robbie': 'ɹˈɑbi',
}

# Short particles allowed as one half of a compound split. Anything shorter than
# three letters that is not on this list is rejected, so "onnx" cannot be split
# into nonsense like "on" + "nx". These are all standalone lexicon words.
COMPOUND_PARTICLES = frozenset({
    'on', 'up', 'in', 'ex', 'no', 'my', 'go', 'be',
})

# Bound prefixes: real English morphemes that are NOT standalone lexicon
# entries, so the compound splitter cannot reach them. Unstressed by design --
# the stem keeps the primary stress ("unbatched" = ʌn + bˈæʧt).
BOUND_PREFIXES = (
    ('un', 'ʌn'),
    ('non', 'nˌɑn'),
    ('pre', 'pɹi'),
    ('mis', 'mˌɪs'),
    ('dis', 'dˌɪs'),
    ('sub', 'sˌʌb'),
    ('re', 'ɹi'),
    ('de', 'di'),
)


class PermissiveFallback:
    """Resolve words misaki's lexicon does not know, without espeak.

    Contract matches misaki's own fallback hook: called with an MToken, returns
    (phonemes, rating) or (None, None).
    """

    def __init__(self, lexicon, overrides=None):
        self.lexicon = lexicon
        self.overrides = dict(BRAND_PHONEMES)
        if overrides:
            self.overrides.update({k.lower(): v for k, v in overrides.items()})
        self.unresolved = []

    # -- helpers -----------------------------------------------------------

    def _lookup(self, word, tag):
        try:
            ps, rating = self.lexicon.lookup(word, tag, None, None)
        except Exception:  # noqa: BLE001 - lexicon raises on odd shapes
            return None, None
        return ps, rating

    def _known(self, word, tag):
        try:
            return self.lexicon.is_known(word, tag)
        except Exception:  # noqa: BLE001
            return False

    def _morphological(self, word, tag):
        """misaki's affix rules, applied to stems its own stemmer misses."""
        lower = word.lower()
        attempts = []
        if len(lower) > 4 and lower.endswith('ied'):
            attempts.append((lower[:-3] + 'y', self.lexicon._ed))
        if len(lower) > 4 and lower.endswith('ies'):
            attempts.append((lower[:-3] + 'y', self.lexicon._s))
        if len(lower) > 3 and lower.endswith('ed'):
            attempts.append((lower[:-2], self.lexicon._ed))
            attempts.append((lower[:-1], self.lexicon._ed))
        if len(lower) > 4 and lower.endswith('ing'):
            attempts.append((lower[:-3], self.lexicon._ing))
            attempts.append((lower[:-3] + 'e', self.lexicon._ing))
        if len(lower) > 3 and lower.endswith('s') and not lower.endswith('ss'):
            attempts.append((lower[:-1], self.lexicon._s))
        for stem, affix in attempts:
            if not self._known(stem, tag):
                continue
            ps, rating = self._lookup(stem, tag)
            if ps:
                out = affix(ps)
                if out:
                    return out, (rating if rating is not None else 2)
        return None, None

    def _compound(self, word, tag):
        """Split a neologism into known sub-words (onboarded, backordered...)."""
        lower = word.lower()
        if len(lower) < 5 or not lower.isalpha():
            return None, None
        best = None
        for cut in range(2, len(lower) - 1):
            head, tail = lower[:cut], lower[cut:]
            if len(head) < 3 and head not in COMPOUND_PARTICLES:
                continue
            if len(tail) < 3:
                continue
            head_ps = self._lookup(head, tag)[0] if self._known(head, tag) else None
            if not head_ps:
                continue
            tail_ps, tail_rating = (None, None)
            if self._known(tail, tag):
                tail_ps, tail_rating = self._lookup(tail, tag)
            if not tail_ps:
                tail_ps, tail_rating = self._morphological(tail, tag)
            if not tail_ps:
                continue
            score = min(len(head), len(tail))
            if best is None or score > best[0]:
                best = (score, head_ps + tail_ps, tail_rating)
        if best is None:
            return None, None
        return best[1], 2

    def _prefixed(self, word, tag):
        """Strip a bound prefix (un-, re-, non-...) and phonemise the stem."""
        lower = word.lower()
        if not lower.isalpha():
            return None, None
        for prefix, prefix_ps in BOUND_PREFIXES:
            if not lower.startswith(prefix) or len(lower) - len(prefix) < 3:
                continue
            stem = lower[len(prefix):]
            stem_ps = self._lookup(stem, tag)[0] if self._known(stem, tag) else None
            rating = 2
            if not stem_ps:
                stem_ps, rating = self._morphological(stem, tag)
            if not stem_ps:
                stem_ps, rating = self._compound(stem, tag)
            if stem_ps:
                return prefix_ps + stem_ps, (rating if rating is not None else 2)
        return None, None

    def _syllabic(self, word, tag):
        """Cover an unknown word with the LARGEST known lexicon sub-words and concatenate their
        phonemes, so an OOV proper name (Rousey, Lipski) is spoken as an approximate WORD instead of
        spelled letter-by-letter. Reuses ONLY real lexicon phonemes — always valid, never a crash — and
        accepts a result only when it covers MOST of the word; otherwise it falls through to the
        spell-out floor. Runs after misaki's own rules and _morphological/_compound/_prefixed, so it can
        only ever REPLACE a spelling, never a genuine pronunciation."""
        lower = word.lower()
        n = len(lower)
        if n < 3 or not lower.isalpha():
            return None, None
        out = ''
        covered = 0
        i = 0
        while i < n:
            matched_len = 0
            matched_ps = None
            for j in range(n, i + 1, -1):
                sub = lower[i:j]
                if len(sub) < 2:
                    break
                if self._known(sub, tag):
                    ps = self._lookup(sub, tag)[0]
                    if ps:
                        matched_len = len(sub)
                        matched_ps = ps
                        break
            if matched_ps is None:
                i += 1  # an uncoverable single letter — skip it rather than spell it
                continue
            out += matched_ps
            covered += matched_len
            i += matched_len
        if out and covered >= max(3, int(n * 0.6)):
            return out, 1
        return None, None

    def _spell_out(self, word):
        """Always-audible last resort: read the letters (SKU -> ess kay you)."""
        if not any(c.isalpha() for c in word):
            return None, None
        ps, rating = self.lexicon.get_NNP(word)
        if ps:
            return ps, (rating if rating is not None else 1)
        return None, None

    # -- misaki fallback hook ---------------------------------------------

    def __call__(self, token):
        word = (token.text or '').strip()
        tag = getattr(token, 'tag', None)
        if not word:
            return None, None

        override = self.overrides.get(word.lower())
        if override:
            return override, 4

        for resolver in (self._morphological, self._compound, self._prefixed, self._syllabic):
            ps, rating = resolver(word, tag)
            if ps:
                return ps, rating

        ps, rating = self._spell_out(word)
        if ps:
            return ps, rating

        self.unresolved.append(word)
        return None, None


# --------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------

class SolomonG2P:
    """English text -> Kokoro phonemes, using only permissively-licensed code."""

    def __init__(self, british: bool = False, overrides=None):
        install_import_guard()
        install_permissive_num2words()
        install_spacy_cli_stub()
        model_dir = _spacy_model_dir()
        _patch_spacy_for_offline(model_dir)
        from misaki import en as misaki_en

        # fallback=None here is deliberate: it is what keeps misaki/espeak.py
        # (and therefore phonemizer) off the import graph entirely. The real
        # fallback is attached afterwards, once the lexicon exists.
        self._g2p = misaki_en.G2P(british=british, fallback=None, unk=UNK)
        self._fallback = PermissiveFallback(self._g2p.lexicon, overrides=overrides)
        self._g2p.fallback = self._fallback
        self.model_dir = str(model_dir)

    def phonemize(self, text: str, strict: bool = False) -> str:
        """Phonemes for `text`, with a floor beneath the layered fallback.

        ── WHY THIS NO LONGER RAISES BY DEFAULT ─────────────────────────────

        The layered fallback resolves almost everything — brand names, coinages,
        morphology, spelling. What it cannot resolve is a token with no Latin
        letters at all: a CJK menu item, an emoji in a product name, a pasted
        symbol. Solomon reads merchant data, so those are ordinary inputs.

        Raising there fails the WHOLE cue, and the operator hears nothing at
        all. That is not "failing loudly" — from where they sit, an utterance
        that never arrives is the silent failure, just a larger one. One odd
        character should cost one odd sound, not the entire sentence.

        So the unresolved token is degraded to something audible and REPORTED
        on `last_report`, which is the outcome the no-fake-success rule actually
        wants: the listener hears that a word was there, and the runtime can say
        which one it could not pronounce.

        strict=True restores the raise for callers that would rather have
        nothing than an approximation — a batch export, say, where a human will
        review the text anyway.
        """
        self._fallback.unresolved = []
        phonemes, _tokens = self._g2p(text)
        phonemes = phonemes.strip()
        self.last_report = None
        if UNK in phonemes:
            unresolved = self._fallback.unresolved or ['<unknown>']
            if strict:
                raise ValueError(
                    'unpronounceable token(s) with no permissive phoneme rendering: '
                    + ', '.join(sorted(set(unresolved))[:8])
                )
            import phoneme_safety
            phonemes, report = phoneme_safety.make_safe(phonemes, unresolved, _kokoro_vocab(), marker=UNK)
            report['unresolved'] = sorted(set(unresolved))[:8]
            self.last_report = report
        return phonemes


def selftest_no_gpl_linked() -> dict:
    """Report whether any copyleft phonemisation code reached this process."""
    import ctypes.util  # noqa: F401  (kept for parity with the espeak path)
    loaded = [m for m in FORBIDDEN_MODULES if m in sys.modules
              and not getattr(sys.modules[m], '__solomon__', False)]
    return {'forbiddenModulesLoaded': loaded}
