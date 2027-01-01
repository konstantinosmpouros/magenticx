"""Which models may be picked: every one the catalogue offers for chat.

Here and not with the custom agents that check their spec against it: a
workflow's ``llm`` step asks the same, and the workflow engine must not import
the agents (they have tools that build workflows).
"""
from __future__ import annotations

from typing import Any

from core.settings import settings
from harness.models.catalog import CATALOG, model_facts
from harness.models.credentials import current_credentials
from harness.models.spec import is_custom_provider_id, provider_of


def is_offered_model(spec: str | None) -> bool:
    """Whether the model catalogue offers ``spec`` as a chat model (a known window, tool calling, not hidden).

    Which of the offered models a given user may pick — their active
    providers' — is the bridge's check (``422 model_provider_inactive``).
    A user's custom server (plan 47 §3.12) is described only by a call that
    carries it: without it (a save) a well-formed custom spec is the bridge's
    to vouch for, since only the bridge knows that user's servers.
    """
    provider = provider_of(spec or "")
    if is_custom_provider_id(provider) and current_credentials().endpoint(provider or "") is None:
        return True
    facts = model_facts(spec)
    return facts is not None and facts.chat_offered


def agent_model_options() -> list[dict[str, Any]]:
    """Every model the catalogue offers, with the one the builder preselects:
    ``DEFAULT_AGENT_MODEL`` when offered, else the first."""
    offered = [facts for facts in CATALOG.all() if facts.chat_offered]
    preferred = settings.registry.default_agent_model
    default = preferred if any(f.spec == preferred for f in offered) else (offered[0].spec if offered else None)
    return [{"id": f.spec, "label": f.name, "default": f.spec == default} for f in offered]


__all__ = ["agent_model_options", "is_offered_model"]
