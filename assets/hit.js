/* Counts one page view for the admin Traffic tab. No cookies; nothing about the visitor is kept.
   Turn it off for your own browser from the admin (Traffic → "Don't count my visits"). */
(function () {
  try {
    if (navigator.webdriver || !/(^|\.)ruytha\.dev$/.test(location.hostname)) return;
    if (localStorage.getItem('ruytha-nocount') === '1') return;
    var data = JSON.stringify({ p: location.pathname, r: document.referrer || '' });
    if (navigator.sendBeacon && navigator.sendBeacon('/api/stats?id=hit', new Blob([data], { type: 'application/json' }))) return;
    fetch('/api/stats?id=hit', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: data }).catch(function () {});
  } catch (e) { /* counting must never break a page */ }
})();
