"""Where the browser lands when a sign-in ends: fixed addresses of our configuration, never from the request."""
from __future__ import annotations

from urllib.parse import urlencode

from fastapi import status
from fastapi.responses import RedirectResponse

from core.auth.oidc import AppLogin
from core.settings import settings


def with_query(base: str, query: dict) -> str:
    """Append a query string to a configured redirect, whether or not it has one."""
    return f"{base}{'&' if '?' in base else '?'}{urlencode(query)}"


def app_landing(app_login: AppLogin, query: dict) -> RedirectResponse:
    """Open the app that started the sign-in, on its configured address, with a code or an error.

    The app is unknown only if its entry was removed while the person was
    signing in; then the browser is left on our own login page.
    """
    address = settings.identity.app_returns.get(app_login.app)
    if address is None:
        return RedirectResponse(settings.identity.login_error_redirect, status_code=status.HTTP_302_FOUND)
    # deepcode ignore OR: an address of APP_SIGN_IN_RETURNS, never one from the request
    return RedirectResponse(
        with_query(address, query), status_code=status.HTTP_302_FOUND, headers={"Cache-Control": "no-store"}
    )


def link_landing(outcome: str, reason: str | None = None) -> RedirectResponse:
    """Back into the app after a link (Settings → Security picks up ``?link=``).

    The person is still signed in either way: a link never touches the session.
    ``reason`` is one of the callback's fixed codes, never input.
    """
    query = {"link": "done"} if outcome == "done" else {"link": "failed", "reason": reason or "failed"}
    return RedirectResponse(with_query(settings.identity.post_login_redirect, query), status_code=status.HTTP_302_FOUND)
