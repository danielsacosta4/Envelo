// Runs in the head, before the first paint: puts the saved look on the page so a dark or
// Classic user never sees a flash of the other style, and the browser bar starts in the
// right colour. app.js applies the same settings (and keeps them in step) once it loads.
(function () {
  try {
    var root = document.documentElement;
    var get = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
    var style = get('envelo.style') === 'classic' ? 'classic' : 'studio';
    var theme = get('envelo.theme');
    root.dataset.style = style;
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
    var font = get('envelo.font');
    if (font) root.dataset.font = font;
    var density = get('envelo.density');
    if (density) root.dataset.density = density;
    var dark = theme === 'dark' || (theme !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = style === 'classic' ? '#ff5a3c' : dark ? '#121314' : '#fbfaf7';
  } catch (e) { /* the page still loads in its defaults */ }
})();
