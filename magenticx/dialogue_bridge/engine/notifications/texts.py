"""What a notification says: the title of the chat, or the workflow's or schedule's name, and one fixed sentence.

Never what is said in the chat, nor a file name: a lock screen is public, and
both lines pass through Google. The title is there by the owner's choice; a
private chat has none, and neither has one still under its first words. The app reads the rest after the tap.

The one exception, also the owner's choice: what an agent tells the person
itself (``notify_user``) shows its own short text, as ``agent_text`` leaves it.
"""
from __future__ import annotations

import unicodedata

_FALLBACK = "en"
_NO_TITLE = "magenticX"
#: More than a phone shows in one line.
_TITLE_LENGTH = 80
#: The most an agent may say in one notification; also the column's length.
AGENT_TEXT_LENGTH = 200
#: The two invisible joiners that emoji and some scripts are written with.
_JOINERS = "\u200c\u200d"

#: (kind, failed) -> language -> sentence. A test holds the languages to the interface's.
TEXTS: dict[tuple[str, bool], dict[str, str]] = {
    ("needs_you", False): {
        "en": "An agent is waiting for you",
        "el": "Ένας agent σε περιμένει",
        "de": "Ein Agent wartet auf dich",
        "es": "Un agente te está esperando",
        "fr": "Un agent vous attend",
        "it": "Un agente ti sta aspettando",
        "pt": "Um agente está esperando por você",
    },
    ("answer", False): {
        "en": "Your answer is ready",
        "el": "Η απάντησή σου είναι έτοιμη",
        "de": "Deine Antwort ist fertig",
        "es": "Tu respuesta está lista",
        "fr": "Votre réponse est prête",
        "it": "La tua risposta è pronta",
        "pt": "Sua resposta está pronta",
    },
    ("answer", True): {
        "en": "An answer could not be finished",
        "el": "Μια απάντηση δεν ολοκληρώθηκε",
        "de": "Eine Antwort konnte nicht fertiggestellt werden",
        "es": "No se pudo terminar una respuesta",
        "fr": "Une réponse n'a pas pu être terminée",
        "it": "Non è stato possibile completare una risposta",
        "pt": "Não foi possível concluir uma resposta",
    },
}

#: The same for a workflow's run.
WORKFLOW_TEXTS: dict[tuple[str, bool], dict[str, str]] = {
    ("needs_you", False): {
        "en": "The workflow is waiting for you",
        "el": "Η ροή εργασιών σε περιμένει",
        "de": "Der Workflow wartet auf dich",
        "es": "El flujo de trabajo te está esperando",
        "fr": "Le workflow vous attend",
        "it": "Il workflow ti sta aspettando",
        "pt": "O fluxo de trabalho está esperando por você",
    },
    ("automation", False): {
        "en": "The workflow has finished",
        "el": "Η ροή εργασιών ολοκληρώθηκε",
        "de": "Der Workflow ist fertig",
        "es": "El flujo de trabajo ha terminado",
        "fr": "Le workflow est terminé",
        "it": "Il workflow è terminato",
        "pt": "O fluxo de trabalho terminou",
    },
    ("automation", True): {
        "en": "The workflow could not be finished",
        "el": "Η ροή εργασιών δεν ολοκληρώθηκε",
        "de": "Der Workflow konnte nicht abgeschlossen werden",
        "es": "No se pudo terminar el flujo de trabajo",
        "fr": "Le workflow n'a pas pu être terminé",
        "it": "Non è stato possibile completare il workflow",
        "pt": "Não foi possível concluir o fluxo de trabalho",
    },
}

#: The same for a schedule itself, when no run of it could begin.
SCHEDULE_TEXTS: dict[tuple[str, bool], dict[str, str]] = {
    ("answer", True): {
        "en": "The schedule could not start",
        "el": "Το πρόγραμμα δεν ξεκίνησε",
        "de": "Der Zeitplan konnte nicht gestartet werden",
        "es": "No se pudo iniciar la programación",
        "fr": "Le planning n'a pas pu démarrer",
        "it": "Non è stato possibile avviare la pianificazione",
        "pt": "Não foi possível iniciar o agendamento",
    },
}

#: Whose sentences are its own; anything else is said as of a chat.
_TEXTS_OF = {"workflow": WORKFLOW_TEXTS, "schedule": SCHEDULE_TEXTS}


def _one_line(text: str, length: int) -> str:
    """``text`` on one line, cut to ``length``."""
    line = " ".join(text.split())
    return line if len(line) <= length else f"{line[:length - 1].rstrip()}…"


def title_of(title: str | None) -> str:
    """A title as one short line, or the app's name without one."""
    return _one_line(title or "", _TITLE_LENGTH) or _NO_TITLE


def agent_text(text: str) -> str:
    """What an agent wrote as one short line, without characters that control or cannot be seen.

    Those could turn the line around, hide words in it, or be refused by the
    database. Empty when nothing is left to read.
    """
    def kept(char: str) -> str:
        category = unicodedata.category(char)
        if category == "Cc":
            return " "
        return "" if category in ("Cf", "Cs", "Co") and char not in _JOINERS else char

    line = _one_line("".join(map(kept, text)), AGENT_TEXT_LENGTH)
    return line if line.strip(_JOINERS) else ""


def text_of(kind: str, failed: bool, language: str | None, *, target_kind: str = "run") -> str:
    """The sentence in ``language``, or in English when it is none of ours."""
    sentences = _TEXTS_OF.get(target_kind, TEXTS)[(kind, failed)]
    return sentences.get(language or _FALLBACK, sentences[_FALLBACK])
