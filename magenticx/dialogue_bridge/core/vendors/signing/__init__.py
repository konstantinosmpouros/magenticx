"""Session-token signers: an RS256 signature from whichever HSM ``SESSION_SIGNING_BACKEND`` names.

``base`` is the ``Signer`` interface; ``oci``, ``azure`` and ``file`` are the
backends; ``factory`` picks one. The keyring around them (public keys per kid,
the self-check of every signature) is vendor-neutral and lives in
``core.auth.signing``. Imports only here.
"""
