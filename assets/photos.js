/* The photo gallery at /photos: albums, justified rows and a full-screen viewer.
   The list comes from /api/files?action=photos; the images themselves from Cloudflare R2
   (photos.ruytha.dev): t/<id>.jpg for the grid, p/<id>.jpg for the viewer.
   Each photo has its own address, /photos/<id>, which opens it straight away and gives it a link preview
   in Discord and the like (made by api/files.js). Old /photos#<id> links still open the photo. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const grid = $('phGrid'), albumsEl = $('phAlbums'), lb = $('lb'), lbImg = $('lbImg');
  let base = '', all = [], shown = [], album = '', tiles = new Map(), current = -1;

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const day = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const thumb = (p) => `${base}/t/${p.id}.jpg`;
  const large = (p) => `${base}/p/${p.id}.jpg`;
  const alt = (p) => p.caption || (p.taken ? 'Photo taken ' + day(p.taken) : 'Photo');

  function empty(title, text) {
    grid.innerHTML = `<div class="ph-empty glass"><b>${esc(title)}</b>${esc(text)}</div>`;
  }

  // ---------- albums ----------
  function renderAlbums() {
    const counts = new Map();
    all.forEach((p) => { if (p.album) counts.set(p.album, (counts.get(p.album) || 0) + 1); });
    if (!counts.size) { albumsEl.hidden = true; return; }
    const items = [['', 'All', all.length], ...[...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([a, n]) => [a, a, n])];
    albumsEl.innerHTML = items.map(([key, label, n]) =>
      `<li><button type="button" data-album="${esc(key)}" aria-pressed="${key === album}">${esc(label)}<small>${n}</small></button></li>`).join('');
    albumsEl.hidden = false;
  }
  albumsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-album]');
    if (!b) return;
    album = b.dataset.album;
    albumsEl.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    filter();
  });

  // ---------- the grid ----------
  function tileFor(p) {
    if (tiles.has(p.id)) return tiles.get(p.id);
    const a = document.createElement('a');
    a.className = 'ph-tile';
    a.href = '/photos/' + encodeURIComponent(p.id);
    a.style.setProperty('--c', p.color || '');
    a.innerHTML = `<img src="${esc(thumb(p))}" alt="${esc(alt(p))}" loading="lazy" decoding="async">${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ''}`;
    const img = a.firstChild;
    const show = () => img.classList.add('in');
    if (img.complete && img.naturalWidth) show(); else img.addEventListener('load', show, { once: true });
    a.addEventListener('click', (e) => { e.preventDefault(); open(shown.indexOf(p)); });
    tiles.set(p.id, a);
    return a;
  }

  function layout() {
    if (!shown.length) return;
    const W = grid.clientWidth;
    const gap = W < 600 ? 6 : 10;
    const H = W < 600 ? 150 : W < 1000 ? 220 : 290;
    grid.style.setProperty('--gap', gap + 'px');
    const frag = document.createDocumentFragment();
    let row = [], sum = 0;
    const flush = (last) => {
      if (!row.length) return;
      const free = W - gap * (row.length - 1);
      const h = last && sum * H < free ? H : Math.max(60, free / sum);
      const r = document.createElement('div');
      r.className = 'ph-row';
      let used = 0;
      row.forEach((p, i) => {
        const t = tileFor(p);
        // the last photo in a full row takes up the leftover pixels, so the right edge lines up exactly
        const w = !(last && sum * H < free) && i === row.length - 1 ? free - used : Math.round((p.w / p.h) * h);
        used += w;
        t.style.width = w + 'px';
        t.style.height = Math.round(h) + 'px';
        r.appendChild(t);
      });
      frag.appendChild(r);
      row = []; sum = 0;
    };
    for (const p of shown) {
      row.push(p);
      sum += p.w / p.h;
      if (sum * H + gap * (row.length - 1) >= W) flush(false);
    }
    flush(true);
    grid.replaceChildren(frag);
  }

  function filter() {
    shown = album ? all.filter((p) => p.album === album) : all;
    $('phCount').textContent = all.length ? `${shown.length} photo${shown.length === 1 ? '' : 's'}${album ? ' in ' + album : ''}.` : '';
    if (!shown.length) { empty('No photos yet', 'Check back soon.'); return; }
    layout();
  }

  let lastW = 0;
  new ResizeObserver(() => { const w = grid.clientWidth; if (w && Math.abs(w - lastW) > 2) { lastW = w; layout(); } }).observe(grid);

  // ---------- the viewer ----------
  function meta(p) {
    const e = p.exif || {};
    return [day(p.taken), p.album, e.camera, e.lens, [e.mm, e.f, e.s, e.iso].filter(Boolean).join(' ')].filter(Boolean)
      .map((x) => `<span>${esc(x)}</span>`).join('');
  }

  function show(i) {
    if (!shown.length) return;
    current = (i + shown.length) % shown.length;
    resetZoom();
    const p = shown[current];
    // the thumbnail is already loaded, so show it at once and swap in the big one when it arrives
    lbImg.src = thumb(p);
    lbImg.classList.add('soft');
    lbImg.alt = alt(p);
    lbImg.width = p.w; lbImg.height = p.h;
    const big = new Image();
    big.onload = () => { if (shown[current] === p) { lbImg.src = big.src; lbImg.classList.remove('soft'); } };
    big.src = large(p);
    $('lbCap').textContent = p.caption || '';
    $('lbCap').hidden = !p.caption;
    $('lbMeta').innerHTML = meta(p);
    $('lbN').textContent = `${current + 1} / ${shown.length}`;
    const one = shown.length < 2;
    $('lbPrev').hidden = one; $('lbNext').hidden = one;
    history.replaceState(null, '', '/photos/' + encodeURIComponent(p.id));
    // fetch the neighbours early so arrowing through feels instant
    [1, -1].forEach((d) => { const n = shown[(current + d + shown.length) % shown.length]; if (n) new Image().src = large(n); });
  }

  function open(i) {
    if (i < 0) return;
    if (!lb.open) lb.showModal();
    show(i);
  }
  function close() { if (lb.open) lb.close(); }
  lb.addEventListener('close', () => {
    resetZoom();
    history.replaceState(null, '', '/photos' + location.search);
    const p = shown[current], t = p && tiles.get(p.id);
    if (t) t.focus({ preventScroll: false });
  });
  $('lbPrev').addEventListener('click', () => show(current - 1));
  $('lbNext').addEventListener('click', () => show(current + 1));
  $('lbClose').addEventListener('click', close);
  lb.addEventListener('click', (e) => {
    if (swallowClick) { swallowClick = false; return; }
    if (lb.classList.contains('zoomed')) return;
    if (e.target === lb || e.target === $('lbStage')) close();
  });
  lb.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(current - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); show(current + 1); }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(z * 1.6); }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAt(z / 1.6); }
    if (e.key === '0') { e.preventDefault(); zoomAt(1); }
  });
  // ---------- zoom: click or double-tap, scroll wheel or pinch; drag to look around ----------
  const stage = $('lbStage'), zoomBtn = $('lbZoom'), hint = $('lbHint');
  const MAX = 6, STEP = 2.5;
  let z = 1, tx = 0, ty = 0;
  const pts = new Map();
  let gesture = null;          // what the pointers down right now are doing
  let lastTap = 0, lastTapX = 0, lastTapY = 0, swallowClick = false;
  const isTouch = matchMedia('(hover: none)').matches;
  hint.textContent = isTouch ? 'Drag to look around · double-tap to zoom out' : 'Drag to look around · click to zoom out';

  function clamp() {
    // keep the photo covering the view: it can't be dragged further than its own edges
    const w = lbImg.offsetWidth * z, h = lbImg.offsetHeight * z;
    const mx = Math.max(0, (w - stage.clientWidth) / 2), my = Math.max(0, (h - stage.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx));
    ty = Math.min(my, Math.max(-my, ty));
  }
  function apply(live) {
    lbImg.classList.toggle('live', !!live);
    if (z <= 1.001) { z = 1; tx = 0; ty = 0; }
    clamp();
    lbImg.style.transform = z === 1 ? '' : `translate(${tx}px, ${ty}px) scale(${z})`;
    const on = z > 1;
    lb.classList.toggle('zoomed', on);
    zoomBtn.setAttribute('aria-pressed', String(on));
    zoomBtn.setAttribute('aria-label', on ? 'Zoom out' : 'Zoom in');
  }
  // zoom to `next`, keeping the point (cx, cy) on screen where it is
  function zoomAt(next, cx, cy, live) {
    next = Math.min(MAX, Math.max(1, next));
    const r = lbImg.getBoundingClientRect();
    const ox = r.left + r.width / 2 - tx, oy = r.top + r.height / 2 - ty;   // the photo's centre when not moved
    if (cx == null) { cx = ox + tx; cy = oy + ty; }
    const k = next / z;
    tx = cx - ox - (cx - ox - tx) * k;
    ty = cy - oy - (cy - oy - ty) * k;
    z = next;
    apply(live);
  }
  function resetZoom() { z = 1; tx = 0; ty = 0; pts.clear(); gesture = null; apply(false); }
  function toggleAt(cx, cy) { if (z > 1) zoomAt(1, null, null, false); else zoomAt(STEP, cx, cy, false); }

  zoomBtn.addEventListener('click', () => toggleAt());
  lbImg.addEventListener('click', (e) => {
    if (swallowClick) { swallowClick = false; return; }
    if (!isTouch) toggleAt(e.clientX, e.clientY);
  });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    // trackpad pinches come through as wheel events with ctrlKey set, and move in small steps
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
    zoomAt(z * f, e.clientX, e.clientY, true);
  }, { passive: false });

  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.lb-btn')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pts.size === 0) swallowClick = false;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      gesture = { kind: 'pinch', d: dist(), z, m: mid() };
    } else if (pts.size === 1) {
      gesture = { kind: z > 1 ? 'pan' : 'swipe', x: e.clientX, y: e.clientY, tx, ty, moved: false, mouse: e.pointerType === 'mouse' };
      if (gesture.kind === 'pan') lb.classList.add('panning');
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !gesture) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture.kind === 'pinch' && pts.size === 2) {
      const m = mid();
      tx += m.x - gesture.m.x; ty += m.y - gesture.m.y;   // two fingers moving together drag the photo
      gesture.m = m;
      zoomAt(gesture.z * dist() / gesture.d, m.x, m.y, true);
    } else if (gesture.kind === 'pan') {
      const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
      if (!gesture.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        gesture.moved = true;
        try { stage.setPointerCapture(e.pointerId); } catch (err) {}   // keep dragging even off the photo
      }
      tx = gesture.tx + dx; ty = gesture.ty + dy;
      apply(true);
    } else if (gesture.kind === 'swipe') {
      if (Math.abs(e.clientX - gesture.x) + Math.abs(e.clientY - gesture.y) > 10) gesture.moved = true;
    }
  });
  function end(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    const g = gesture;
    lb.classList.remove('panning');
    if (!g) return;
    if (g.kind === 'pinch') {
      // one finger still down after a pinch: carry on dragging with it, never swipe to the next photo
      if (pts.size === 1) { const [p] = [...pts.values()]; gesture = { kind: 'pan', x: p.x, y: p.y, tx, ty, moved: true }; }
      else gesture = null;
      swallowClick = true;
      apply(false);
      return;
    }
    gesture = null;
    if (g.moved) swallowClick = true;
    if (e.type === 'pointercancel') return;
    if (g.kind === 'swipe' && !g.mouse) {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { show(current + (dx < 0 ? 1 : -1)); return; }
      if (dy > 90) { close(); return; }
    }
    // a double tap zooms in on that spot, or back out
    if (!g.mouse && !g.moved) {
      const now = Date.now();
      if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
        lastTap = 0; swallowClick = true;
        toggleAt(e.clientX, e.clientY);
      } else { lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY; }
    }
  }
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  addEventListener('resize', () => { if (lb.open) apply(false); });

  function openFromHash() {
    const m = location.pathname.match(/^\/photos\/([^/]+)\/?$/);
    const want = decodeURIComponent(location.hash.slice(1) || (m ? m[1] : ''));
    if (!want) return;
    let i = shown.findIndex((p) => p.id === want);
    if (i < 0 && all.some((p) => p.id === want)) {   // it's in another album: show them all first
      album = ''; albumsEl.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.album === ''))); filter();
      i = shown.findIndex((p) => p.id === want);
    }
    if (i >= 0) open(i);
  }

  // ---------- start ----------
  fetch('/api/files?action=photos')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then((data) => {
      base = data.base || '';
      all = (data.photos || []).filter((p) => p && p.id && p.w && p.h);
      if (!all.length || !base) { $('phCount').textContent = ''; empty('No photos yet', 'Check back soon.'); return; }
      renderAlbums();
      filter();
      openFromHash();
      addEventListener('hashchange', openFromHash);
    })
    .catch(() => empty('The photos didn’t load', 'Try refreshing the page.'));
})();
