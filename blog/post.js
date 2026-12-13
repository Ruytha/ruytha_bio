/* Blog post extras, shared by every post page (and the editor preview), so old posts get them too:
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

  function enhance(root) { root = root || document; headings(root); codeBlocks(root); images(root); }
  window.blogEnhance = enhance;
  if (document.querySelector('article .prose')) {
    enhance(document);
    // Arriving from a copied section link: land on that heading (ids are added above, after the browser tried).
    if (location.hash) { var t = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (t) t.scrollIntoView(); }
  }
})();
