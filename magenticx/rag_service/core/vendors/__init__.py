"""Everything a cloud vendor provides, behind one interface per capability.

* ``keys`` — wrap / unwrap / data keys (``KMS_BACKEND``: oci, azure, file). The
  same package as in the bridge and the other services, byte for byte.

**The rule:** a vendor SDK (``oci``, ``azure``) is imported only in
``core/vendors/<capability>/<vendor>.py``; the rest of the service talks to the
capability's ``base`` interface through its ``factory``. Moving to another cloud
is a new backend module plus configuration. Imports only here.
"""
