/* The "are you human?" popup for the guestbook on the home page.
 *
 * window.ruythaHuman() opens it, runs Cloudflare Turnstile and resolves with the token that /api/guestbook
 * checks. It rejects with an error whose code is 'closed' when the visitor shuts the popup. Turnstile is only
 * loaded the first time it is needed. A token works once, so every note gets its own check.
 *
 * Set the site key as turnstileSiteKey in assets/config.js. Empty = no popup. */
(function () {
  var ja = document.documentElement.lang === 'ja';
  var words = ja
    ? { title: '人間かどうか確認しています', sub: 'すぐに終わります。', ok: '確認できました！', fail: 'うまく確認できませんでした。もう一度試すか、広告ブロッカーを切ってみてください。', retry: 'もう一度試す', cancel: 'キャンセル' }
    : { title: "Just checking you're human", sub: 'Then your note goes up on the wall.', ok: 'All good!', fail: "That didn't work. Try again, or turn off your ad blocker for this site.", retry: 'Try again', cancel: 'Cancel' };
  var loading = null;

  function load() {
    if (window.turnstile) return Promise.resolve();
    if (!loading) {
      loading = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        window.ruythaGateLoad = resolve;
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ruythaGateLoad&render=explicit';
        s.async = true;
        s.onerror = function () { loading = null; s.remove(); reject(new Error('blocked')); };   // the next try loads it again
        document.head.appendChild(s);
      });
    }
    return loading;
  }

  window.ruythaHuman = function () {
    var key = (window.RUYTHA_CONFIG && window.RUYTHA_CONFIG.turnstileSiteKey) || '';
    if (!key) return Promise.resolve('');

    return new Promise(function (resolve, reject) {
      var pop = document.createElement('dialog');
      pop.className = 'gate';
      pop.setAttribute('aria-labelledby', 'gateTitle');
      pop.innerHTML = '<img src="assets/img/avatar-180.png" alt="" width="76" height="76">' +
        '<h2 id="gateTitle"></h2><p class="gate-sub"></p><div class="gate-widget"></div>' +
        '<p class="gate-status" aria-live="polite"></p>' +
        '<button class="gate-btn gate-retry" type="button" hidden></button><button class="gate-btn gate-cancel" type="button"></button>';
      var status = pop.querySelector('.gate-status'), retry = pop.querySelector('.gate-retry'), cancel = pop.querySelector('.gate-cancel');
      pop.querySelector('h2').textContent = words.title;
      pop.querySelector('.gate-sub').textContent = words.sub;
      retry.textContent = words.retry;
      cancel.textContent = words.cancel;
      var widget = null, token = '';

      function fail() { status.textContent = words.fail; retry.hidden = false; }
      function start() {
        retry.hidden = true; status.textContent = '';
        if (widget !== null) { window.turnstile.reset(widget); return; }
        load().then(function () {
          if (!pop.isConnected) return;      // closed while Turnstile was loading
          widget = window.turnstile.render(pop.querySelector('.gate-widget'), {
            sitekey: key,
            theme: 'dark',
            language: ja ? 'ja' : 'en',
            callback: function (t) { token = t; retry.hidden = true; status.textContent = words.ok; setTimeout(function () { pop.close(); }, 500); },
            'error-callback': function () { fail(); return true; }
          });
        }).catch(fail);
      }

      retry.addEventListener('click', start);
      cancel.addEventListener('click', function () { pop.close(); });
      pop.addEventListener('close', function () {          // Esc, Cancel and success all end here
        if (widget !== null) window.turnstile.remove(widget);
        pop.remove();
        if (token) return resolve(token);
        var err = new Error('closed'); err.code = 'closed'; reject(err);
      });
      document.body.appendChild(pop);
      pop.showModal();
      start();
    });
  };
})();
