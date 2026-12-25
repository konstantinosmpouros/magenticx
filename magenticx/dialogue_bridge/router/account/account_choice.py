"""The steps of a sign-in that asks which account of the identity provider to use.

``core.auth.account_choice`` tells the story. Here are its routes: the sign-in page
reads the open question and sends the browser on with the answer, and the identity
provider returns the browser after it signed the person out there. All of them work
only in the browser that started the sign-in, and none needs a session. They have no
limit of their own, like the callback: each needs a step that a limited start created.
"""
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse

from core.auth.account_choice import (
    SignInIntent,
    ask_for_account,
    consume_sign_out,
    expect_sign_out,
    read_choice,
)
from core.auth.oidc import OIDC_FLOW_TTL_SECONDS, SilentAnswer, Step, begin_login
from core.auth.session import get_oidc_binding, issue_oidc_binding_cookie
from core.logging import get_logger
from core.settings import settings
from core.vendors.identity import factory as identity_factory
from core.vendors.identity.base import IdentityError
from engine.account.auth import oidc_redirect_uri
from router.account.sign_in_landings import app_landing, link_landing, with_query
from schema import AccountChoiceOut

router = APIRouter()
logger = get_logger(__name__)

#: A choice's id: URL-safe base64 of 32 random bytes.
CHOICE_ID_PATTERN = r"^[A-Za-z0-9_-]{43}$"


class NextStep(RedirectResponse):
    """A redirect after which the same sign-in goes on: the browser keeps its binding."""

    def __init__(self, url: str, binding: str) -> None:
        super().__init__(url, status_code=status.HTTP_302_FOUND, headers={"Cache-Control": "no-store"})
        issue_oidc_binding_cookie(self, binding, OIDC_FLOW_TTL_SECONDS)


def _login_page(intent: SignInIntent, query: dict) -> str:
    """The sign-in page, still in "add another account" mode when that is what was started."""
    if intent.park:
        query = {**query, "add": "1"}
    base = settings.identity.login_error_redirect
    return with_query(base, query) if query else base


def _refuse(intent: SignInIntent, reason: str) -> RedirectResponse:
    """End the sign-in with a reason, where whoever started it can see it."""
    if intent.link_user_id is not None:
        return link_landing("failed", "failed")
    if intent.app_login is not None:
        return app_landing(intent.app_login, {"error": reason})
    return RedirectResponse(_login_page(intent, {"sso": reason}), status_code=status.HTTP_302_FOUND)


async def _go_on(
    request: Request, intent: SignInIntent, step: Step, binding: str, *, expected_subject: str | None = None
) -> RedirectResponse:
    """Send the browser to the IdP for the next step of the same sign-in."""
    try:
        url = await begin_login(
            oidc_redirect_uri(request, intent.provider),
            binding=binding,
            provider=intent.provider,
            park=intent.park,
            link_user_id=intent.link_user_id,
            app_login=intent.app_login,
            step=step,
            expected_subject=expected_subject,
        )
    except IdentityError:
        logger.error("oidc_login_step_failed", "Could not go on with the sign-in", failure_reason="oidc_login_step_failed")
        return _refuse(intent, "failed")
    return NextStep(url, binding)


async def after_silent_step(request: Request, answer: SilentAnswer, intent: SignInIntent) -> RedirectResponse:
    """Go on after the IdP said, without showing a page, who is signed in there."""
    binding = get_oidc_binding(request)
    if binding is None:  # the callback has checked it already
        return _refuse(intent, "failed")
    if answer.session is None and not answer.refused:
        return await _go_on(request, intent, "form", binding)
    try:
        if answer.step == "sign_out":
            if answer.session is None:
                # Without an id_token the IdP would sign out but never send the browser back.
                return _refuse(intent, "open_session")
            url = await identity_factory.get_identity_provider(intent.provider).sign_out_url(answer.session.id_token)
            await expect_sign_out(intent, binding)
            return NextStep(url, binding)
        # `check`, or `enter` when another account is open by now: ask.
        choice_id = await ask_for_account(intent, answer.session.identity if answer.session else None, binding)
    except IdentityError as exc:
        logger.error(
            "oidc_account_choice_failed", "Could not go on with the account choice",
            failure_reason="oidc_account_choice_failed", reason=str(exc)[:160],
        )
        return _refuse(intent, "failed")
    logger.info("oidc_account_choice_asked", "Asked which account to enter with", named=answer.session is not None)
    return NextStep(_login_page(intent, {"choice": choice_id}), binding)


@router.get("/oidc/choice", response_model=AccountChoiceOut)
async def account_choice(
    request: Request, response: Response, choice_id: str = Query(alias="id", pattern=CHOICE_ID_PATTERN)
) -> AccountChoiceOut:
    """The open question, for the panel on the sign-in page. Reading does not answer it."""
    choice = await read_choice(choice_id, get_oidc_binding(request))
    if choice is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This sign-in is no longer waiting.")
    response.headers["Cache-Control"] = "no-store"
    ident, intent = settings.identity, choice.intent
    return AccountChoiceOut(
        label=ident.provider_label(intent.provider),
        brand=ident.provider_brand(intent.provider),
        name=choice.name,
        email=choice.email,
        # The page can simply close the panel only when it is where the sign-in began.
        started_here=intent.link_user_id is None and intent.app_login is None,
    )


@router.get("/oidc/choice/continue")
async def continue_with_account(
    request: Request,
    account: Literal["current", "other", "cancel"],
    choice_id: str = Query(alias="id", pattern=CHOICE_ID_PATTERN),
) -> RedirectResponse:
    """Go on with the answer. A navigation, not a call: the browser has to follow it to the IdP."""
    binding = get_oidc_binding(request)
    choice = await read_choice(choice_id, binding, consume=True)
    if choice is None or binding is None:
        return RedirectResponse(
            with_query(settings.identity.login_error_redirect, {"sso": "failed"}), status_code=status.HTTP_302_FOUND
        )
    intent = choice.intent
    if account == "other":
        return await _go_on(request, intent, "sign_out", binding)
    if account == "current":
        if choice.subject is None or intent.link_user_id is not None:
            # Nobody we could name, or a link, which needs the password: the IdP's form.
            return await _go_on(request, intent, "form", binding)
        return await _go_on(request, intent, "enter", binding, expected_subject=choice.subject)
    if intent.link_user_id is not None:
        return RedirectResponse(settings.identity.post_login_redirect, status_code=status.HTTP_302_FOUND)
    if intent.app_login is not None:
        return app_landing(intent.app_login, {"error": "cancelled"})
    return RedirectResponse(_login_page(intent, {}), status_code=status.HTTP_302_FOUND)


@router.get("/oidc/signed-out")
async def signed_out(request: Request) -> RedirectResponse:
    """The browser is back from the IdP's sign-out: open the IdP's form.

    The address is registered at the IdP, and anyone may open it. Without a
    sign-in that waits for this browser it only shows the sign-in page.
    """
    binding = get_oidc_binding(request)
    intent = await consume_sign_out(binding)
    if intent is None or binding is None:
        return RedirectResponse(settings.identity.login_error_redirect, status_code=status.HTTP_302_FOUND)
    return await _go_on(request, intent, "form", binding)
