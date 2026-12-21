"""The fixed questions Deep Research's session asks, in the user's language (plan 06 §3.4).

The plan confirm is **not** the model's question: the session raises it
(start / narrow / change) so its answer is machine-readable. It is worded here
for the seven interface languages (``en el de es fr it pt``, the UI's list),
picked from the run context's ``locale``; an answer is matched against every
language's labels, so a user who switched language between the question and
the answer is still understood. Anything that matches no label reads as "no
answer", never as a guess. The opening questions are the ones asked when the
model would end a new research without asking anything.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

#: The interface languages (the UI's ``shared/lib/consts/languages.ts``).
LANGUAGES: tuple[str, ...] = ("en", "el", "de", "es", "fr", "it", "pt")

_PLAN_QUESTION = {
    "en": "Start this research plan?",
    "el": "Να ξεκινήσει αυτό το πλάνο έρευνας;",
    "de": "Diesen Rechercheplan starten?",
    "es": "¿Empiezo con este plan de investigación?",
    "fr": "Lancer ce plan de recherche ?",
    "it": "Avvio questo piano di ricerca?",
    "pt": "Começar este plano de pesquisa?",
}
_PLAN_OPTIONS = {
    "start": {"en": "Start", "el": "Ξεκίνα", "de": "Starten", "es": "Empezar", "fr": "Lancer", "it": "Avvia",
              "pt": "Começar"},
    "narrow": {"en": "Narrow it", "el": "Περιόρισέ το", "de": "Eingrenzen", "es": "Acotarlo", "fr": "Le resserrer",
               "it": "Restringilo", "pt": "Restringir"},
    "redirect": {"en": "Change direction", "el": "Άλλαξε κατεύθυνση", "de": "Richtung ändern",
                 "es": "Cambiar de rumbo", "fr": "Changer de direction", "it": "Cambia direzione",
                 "pt": "Mudar de direção"},
}


_OPENING = {
    "en": ("What exactly should the research answer, and what is it for?",
           "Anything to focus on or leave out (time range, regions, kinds of sources)?"),
    "el": ("Σε τι ακριβώς πρέπει να απαντήσει η έρευνα, και για ποιο σκοπό;",
           "Υπάρχει κάτι να εστιάσω ή να αφήσω έξω (χρονική περίοδος, περιοχές, είδη πηγών);"),
    "de": ("Welche Frage genau soll die Recherche beantworten, und wofür?",
           "Worauf soll ich mich konzentrieren, was weglassen (Zeitraum, Regionen, Arten von Quellen)?"),
    "es": ("¿Qué debe responder exactamente la investigación y para qué es?",
           "¿Algo en lo que centrarme o que dejar fuera (periodo, regiones, tipos de fuentes)?"),
    "fr": ("À quelle question précise la recherche doit-elle répondre, et dans quel but ?",
           "Un point sur lequel insister ou à écarter (période, régions, types de sources) ?"),
    "it": ("A cosa deve rispondere esattamente la ricerca, e a cosa serve?",
           "Qualcosa su cui concentrarmi o da escludere (periodo, aree, tipi di fonti)?"),
    "pt": ("O que exatamente a pesquisa deve responder, e para quê?",
           "Algo em que focar ou deixar de fora (período, regiões, tipos de fontes)?"),
}


def opening_questions(lang: str) -> list[dict[str, Any]]:
    """The drill-down questions asked when the model would end without asking (``must_ask_first``)."""
    return [{"question": text, "options": [], "multiple": False} for text in _OPENING.get(lang, _OPENING["en"])]


def language_of(locale: object) -> str:
    """The interface language of a locale tag (``el-GR`` → ``el``); English when unknown."""
    if isinstance(locale, str) and locale:
        code = locale.replace("_", "-").split("-", 1)[0].lower()
        if code in LANGUAGES:
            return code
    return "en"


def _question(text: Mapping[str, str], options: Mapping[str, Mapping[str, str]], lang: str) -> dict[str, Any]:
    return {"question": text[lang], "options": [labels[lang] for labels in options.values()], "multiple": False}


def plan_question(lang: str) -> dict[str, Any]:
    """The plan confirm: Start · Narrow it · Change direction (free text = the note)."""
    return _question(_PLAN_QUESTION, _PLAN_OPTIONS, lang)


def _fold(text: str) -> str:
    return " ".join(text.split()).casefold()


def _match(selected: Iterable[Any], options: Mapping[str, Mapping[str, str]]) -> str | None:
    """The option key one of ``selected`` names (a label in any language, or the key itself)."""
    for choice in selected:
        if not isinstance(choice, str):
            continue
        folded = _fold(choice)
        for key, labels in options.items():
            if folded == key or any(folded == _fold(label) for label in labels.values()):
                return key
    return None


def match_plan(selected: Iterable[Any]) -> str | None:
    """``start`` / ``narrow`` / ``redirect`` from the answer's choices, or ``None``."""
    return _match(selected, _PLAN_OPTIONS)


__all__ = [
    "LANGUAGES",
    "language_of",
    "match_plan",
    "opening_questions",
    "plan_question",
]
