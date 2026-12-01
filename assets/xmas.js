/* Seasonal theme: asks /api/stats?id=theme which theme is on (set from the admin panel) and applies it.
   The last answer is kept in localStorage and applied by a tiny inline script in <head>,
   so a returning visitor never sees the page flash from one look to the other. */
(function () {
  'use strict';
  var root = document.documentElement, KEY = 'ruytha-theme';
  var meta = document.querySelector('meta[name="theme-color"]');
  var fallback = meta && meta.getAttribute('content');
  var snow = null;

  function flakes() {
    if (snow || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    snow = document.createElement('div');
    snow.className = 'snow';
    snow.setAttribute('aria-hidden', 'true');
    var n = innerWidth < 700 ? 26 : 56;
    for (var i = 0; i < n; i++) {
      var f = document.createElement('i'), s = 2 + Math.random() * 4;
      f.style.setProperty('--x', Math.random() * 100 + 'vw');
      f.style.setProperty('--s', s + 'px');
      f.style.setProperty('--o', (0.35 + Math.random() * 0.55).toFixed(2));
      f.style.setProperty('--d', (9 + Math.random() * 12 + (6 - s)).toFixed(1) + 's');
      f.style.setProperty('--delay', (-Math.random() * 20).toFixed(1) + 's');
      f.style.setProperty('--drift', (Math.random() * 120 - 60).toFixed(0) + 'px');
      snow.appendChild(f);
    }
    document.body.appendChild(snow);
  }

  function apply(theme) {
    var on = theme === 'christmas';
    root.classList.toggle('xmas', on);
    if (meta) meta.setAttribute('content', on ? '#07150f' : (fallback || '#070b1f'));
    if (on) flakes(); else if (snow) { snow.remove(); snow = null; }
  }

  try { apply(localStorage.getItem(KEY) || ''); } catch (e) {}
  if (!window.fetch) return;
  fetch('/api/stats?id=theme', { headers: { accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j) return;
      try { localStorage.setItem(KEY, j.theme || ''); } catch (e) {}
      apply(j.theme || '');
    })
    .catch(function () {});
})();
