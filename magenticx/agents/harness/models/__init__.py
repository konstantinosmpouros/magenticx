"""How the agents' chat models are built (plan 47 §3.11).

``factory`` builds a spec's model on the request's key (``credentials``);
``spec`` parses ``provider:model`` specs; ``catalog`` (with ``facts``) says
what each model can do; ``providers/`` holds one module per provider;
``slots`` resolves an agent's model slots and the user's overrides;
``side_calls`` runs titles and suggestions on the conversation's main model;
``effort`` sends the user's reasoning effort per call; ``errors`` maps a
provider's refusals to the codes the bridge understands.
"""

from harness.models.credentials import ProviderCredentials, current_credentials
from harness.models.effort import (
    EffortMiddleware,
    default_effort,
    effort_model_settings,
    parse_effort,
    supported_efforts,
)
from harness.models.factory import build_chat_model, harness_key, model_spec_of

__all__ = [
    "EffortMiddleware",
    "ProviderCredentials",
    "build_chat_model",
    "current_credentials",
    "default_effort",
    "effort_model_settings",
    "harness_key",
    "model_spec_of",
    "parse_effort",
    "supported_efforts",
]
