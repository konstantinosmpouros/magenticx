// The end of a sign-in that started in the Android app. The bridge's callback
// redirects to /app/sign-in (or /app/preview/sign-in) with a one-time code, and
// the phone opens the app instead of this page. The page is seen only when the
// browser kept the address to itself; a tap then opens the app by its name.
//
// A file, not an inline script: the CSP allows scripts from this origin only.
//
// The code is worthless to anyone else: it needs the secret that never left the
// app. Even so it goes only to our own package, and out of the address bar.
(function () {
  var packages = {
    "/app/sign-in": "com.magenticx.app",
    "/app/preview/sign-in": "com.magenticx.app.preview",
  };
  var location = window.location;
  var name = Object.prototype.hasOwnProperty.call(packages, location.pathname) && packages[location.pathname];
  var query = location.search;
  var finished = /[?&](code|error)=/.test(query);
  if (finished) window.history.replaceState(null, "", location.pathname);

  var status = document.getElementById("status");
  if (!finished) {
    status.textContent = "Start the sign-in from the magenticX app.";
    return;
  }
  if (!name || !/Android/i.test(window.navigator.userAgent)) return;
  var open = document.getElementById("open");
  open.href =
    "intent://" + location.host + location.pathname + query + "#Intent;scheme=https;package=" + name + ";end";
  open.hidden = false;
})();
