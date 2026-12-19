/* The "are you human?" screen on the home page.
 *
 * The inline script in <head> adds html.gating before first paint, unless this browser passed in the last
 * 24 hours or it is a search engine or link-preview bot. This file then loads Cloudflare Turnstile into the
 * screen, and lifts the screen once Turnstile says the visitor is human.
 *
 * It only covers the page: the HTML is still underneath, so it is a welcome screen more than a lock.
 * Set the site key as turnstileSiteKey in assets/config.js. */
(function () {
  var root = document.documentElement;
  var gate = document.getElementById('gate');
  if (!gate) return;
  if (!root.classList.contains('gating')) { gate.remove(); return; }

  var ja = root.lang === 'ja';
  var key = (window.RUYTHA_CONFIG && window.RUYTHA_CONFIG.turnstileSiteKey) || '';
  var status = gate.querySelector('.gate-status');
  var skip = gate.querySelector('.gate-skip');
  var done = false;
  var words = ja
    ? { ok: '確認できました。ようこそ！', fail: 'うまく確認できませんでした。', retry: 'もう一度試しています…' }
    : { ok: 'All good, welcome in!', fail: "That didn't work.", retry: 'Trying again…' };

  function say(t) { status.textContent = t; }
  function offerSkip() { skip.hidden = false; }

  function enter(remember) {
    if (done) return;
    done = true;
    if (remember) { try { localStorage.setItem('ruytha-human', String(Date.now())); } catch (e) {} }
    gate.classList.add('leaving');           // keeps the screen up while it fades out over the page
    root.classList.remove('gating');
    var gone = function () { gate.remove(); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) gone();
    else { gate.addEventListener('transitionend', gone, { once: true }); setTimeout(gone, 900); }
    var main = document.getElementById('main');
    if (main) { main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: true }); }
  }

  skip.addEventListener('click', function () { enter(false); });
  setTimeout(offerSkip, 10000);              // never trap someone whose network or blocker stops Turnstile

  if (!key) { enter(false); return; }        // no site key set yet: show the page as normal

  window.ruythaGateLoad = function () {
    try {
      window.turnstile.render('#gateWidget', {
        sitekey: key,
        theme: 'dark',
        language: ja ? 'ja' : 'en',
        callback: function () { say(words.ok); setTimeout(function () { enter(true); }, 500); },
        'error-callback': function () { say(words.fail); offerSkip(); return true; },
        'expired-callback': function () { say(words.retry); },
        'timeout-callback': function () { say(words.retry); }
      });
    } catch (e) { say(words.fail); offerSkip(); }
  };
  var s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ruythaGateLoad&render=explicit';
  s.async = true;
  s.onerror = function () { say(words.fail); offerSkip(); };
  document.head.appendChild(s);
})();
