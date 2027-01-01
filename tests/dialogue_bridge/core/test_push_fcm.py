"""Google's push sender: the token request it signs, the message it sends, and what each refusal means.

Google is a stand-in; the signature is real and checked with the public key.
"""
from __future__ import annotations

import json
from urllib.parse import parse_qs

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from pydantic import SecretStr, ValidationError

from core.settings import PushSettings, SigningSettings, settings
from core.vendors.push import factory
from core.vendors.push.base import PushAddressGone, PushMessage, PushRejected, PushUnavailable, PushWithdrawal
from core.vendors.push.fcm import SCOPE, TOKEN_URL, FcmSender
from core.vendors.signing.base import SigningConfigError, SigningError
from core.vendors.signing.file import FileSigner

ACCOUNT = "push@some-project.iam.gserviceaccount.com"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
).decode()
MESSAGE = PushMessage(title="Trip to Rome", text="Your answer is ready", data={"kind": "answer"}, tag="c1", ttl_seconds=60)


class Google:
    """Answers the token request and the messages; keeps what it was asked."""

    def __init__(self) -> None:
        self.tokens: list[dict] = []
        self.messages: list[httpx.Request] = []
        self.token_status = 200
        self.reply = httpx.Response(200, json={"name": "sent"})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if str(request.url) == TOKEN_URL:
            assertion = parse_qs(request.content.decode())["assertion"][0]
            self.tokens.append(jwt.decode(assertion, KEY.public_key(), algorithms=["RS256"], audience=TOKEN_URL))
            return httpx.Response(self.token_status, json={"access_token": f"t{len(self.tokens)}", "expires_in": 3600})
        self.messages.append(request)
        return self.reply


@pytest.fixture
def google():
    return Google()


@pytest.fixture
def sender(google):
    return FcmSender(ACCOUNT, FileSigner(KEY), transport=httpx.MockTransport(google))


async def test_a_message_goes_to_the_accounts_project(google, sender):
    await sender.send("phone-1", MESSAGE)
    await sender.send("phone-2", MESSAGE)

    assert len(google.tokens) == 1, "one token serves the hour"
    assert google.tokens[0]["iss"] == ACCOUNT and google.tokens[0]["scope"] == SCOPE
    first = google.messages[0]
    assert str(first.url) == "https://fcm.googleapis.com/v1/projects/some-project/messages:send"
    assert first.headers["authorization"] == "Bearer t1"
    assert json.loads(first.content) == {
        "message": {
            "token": "phone-1",
            "notification": {"title": "Trip to Rome", "body": "Your answer is ready"},
            "data": {"kind": "answer", "tag": "c1"},
            "android": {"priority": "HIGH", "ttl": "60s", "notification": {"tag": "c1", "channel_id": "conversations"}},
        }
    }


async def test_taking_one_off_has_nothing_to_show(google, sender):
    """Nothing Android or the app could draw: no notification, no title, no text."""
    await sender.send("phone-1", PushWithdrawal(tag="c1:n1", ttl_seconds=60))
    assert json.loads(google.messages[0].content) == {
        "message": {
            "token": "phone-1",
            "data": {"type": "withdraw", "tag": "c1:n1"},
            "android": {"priority": "NORMAL", "ttl": "60s"},
        }
    }


def _refusal(status: int, code: str, **headers: str) -> httpx.Response:
    body = {"error": {"status": "SOMETHING", "message": "private detail", "details": [{"errorCode": code}]}}
    return httpx.Response(status, json=body, headers=headers)


@pytest.mark.parametrize(
    ("reply", "error", "code"),
    [
        (_refusal(404, "UNREGISTERED"), PushAddressGone, "UNREGISTERED"),
        (_refusal(403, "SENDER_ID_MISMATCH"), PushAddressGone, "SENDER_ID_MISMATCH"),
        (_refusal(400, "INVALID_ARGUMENT"), PushRejected, "INVALID_ARGUMENT"),
        (_refusal(429, "QUOTA_EXCEEDED"), PushUnavailable, "QUOTA_EXCEEDED"),
        (httpx.Response(503, text="<html>"), PushUnavailable, "HTTP_503"),
        (httpx.Response(400, json=["odd"]), PushRejected, "HTTP_400"),
    ],
)
async def test_what_a_refusal_means(google, sender, reply, error, code):
    google.reply = reply
    with pytest.raises(error) as caught:
        await sender.send("phone", MESSAGE)
    assert caught.value.code == code


async def test_google_says_when_to_come_back(google, sender):
    google.reply = _refusal(429, "QUOTA_EXCEEDED", **{"retry-after": "120"})
    with pytest.raises(PushUnavailable) as caught:
        await sender.send("phone", MESSAGE)
    assert caught.value.retry_after == 120


async def test_a_refused_token_is_asked_for_again(google, sender):
    google.reply = httpx.Response(401, json={"error": {"status": "UNAUTHENTICATED"}})
    with pytest.raises(PushUnavailable):
        await sender.send("phone", MESSAGE)
    google.reply = httpx.Response(200, json={})
    await sender.send("phone", MESSAGE)
    assert google.messages[-1].headers["authorization"] == "Bearer t2"


async def test_no_message_leaves_without_a_token(google, sender):
    google.token_status = 400
    with pytest.raises(PushUnavailable, match="TOKEN_400"):
        await sender.send("phone", MESSAGE)
    assert not google.messages


async def test_a_key_service_that_is_away_is_tried_again():
    class Away:
        async def sign(self, _signing_input: bytes) -> bytes:
            raise SigningError("away")

    with pytest.raises(PushUnavailable, match="SIGNING_FAILED"):
        await FcmSender(ACCOUNT, Away()).send("phone", MESSAGE)


# --- the settings ------------------------------------------------------------
def _push(monkeypatch, **values: str) -> PushSettings:
    for name in ("FCM_SERVICE_ACCOUNT", "FCM_PRIVATE_KEY", "FCM_KMS_KEY_ID", "FCM_KMS_KEY_VERSION"):
        monkeypatch.delenv(name, raising=False)
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    return PushSettings(_env_file=None)


def test_push_is_off_until_it_is_set_up(monkeypatch):
    assert factory.build_push_sender(_push(monkeypatch), settings.signing) is None


def test_the_local_key_is_one_line_of_the_env_file(monkeypatch):
    push = _push(monkeypatch, FCM_SERVICE_ACCOUNT=ACCOUNT, FCM_PRIVATE_KEY=PEM.replace("\n", "\\n"))
    assert push.private_key.get_secret_value().strip() == PEM.strip()
    assert isinstance(factory.build_push_sender(push, settings.signing), FcmSender)


@pytest.mark.parametrize("values", [
    {"FCM_SERVICE_ACCOUNT": ACCOUNT},
    {"FCM_SERVICE_ACCOUNT": "someone@example.com", "FCM_PRIVATE_KEY": PEM},
])
def test_half_a_setup_stops_the_boot(monkeypatch, values):
    with pytest.raises(ValidationError):
        _push(monkeypatch, **values)


def test_a_broken_key_stops_the_boot(monkeypatch):
    push = _push(monkeypatch, FCM_SERVICE_ACCOUNT=ACCOUNT, FCM_PRIVATE_KEY="not a key")
    with pytest.raises(SigningConfigError, match="FCM_PRIVATE_KEY"):
        factory.build_push_sender(push, settings.signing)


def test_without_a_local_key_the_hsm_signs_with_the_push_key(monkeypatch):
    asked = {}
    monkeypatch.setattr(
        factory, "build_hsm_signer", lambda _cfg, *, key_id, key_version: asked.update(id=key_id, version=key_version)
    )
    push = _push(monkeypatch, FCM_SERVICE_ACCOUNT=ACCOUNT, FCM_KMS_KEY_ID="push-key", FCM_KMS_KEY_VERSION="v1")
    assert factory.build_push_sender(push, SigningSettings.model_construct(backend="oci")) is not None
    assert asked == {"id": "push-key", "version": "v1"}


def test_the_key_never_shows():
    push = PushSettings.model_construct(service_account=ACCOUNT, private_key=SecretStr(PEM))
    assert "PRIVATE KEY" not in repr(push)
