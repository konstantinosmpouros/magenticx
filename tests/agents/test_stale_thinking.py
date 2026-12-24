"""A chat goes on when its tools change under it (plan 53): the 400 for stale thinking is recovered.

Seen live: Gmail switched on in the middle of a chat, and Claude refused every
later turn ("The block is bound to a different conversation"). Pinned here:

* that 400 is answered by the same call once more, asking to drop the stale
  thinking, effort kept, in the shape the API takes;
* the run's later calls ask for it at once; a new run does not;
* a second refusal, any other error and another provider's pass straight through.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import HumanMessage

import harness.middlewares.stale_thinking as stale
from harness.middlewares import StaleThinkingMiddleware
from harness.models.providers import provider_adapter

REFUSED = ("400 messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different "
           "conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior`")


class Request(SimpleNamespace):
    def override(self, **changes):
        return Request(**{**vars(self), **changes})


@pytest.fixture
def call(monkeypatch):
    """``call(middleware, *outcomes)`` runs one model call; returns the answer and the settings of each attempt."""
    monkeypatch.setattr(stale, "model_spec_of", lambda model: model)

    async def run(middleware, *outcomes, model="anthropic:claude-opus-5-6"):
        left, sent = list(outcomes), []

        async def handler(request):
            sent.append(request.model_settings)
            outcome = left.pop(0)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        try:
            return await middleware.awrap_model_call(Request(model=model, model_settings={"effort": "high"}), handler), sent
        except ValueError as exc:
            return exc, sent

    return run


async def test_the_refused_call_goes_again_without_the_stale_thinking(call):
    middleware = StaleThinkingMiddleware()
    answer, (first, second) = await call(middleware, ValueError(REFUSED), "answer")
    assert answer == "answer" and first == {"effort": "high"}
    assert second["effort"] == "high"
    assert second["thinking"]["block_binding"] == {"prefix_mismatch_behavior": "drop_block"}
    # The same run's next call does not have to be refused first; a new run starts clean.
    assert (await call(middleware, "next"))[1] == [second]
    assert (await call(StaleThinkingMiddleware(), "fresh"))[1] == [first]


async def test_only_that_refusal_is_repeated_and_only_once(call):
    answer, sent = await call(StaleThinkingMiddleware(), ValueError(REFUSED), ValueError(REFUSED))
    assert isinstance(answer, ValueError) and len(sent) == 2
    answer, sent = await call(StaleThinkingMiddleware(), ValueError("400 prompt is too long"))
    assert isinstance(answer, ValueError) and len(sent) == 1
    answer, sent = await call(StaleThinkingMiddleware(), ValueError(REFUSED), model="openai:gpt-6")
    assert isinstance(answer, ValueError) and len(sent) == 1


def test_the_request_langchain_builds_carries_the_setting_and_its_beta():
    settings = provider_adapter("anthropic").stale_thinking_settings({"effort": "high"}, ValueError(REFUSED))
    model = ChatAnthropic(model="claude-opus-5-6", api_key="x")
    payload = model._get_request_payload([HumanMessage("hi")], effort="high", **settings)
    assert payload["thinking"] == {"type": "adaptive", "display": "summarized",
                                   "block_binding": {"prefix_mismatch_behavior": "drop_block"}}
    assert payload["betas"] == ["thinking-binding-controls-2026-08-01"]
