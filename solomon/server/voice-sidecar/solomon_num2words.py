"""Permissive English number-to-words, written from scratch for Solomon.

WHY THIS EXISTS (licence, not features): misaki's English G2P does a top-level
`from num2words import num2words`. The PyPI `num2words` package is LGPL-2.1 —
weaker than GPL, but still not permissive, and Solomon ships a commercial
binary. This module is an independent implementation of ONLY the four call
shapes misaki actually uses, so the LGPL package is neither installed nor
distributed. No num2words code was copied; the behaviour was matched by
differential testing against it (see scripts/solomon-voice-gpl-free-proof.mjs).

Call shapes covered (misaki/en.py lines 379, 389, 391, 429, 431, 435, 437):
    num2words(int)                 -> cardinal
    num2words(int, to='cardinal')  -> cardinal
    num2words(int, to='ordinal')   -> ordinal
    num2words(int, to='year')      -> year reading
    num2words(float)               -> cardinal + " point " + digit-by-digit

misaki consumes the result through re.split(r'[^a-z]+', ...), so only the
lowercase word sequence is load-bearing; the commas/hyphens below exist to keep
the output human-readable and byte-comparable with the reference package.
"""

_ONES = (
    'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
    'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
    'sixteen', 'seventeen', 'eighteen', 'nineteen',
)
_TENS = (
    '', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy',
    'eighty', 'ninety',
)
# Short-scale names, most-significant first is built by index below.
_SCALES = (
    '', 'thousand', 'million', 'billion', 'trillion', 'quadrillion',
    'quintillion', 'sextillion', 'septillion', 'octillion', 'nonillion',
    'decillion', 'undecillion', 'duodecillion', 'tredecillion',
)

_ORDINAL_IRREGULAR = {
    'zero': 'zeroth', 'one': 'first', 'two': 'second', 'three': 'third',
    'four': 'fourth', 'five': 'fifth', 'six': 'sixth', 'seven': 'seventh',
    'eight': 'eighth', 'nine': 'ninth', 'ten': 'tenth', 'eleven': 'eleventh',
    'twelve': 'twelfth',
}


def _under_100(n: int) -> str:
    if n < 20:
        return _ONES[n]
    tens, units = divmod(n, 10)
    return _TENS[tens] + ('-' + _ONES[units] if units else '')


def _under_1000(n: int) -> str:
    hundreds, rest = divmod(n, 100)
    if not hundreds:
        return _under_100(rest)
    head = _ONES[hundreds] + ' hundred'
    return head + (' and ' + _under_100(rest) if rest else '')


def _cardinal(n: int) -> str:
    if n < 0:
        return 'minus ' + _cardinal(-n)
    if n < 1000:
        return _under_1000(n)
    # Split into 3-digit groups, least-significant first.
    groups = []
    while n:
        n, rem = divmod(n, 1000)
        groups.append(rem)
    if len(groups) > len(_SCALES):
        raise ValueError('number too large for the packaged cardinal writer')
    parts = []
    for idx in range(len(groups) - 1, -1, -1):
        value = groups[idx]
        if not value:
            continue
        scale = _SCALES[idx]
        parts.append(_under_1000(value) + (' ' + scale if scale else ''))
    # The reference package joins groups with ", ", except that a trailing
    # units group below one hundred is attached with " and " instead.
    tail_is_small = groups[0] and groups[0] < 100
    if tail_is_small and len(parts) > 1:
        return ', '.join(parts[:-1]) + ' and ' + parts[-1]
    return ', '.join(parts)


def _ordinalise_word(word: str) -> str:
    if word in _ORDINAL_IRREGULAR:
        return _ORDINAL_IRREGULAR[word]
    if word.endswith('y'):
        return word[:-1] + 'ieth'
    return word + 'th'


def _ordinal(n: int) -> str:
    text = _cardinal(n)
    # Only the final word inflects: "twenty-one" -> "twenty-first".
    head, sep, last = text.rpartition(' ')
    stem, hyphen, tail = last.rpartition('-')
    tail = _ordinalise_word(tail)
    return head + sep + stem + hyphen + tail


def _year(n: int) -> str:
    # Below one hundred there is nothing to split ("five", "ninety-nine"), and a
    # thousand-boundary year reads as a cardinal ("one thousand", "two thousand
    # and five") rather than as two halves.
    if n < 100 or (n >= 1000 and n % 1000 < 10):
        return _cardinal(n)
    high, low = divmod(n, 100)
    if low == 0:
        return _cardinal(high) + ' hundred'
    if low < 10:
        return _cardinal(high) + ' oh-' + _ONES[low]
    return _cardinal(high) + ' ' + _under_100(low)


def _float(value: float) -> str:
    text = repr(float(value))
    if 'e' in text or 'E' in text:  # exponent form: fall back to the integer part
        text = f'{value:.20f}'.rstrip('0')
    negative = text.startswith('-')
    if negative:
        text = text[1:]
    whole, _dot, frac = text.partition('.')
    frac = frac.rstrip('0')
    words = _cardinal(int(whole or '0'))
    if frac:
        words += ' point ' + ' '.join(_ONES[int(d)] for d in frac)
    return ('minus ' + words) if negative else words


def num2words(number, to='cardinal', **_ignored):
    """Reference-compatible subset. `to` accepts cardinal / ordinal / year."""
    if to == 'ordinal':
        return _ordinal(int(number))
    if to == 'year':
        return _year(int(number))
    if to != 'cardinal':
        raise NotImplementedError(f'unsupported num2words mode: {to!r}')
    if isinstance(number, float):
        return _float(number)
    return _cardinal(int(number))
