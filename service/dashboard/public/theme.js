// Runs before the first paint. It is a file because the Content-Security-Policy allows no inline script.
(function () {
  try {
    var stored = localStorage.getItem('mental-theme');
    if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = stored;
  } catch (e) {
    // Without storage the page stays light.
  }
})();
