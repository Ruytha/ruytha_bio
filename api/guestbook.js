/**
 * The guestbook on the home page, and comments under blog posts. Both work the same way.
 *
 * Public:
 *   GET    /api/guestbook                     -> { entries: [{ id, name, msg, sticker, t }] } newest first
 *   GET    /api/guestbook?post=<slug>         -> { entries }   comments on one blog post, oldest first
 *   POST   /api/guestbook                     -> { entry } or { pending: true }   body: { name, msg, sticker, website, token, post? }
 *
 * Signed-in admins (same Clerk check as the admin panel):
 *   GET    /api/guestbook?admin=1             -> { settings, pending, comments }
 *   PUT    /api/guestbook?action=settings     -> { settings }   body: { blocked: [..], approve: bool, ping: bool }
 *   POST   /api/guestbook?action=approve&id=x -> { ok }         puts a held note or comment live
 *   POST   /api/guestbook?action=reply&post=<slug>&id=x -> { entry }  body: { msg } your reply under a comment ("" removes it)
 *   DELETE /api/guestbook?id=x[&post=slug]    -> { ok }         removes a live or held one
 *
 * Notes live in the same Upstash Redis store as /api/stats:
 *   KV_REST_API_URL / KV_REST_API_TOKEN   (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN)
 * Optional: GUESTBOOK_BLOCKED = comma-separated words that get a note rejected (added to the admin's list).
 * Optional: TURNSTILE_SECRET_KEY = the Cloudflare Turnstile secret key. Once set, a guestbook note needs a valid token
 *           from the "are you human?" popup (assets/gate.js). Blog comments have no popup, so they don't need one.
 * Optional: DISCORD_WEBHOOK_URL = a Discord channel webhook; with "ping" on, each new note is posted there.
 */
const crypto = require('crypto');
const { requireAuth } = require('../lib/auth');

const KEY = 'guestbook:entries';
const PENDING = 'guestbook:pending';           // held for approval: guestbook notes and comments together
const SETTINGS = 'guestbook:settings';
const COMMENTS = (slug) => 'comments:' + slug;
const COMMENTED = 'comments:index';            // set of post slugs that have comments
const KEEP = 300;          // oldest notes fall off after this many
const SHOW = 60;           // how many the site shows
const COOLDOWN = 60;       // seconds between notes from the same visitor
const STICKERS = ['💖', '✨', '🎬', '🎧', '🌸', '🦘', '🍙', '⭐'];
const SLUG = /^[a-z0-9-]{1,80}$/;

function redis() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return async function run(commands) {
    const upstream = await fetch(url.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(commands)
    });
    if (!upstream.ok) throw new Error('Redis returned ' + upstream.status);
    return upstream.json();
  };
}

function clean(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function blocked(text, settings) {
  if (/(https?:\/\/|www\.|\.(com|net|org|xyz|ru|io|gg)\b)/i.test(text)) return true;   // no links: keeps spam out
  const words = (process.env.GUESTBOOK_BLOCKED || '').split(',').concat(settings.blocked || [])
    .map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  const lower = text.toLowerCase();
  return words.some((w) => lower.includes(w));
}

function visitorKey(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  // Only a hash is stored, and only for the cooldown.
  return 'guestbook:cooldown:' + crypto.createHash('sha256').update('gb:' + ip).digest('hex').slice(0, 32);
}

// True when Cloudflare says the token is good, or when no secret key is set.
async function human(token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret, response: token })
  });
  return (await r.json()).success === true;
}

function parse(list) {
  return (list || []).map((raw) => {
    try { return JSON.parse(raw); } catch (e) { return null; }
  }).filter(Boolean);
}

function readSettings(raw) {
  let s = {};
  try { s = JSON.parse(raw || '{}') || {}; } catch (e) { s = {}; }
  return {
    blocked: Array.isArray(s.blocked) ? s.blocked.map((w) => clean(w, 40)).filter(Boolean).slice(0, 200) : [],
    approve: !!s.approve,
    ping: s.ping !== false
  };
}

async function ping(entry, held) {
  const hook = process.env.DISCORD_WEBHOOK_URL;
  if (!hook) return;
  const where = entry.post ? 'commented on **/blog/' + entry.post + '**' : 'signed the guestbook';
  const text = entry.sticker + ' **' + entry.name + '** ' + where + (held ? ' (waiting for your approval in the admin)' : '') + '\n> ' + entry.msg;
  try {
    await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ruytha.dev', content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) });
  } catch (e) { /* a missed ping never stops the note */ }
}

function body(req) {
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b && typeof b === 'object' ? b : {};
}

module.exports = async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const run = redis();
  if (!run) {
    res.status(503).json({ error: 'not_configured', message: 'Connect an Upstash Redis store to the project in Vercel → Storage.' });
    return;
  }
  const action = String(req.query.action || '');

  try {
    // ---------- admin
    if (req.method === 'GET' && req.query.admin) {
      if (!(await requireAuth(req, res))) return;
      const [set, pend, slugs] = await run([['GET', SETTINGS], ['LRANGE', PENDING, 0, -1], ['SMEMBERS', COMMENTED]]);
      const list = slugs.result || [];
      const threads = list.length ? await run(list.map((sl) => ['LRANGE', COMMENTS(sl), 0, -1])) : [];
      const comments = [];
      list.forEach((sl, i) => parse(threads[i].result).forEach((c) => comments.push(Object.assign({ post: sl }, c))));
      comments.sort((a, b) => b.t - a.t);
      res.status(200).json({ settings: readSettings(set.result), pending: parse(pend.result), comments: comments.slice(0, 200) });
      return;
    }
    if (req.method === 'PUT' && action === 'settings') {
      if (!(await requireAuth(req, res))) return;
      const b = body(req);
      const settings = readSettings(JSON.stringify({ blocked: Array.isArray(b.blocked) ? b.blocked : String(b.blocked || '').split(','), approve: b.approve, ping: b.ping }));
      await run([['SET', SETTINGS, JSON.stringify(settings)]]);
      res.status(200).json({ settings });
      return;
    }
    if (req.method === 'POST' && action === 'approve') {
      if (!(await requireAuth(req, res))) return;
      const id = String(req.query.id || '');
      const [pend] = await run([['LRANGE', PENDING, 0, -1]]);
      const raw = (pend.result || []).find((r) => { try { return JSON.parse(r).id === id; } catch (e) { return false; } });
      if (!raw) { res.status(404).json({ error: 'not_found' }); return; }
      const entry = JSON.parse(raw);
      const cmds = [['LREM', PENDING, 1, raw]];
      if (entry.post) { const { post, ...rest } = entry; cmds.push(['RPUSH', COMMENTS(post), JSON.stringify(rest)], ['SADD', COMMENTED, post]); }
      else cmds.push(['LPUSH', KEY, JSON.stringify(entry)], ['LTRIM', KEY, 0, KEEP - 1]);
      await run(cmds);
      res.status(200).json({ ok: true });
      return;
    }

    if (req.method === 'POST' && action === 'reply') {
      if (!(await requireAuth(req, res))) return;
      const id = String(req.query.id || ''), post = String(req.query.post || '');
      if (!SLUG.test(post)) { res.status(400).json({ error: 'bad_post' }); return; }
      const msg = clean(body(req).msg, 600);
      const [list] = await run([['LRANGE', COMMENTS(post), 0, -1]]);
      const rows = list.result || [];
      const i = rows.findIndex((r) => { try { return JSON.parse(r).id === id; } catch (e) { return false; } });
      if (i < 0) { res.status(404).json({ error: 'not_found' }); return; }
      const entry = JSON.parse(rows[i]);
      if (msg) entry.reply = { msg, t: Date.now() }; else delete entry.reply;
      await run([['LSET', COMMENTS(post), i, JSON.stringify(entry)]]);
      res.status(200).json({ entry });
      return;
    }

    // ---------- public
    if (req.method === 'GET') {
      const post = String(req.query.post || '');
      if (post) {
        if (!SLUG.test(post)) { res.status(400).json({ error: 'bad_post' }); return; }
        const [list] = await run([['LRANGE', COMMENTS(post), 0, 199]]);
        res.status(200).json({ entries: parse(list.result) });
        return;
      }
      const [list] = await run([['LRANGE', KEY, 0, SHOW - 1]]);
      res.status(200).json({ entries: parse(list.result) });
      return;
    }

    if (req.method === 'POST') {
      const b = body(req);
      // Bots fill in every field, people never see this one.
      if (b.website) { res.status(200).json({ entry: null }); return; }

      const post = b.post ? String(b.post) : '';
      if (post && !SLUG.test(post)) { res.status(400).json({ error: 'bad_post' }); return; }
      const name = clean(b.name, 24);
      const msg = clean(b.msg, post ? 600 : 160);
      const sticker = STICKERS.includes(b.sticker) ? b.sticker : STICKERS[0];
      if (!name || !msg) { res.status(400).json({ error: 'missing', message: 'Add your name and a message.' }); return; }

      const [set] = await run([['GET', SETTINGS]]);
      const settings = readSettings(set.result);
      if (blocked(name + ' ' + msg, settings)) { res.status(400).json({ error: 'blocked', message: 'Links and some words aren’t allowed here.' }); return; }
      if (!post && !(await human(b.token))) { res.status(403).json({ error: 'not_human', message: 'Couldn’t check that you’re human. Try again.' }); return; }

      const [slot] = await run([['SET', visitorKey(req), '1', 'EX', COOLDOWN, 'NX']]);
      if (slot.result !== 'OK') { res.status(429).json({ error: 'slow_down', message: 'You just posted! Give it a minute.' }); return; }

      const entry = { id: crypto.randomBytes(6).toString('hex'), name, msg, sticker, t: Date.now() };
      if (settings.approve) {
        await run([['LPUSH', PENDING, JSON.stringify(post ? Object.assign({ post }, entry) : entry)], ['LTRIM', PENDING, 0, 499]]);
        if (settings.ping) await ping(Object.assign({ post }, entry), true);
        res.status(202).json({ entry: null, pending: true, message: 'Thanks! It’ll show up once Ruytha has had a look.' });
        return;
      }
      if (post) await run([['RPUSH', COMMENTS(post), JSON.stringify(entry)], ['LTRIM', COMMENTS(post), -500, -1], ['SADD', COMMENTED, post]]);
      else await run([['LPUSH', KEY, JSON.stringify(entry)], ['LTRIM', KEY, 0, KEEP - 1]]);
      if (settings.ping) await ping(Object.assign({ post }, entry), false);
      res.status(201).json({ entry });
      return;
    }

    if (req.method === 'DELETE') {
      if (!(await requireAuth(req, res))) return;
      const id = String(req.query.id || '');
      const post = String(req.query.post || '');
      if (post && !SLUG.test(post)) { res.status(400).json({ error: 'bad_post' }); return; }
      const keys = [post ? COMMENTS(post) : KEY, PENDING];
      const lists = await run(keys.map((k) => ['LRANGE', k, 0, -1]));
      for (let i = 0; i < keys.length; i++) {
        const raw = (lists[i].result || []).find((r) => { try { return JSON.parse(r).id === id; } catch (e) { return false; } });
        if (raw) { await run([['LREM', keys[i], 1, raw]]); res.status(200).json({ ok: true }); return; }
      }
      res.status(404).json({ error: 'not_found' });
      return;
    }

    res.setHeader('allow', 'GET, POST, PUT, DELETE');
    res.status(405).json({ error: 'method_not_allowed' });
  } catch (err) {
    res.status(502).json({ error: 'upstream_error', message: err && err.message ? err.message : 'Could not reach Redis' });
  }
};
