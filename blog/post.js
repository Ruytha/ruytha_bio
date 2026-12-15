/* Blog post extras (v3: series box, author replies), shared by every post page (and the editor preview), so old posts get them too:
   - headings you can click to copy a link to that section
   - code blocks with a language label, colours and a Copy button
   - images that open full size when clicked */
(function () {
  var toastEl, toastT;
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'b-toast'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl); }
    toastEl.textContent = msg; toastEl.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.classList.remove('on'); }, 1800);
  }
  function oldCopy(text) {
    var t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {} finally { t.remove(); }
    return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
  }
  // The modern clipboard can refuse (old browsers, some in-app browsers), so fall back to the old way.
  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(function () { return oldCopy(text); });
    return oldCopy(text);
  }
  function slug(s) { return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9぀-ヿ一-鿿]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section'; }
  var LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
  var NAMES = { js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript', py: 'Python', python: 'Python', sh: 'Shell', bash: 'Bash', shell: 'Shell', powershell: 'PowerShell', ps1: 'PowerShell', html: 'HTML', xml: 'XML', css: 'CSS', json: 'JSON', lua: 'Lua', luau: 'Luau', c: 'C', cpp: 'C++', cs: 'C#', csharp: 'C#', java: 'Java', go: 'Go', rust: 'Rust', rs: 'Rust', sql: 'SQL', yaml: 'YAML', yml: 'YAML', md: 'Markdown', markdown: 'Markdown', diff: 'Diff', txt: 'Text', text: 'Text', plaintext: 'Text' };

  // Syntax colours come from highlight.js, loaded only when a post has code in a known language.
  var hljsLoad = null;
  function highlight(codes) {
    if (!codes.length) return;
    hljsLoad = hljsLoad || new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.9.0/highlight.min.js';
      s.onload = function () { ok(window.hljs); }; s.onerror = fail; document.head.appendChild(s);
    });
    hljsLoad.then(function (hljs) { codes.forEach(function (c) { if (!c.dataset.highlighted) hljs.highlightElement(c); }); }).catch(function () {});
  }

  function headings(root) {
    var used = {};
    root.querySelectorAll('.prose h2, .prose h3').forEach(function (h) {
      if (h.querySelector('.h-link')) return;
      var id = h.id || slug(h.textContent), base = id, n = 2;
      while (used[id] || (document.getElementById(id) && document.getElementById(id) !== h)) id = base + '-' + n++;
      used[id] = 1; h.id = id;
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'h-link'; b.setAttribute('aria-label', 'Copy link to “' + h.textContent.trim() + '”'); b.innerHTML = LINK;
      b.addEventListener('click', function () {
        var url = location.origin + location.pathname + '#' + id;
        history.replaceState(null, '', '#' + id);
        copy(url).then(function () { toast('Link copied'); }, function () { toast('Couldn’t copy. The link is in the address bar.'); });
      });
      h.appendChild(b);
    });
  }

  function codeBlocks(root) {
    var toColour = [];
    root.querySelectorAll('.prose pre').forEach(function (pre) {
      if (pre.parentNode.classList.contains('code')) return;
      var code = pre.querySelector('code') || pre;
      var m = /language-([\w+#-]+)/.exec(code.className || ''), lang = m ? m[1].toLowerCase() : '';
      var box = document.createElement('div'); box.className = 'code';
      var head = document.createElement('div'); head.className = 'code-head';
      var label = document.createElement('span'); label.textContent = NAMES[lang] || (lang ? lang.toUpperCase() : 'Code');
      var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'code-copy'; btn.textContent = 'Copy';
      btn.addEventListener('click', function () {
        copy(code.innerText.replace(/\n$/, '')).then(function () {
          btn.textContent = 'Copied'; btn.classList.add('ok');
          setTimeout(function () { btn.textContent = 'Copy'; btn.classList.remove('ok'); }, 1400);
        }, function () { toast('Couldn’t copy. Select the code and press Ctrl+C.'); });
      });
      head.appendChild(label); head.appendChild(btn);
      pre.parentNode.insertBefore(box, pre); box.appendChild(head); box.appendChild(pre);
      if (lang && lang !== 'text' && lang !== 'txt' && lang !== 'plaintext') toColour.push(code);
    });
    highlight(toColour);
  }

  var zoomBox;
  function zoom(src, alt) {
    if (!zoomBox) {
      zoomBox = document.createElement('dialog'); zoomBox.className = 'zoom';
      zoomBox.innerHTML = '<img alt=""><button type="button" class="zoom-x" aria-label="Close">×</button>';
      zoomBox.addEventListener('click', function () { zoomBox.close(); });
      document.body.appendChild(zoomBox);
    }
    var img = zoomBox.querySelector('img'); img.src = src; img.alt = alt || '';
    zoomBox.showModal();
  }
  function images(root) {
    root.querySelectorAll('.prose img').forEach(function (img) {
      if (img.closest('a') || img.dataset.zoom) return;
      img.dataset.zoom = '1'; img.tabIndex = 0; img.setAttribute('role', 'button');
      img.setAttribute('aria-label', (img.alt ? img.alt + '. ' : '') + 'Open full size');
      img.addEventListener('click', function () { zoom(img.currentSrc || img.src, img.alt); });
      img.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); zoom(img.currentSrc || img.src, img.alt); } });
    });
  }

  // "Next chapter" at the end of every chapter but the last (works in the editor preview too).
  function chapterLinks(root) {
    var cs = root.querySelectorAll('.prose section.chapter');
    var JA = (root.closest ? root.closest('[lang]') : null) ? root.closest('[lang]').lang === 'ja' : document.documentElement.lang === 'ja';
    cs.forEach(function (c, i) {
      if (c.querySelector(':scope > .ch-next') || !cs[i + 1]) return;
      var nx = cs[i + 1], t = nx.querySelector('.ch-title');
      var a = document.createElement('a'); a.className = 'ch-next'; a.href = '#' + nx.id;
      a.innerHTML = '<small>' + (JA ? '次の章' : 'Next chapter') + '</small><b></b><span aria-hidden="true">→</span>';
      a.querySelector('b').textContent = (t ? t.textContent : '').trim();
      c.appendChild(a);
    });
  }

  function enhance(root) { root = root || document; headings(root); codeBlocks(root); images(root); chapterLinks(root); }
  window.blogEnhance = enhance;
  if (document.querySelector('article .prose')) {
    enhance(document);
    if (document.querySelector('main.post article')) pageExtras();
    // Arriving from a copied section link: land on that heading (ids are added above, after the browser tried).
    if (location.hash) { var t = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (t) t.scrollIntoView(); }
  }

  // ---------- only on real post pages (not the editor preview) ----------
  // Reading progress, a table of contents for long posts, reactions, comments and more posts to read.
  function pageExtras() {
    var JA = document.documentElement.lang === 'ja';
    var T = function (en, ja) { return JA ? ja : en; };
    var m = /^\/blog\/([a-z0-9-]+?)(-ja)?(?:\.html)?\/?$/.exec(location.pathname);
    var slug = m && m[1];
    var article = document.querySelector('main.post article'), prose = article.querySelector('.prose');
    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }

    // reading progress along the top
    var bar = el('<div class="read-bar" aria-hidden="true"><i></i></div>'); document.body.appendChild(bar);
    function progress() {
      var r = article.getBoundingClientRect(), total = r.height - innerHeight;
      var p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 1;
      bar.firstChild.style.transform = 'scaleX(' + p + ')';
    }
    addEventListener('scroll', progress, { passive: true }); addEventListener('resize', progress); progress();

    // table of contents, when there are chapters or 3+ headings
    var hs = prose.querySelectorAll('h2, h3'), chs = prose.querySelectorAll('section.chapter');
    function text(h) { var c = h.cloneNode(true); c.querySelectorAll('.h-link').forEach(function (b) { b.remove(); }); return c.textContent.trim(); }
    if (chs.length >= 2 || hs.length >= 3) {
      var items = Array.prototype.map.call(hs, function (h) {
        if (h.classList.contains('ch-title')) {
          var n = Array.prototype.indexOf.call(chs, h.closest('section.chapter')) + 1;
          return '<li class="ch"><a href="#' + esc(h.id) + '"><span class="ch-num">' + T(n + '.', '第' + n + '章') + '</span> ' + esc(text(h)) + '</a></li>';
        }
        return '<li class="' + h.tagName.toLowerCase() + (chs.length && h.closest('section.chapter') ? ' in-ch' : '') + '"><a href="#' + esc(h.id) + '">' + esc(text(h)) + '</a></li>';
      }).join('');
      var label = chs.length >= 2 ? T('Chapters', '目次') : T('On this page', 'このページの内容');
      var toc = el('<nav class="toc' + (chs.length >= 2 ? ' has-ch' : '') + '" aria-label="' + label + '"><details open><summary>' + label + '</summary><ol>' + items + '</ol></details></nav>');
      prose.parentNode.insertBefore(toc, prose);
      if ('IntersectionObserver' in window) {
        var links = toc.querySelectorAll('a');
        var io = new IntersectionObserver(function (es) {
          es.forEach(function (e) { if (e.isIntersecting) links.forEach(function (a) { a.classList.toggle('on', a.getAttribute('href') === '#' + e.target.id); }); });
        }, { rootMargin: '0px 0px -70% 0px' });
        hs.forEach(function (h) { io.observe(h); });
      }
    }
    // chapters: a mark on the reading bar where each one starts
    if (chs.length >= 2) {
      var marks = Array.prototype.map.call(chs, function () { var t = document.createElement('b'); bar.appendChild(t); return t; });
      var place = function () {
        var r = article.getBoundingClientRect(), total = r.height - innerHeight, top = r.top + scrollY;
        chs.forEach(function (c, i) { var f = total > 0 ? (c.getBoundingClientRect().top + scrollY - top) / total : 0; marks[i].style.left = Math.min(100, Math.max(0, f * 100)) + '%'; });
      };
      addEventListener('resize', place);
      if (window.ResizeObserver) new ResizeObserver(place).observe(article);
      place();
    }

    // Floating bar at the bottom: back to top (its ring fills as you read) and the section you're in,
    // which opens a numbered list of sections. Sections are the chapters, or the big headings.
    var secs = (chs.length >= 2 ? Array.prototype.map.call(chs, function (c) { return { el: c, id: c.id, title: text(c.querySelector('.ch-title') || c) }; })
      : Array.prototype.map.call(prose.querySelectorAll('h2'), function (h) { return { el: h, id: h.id, title: text(h) }; })).filter(function (x) { return x.id; });
    var CHEV = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    var dock = el('<div class="dock" hidden>' +
      '<button type="button" class="dock-top" aria-label="' + T('Back to top', 'トップに戻る') + '"><svg viewBox="0 0 44 44" aria-hidden="true"><circle class="ring-bg" cx="22" cy="22" r="20"/><circle class="ring" cx="22" cy="22" r="20" pathLength="100"/></svg>' +
      '<svg class="arrow" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>' +
      (secs.length >= 2 ? '<div class="dock-sec"><ol class="dock-menu" id="dockMenu" hidden>' + secs.map(function (x, i) {
        return '<li><a href="#' + esc(x.id) + '"><span class="dock-n">#' + (i < 9 ? '0' : '') + (i + 1) + '</span><span class="dock-l">' + esc(x.title) + '</span></a></li>';
      }).join('') + '</ol><button type="button" class="dock-pill" aria-expanded="false" aria-controls="dockMenu" aria-label="' + T('Sections', 'セクション') + '"><span class="dock-t"></span>' + CHEV + '</button></div>' : '') +
      '</div>');
    document.body.appendChild(dock);
    var ring = dock.querySelector('.ring'), pillBtn = dock.querySelector('.dock-pill'), dmenu = dock.querySelector('.dock-menu');
    var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    dock.querySelector('.dock-top').addEventListener('click', function () { scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); });
    function closeMenu() { if (dmenu && !dmenu.hidden) { dmenu.hidden = true; pillBtn.setAttribute('aria-expanded', 'false'); } }
    if (pillBtn) {
      pillBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = dmenu.hidden; dmenu.hidden = !open; pillBtn.setAttribute('aria-expanded', String(open));
        if (open) { var on = dmenu.querySelector('a.on') || dmenu.querySelector('a'); on.scrollIntoView({ block: 'nearest' }); on.focus({ preventScroll: true }); }
      });
      dmenu.addEventListener('click', function (e) { if (e.target.closest('a')) closeMenu(); });
      document.addEventListener('click', function (e) { if (!dock.contains(e.target)) closeMenu(); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !dmenu.hidden) { closeMenu(); pillBtn.focus(); } });
      dmenu.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        var links = Array.prototype.slice.call(dmenu.querySelectorAll('a')), i = links.indexOf(document.activeElement);
        links[(i + (e.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length].focus();
      });
    }
    var shownSec = -2;
    function dockUpdate() {
      var r = article.getBoundingClientRect(), total = r.height - innerHeight;
      var p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 1;
      ring.style.strokeDashoffset = String(100 - p * 100);
      dock.hidden = scrollY < 320;
      if (!pillBtn) return;
      var cur = -1;
      secs.forEach(function (x, i) { if (x.el.getBoundingClientRect().top < innerHeight * 0.3) cur = i; });
      if (cur !== shownSec) {
        shownSec = cur;
        dock.querySelector('.dock-t').textContent = cur < 0 ? T('Contents', '目次') : secs[cur].title;
        dmenu.querySelectorAll('a').forEach(function (a, i) { a.classList.toggle('on', i === cur); if (i === cur) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
      }
    }
    addEventListener('scroll', dockUpdate, { passive: true }); addEventListener('resize', dockUpdate); dockUpdate();

    if (!slug) return;

    // reactions
    var RX = [['love', '💖', T('Love', '好き')], ['fire', '🔥', T('Fire', '最高')], ['laugh', '😂', T('Funny', '笑')], ['wow', '😮', T('Wow', 'すごい')], ['sad', '😢', T('Sad', '悲しい')]];
    var mine = []; try { mine = JSON.parse(localStorage.getItem('rx:' + slug) || '[]'); } catch (e) {}
    var rx = el('<section class="reacts" aria-label="' + T('Reactions', 'リアクション') + '"><p>' + T('Did you like this?', 'どうだった？') + '</p><div>' +
      RX.map(function (r) { return '<button type="button" data-r="' + r[0] + '" aria-pressed="' + (mine.indexOf(r[0]) > -1) + '" title="' + r[2] + '"><span>' + r[1] + '</span><b>0</b></button>'; }).join('') + '</div></section>');
    article.appendChild(rx);
    function showCounts(c) { rx.querySelectorAll('button').forEach(function (b) { b.querySelector('b').textContent = (c && c[b.dataset.r]) || 0; }); }
    fetch('/api/stats?id=react&post=' + slug).then(function (r) { return r.json(); }).then(function (d) { showCounts(d.counts); }).catch(function () {});
    rx.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.getAttribute('aria-pressed') === 'true') return;
      b.setAttribute('aria-pressed', 'true'); var n = b.querySelector('b'); n.textContent = +n.textContent + 1;
      b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
      mine.push(b.dataset.r); try { localStorage.setItem('rx:' + slug, JSON.stringify(mine)); } catch (e2) {}
      fetch('/api/stats?id=react', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ post: slug, r: b.dataset.r }) })
        .then(function (r) { return r.json(); }).then(function (d) { if (d.counts) showCounts(d.counts); }).catch(function () {});
    });

    // comments
    var STICK = ['💖', '✨', '🎬', '🎧', '🌸', '🦘', '🍙', '⭐'];
    var cm = el('<section class="comments" aria-labelledby="cmH"><h2 id="cmH">' + T('Comments', 'コメント') + ' <span class="cm-n"></span></h2><ol class="cm-list"><li class="cm-empty">' + T('Loading comments…', '読み込み中…') + '</li></ol>' +
      '<form class="cm-form" novalidate><div class="cm-row"><input name="name" maxlength="24" placeholder="' + T('Your name', '名前') + '" aria-label="' + T('Your name', '名前') + '" autocomplete="nickname" required>' +
      '<select name="sticker" aria-label="' + T('Sticker', 'スタンプ') + '">' + STICK.map(function (x) { return '<option>' + x + '</option>'; }).join('') + '</select></div>' +
      '<textarea name="msg" maxlength="600" rows="3" placeholder="' + T('Say something nice…', 'コメントを書いてね…') + '" aria-label="' + T('Comment', 'コメント') + '" required></textarea>' +
      '<input name="website" tabindex="-1" autocomplete="off" class="cm-hp" aria-hidden="true">' +
      '<div class="cm-foot"><span class="cm-say" role="status"></span><button type="submit">' + T('Post comment', '送信') + '</button></div></form></section>');
    article.parentNode.appendChild(cm);
    var list = cm.querySelector('.cm-list'), form = cm.querySelector('form'), say = cm.querySelector('.cm-say');
    function when(t) { return new Date(t).toLocaleDateString(JA ? 'ja-JP' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
    function draw(entries) {
      cm.querySelector('.cm-n').textContent = entries.length ? '(' + entries.length + ')' : '';
      list.innerHTML = entries.length ? entries.map(function (c) {
        return '<li><b>' + esc(c.sticker) + ' ' + esc(c.name) + '</b> <small>' + when(c.t) + '</small><p>' + esc(c.msg) + '</p>' +
          (c.reply && c.reply.msg ? '<div class="cm-reply"><img src="/assets/img/avatar-96.jpg" alt="" width="28" height="28"><div><b>Ruytha</b> <span class="cm-badge">' + T('author', '作者') + '</span> <small>' + when(c.reply.t) + '</small><p>' + esc(c.reply.msg) + '</p></div></div>' : '') + '</li>';
      }).join('')
        : '<li class="cm-empty">' + T('No comments yet. Be the first!', 'まだコメントはありません。最初の一人になってね！') + '</li>';
    }
    var entries = [];
    fetch('/api/guestbook?post=' + slug).then(function (r) { return r.json(); }).then(function (d) { entries = d.entries || []; draw(entries); })
      .catch(function () { list.innerHTML = '<li class="cm-empty">' + T('Comments couldn’t load right now.', 'コメントを読み込めませんでした。') + '</li>'; });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = { post: slug, name: form.name.value.trim(), msg: form.msg.value.trim(), sticker: form.sticker.value, website: form.website.value };
      if (!data.name || !data.msg) { say.textContent = T('Add your name and a comment first.', '名前とコメントを入れてね。'); say.className = 'cm-say err'; return; }
      var btn = form.querySelector('button'); btn.disabled = true; say.className = 'cm-say'; say.textContent = T('Posting…', '送信中…');
      fetch('/api/guestbook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok) throw new Error(res.j.message || T('Something went wrong. Try again in a bit.', 'うまくいきませんでした。'));
          if (res.j.entry) { entries.push(res.j.entry); draw(entries); }
          form.msg.value = '';
          say.className = 'cm-say ok';
          say.textContent = res.j.pending ? T('Thanks! It shows up once Ruytha has had a look.', 'ありがとう！ 確認後に表示されます。') : T('Posted, thank you ♡', '送信しました ♡');
        })
        .catch(function (err) { say.className = 'cm-say err'; say.textContent = err.message; })
        .then(function () { btn.disabled = false; });
    });

    // series box, then more posts: the next and previous ones, then others with the same tags
    fetch('/blog/posts.json').then(function (r) { return r.json(); }).then(function (all) {
      var i = all.findIndex(function (p) { return p.slug === slug; }); if (i < 0) return;
      var me = all[i], picks = [], seen = {}; seen[slug] = 1;
      if (me.series) {
        var parts = all.filter(function (p) { return p.series === me.series; }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug); });
        var at = parts.findIndex(function (p) { return p.slug === slug; });
        if (parts.length > 1) {
          var prevP = parts[at - 1], nextP = parts[at + 1];
          var box = el('<nav class="series" aria-label="' + T('Series', 'シリーズ') + '"><p class="series-t">' + T('Part ' + (at + 1) + ' of ' + parts.length + ' in', 'シリーズ ' + (at + 1) + '/' + parts.length + '：') + ' <b>' + esc(me.series) + '</b></p><ol>' +
            parts.map(function (p, n) { return '<li' + (n === at ? ' aria-current="page"' : '') + '>' + (n === at ? '<span>' + esc(p.title) + '</span>' : '<a href="/blog/' + esc(p.slug) + '">' + esc(p.title) + '</a>') + '</li>'; }).join('') + '</ol>' +
            '<div class="series-nav">' + (prevP ? '<a href="/blog/' + esc(prevP.slug) + '">← ' + T('Previous part', '前のパート') + '</a>' : '<span></span>') + (nextP ? '<a href="/blog/' + esc(nextP.slug) + '">' + T('Next part', '次のパート') + ' →</a>' : '') + '</div></nav>');
          prose.parentNode.insertBefore(box, prose);
          parts.forEach(function (p) { seen[p.slug] = 1; });
        }
      }
      function add(p, label) { if (p && !seen[p.slug]) { seen[p.slug] = 1; picks.push({ p: p, label: label }); } }
      add(all[i - 1], T('Newer', '新しい記事')); add(all[i + 1], T('Older', '前の記事'));
      all.filter(function (p) { return (p.tags || []).some(function (t) { return (me.tags || []).indexOf(t) > -1; }); })
        .forEach(function (p) { if (picks.length < 4) add(p, '#' + (p.tags || []).filter(function (t) { return (me.tags || []).indexOf(t) > -1; })[0]); });
      if (!picks.length) return;
      var more = el('<nav class="more-posts" aria-label="' + T('More posts', 'ほかの記事') + '"><h2>' + T('Keep reading', 'ほかの記事も読む') + '</h2><ul>' +
        picks.map(function (x) {
          return '<li><a href="/blog/' + esc(x.p.slug) + '">' + (x.p.cover ? '<img src="' + esc(x.p.cover) + '" alt="" loading="lazy">' : '<span class="mp-ph"></span>') +
            '<span><small>' + esc(x.label) + '</small><b>' + esc(x.p.title) + '</b></span></a></li>';
        }).join('') + '</ul></nav>');
      cm.parentNode.insertBefore(more, cm);
    }).catch(function () {});
  }
})();
