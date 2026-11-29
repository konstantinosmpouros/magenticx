"""An agent's icon on the wire: a Lucide icon name, nothing else.

The UI looks an icon up by name and never renders the value itself, but the
value is still user input that is stored and served back, so it is held to the
shape of a name: kebab-case (``brain-circuit``) or the PascalCase export name
older agents carry (``BrainCircuit``), at most 64 characters.

Writes from the browser are **rejected** (422) when the icon is not a name —
that is the user's own input. Reads are **coerced** to ``"bot"`` instead, so a
row stored before this check (an emoji, a sentence) still lists and opens.
The agents service applies the same rule to the definitions it loads.
"""
import re

AGENT_ICON_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
#: What a stored icon that is not a name is served as.
DEFAULT_AGENT_ICON = "bot"


def check_agent_icon(icon: object) -> str:
    """A written icon, trimmed; raises ``ValueError`` when it is not a name."""
    if icon is None:
        return ""
    if not isinstance(icon, str):
        raise ValueError("icon must be a Lucide icon name.")
    text = icon.strip()
    if text and not AGENT_ICON_RE.fullmatch(text):
        raise ValueError(
            "icon must be a Lucide icon name: letters, digits and hyphens, at most 64 characters."
        )
    return text


def coerce_agent_icon(icon: object) -> str:
    """A read icon: trimmed, ``""`` for none, ``"bot"`` when it is not a name."""
    try:
        return check_agent_icon(icon)
    except ValueError:
        return DEFAULT_AGENT_ICON
