"""The fixed questions Deep Research's session asks, in the user's language (plan 06 §3.4).

Depth, report format and the plan confirm are **not** the model's questions:
the session appends them to the clarifying round (depth, format) or raises
them for the plan (start / narrow / change), so their answers are
machine-readable. They are worded here for the seven interface languages
(``en el de es fr it pt``, the UI's list), picked from the run context's
``locale``; an answer is matched against every language's labels, so a user
who switched language between the question and the answer is still
understood. Anything that matches no label reads as "no answer" (the
session's defaults), never as a guess.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

#: The interface languages (the UI's ``shared/lib/consts/languages.ts``).
LANGUAGES: tuple[str, ...] = ("en", "el", "de", "es", "fr", "it", "pt")

_DEPTH_QUESTION = {
    "en": "How deep should the research go?",
    "el": "Πόσο σε βάθος να γίνει η έρευνα;",
    "de": "Wie gründlich soll recherchiert werden?",
    "es": "¿Con qué profundidad investigo?",
    "fr": "Jusqu'où pousser la recherche ?",
    "it": "Quanto deve essere approfondita la ricerca?",
    "pt": "Com que profundidade devo pesquisar?",
}
_DEPTH_OPTIONS = {
    "quick": {"en": "Quick (about 3 min)", "el": "Γρήγορη (περίπου 3 λεπτά)", "de": "Schnell (etwa 3 Min.)",
              "es": "Rápida (unos 3 min)", "fr": "Rapide (environ 3 min)", "it": "Rapida (circa 3 min)",
              "pt": "Rápida (cerca de 3 min)"},
    "standard": {"en": "Standard (about 8 min)", "el": "Κανονική (περίπου 8 λεπτά)", "de": "Standard (etwa 8 Min.)",
                 "es": "Estándar (unos 8 min)", "fr": "Standard (environ 8 min)", "it": "Standard (circa 8 min)",
                 "pt": "Padrão (cerca de 8 min)"},
    "deep": {"en": "Deep (about 15 min)", "el": "Σε βάθος (περίπου 15 λεπτά)", "de": "Gründlich (etwa 15 Min.)",
             "es": "A fondo (unos 15 min)", "fr": "Approfondie (environ 15 min)", "it": "Approfondita (circa 15 min)",
             "pt": "Aprofundada (cerca de 15 min)"},
}
_FORMAT_QUESTION = {
    "en": "Which report format?",
    "el": "Σε ποια μορφή να είναι η αναφορά;",
    "de": "Welches Berichtsformat?",
    "es": "¿Qué formato de informe?",
    "fr": "Quel format de rapport ?",
    "it": "Quale formato per il report?",
    "pt": "Qual formato de relatório?",
}
_FORMAT_OPTIONS = {
    "executive_summary": {"en": "Executive summary", "el": "Συνοπτική έκθεση", "de": "Management-Zusammenfassung",
                          "es": "Resumen ejecutivo", "fr": "Synthèse", "it": "Sintesi esecutiva",
                          "pt": "Resumo executivo"},
    "annotated_bibliography": {"en": "Annotated bibliography", "el": "Σχολιασμένη βιβλιογραφία",
                               "de": "Kommentierte Bibliografie", "es": "Bibliografía comentada",
                               "fr": "Bibliographie commentée", "it": "Bibliografia commentata",
                               "pt": "Bibliografia comentada"},
    "comparison_matrix": {"en": "Comparison matrix", "el": "Πίνακας σύγκρισης", "de": "Vergleichsmatrix",
                          "es": "Matriz comparativa", "fr": "Tableau comparatif", "it": "Matrice di confronto",
                          "pt": "Matriz comparativa"},
    "decision_memo": {"en": "Decision memo", "el": "Σημείωμα απόφασης", "de": "Entscheidungsvorlage",
                      "es": "Memorando de decisión", "fr": "Note de décision", "it": "Memo decisionale",
                      "pt": "Memorando de decisão"},
}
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


def depth_question(lang: str) -> dict[str, Any]:
    """The fixed "How deep?" question (Quick · Standard · Deep)."""
    return _question(_DEPTH_QUESTION, _DEPTH_OPTIONS, lang)


def format_question(lang: str) -> dict[str, Any]:
    """The fixed "Which report format?" question (the four templates)."""
    return _question(_FORMAT_QUESTION, _FORMAT_OPTIONS, lang)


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


def match_depth(selected: Iterable[Any]) -> str | None:
    """``quick`` / ``standard`` / ``deep`` from the answer's choices, or ``None``."""
    return _match(selected, _DEPTH_OPTIONS)


def match_format(selected: Iterable[Any]) -> str | None:
    """A template key from the answer's choices, or ``None``."""
    return _match(selected, _FORMAT_OPTIONS)


def match_plan(selected: Iterable[Any]) -> str | None:
    """``start`` / ``narrow`` / ``redirect`` from the answer's choices, or ``None``."""
    return _match(selected, _PLAN_OPTIONS)


def depth_label(depth: str, lang: str = "en") -> str:
    """A depth's label in ``lang`` (for the model's summary of the answers)."""
    return _DEPTH_OPTIONS.get(depth, _DEPTH_OPTIONS["standard"])[lang]


def format_label(template: str, lang: str = "en") -> str:
    """A template's label in ``lang``."""
    return _FORMAT_OPTIONS.get(template, _FORMAT_OPTIONS["executive_summary"])[lang]


__all__ = [
    "LANGUAGES",
    "depth_label",
    "depth_question",
    "format_label",
    "format_question",
    "language_of",
    "match_depth",
    "match_format",
    "match_plan",
    "opening_questions",
    "plan_question",
]
