"""Session-JWT signing keys: who signs a token, and which public keys verify one.

This replaces Vault Transit (plan 29, Part B). Transit kept the RSA private key
inside Vault, which was the right custody model — but minting any token needed
``transit/sign``, and Vault seals itself on every reboot, so after a restart
nobody could log in until a human unsealed it with 2 of 3 keys.

**Production signs inside a cloud HSM** (``SESSION_SIGNING_BACKEND``: ``oci`` on
Dennis, or ``azure``), using an HSM-protected RSA key. The vendor code lives in
``core.vendors.signing``; this module only holds the vendor-neutral keyring. The
private key never exists outside the HSM, so the custody property Transit gave
us is kept, and there is no sealed state to recover from. Only the SHA-256
digest of ``header.payload`` is sent, so token claims never leave.

**Local development signs with a file key** (``SESSION_SIGNING_BACKEND=file``).
A laptop cannot reach the HSM and must never hold a production credential. The
file backend is refused outside development/test by settings validation, and a
test fails CI if the Dennis compose ever selects it.

**Verification is always local.** Every public key the bridge accepts is loaded
from ``<public_keys_dir>/<kid>.pem`` when the keyring is built, so the request
path never makes a network call, and the bridge boots even if the HSM is
unreachable. Signing, by contrast, fails closed per request: an HSM error means
no token is issued, never a fallback.

**Every signature is checked before it leaves the process.** The keyring
verifies what the signer returned against the pinned public key for the active
``kid``. A misconfigured key version, a swapped public key file, or anything
returning the wrong bytes surfaces as a clean signing error at login — not as a
token that every later request would reject.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from core.logging import get_logger
from core.settings import SigningSettings, settings
from core.vendors.signing import factory as signer_factory
from core.vendors.signing.base import Signer, SigningConfigError, SigningError
from core.vendors.signing.file import MIN_RSA_KEY_BITS

logger = get_logger(__name__)


@dataclass(frozen=True)
class Keyring:
    """The active signer plus every public key the bridge will accept.

    ``public_pems`` is keyed by ``kid``. It holds the active key, any further
    HSM key versions still inside their drain window after a rotation, and the
    verify-only legacy keys — including the exported Vault Transit key, which
    keeps pre-migration sessions valid until they age out.
    """

    backend: str
    active_kid: int
    signer: Signer
    public_pems: dict[int, str]
    _public_keys: dict[int, rsa.RSAPublicKey] = field(repr=False)

    def public_key_pem(self, kid: int) -> str | None:
        """The PEM for ``kid``, or ``None`` if the bridge does not accept it."""
        return self.public_pems.get(kid)

    async def sign(self, signing_input: bytes) -> bytes:
        """Sign with the active key, then prove the signature before returning it."""
        signature = await self.signer.sign(signing_input)
        try:
            self._public_keys[self.active_kid].verify(
                signature, signing_input, padding.PKCS1v15(), hashes.SHA256()
            )
        except InvalidSignature as exc:
            logger.error(
                "session_signing_selfcheck_failed",
                "A freshly signed session token did not verify against the pinned public key",
                active_kid=self.active_kid,
                signing_backend=self.backend,
                failure_reason="signature_selfcheck_failed",
            )
            raise SigningError(
                f"Signature does not verify against the public key for kid {self.active_kid}."
            ) from exc
        return signature


def _load_public_key(pem: bytes, source: str) -> tuple[rsa.RSAPublicKey, str]:
    try:
        key = serialization.load_pem_public_key(pem)
    except ValueError as exc:
        raise SigningConfigError(f"{source} is not a valid PEM public key.") from exc
    if not isinstance(key, rsa.RSAPublicKey):
        raise SigningConfigError(f"{source} is not an RSA public key; RS256 needs RSA.")
    if key.key_size < MIN_RSA_KEY_BITS:
        raise SigningConfigError(f"{source} is a {key.key_size}-bit key; at least {MIN_RSA_KEY_BITS} is required.")
    # Re-serialize so every PEM handed to PyJWT is in one canonical form,
    # whatever line endings or headers the file arrived with.
    canonical = key.public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode("ascii")
    return key, canonical


def _read_public_key_file(directory: Path, kid: int) -> tuple[rsa.RSAPublicKey, str]:
    path = directory / f"{kid}.pem"
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise SigningConfigError(
            f"No readable public key for kid {kid} at {path}. Every accepted kid needs its .pem."
        ) from exc
    return _load_public_key(raw, str(path))


def build_keyring(cfg: SigningSettings) -> Keyring:
    """Build the keyring, failing closed on anything missing or malformed.

    Called once at boot (see ``main.lifespan``) so a bad key file stops the
    container before it serves traffic; Swarm then keeps the healthy old task.
    It deliberately does **not** call the HSM: verification must work, and existing
    sessions must stay alive, even while it is unreachable.
    """
    directory = Path(cfg.public_keys_dir)
    public_keys: dict[int, rsa.RSAPublicKey] = {}
    public_pems: dict[int, str] = {}

    signer, derived_public = signer_factory.build_signer(cfg)
    if derived_public is not None:
        # The dev key's public half is derived, not read, so it can never drift
        # from the private key that signs.
        public_keys[cfg.active_kid] = derived_public
        public_pems[cfg.active_kid] = derived_public.public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        ).decode("ascii")
        verify_kids: tuple[int, ...] = cfg.legacy_kids
    else:
        # Every HSM version still listed (the active one plus any in its drain
        # window after a rotation) and every legacy kid needs a public key file.
        verify_kids = tuple(sorted(cfg.key_versions)) + cfg.legacy_kids

    for kid in verify_kids:
        key, pem = _read_public_key_file(directory, kid)
        public_keys[kid] = key
        public_pems[kid] = pem

    if cfg.active_kid not in public_keys:
        raise SigningConfigError(f"The active kid {cfg.active_kid} has no public key.")

    keyring = Keyring(
        backend=cfg.backend,
        active_kid=cfg.active_kid,
        signer=signer,
        public_pems=public_pems,
        _public_keys=public_keys,
    )
    logger.info(
        "session_signing_keyring_loaded",
        "Session signing keyring loaded",
        signing_backend=cfg.backend,
        active_kid=cfg.active_kid,
        accepted_kids=sorted(public_pems),
    )
    return keyring


_keyring: Keyring | None = None


def get_keyring() -> Keyring:
    """The process-wide keyring, built on first use.

    Lazy so importing this module has no side effects (tests drive the ASGI app
    without its lifespan); ``main.lifespan`` calls it eagerly so production
    fails at boot rather than on the first login. Building is synchronous with
    no awaits, so two coroutines cannot race to build it.
    """
    global _keyring
    if _keyring is None:
        _keyring = build_keyring(settings.signing)
    return _keyring
