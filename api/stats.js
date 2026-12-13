/**
 * GET  /api/stats?id=afk-cine-cam                 -> { views, downloads }
 * POST /api/stats?id=afk-cine-cam&event=view      -> counts after +1 view
 * POST /api/stats?id=afk-cine-cam&event=download  -> counts after +1 download
 *
 * Counters live in Upstash Redis (Vercel → Storage → Upstash for Redis).
 * Connecting the store to the project sets these for you:
 *
 *   KV_REST_API_URL / KV_REST_API_TOKEN
 *   (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN)
 */

const { requireAuth } = require('../lib/auth');

// Only these pages can be counted, so nobody can fill the store with junk keys.
const IDS = new Set(['afk-cine-cam']);
const EVENTS = { view: 'views', download: 'downloads' };

// The seasonal theme switch lives here too (the project is at Vercel's 12-function limit):
//   GET  /api/stats?id=theme                   -> { theme: '' | 'christmas' }   public
//   POST /api/stats?id=theme  body { theme }   -> { theme }                     signed-in admins only
const THEMES = new Set(['christmas']);
const THEME_KEY = 'site:theme';

module.exports = async function handler(req, res) {
  const url   = process.env.KV_REST_API_URL   || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    res.status(503).json({
      error: 'not_configured',
      message: 'Connect an Upstash Redis store to the project in Vercel → Storage.'
    });
    return;
  }

  if (String(req.query.id || '') === 'theme') {
    const redis = (commands) => fetch(url.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(commands)
    }).then((r) => { if (!r.ok) throw new Error('Redis returned ' + r.status); return r.json(); });

    try {
      if (req.method === 'GET') {
        const [got] = await redis([['GET', THEME_KEY]]);
        const theme = THEMES.has(got.result) ? got.result : '';
        // a short edge cache keeps every visit from hitting Redis; a switch shows up within seconds
        res.setHeader('cache-control', 'public, s-maxage=10, stale-while-revalidate=30');
        res.status(200).json({ theme });
        return;
      }
      if (req.method === 'POST') {
        if (!(await requireAuth(req, res))) return;
        let body = req.body || {};
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
        const theme = String(body.theme || '');
        if (theme && !THEMES.has(theme)) { res.status(400).json({ error: 'bad_theme' }); return; }
        await redis([theme ? ['SET', THEME_KEY, theme] : ['DEL', THEME_KEY]]);
        res.setHeader('cache-control', 'no-store');
        res.status(200).json({ theme });
        return;
      }
      res.setHeader('allow', 'GET, POST');
      res.status(405).json({ error: 'method_not_allowed' });
    } catch (err) {
      res.status(502).json({ error: 'upstream_error', message: err && err.message ? err.message : 'Could not reach Redis' });
    }
    return;
  }

  if (String(req.query.id || '') === 'hit') return hit(req, res, url, token);
  if (String(req.query.id || '') === 'analytics') return analytics(req, res, url, token);
  if (String(req.query.id || '') === 'react') return react(req, res, url, token);
  if (String(req.query.id || '') === 'weekly') return weekly(req, res, url, token);

  const id = String(req.query.id || '');
  if (!IDS.has(id)) {
    res.status(404).json({ error: 'unknown_id' });
    return;
  }

  let field = null;
  if (req.method === 'POST') {
    field = EVENTS[req.query.event];
    if (!field) {
      res.status(400).json({ error: 'bad_event' });
      return;
    }
  } else if (req.method !== 'GET') {
    res.setHeader('allow', 'GET, POST');
    res.status(405).json({ error: 'method_not_allowed' });
    return;
  }

  const key = 'stats:' + id;
  const commands = [];
  if (field) commands.push(['HINCRBY', key, field, 1]);
  commands.push(['HMGET', key, 'views', 'downloads']);

  try {
    const upstream = await fetch(url.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(commands)
    });

    if (!upstream.ok) {
      res.status(502).json({ error: 'upstream_error', message: 'Redis returned ' + upstream.status });
      return;
    }

    const results = await upstream.json();
    const [views, downloads] = results[results.length - 1].result || [];

    res.setHeader('cache-control', 'no-store');
    res.status(200).json({
      views: parseInt(views, 10) || 0,
      downloads: parseInt(downloads, 10) || 0
    });
  } catch (err) {
    res.status(502).json({
      error: 'fetch_failed',
      message: err && err.message ? err.message : 'Could not reach Redis'
    });
  }
};

// ---------------------------------------------------------------- visitor stats
// The site's own page-view counter, shown in the admin Traffic tab.
//   POST /api/stats?id=hit  body { p: path, r: referrer }   sent by /assets/hit.js on each page load
//   GET  /api/stats?id=analytics&days=30                  admins only
// No cookies, and no IP address is stored: a visitor is a one-way hash of IP + browser + the day,
// so the same person can be counted once a day but can't be followed from one day to the next.
// One Redis command per page view (a small script), with everything for a day in one hash:
//   a:<day>  hash  t (views), p:<path>, r:<referrer site>, c:<country>, v:<device>
//   u:<day>  HyperLogLog of visitor hashes (unique visitors)        a:live  sorted set, last 5 minutes
const crypto = require('crypto');
const DAY_TTL = 400 * 86400;
const BOTS = /bot|crawl|spider|slurp|preview|fetch|curl|wget|python|httpclient|headless|lighthouse|discord|telegram|whatsapp|facebookexternalhit|embedly|monitor/i;
const HIT_LUA = "for i=1,#ARGV-3 do redis.call('HINCRBY',KEYS[1],ARGV[i],1) end redis.call('EXPIRE',KEYS[1]," + DAY_TTL + ")" +
  " redis.call('PFADD',KEYS[2],ARGV[#ARGV-2]) redis.call('EXPIRE',KEYS[2]," + DAY_TTL + ")" +
  " redis.call('ZADD',KEYS[3],ARGV[#ARGV-1],ARGV[#ARGV-2]) redis.call('ZREMRANGEBYSCORE',KEYS[3],0,ARGV[#ARGV]) return 1";

// Days follow Australian time, so "today" in the admin matches your day.
function dayOf(ms) { return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' }); }
function pipe(url, token, commands) {
  return fetch(url.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(commands)
  }).then((r) => { if (!r.ok) throw new Error('Redis returned ' + r.status); return r.json(); });
}
function readBody(req) {
  let b = req.body || {};
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b && typeof b === 'object' ? b : {};
}
function device(ua) {
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(ua)) return 'tablet';
  if (/mobi|iphone|ipod|android|phone/i.test(ua)) return 'mobile';
  return 'desktop';
}

async function hit(req, res, url, token) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') { res.setHeader('allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return; }
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOTS.test(ua)) { res.status(204).end(); return; }
  const body = readBody(req);
  // Only a clean path is kept: no query string, no fragment, nothing odd, not too long.
  let path = String(body.p || '/').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (!/^\/[\w\-./~%]*$/.test(path) || path.length > 100) path = '(other)';
  if (/^\/(admin|blog\/write)/.test(path)) { res.status(204).end(); return; }
  const fields = ['t', 'p:' + path];
  try {
    const ref = body.r ? new URL(String(body.r)) : null;
    const host = ref && /^https?:$/.test(ref.protocol) ? ref.hostname.replace(/^www\./, '').toLowerCase() : '';
    if (host && host !== 'ruytha.dev' && !host.endsWith('.ruytha.dev') && host.length <= 60) fields.push('r:' + host);
  } catch (e) { /* a bad referrer is just left out */ }
  const country = String(req.headers['x-vercel-ip-country'] || '').toUpperCase();
  fields.push('c:' + (/^[A-Z]{2}$/.test(country) ? country : '??'));
  fields.push('v:' + device(ua));

  const now = Date.now(), day = dayOf(now);
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.headers['x-real-ip'] || '');
  const visitor = crypto.createHash('sha256').update(day + '|' + ip + '|' + ua + '|' + token).digest('hex').slice(0, 16);
  try {
    await pipe(url, token, [['EVAL', HIT_LUA, 3, 'a:' + day, 'u:' + day, 'a:live', ...fields, visitor, now, now - 5 * 60000]]);
    res.status(204).end();
  } catch (err) {
    res.status(502).json({ error: 'upstream_error' });
  }
}

// Totals for the last n days (Australian days). With `path`, also that one page's views per day.
async function computeAnalytics(url, token, n, path) {
  const now = Date.now(), days = [];
  for (let i = n - 1; i >= 0; i--) days.push(dayOf(now - i * 86400000));
  const uniq = [...new Set(days)];
  const out = await pipe(url, token, [
    ...uniq.map((d) => ['HGETALL', 'a:' + d]),
    ...uniq.map((d) => ['PFCOUNT', 'u:' + d]),
    ['PFCOUNT', ...uniq.map((d) => 'u:' + d)],
    ['ZCOUNT', 'a:live', now - 5 * 60000, '+inf']
  ]);
  const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
  const pages = {}, refs = {}, countries = {}, devices = {};
  const series = uniq.map((d, i) => {
    const flat = out[i].result || [];
    let views = 0, pathViews = 0;
    for (let j = 0; j < flat.length; j += 2) {
      const k = flat[j], v = parseInt(flat[j + 1], 10) || 0;
      if (k === 't') views = v;
      else if (k.startsWith('p:')) { add(pages, k.slice(2), v); if (path && k.slice(2) === path) pathViews = v; }
      else if (k.startsWith('r:')) add(refs, k.slice(2), v);
      else if (k.startsWith('c:')) add(countries, k.slice(2), v);
      else if (k.startsWith('v:')) add(devices, k.slice(2), v);
    }
    const day = { date: d, views, visitors: parseInt(out[uniq.length + i].result, 10) || 0 };
    if (path) day.pathViews = pathViews;
    return day;
  });
  const top = (o, k) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([name, count]) => ({ name, count }));
  return {
    days: series,
    views: series.reduce((s, d) => s + d.views, 0),
    visitors: parseInt(out[uniq.length * 2].result, 10) || 0,
    live: parseInt(out[uniq.length * 2 + 1].result, 10) || 0,
    pages: top(pages, 50), referrers: top(refs, 25), countries: top(countries, 30), devices: top(devices, 3)
  };
}

async function analytics(req, res, url, token) {
  res.setHeader('cache-control', 'no-store');
  if (!(await requireAuth(req, res))) return;
  const n = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 120);
  const path = req.query.path ? String(req.query.path).slice(0, 100) : '';
  try {
    res.status(200).json(await computeAnalytics(url, token, n, path));
  } catch (err) {
    res.status(502).json({ error: 'upstream_error', message: err && err.message ? err.message : 'Could not reach Redis' });
  }
}

// ---------------------------------------------------------------- post reactions
//   GET  /api/stats?id=react&post=<slug>              -> { counts: { love: 3, ... } }
//   POST /api/stats?id=react  body { post, r }        -> { counts }   once per visitor per reaction
const REACTIONS = ['love', 'fire', 'laugh', 'wow', 'sad'];
async function react(req, res, url, token) {
  res.setHeader('cache-control', 'no-store');
  const body = req.method === 'POST' ? readBody(req) : {};
  const post = String(req.query.post || body.post || '');
  if (!/^[a-z0-9-]{1,80}$/.test(post)) { res.status(400).json({ error: 'bad_post' }); return; }
  const key = 'rx:' + post;
  const counts = (flat) => { const o = {}; REACTIONS.forEach((r) => { o[r] = 0; }); for (let i = 0; i < (flat || []).length; i += 2) if (REACTIONS.includes(flat[i])) o[flat[i]] = parseInt(flat[i + 1], 10) || 0; return o; };
  try {
    if (req.method === 'GET') {
      const [got] = await pipe(url, token, [['HGETALL', key]]);
      res.setHeader('cache-control', 'public, s-maxage=20, stale-while-revalidate=60');
      res.status(200).json({ counts: counts(got.result) });
      return;
    }
    if (req.method !== 'POST') { res.setHeader('allow', 'GET, POST'); res.status(405).json({ error: 'method_not_allowed' }); return; }
    const r = String(body.r || '');
    if (!REACTIONS.includes(r)) { res.status(400).json({ error: 'bad_reaction' }); return; }
    const ua = String(req.headers['user-agent'] || '');
    if (!ua || BOTS.test(ua)) { res.status(204).end(); return; }
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const who = crypto.createHash('sha256').update('rx|' + ip + '|' + ua + '|' + token).digest('hex').slice(0, 16);
    const [first] = await pipe(url, token, [['SET', 'rxd:' + post + ':' + r + ':' + who, '1', 'EX', 86400 * 365, 'NX']]);
    const cmds = first.result === 'OK' ? [['HINCRBY', key, r, 1], ['HGETALL', key]] : [['HGETALL', key]];
    const out = await pipe(url, token, cmds);
    res.status(200).json({ counts: counts(out[out.length - 1].result), counted: first.result === 'OK' });
  } catch (err) {
    res.status(502).json({ error: 'upstream_error' });
  }
}

// ---------------------------------------------------------------- weekly summary to Discord
//   GET  /api/stats?id=weekly   run by the "weekly-summary" schedule (Authorization: Bearer CRON_SECRET)
//   POST /api/stats?id=weekly   signed-in admins: send one now, to test
// Posts last week's views, visitors, top pages and new guestbook notes to DISCORD_WEBHOOK_URL.
async function weekly(req, res, url, token) {
  res.setHeader('cache-control', 'no-store');
  if (req.method === 'POST') { if (!(await requireAuth(req, res))) return; }
  else {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== 'Bearer ' + secret) { res.status(401).json({ error: 'unauthorized' }); return; }
  }
  const hook = process.env.DISCORD_WEBHOOK_URL;
  if (!hook) { res.status(503).json({ error: 'not_configured', message: 'Add DISCORD_WEBHOOK_URL in Vercel to get the weekly summary.' }); return; }
  try {
    const a = await computeAnalytics(url, token, 7, '');
    const [gb] = await pipe(url, token, [['LRANGE', 'guestbook:entries', 0, 99]]);
    const weekAgo = Date.now() - 7 * 86400000;
    const notes = (gb.result || []).map((r) => { try { return JSON.parse(r); } catch (e) { return null; } }).filter((e) => e && e.t > weekAgo);
    const fmt = (n) => Number(n || 0).toLocaleString('en-AU');
    const lines = [
      '**Your week on ruytha.dev** 🌸',
      fmt(a.views) + ' page views · ' + fmt(a.visitors) + ' visitors',
      '',
      a.pages.length ? '**Top pages**\n' + a.pages.slice(0, 5).map((p, i) => (i + 1) + '. `' + p.name + '` · ' + fmt(p.count)).join('\n') : 'No page views this week.',
      a.referrers.length ? '\n**Came from** ' + a.referrers.slice(0, 4).map((r) => r.name + ' (' + fmt(r.count) + ')').join(', ') : '',
      '',
      notes.length ? '**' + notes.length + ' new guestbook note' + (notes.length === 1 ? '' : 's') + '**\n' + notes.slice(0, 5).map((n) => '> ' + n.name + ': ' + n.msg).join('\n') : 'No new guestbook notes.',
      '',
      'Full numbers: https://ruytha.dev/admin'
    ].filter((l, i, all) => !(l === '' && all[i - 1] === ''));
    const sent = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ruytha.dev', content: lines.join('\n').slice(0, 1900), allowed_mentions: { parse: [] } }) });
    if (!sent.ok) throw new Error('Discord returned ' + sent.status);
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: 'failed', message: err && err.message ? err.message : 'Could not send the summary' });
  }
}
