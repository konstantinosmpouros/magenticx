"""Everything a cloud or identity vendor provides, behind one interface per capability.

* ``keys`` — wrap / unwrap / data keys (``KMS_BACKEND``: oci, azure, file);
* ``signing`` — the session-token signer (``SESSION_SIGNING_BACKEND``: oci, azure, file);
* ``identity`` — sign-in (``IDENTITY_PROVIDERS``: entra and any number of OIDC IdPs).

**The rule:** a vendor SDK (``oci``, ``azure``, ``msal``) is imported only in
``core/vendors/<capability>/<vendor>.py``; the rest of the service talks to the
capability's ``base`` interface through its ``factory``. Moving to another cloud
or IdP is a new backend module plus configuration. ``tests/dialogue_bridge/core/
test_vendor_imports.py`` fails if a vendor SDK is imported anywhere else.
Imports only here.
"""
