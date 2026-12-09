"""Which languages a voice-mode user is likely to speak, inferred — never picked.

Voice mode (OpenAI Realtime) hears and answers in one step, with no separate
language-identification stage. Left to pick among ~100 languages from a short
or noisy utterance, it can mishear Greek as Spanish — the two share five vowels
and a syllable-timed rhythm — and answer in Spanish. A settings picker did not
help: it only chose the opening language.

So the session is given the **one or two languages this user is likely to
speak**, and the instruction keeps it to them (see ``voice.build_voice_instructions``).
That turns an open 100-way guess into "Greek or English?", which is easy. The
likely languages come from, in order:

1. **The conversation's recent messages**, by script: Greek letters mean Greek,
   Cyrillic Russian, and so on. A Latin-script message is ambiguous (English?
   Spanish?), so it adds nothing — a wrong guess there is the very bug.
2. **The browser's languages** (``navigator.languages``, sent with the session
   request), by their primary subtag.
3. The configured default (``VOICE_MODE_DEFAULT_LANGUAGES``), to fill up to two.

Only languages in :data:`LANGUAGE_NAMES` are ever used: the names are
interpolated into the model's instruction and the transcription hint, so
nothing the client sends reaches them as text.
"""
from __future__ import annotations

import re
from collections.abc import Iterable

from core.settings import settings

#: The languages voice mode knows by name, by ISO 639-1 code. A browser tag or
#: setting outside this table is ignored.
LANGUAGE_NAMES: dict[str, str] = {
    "en": "English",
    "el": "Greek",
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "it": "Italian",
    "pt": "Portuguese",
    "nl": "Dutch",
    "pl": "Polish",
    "ro": "Romanian",
    "tr": "Turkish",
    "ar": "Arabic",
    "hi": "Hindi",
    "ru": "Russian",
    "uk": "Ukrainian",
    "zh": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
}

#: How many likely languages a session gets: the user's own and one more.
MAX_LIKELY = 2

#: How many recent messages are read for their script.
_RECENT_MESSAGES = 8

#: A script that names exactly one language here (Cyrillic is read as Russian:
#: the one Cyrillic language a message shows us most).
_SCRIPTS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("el", re.compile(r"[Ͱ-Ͽἀ-῿]")),
    ("ru", re.compile(r"[Ѐ-ӿ]")),
    ("ar", re.compile(r"[؀-ۿ]")),
    ("hi", re.compile(r"[ऀ-ॿ]")),
    ("ja", re.compile(r"[぀-ヿ]")),
    ("ko", re.compile(r"[가-힯]")),
    ("zh", re.compile(r"[一-鿿]")),
)

#: A BCP 47 tag's primary language subtag: ``el``, ``en`` in ``en-US``.
_TAG = re.compile(r"^([a-zA-Z]{2,3})(?:[-_][A-Za-z0-9]{1,8})*$")


def script_language(text: str) -> str | None:
    """The language a text's script names, or None for Latin script or no letters.

    Kana before Han, so Japanese (which mixes both) is not read as Chinese.
    """
    for code, pattern in _SCRIPTS:
        if pattern.search(text):
            return code
    return None


def tag_language(tag: str) -> str | None:
    """A known language code from a browser language tag (``el-GR`` → ``el``), else None."""
    match = _TAG.match((tag or "").strip())
    if not match:
        return None
    code = match.group(1).lower()
    return code if code in LANGUAGE_NAMES else None


def _default_codes() -> list[str]:
    """The configured fallback languages, known codes only, English when none is."""
    codes = [tag_language(tag) for tag in settings.voice.default_voice_languages.split(",")]
    return [code for code in codes if code] or ["en"]


def likely_languages(
    recent_texts: Iterable[str],
    browser_languages: Iterable[str],
    history_texts: Iterable[str] = (),
) -> list[str]:
    """Up to :data:`MAX_LIKELY` language codes, the most likely first.

    The newest message's script wins over older ones and over the browser: a
    Greek conversation opens in Greek even on an English browser. When the
    conversation shows no script of its own (new, or Latin letters only),
    ``history_texts`` — the user's other recent conversations, newest first —
    come before the browser: someone who writes Greek everywhere speaks Greek
    here too, whatever their browser says.
    """
    ordered: list[str] = []

    def add(code: str | None) -> None:
        if code and code not in ordered:
            ordered.append(code)

    for text in reversed(list(recent_texts)[-_RECENT_MESSAGES:]):
        add(script_language(text))
    for text in list(history_texts)[:_RECENT_MESSAGES]:
        add(script_language(text))
    for tag in browser_languages:
        add(tag_language(tag))
    for code in _default_codes():
        add(code)
    # A second language for code-switching: English, unless it is already in.
    add("en")
    return ordered[:MAX_LIKELY]


def language_names(codes: Iterable[str]) -> list[str]:
    """The English names of known codes, in order."""
    return [LANGUAGE_NAMES[code] for code in codes if code in LANGUAGE_NAMES]


__all__ = [
    "LANGUAGE_NAMES",
    "MAX_LIKELY",
    "language_names",
    "likely_languages",
    "script_language",
    "tag_language",
]
