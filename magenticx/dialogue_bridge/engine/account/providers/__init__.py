"""Model providers per user (plan 47): the lifecycle, the daily check, and credential delivery.

**The lifecycle** (§3.2) is configure → key → validate → enable, one state per
(user, provider), derived from one ``user_providers`` row (no row =
``not_configured``; :func:`provider_state`). **Only ``active`` feeds anything
else**: the pickers, the runs and the side calls.

* **Save a key** — plan 46's store seals it (``user_secrets.put``, purpose
  ``llm_provider:<provider_id>:api_key``) inside the request's transaction,
  then the agents service tests it (``POST /providers/{id}/validate``, the key
  in ``X-Provider-Credentials``). A key the provider rejects (``auth``) is
  **not stored**: the transaction is rolled back, so a replaced key stays as it
  was, and the route answers ``422 provider_key_rejected``. A provider that
  cannot be reached leaves ``configured``; a pass gives ``validated`` — or
  ``active`` again when it was switched on before (a replaced broken key).
* **Test** re-runs the call with the stored key; a rejection now marks the
  provider ``broken``.
* **Turn on** needs a passed test (``409 provider_not_validated``); **turn
  off** works from any state at once, without a fresh sign-in.
* **Remove** deletes the key and the row.
* **Broken** is also set by any model call that the provider refused (agents
  answers ``401 provider_key_invalid``, or a run error event with that code)
  and by the daily check of active providers (:func:`run_provider_daily_check`).

**Delivery** (§3.7): :func:`credentials_for` checks that every provider a call
needs is ``active`` and only then has the store open those keys (reason
``model_call``, with the run id) for the outgoing request; the caller puts them
in one header (:func:`credentials_header`) and nowhere else — never the run
config, the event log, a trial draft, a task row or a log. :func:`side_call_credentials`
is the side calls' variant (titles, suggestions): the one provider of the
conversation agent's main model when it is active, or nothing (the side call
is then skipped, never failed). There is no fallback provider anywhere.

**Custom servers** (§3.12): a user's own OpenAI-compatible server is one
more provider of theirs, ``endpoint:custom-<16 hex>`` (``engine.account.model_servers``;
added, edited and removed by ``engine.account.custom_servers``). It goes
through this same lifecycle on its ``user_providers`` row; what differs is
that its base URL and model facts live on the user's ``user_model_servers``
row and travel with the call in a second header, ``X-Provider-Endpoints``
(:func:`credentials_header`), resolved from the owner's row at send time and
never from client input. Every provider list here is per user
(:func:`user_offered_providers`): nobody else ever sees, tests or uses
another user's server.

**Never logged**: a key, a hint, a custom server's URL or a provider's own
error text. Audit events carry keyed hashes of the user and the provider id.

The package, one responsibility per module (callers import from the module;
this package re-exports nothing):

* ``offering`` — the providers a user can set up, ids, names, spec parsing.
* ``records`` — the ``user_providers`` rows and the derived state.
* ``access`` — the error codes, :class:`ProviderAccessError`, the active check.
* ``delivery`` — opening keys for a call and the headers that carry them.
* ``validation`` — the test call through the agents service and its result on the row.
* ``lifecycle`` — save, test, turn on/off, remove, mark broken.
* ``views`` — the provider objects Settings shows.
* ``daily_check`` — the daily re-test loop.
* ``export`` — the data export's columns and the account purge.
"""
