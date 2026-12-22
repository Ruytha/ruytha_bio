/* My name in 3D (first screen of / and /ja). Each letter becomes a stack of thin slices, fatter in the
   middle than at the ends, so it reads as one solid rounded letter. Every letter turns towards the
   mouse and sways a little; click or tap one to spin it. The colours stay in site.css (--c), so femboy
   mode and Christmas carry over. Without this file the name is simply flat. */
(function () {
  'use strict';
  const name = document.querySelector('.hero .name');
  if (!name || !window.CSS || !CSS.supports('transform-style', 'preserve-3d') || !CSS.supports('color', 'color-mix(in srgb, red, blue)')) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const SLICES = innerWidth < 700 ? 9 : 15, DEPTH = 0.17, ROUND = 0.03;   // depth and edge rounding, in letter heights (em)

  const letters = [...name.children].map((span, i) => {
    const text = span.textContent, turn = document.createElement('b');
    for (let k = 0; k < SLICES; k++) {
      const s = document.createElement('i'), t = k / (SLICES - 1), side = Math.abs(t * 2 - 1);   // t: 0 back, 1 front
      s.textContent = text;
      s.style.transform = 'translateZ(' + ((t - 0.5) * DEPTH).toFixed(4) + 'em)';
      s.style.webkitTextStrokeWidth = (2 * ROUND * Math.sqrt(1 - Math.pow(side, 3))).toFixed(4) + 'em';
      if (k === SLICES - 1) s.className = 'face';
      else s.style.setProperty('--lit', (22 + 56 * Math.pow(t, 1.4)).toFixed(0) + '%');
      turn.appendChild(s);
    }
    span.appendChild(turn);
    return { span, turn, i, cx: 0, cy: 0, x: 0, y: 0, vx: 0, vy: 0, spin: 0 };
  });
  name.classList.add('in3d');

  const mouse = { on: false, x: 0, y: 0 };
  function measure() {   // where each letter sits on the page, without its turn
    for (const l of letters) { const r = l.span.getBoundingClientRect(); l.cx = r.left + r.width / 2 + scrollX; l.cy = r.top + r.height / 2 + scrollY; }
  }
  const soft = (v) => Math.tanh(v);

  let raf = 0, last = 0, seen = true;
  function tick(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016), t = now / 1000; last = now;
    for (const l of letters) {
      let toY = -13, toX = 9;   // resting pose: turned enough to show the sides
      if (!still.matches) {
        if (mouse.on) { toY = soft((mouse.x + scrollX - l.cx) / 420) * 34; toX = -soft((mouse.y + scrollY - l.cy) / 380) * 24; }
        toY += Math.sin(t * 1.1 - l.i * 0.55) * 6; toX += Math.sin(t * 0.9 - l.i * 0.5 + 1) * 3.5;
      }
      toY += l.spin;
      if (still.matches) { l.y = toY; l.x = toX; }
      else for (let s = 0; s < 3; s++) {
        const h = dt / 3;
        l.vy += ((toY - l.y) * 46 - l.vy * 7.5) * h; l.y += l.vy * h;
        l.vx += ((toX - l.x) * 46 - l.vx * 7.5) * h; l.x += l.vx * h;
      }
      if (l.spin && Math.abs(l.y - toY) < 1 && Math.abs(l.vy) < 5) { l.y -= l.spin; l.spin = 0; }
      l.turn.style.transform = 'rotateX(' + l.x.toFixed(2) + 'deg) rotateY(' + l.y.toFixed(2) + 'deg)';
    }
    if (!still.matches) wake();
  }
  function wake() { if (!raf && seen && !document.hidden) raf = requestAnimationFrame(tick); }

  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    addEventListener('pointermove', (e) => { if (!mouse.on) measure(); mouse.on = true; mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { mouse.on = false; });
  }
  name.addEventListener('click', (e) => {
    const l = letters.find((o) => o.span.contains(e.target));
    if (l && !still.matches) { l.spin += 360; wake(); }
  });
  addEventListener('resize', measure);
  addEventListener('load', measure);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
  if (still.addEventListener) still.addEventListener('change', wake);
  document.addEventListener('visibilitychange', () => { last = 0; wake(); });
  if (window.IntersectionObserver) new IntersectionObserver((en) => { seen = en[en.length - 1].isIntersecting; last = 0; wake(); }).observe(name);
  measure(); wake();
})();
