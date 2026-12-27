"""Generation DTOs: conversation titles, personalized new-chat suggestions and answers
to side questions, produced by the generation router's structured-output LLM calls."""
from typing import Any, Dict, List
from pydantic import BaseModel, Field


class TitleRequest(BaseModel):
    """Structured payload for generating a conversation title.

    ``user_input`` is the first user message, or an excerpt of a conversation
    branch (``/rename`` with no text). ``model`` is the conversation agent's
    effective main model for this user, resolved by the bridge (plan 47 §3.6):
    the title runs on it, on that provider's key, never on another model.
    """
    user_input: List[Dict[str, Any]]
    model: str = Field(min_length=3, max_length=256)


class ConversationTitle(BaseModel):
    """Structured LLM response carrying multiple generated title candidates."""
    titles: List[str]


class SuggestionsRequest(BaseModel):
    """Structured payload for generating personalized new-chat suggestions.

    ``model`` is the selected agent's effective main model for this user (plan 47 §3.6).
    """
    user_input: List[Dict[str, Any]]
    model: str = Field(min_length=3, max_length=256)


class ConversationSuggestions(BaseModel):
    """Structured LLM response carrying generated new-chat suggestions."""
    suggestions: List[str]


class SideQuestionRequest(BaseModel):
    """A question about a conversation (its recap) and the conversation, as text, to answer it from.

    ``model`` is the conversation agent's effective main model for this user (plan 47 §3.6).
    """
    question: str = Field(min_length=1, max_length=4_000)
    conversation: str = Field(min_length=1, max_length=100_000)
    model: str = Field(min_length=3, max_length=256)


class SideAnswer(BaseModel):
    """Structured LLM response: the answer to a side question, in markdown."""
    answer: str = Field(min_length=1)
