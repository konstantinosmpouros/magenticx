"""Push senders: a notification handed to whoever delivers it to the phone.

``base`` is the ``PushSender`` interface and its errors; ``fcm`` (Google, for
Android) is the one backend; ``factory`` builds it from the settings. What is
told, to whom and when is vendor-neutral and lives in ``engine.notifications``.
Imports only here.
"""
