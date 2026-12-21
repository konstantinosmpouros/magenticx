"""Create mAgenticX's client and test users inside IdPs that are set up through their API (plan 55).

Keycloak and Authentik read their client from files ``setup.py`` writes. These
IdPs generate the client id themselves, so once they run this script asks for
one through their own API and writes it where the bridge reads it:
``.local/bridge.env`` (``OIDC_<ID>_CLIENT_ID``) and ``.local/<idp>/client_secret``.

usage: python provision.py [zitadel]

Run it after the IdP is up and before (re)starting the bridge. It is safe to run
again: an IdP already provisioned (``.local/<idp>/provisioned.json``) is left
alone. Standard library only; nothing secret is printed.
"""
from __future__ import annotations

import http.client
import json
import socket
import ssl
import sys
import time
from pathlib import Path

OUT = Path(__file__).resolve().parent / ".local"
REDIRECT_URI = "http://localhost:8050/api/v1/auth/oidc/callback"
ALLOWED_GROUP = "magenticx-users"


class _LoopbackHTTPS(http.client.HTTPSConnection):
    """https://<name>.localhost:<port> from the host: every *.localhost is 127.0.0.1.

    The OS resolver does not know the name, so connect to 127.0.0.1 and verify the
    certificate (and send SNI) for the IdP's own name.
    """

    def __init__(self, hostname: str, port: int) -> None:
        context = ssl.create_default_context(cafile=str(OUT / "ca.pem"))
        super().__init__("127.0.0.1", port, context=context, timeout=30)
        self._hostname = hostname

    def connect(self) -> None:
        sock = socket.create_connection(("127.0.0.1", self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self._hostname)


def _call(hostname: str, port: int, method: str, path: str, token: str | None, body=None):
    conn = _LoopbackHTTPS(hostname, port)
    headers = {"Host": f"{hostname}:{port}", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    conn.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
    response = conn.getresponse()
    data = response.read()
    if response.status >= 300:
        raise RuntimeError(f"{method} {path} -> {response.status}: {data[:300].decode(errors='replace')}")
    return json.loads(data) if data else {}


def _wait_ready(hostname: str, port: int, path: str, attempts: int = 90) -> None:
    """Poll ``path`` until the IdP answers 200 (it may still be migrating its database)."""
    for _ in range(attempts):
        try:
            conn = _LoopbackHTTPS(hostname, port)
            conn.request("GET", path, headers={"Host": f"{hostname}:{port}"})
            if conn.getresponse().status == 200:
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(5)
    raise RuntimeError(f"{hostname} never became ready")


def _set_bridge_env(key: str, value: str) -> None:
    """Set ``key=value`` in ``.local/bridge.env``, keeping the other lines."""
    path = OUT / "bridge.env"
    lines = [l for l in path.read_text(encoding="utf-8").splitlines() if not l.startswith(f"{key}=")]
    path.write_text("\n".join(lines + [f"{key}={value}"]) + "\n", encoding="utf-8")


def zitadel() -> None:
    """Project with two roles, a web OIDC app (PKCE, roles + user info in the id_token), two users."""
    done = OUT / "zitadel/provisioned.json"
    if done.exists():
        print("zitadel: already provisioned")
        return
    pat = OUT / "zitadel/machinekey/pat"
    for _ in range(60):  # Zitadel writes the token once its first instance is set up
        if pat.exists() and pat.read_text().strip():
            break
        time.sleep(5)
    token = pat.read_text().strip()
    host, port = "zitadel.localhost", 20443
    _wait_ready(host, port, "/debug/ready")

    def call(method: str, path: str, body: dict | None = None) -> dict:
        return _call(host, port, method, path, token, body)

    project = call("POST", "/management/v1/projects", {"name": "magenticx", "projectRoleAssertion": True})["id"]
    call(
        "POST",
        f"/management/v1/projects/{project}/roles/_bulk",
        {"roles": [{"key": ALLOWED_GROUP, "displayName": ALLOWED_GROUP}, {"key": "outsiders", "displayName": "outsiders"}]},
    )
    app = call(
        "POST",
        f"/management/v1/projects/{project}/apps/oidc",
        {
            "name": "mAgenticX",
            "redirectUris": [REDIRECT_URI],
            "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
            "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
            "appType": "OIDC_APP_TYPE_WEB",
            "authMethodType": "OIDC_AUTH_METHOD_TYPE_BASIC",
            "version": "OIDC_VERSION_1_0",
            "accessTokenType": "OIDC_TOKEN_TYPE_BEARER",
            # The bridge reads only the id_token: put the roles and the email in it.
            "idTokenRoleAssertion": True,
            "idTokenUserinfoAssertion": True,
            # Allows the http://localhost redirect URI.
            "devMode": True,
        },
    )
    passwords = json.loads((OUT / "users.json").read_text())
    for name, role in (("zt-tester", ALLOWED_GROUP), ("zt-outsider", "outsiders")):
        user = call(
            "POST",
            "/management/v1/users/human/_import",
            {
                "userName": name,
                "profile": {"firstName": "Zitadel", "lastName": name.split("-", 1)[-1].title()},
                "email": {"email": f"{name}@zitadel.localhost", "isEmailVerified": True},
                "password": passwords[name],
                "passwordChangeRequired": False,
            },
        )["userId"]
        call("POST", f"/management/v1/users/{user}/grants", {"projectId": project, "roleKeys": [role]})

    (OUT / "zitadel/client_secret").write_text(app["clientSecret"], encoding="utf-8")
    _set_bridge_env("OIDC_ZITADEL_CLIENT_ID", app["clientId"])
    done.write_text(json.dumps({"project": project, "app": app["appId"]}), encoding="utf-8")
    print("zitadel: provisioned (client id in bridge.env, secret in zitadel/client_secret)")


PROVISIONERS = {"zitadel": zitadel}

if __name__ == "__main__":
    for idp in sys.argv[1:] or PROVISIONERS:
        PROVISIONERS[idp]()
