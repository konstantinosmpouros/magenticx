// The end of an MCP server's OAuth connection (plan 46). The bridge's OAuth
// callback redirects here with `?server_id=…&ok=1` (or `ok=0&error_code=…`)
// and, when the sign-in ran in a popup, `&popup=1`.
//
// A file, not an inline script: the CSP allows scripts from this origin only.
// Same two channels as step-up-done.js (shared/lib/popupAuth.ts explains why),
// then a popup closes itself and a full-page sign-in goes back to the Plugins
// page with `?oauth=done|failed`.
(function () {
  var params = new URLSearchParams(window.location.search);
  var ok = params.get("ok") === "1" || params.get("ok") === "true";
  var popup = params.get("popup") === "1";
  var serverId = params.get("server_id") || "";
  var errorCode = params.get("error_code");
  var message = {
    type: "magenticx:mcp-oauth",
    server_id: serverId,
    ok: ok,
    error_code: ok ? null : errorCode || "failed",
  };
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
    window.location.replace("/plugins?tab=mcp&oauth=" + (ok ? "done" : "failed"));
    return;
  }
  var status = document.getElementById("status");
  if (status) {
    status.textContent = ok
      ? "Connected. You can close this window."
      : "The connection didn't complete. You can close this window and try again.";
  }
  window.close();
})();
