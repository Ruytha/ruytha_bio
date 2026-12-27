/* Femboy mode extras for the home pages and the new look page. The switch itself lives in site.js, which puts
   .femboy on <html>; this watches for that and adds the drifting hearts, the mouse trail, the click hearts and
   the cat in the corner. Looks are in assets/femboy.css. */
(function () {
  'use strict';
  var root = document.documentElement, JA = root.lang === 'ja';
  var still = matchMedia('(prefers-reduced-motion: reduce)'), mouse = matchMedia('(hover: hover) and (pointer: fine)');
  var BITS = ['♡', '♥', '✧', '❀'], COLOURS = ['#ff8fc8', '#ffc4e1', '#9fd4ff', '#fff'];
  var MEOWS = JA ? ['にゃ〜', 'なでなで ♡', 'ごろごろ…', 'えへへ', 'かわいいね ♡'] : ['nya~', 'mrrp?', 'purrrr', 'hehe', 'ur cute ♡', 'にゃ〜'];
  var on = false, built = false, cat, title = document.title, say, sayT, catT, meow = 0;
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

  function bit(x, y, far, size) {
    var s = document.createElement('span'), a = Math.random() * 6.283;
    s.className = 'fem-bit'; s.setAttribute('aria-hidden', 'true'); s.textContent = pick(BITS);
    s.style.cssText = 'left:' + x + 'px;top:' + y + 'px;color:' + pick(COLOURS) + ';font-size:' + size + 'px;--dx:' + Math.cos(a) * far + 'px;--dy:' + (Math.sin(a) * far + 14) + 'px;--r:' + rnd(-50, 50) + 'deg';
    s.addEventListener('animationend', function () { s.remove(); });
    document.body.appendChild(s);
  }
  function burst(x, y, n) { if (!still.matches) for (var i = 0; i < n; i++) bit(x, y, rnd(26, 76), rnd(12, 22)); }

  function build() {
    built = true;
    var sky = document.createElement('div'), n = innerWidth < 700 ? 9 : 18;
    sky.className = 'fem-sky'; sky.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < n; i++) {
      var h = document.createElement('span'), t = rnd(16, 30);
      h.textContent = pick(BITS);
      h.style.cssText = '--x:' + ((i + Math.random()) / n * 100).toFixed(1) + '%;--s:' + rnd(14, 34).toFixed(0) + 'px;--c:' + pick(COLOURS) + ';--o:' + rnd(0.16, 0.42).toFixed(2) + ';--t:' + t.toFixed(1) + 's;--d:-' + rnd(0, t).toFixed(1) + 's;--sway:' + rnd(-90, 90).toFixed(0) + 'px;--r:' + rnd(-60, 60).toFixed(0) + 'deg';
      sky.appendChild(h);
    }
    document.body.appendChild(sky);   // last, so it sits over the line background on the new look page (same layer)

    cat = document.createElement('button');
    cat.type = 'button'; cat.className = 'fem-cat'; cat.setAttribute('aria-label', JA ? '猫をなでる' : 'Pet the cat');
    cat.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><path class="tail" d="M72 90c20 2 24-16 16-28" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/>' +
      '<path d="M26 100c-2-26 8-40 24-40s26 14 24 40z" fill="#fff"/><path d="M24 40 22 12l20 12zM76 40l2-28-20 12z" fill="#fff"/><path d="M28 30l-1-11 9 6zM72 30l1-11-9 6z" fill="#ff9ecb"/>' +
      '<ellipse cx="50" cy="44" rx="30" ry="25" fill="#fff"/><g class="eyes" fill="#4a1a33"><ellipse cx="39" cy="45" rx="3.4" ry="4.6"/><ellipse cx="61" cy="45" rx="3.4" ry="4.6"/></g>' +
      '<path class="shut" d="M34 46q5-6 10 0M56 46q5-6 10 0" fill="none" stroke="#4a1a33" stroke-width="2.6" stroke-linecap="round"/><g fill="#ffb3d5"><ellipse cx="31" cy="54" rx="5" ry="3"/><ellipse cx="69" cy="54" rx="5" ry="3"/></g>' +
      '<path d="M45 54q2.5 3 5 0 2.5 3 5 0" fill="none" stroke="#4a1a33" stroke-width="2" stroke-linecap="round"/><path d="M50 72 36 65v14zM50 72l14-7v14z" fill="#ff8fc8"/><circle cx="50" cy="72" r="4" fill="#ff5fa8"/></svg><output></output>';
    cat.addEventListener('click', function () {
      cat.querySelector('output').textContent = MEOWS[meow++ % MEOWS.length];
      cat.classList.add('happy'); clearTimeout(catT);
      catT = setTimeout(function () { cat.classList.remove('happy'); }, 1600);
      var r = cat.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height * 0.3, 8);
    });
    document.body.appendChild(cat);
  }

  function tell(text) {
    if (!say) { say = document.createElement('div'); say.className = 'fem-say'; say.setAttribute('role', 'status'); document.body.appendChild(say); say.offsetWidth; }
    say.textContent = text; say.classList.add('on');
    clearTimeout(sayT); sayT = setTimeout(function () { say.classList.remove('on'); }, 2200);
  }
  function sync(first) {
    var now = root.classList.contains('femboy');
    if (now === on) return;
    on = now;
    if (on && !built) build();
    document.title = on ? '♡ ' + title : title;
    if (!first) tell(on ? (JA ? 'femboyモード: オン ♡' : 'femboy mode: on ♡') : (JA ? 'femboyモード: オフ' : 'femboy mode: off (boring)'));
  }

  var last = 0;
  addEventListener('pointermove', function (e) {
    if (!on || still.matches || !mouse.matches || e.timeStamp - last < 60) return;
    last = e.timeStamp; bit(e.clientX + rnd(-6, 6), e.clientY + rnd(4, 14), 18, rnd(9, 15));
  }, { passive: true });
  addEventListener('click', function (e) { if (on && e.detail && !e.target.closest('.fem-cat, #femBtn')) burst(e.clientX, e.clientY, 7); });

  new MutationObserver(function () { sync(false); }).observe(root, { attributes: true, attributeFilter: ['class'] });
  sync(true);
})();
