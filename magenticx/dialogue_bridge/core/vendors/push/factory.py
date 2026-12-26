"""The push sender of this deployment, or none when push is not set up."""
from __future__ import annotations

from core.settings import PushSettings, SigningSettings
from core.vendors.push.base import PushSender
from core.vendors.push.fcm import FcmSender
from core.vendors.signing.factory import build_hsm_signer
from core.vendors.signing.file import build_file_signer


def build_push_sender(push: PushSettings, signing: SigningSettings) -> PushSender | None:
    """Google's sender, signing with the local key or, without one, with the key in the session signer's HSM.

    Raises ``SigningConfigError`` for a key that cannot be used. Calls no network.
    """
    if not push.enabled:
        return None
    if push.private_key.get_secret_value():
        signer, _public = build_file_signer(push.private_key, name="FCM_PRIVATE_KEY")
    else:
        signer = build_hsm_signer(signing, key_id=push.kms_key_id, key_version=push.kms_key_version)
    return FcmSender(push.service_account, signer)
