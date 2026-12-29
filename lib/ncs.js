/**
 * NCS song of the day: a small REST API (reached through the rewrites in vercel.json).
 *
 *   GET    /api/ncs                  today's song                                   public
 *   GET    /api/ncs/2026-12-29       the song for a day                             public (days to come need the secret)
 *   GET    /api/ncs/2026-12-29/cover its cover picture                              public
 *   POST   /api/ncs                  body { "video": "<YouTube link or id>" }: use that song today
 *                                    no body: pick another one for today            needs the secret
 *   PUT    /api/ncs/2026-12-31       body { "video": ... }: set the song for a day   needs the secret
 *   DELETE /api/ncs/2026-12-31       forget a day's song (today gets a new one)      needs the secret
 *
 * The secret is NCS_API_SECRET (Vercel → Settings → Environment Variables), sent as
 *   Authorization: Bearer <secret>
 * NCS_FRIEND_SECRET is an optional second one with the same powers: delete it there and redeploy to switch it off.
 *
 * Switched off in the admin (Overview → Quick switches), reading answers 404 "switched_off" unless you send the
 * secret, the card on the main page hides and no new songs get picked. Turning it on again brings the day's song back.
 *
 * The first visit of a day picks its song, so there's no scheduled job. Songs come from lib/ncs-songs.json
 * (made with yt-dlp by lib/ncs-update.mjs) plus whatever NCS has uploaded since, from their YouTube feed.
 * Only titles and ids are kept: the music itself plays from YouTube.
 *
 * Redis: ncs:day:<date> (the song), ncs:recent (ids lately used), ncs:extra (uploads newer than the list),
 *        ncs:off (set while it's switched off).
 */
const crypto = require('crypto');

const ZONE = 'Australia/Sydney';              // when a new day starts
const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC_aEa8K-EOJ3D6gOs7HcyNg';
const CHANNEL = 'https://www.youtube.com/@NoCopyrightSounds';
const ID = /^[A-Za-z0-9_-]{11}$/;
const KEEP = 400 * 86400;                     // a day's song is remembered for 400 days
const NO_REPEAT = 365;                        // and doesn't come back for about a year

const OFF = 'ncs:off';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function realDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

// "Whos Fault - As U Are | Speed Garage | NCS - Copyright Free Music" -> { artist, title, genre }, or null if it isn't a song
function parseTitle(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!/\bNCS\d*\b/.test(s) || /^NCS\b/i.test(s) || /\b(mix|mashup|album|best of|live performance|is live)\b|#shorts/i.test(s)) return null;
  const parts = s.replace(/\s*[[(]NCS[^\])]*[\])].*$/i, '').replace(/\s*[|-]\s*NCS\b.*$|\s+NCS\s+-\s+Copyright Free.*$/, '').split('|').map((x) => x.trim()).filter(Boolean);
  const at = (parts[0] || '').indexOf(' - ');
  if (at < 1) return null;
  const artist = parts[0].slice(0, at).trim(), title = parts[0].slice(at + 3).trim();
  return artist && title ? { artist, title, genre: parts[1] || '' } : null;
}

const unxml = (s) => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (m, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }[c]));

async function newUploads() {
  try {
    const r = await fetch(FEED, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    return [...(await r.text()).matchAll(/<yt:videoId>([\w-]{11})<\/yt:videoId>[\s\S]*?<title>([^<]*)<\/title>/g)]
      .map((m) => ({ id: m[1], ...parseTitle(unxml(m[2])) })).filter((s) => s.title);
  } catch (e) { return []; }                  // the saved list is enough to pick from
}

// Is it a playable NCS video? { ok, title } | { ok: false } | null when YouTube couldn't be asked
async function lookUp(id) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(5000) });
    if ([400, 401, 403, 404].includes(r.status)) return { ok: false };   // removed, private, or not allowed on other sites
    if (!r.ok) return null;
    const j = await r.json();
    return { ok: String(j.author_url || '').toLowerCase() === CHANNEL.toLowerCase(), title: j.title };
  } catch (e) { return null; }
}

function videoId(v) {
  const s = String(v || '').trim();
  if (ID.test(s)) return s;
  try {
    const u = new URL(s), h = u.hostname.replace(/^(www|m|music)\./, '');
    const id = h === 'youtu.be' ? u.pathname.slice(1) : h === 'youtube.com' ? (u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/) || [])[1]) : '';
    return ID.test(id || '') ? id : '';
  } catch (e) { return ''; }
}

const secrets = () => [process.env.NCS_API_SECRET, process.env.NCS_FRIEND_SECRET].map((s) => (s || '').trim()).filter(Boolean);
function allowed(req) {
  const given = (String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i) || [])[1] || '';
  const h = (x) => crypto.createHash('sha256').update(x).digest();
  return !!given.trim() && secrets().some((s) => crypto.timingSafeEqual(h(s), h(given.trim())));
}

async function pick(redis) {
  const fresh = await newUploads();
  const [recent, extra] = await redis([['LRANGE', 'ncs:recent', 0, NO_REPEAT - 1], ['HGETALL', 'ncs:extra']]);
  const used = new Set(recent.result || []);
  const pool = new Map(require('./ncs-songs.json').map(([id, artist, title, genre]) => [id, { id, artist, title, genre }]));
  const e = extra.result || [];
  for (let i = 0; i < e.length; i += 2) { try { pool.set(e[i], { id: e[i], ...JSON.parse(e[i + 1]) }); } catch (err) {} }
  // uploads that aren't in the list yet are saved, as the feed only goes back a few weeks
  const unseen = fresh.filter((s) => !pool.has(s.id));
  if (unseen.length) await redis([['HSET', 'ncs:extra', ...unseen.flatMap(({ id, ...s }) => [id, JSON.stringify(s)])]]);
  for (const s of unseen) pool.set(s.id, s);

  const left = [...pool.values()].filter((s) => !used.has(s.id));
  for (let tries = 0; tries < 6 && left.length; tries++) {
    const [song] = left.splice(crypto.randomInt(left.length), 1);
    const seen = await lookUp(song.id);
    if (!seen || seen.ok) return song;
  }
  throw new Error('No playable NCS song found');
}

const store = (date, song, auto) => ['SET', 'ncs:day:' + date, JSON.stringify({ ...song, auto }), 'EX', KEEP];
const remember = (id) => [['LPUSH', 'ncs:recent', id], ['LTRIM', 'ncs:recent', 0, NO_REPEAT - 1]];

async function songFor(date, redis) {
  const [got] = await redis([['GET', 'ncs:day:' + date]]);
  if (got.result) return JSON.parse(got.result);
  if (date !== today()) return null;
  const song = await pick(redis);
  // two visitors can get here at once: NX lets only the first one's pick count
  const [set, now] = await redis([[...store(date, song, true), 'NX'], ['GET', 'ncs:day:' + date]]);
  if (set.result) await redis(remember(song.id));
  return JSON.parse(now.result);
}

const show = (date, s) => ({
  date, id: s.id, title: s.title, artist: s.artist, genre: s.genre || '',
  url: 'https://www.youtube.com/watch?v=' + s.id,
  cover: '/api/ncs/' + date + '/cover?v=' + s.id,
  picked: s.auto ? 'auto' : 'manual'
});

async function cover(res, song) {
  for (const size of ['maxresdefault', 'hqdefault']) {
    const r = await fetch('https://i.ytimg.com/vi/' + song.id + '/' + size + '.jpg', { signal: AbortSignal.timeout(6000) });
    if (!r.ok) continue;
    const jpg = Buffer.from(await r.arrayBuffer());
    res.setHeader('content-type', 'image/jpeg');
    res.setHeader('cache-control', 'public, max-age=86400, s-maxage=604800');   // the address changes with the song
    res.statusCode = 200;
    res.end(jpg);
    return;
  }
  res.setHeader('cache-control', 'no-store');
  res.status(404).json({ error: 'no_cover' });
}

async function isOn(redis) {
  const [off] = await redis([['GET', OFF]]);
  return !off.result;
}

// The switch in the admin: GET -> { on }, POST { on: true | false } -> { on }. api/stats.js checks the sign-in first.
async function adminSwitch(req, res, redis) {
  res.setHeader('cache-control', 'no-store');
  try {
    if (req.method === 'GET') { res.status(200).json({ on: await isOn(redis) }); return; }
    if (req.method !== 'POST') { res.setHeader('allow', 'GET, POST'); res.status(405).json({ error: 'method_not_allowed' }); return; }
    let body = req.body || {};
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    if (typeof body.on !== 'boolean') { res.status(400).json({ error: 'Send { "on": true } or { "on": false }.' }); return; }
    const [saved] = await redis([body.on ? ['DEL', OFF] : ['SET', OFF, '1']]);
    if (saved.error) throw new Error(saved.error);
    res.status(200).json({ on: body.on });
  } catch (err) {
    console.warn('ncs switch:', err && err.message);
    res.status(502).json({ error: 'Couldn’t reach the site’s storage. Try again in a moment.' });
  }
}

module.exports = async function ncs(req, res, redis) {
  const fail = (code, error, message) => { res.setHeader('cache-control', 'no-store'); res.status(code).json({ error, message }); };
  const given = String(req.query.date || '');
  const date = given || today();
  if (!realDay(date)) return fail(400, 'bad_date', 'Write the date like 2026-12-29.');
  res.setHeader('access-control-allow-origin', '*');

  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const ahead = date > today();
      const trusted = allowed(req);
      if (ahead && !trusted) return fail(404, 'not_found', 'That day has no song yet.');
      if (!trusted && !(await isOn(redis))) {
        res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=60');
        res.status(404).json({ error: 'switched_off', message: 'The song of the day is switched off right now.' });
        return;
      }
      const song = await songFor(date, redis);
      if (!song) return fail(404, 'not_found', 'That day has no song.');
      if (req.query.cover) {
        // ?v= has to be that day's song, so a changed song can't be cached under the wrong address
        if (req.query.v && req.query.v !== song.id) return fail(404, 'not_found', 'That cover has changed.');
        return await cover(res, song);
      }
      res.setHeader('cache-control', ahead ? 'no-store' : 'public, s-maxage=60, stale-while-revalidate=60');
      res.status(200).json(show(date, song));
      return;
    }

    const allow = given ? 'GET, PUT, DELETE' : 'GET, POST';
    if (req.query.cover || !allow.split(', ').includes(req.method)) { res.setHeader('allow', req.query.cover ? 'GET' : allow); return fail(405, 'method_not_allowed', 'Use ' + allow + '.'); }
    if (!secrets().length) return fail(503, 'not_configured', 'Add NCS_API_SECRET in Vercel → Settings → Environment Variables, then redeploy.');
    if (!allowed(req)) { res.setHeader('www-authenticate', 'Bearer'); return fail(401, 'unauthorized', 'Send the secret as "Authorization: Bearer <secret>".'); }
    if (date < today()) return fail(400, 'past_date', 'Days that are over can’t be changed.');

    res.setHeader('cache-control', 'no-store');
    if (req.method === 'DELETE') {
      await redis([['DEL', 'ncs:day:' + date]]);
      res.status(200).json({ ok: true, date });
      return;
    }

    let body; try { body = req.body; } catch (e) { return fail(400, 'bad_json', 'The body isn’t valid JSON.'); }
    if (typeof body === 'string' && body) { try { body = JSON.parse(body); } catch (e) { return fail(400, 'bad_json', 'The body isn’t valid JSON.'); } }
    const video = (body && body.video) || '';
    let song;
    if (!video && req.method === 'POST') song = { ...(await pick(redis)), auto: true };
    else {
      const id = videoId(video);
      if (!id) return fail(400, 'bad_video', 'Send { "video": "<YouTube link or id>" }.');
      const seen = await lookUp(id);
      if (!seen) return fail(502, 'youtube_unreachable', 'YouTube didn’t answer. Try again in a moment.');
      const parsed = seen.ok && parseTitle(seen.title);
      if (!parsed) return fail(422, 'not_ncs', 'That isn’t a song from the NoCopyrightSounds channel, or it can’t play on other sites.');
      song = { id, ...parsed, auto: false };
    }
    const { auto, ...rest } = song;
    await redis([store(date, rest, auto), ...remember(song.id)]);
    res.status(200).json(show(date, song));
  } catch (err) {
    console.warn('ncs:', err && err.message);
    fail(502, 'upstream_error', 'Could not get the song right now. Try again in a moment.');
  }
};
module.exports.parseTitle = parseTitle;
module.exports.adminSwitch = adminSwitch;
