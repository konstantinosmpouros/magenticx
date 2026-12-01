// The end of the fresh Microsoft sign-in before a secret is written (plan 46,
// "step-up"). The bridge's callback redirects here with `?ok=1` (or `ok=0`)
// and, when the sign-in ran in a popup, `&popup=1`.
//
// A file, not an inline script: the CSP allows scripts from this origin only.
//
// It tells the app on two channels (shared/lib/popupAuth.ts explains why):
// `window.opener.postMessage` to our own origin only, and a same-origin
// BroadcastChannel — the app's `Cross-Origin-Opener-Policy: same-origin` has
// usually severed `window.opener` by the time the popup comes back from
// Microsoft. Then a popup closes itself; a full-page sign-in (popups blocked)
// goes back to the Plugins page, which reads `?reauth=`.
(function () {
  var params = new URLSearchParams(window.location.search);
  var ok = params.get("ok") === "1" || params.get("ok") === "true";
  var popup = params.get("popup") === "1";
  var message = { type: "magenticx:step-up", ok: ok };
  var origin = window.location.origin;

  try {
    if (window.opener) window.opener.postMessage(message, origin);
  } catch (e) {
    // No opener to reach (severed or closed): the channel below still is.
  }
  try {
    if (typeof BroadcastChannel !== "undefined") {
      var channel = new BroadcastChannel("magenticx:popup");
      channel.postMessage(message);
      channel.close();
    }
  } catch (e) {
    // No BroadcastChannel: the opener message above is all there is.
  }

  if (!popup && !window.opener) {
    window.location.replace("/plugins?tab=mcp&reauth=" + (ok ? "done" : "failed"));
    return;
  }
  var status = document.getElementById("status");
  if (status) {
    status.textContent = ok
      ? "You're signed in. You can close this window."
      : "The sign-in didn't complete. You can close this window and try again.";
  }
  window.close();
})();
