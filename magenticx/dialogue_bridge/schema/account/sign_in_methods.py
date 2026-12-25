"""Sign-in methods (Settings → Security) and the login page's provider list, bridge → UI.

camelCase on this edge, like every other bridge → UI shape:

* ``SignInProviderOut`` — one configured identity provider (``/v1/auth/config``
  ``providers``, and the ones an account could still link).
* ``SignInMethodsResponse`` — the account's methods: the primary one (``id``
  null, never removable) and the linked ones, plus what it could link.
* ``LinkStart`` / ``LinkStartOut`` — start linking a provider; the SPA then
  navigates to ``url`` (the IdP's authorize URL).
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from schema.base import UTCDateTime

#: A provider id on the wire (``IDENTITY_PROVIDERS``: a-z, 0-9, _).
SIGN_IN_PROVIDER_PATTERN = r"^[a-z][a-z0-9_]{0,31}$"
#: A linked method's id (a UUID).
SIGN_IN_METHOD_ID_PATTERN = r"^[0-9a-fA-F-]{36}$"

ProviderKindOut = Literal["entra", "oidc"]
#: Whose sign-in button a provider gets (its logo and face); ``None`` is neutral.
ProviderBrandOut = Literal["microsoft", "keycloak", "authentik", "zitadel", "authelia", "google", "aws", "oracle"]


class SignInProviderOut(BaseModel):
    """One configured identity provider: its id, button label, kind and brand."""

    id: str
    label: str
    kind: ProviderKindOut
    brand: Optional[ProviderBrandOut] = None


class AccountChoiceOut(BaseModel):
    """``GET /v1/auth/oidc/choice``: the account that is open at the provider, for "this one, or another?".

    ``name`` and ``email`` are null when the provider would not say who it is.
    ``startedHere`` is false when the sign-in began elsewhere (the mobile app, a link
    from Settings), so closing the question has to lead back there.
    """

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    label: str
    brand: Optional[ProviderBrandOut] = None
    name: Optional[str] = None
    email: Optional[str] = None
    started_here: bool = Field(alias="startedHere")


class SignInMethodOut(BaseModel):
    """One way into the account."""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    id: Optional[str] = None
    provider: str
    label: str
    kind: Optional[ProviderKindOut] = None
    brand: Optional[ProviderBrandOut] = None
    email: Optional[str] = None
    primary: bool
    created_at: Optional[UTCDateTime] = Field(default=None, alias="createdAt")
    last_used_at: Optional[UTCDateTime] = Field(default=None, alias="lastUsedAt")


class SignInMethodsResponse(BaseModel):
    """``GET /v1/auth/identities``."""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    methods: list[SignInMethodOut]
    linkable: list[SignInProviderOut]
    max_linked: int = Field(alias="maxLinked")


class LinkStart(BaseModel):
    """``POST /v1/auth/identities/link``: the provider to link."""

    model_config = ConfigDict(extra="forbid")

    provider: str = Field(pattern=SIGN_IN_PROVIDER_PATTERN)


class LinkStartOut(BaseModel):
    """Where the SPA sends the browser to sign in at the provider being linked."""

    url: str
