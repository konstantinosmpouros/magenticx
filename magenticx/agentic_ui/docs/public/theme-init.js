// Sets light or dark before the page is drawn, so it never flashes the other one. A file and not
// an inline script: the Content-Security-Policy allows scripts of this origin only.
// Order: the choice made here, then the app's own theme (same origin), then the device.
(function () {
  var DARK_APP_THEMES = ['obsidian', 'carbon'];
  var theme = null;
  try {
    var own = localStorage.getItem('mx_docs_theme');
    if (own === 'light' || own === 'dark') theme = own;
    if (!theme) {
      var app = localStorage.getItem('theme');
      if (app) theme = DARK_APP_THEMES.indexOf(app) === -1 ? 'light' : 'dark';
    }
  } catch (error) {
    // Storage is blocked: the device decides.
  }
  if (!theme) theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
})();
