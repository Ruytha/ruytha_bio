/* The photo gallery at /photos: albums, justified rows and a full-screen viewer.
   The list comes from /api/files?action=photos; the images themselves from Cloudflare R2
   (photos.ruytha.dev): t/<id>.jpg for the grid, p/<id>.jpg for the viewer.
   A link like /photos#<id> opens that photo straight away. */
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
    a.href = '#' + p.id;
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
    history.replaceState(null, '', '#' + p.id);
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
    history.replaceState(null, '', location.pathname + location.search);
    const p = shown[current], t = p && tiles.get(p.id);
    if (t) t.focus({ preventScroll: false });
  });
  $('lbPrev').addEventListener('click', () => show(current - 1));
  $('lbNext').addEventListener('click', () => show(current + 1));
  $('lbClose').addEventListener('click', close);
  lb.addEventListener('click', (e) => { if (e.target === lb || e.target === $('lbStage')) close(); });
  lb.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(current - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); show(current + 1); }
  });
  // swipe left and right on phones
  let sx = null, sy = 0;
  $('lbStage').addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') { sx = e.clientX; sy = e.clientY; } });
  $('lbStage').addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) show(current + (dx < 0 ? 1 : -1));
    else if (dy > 90) close();
  });

  function openFromHash() {
    const want = decodeURIComponent(location.hash.slice(1));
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
