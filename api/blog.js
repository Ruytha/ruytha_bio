/**
 * Blog publishing for /blog/write (signed-in admins only, same Clerk check as the admin panel).
 * The editor renders each post to static HTML itself; this just reads and commits files on GitHub.
 *
 * GET  /api/blog?action=list            -> { posts }      every post, drafts included (blog/posts/index.json)
 * GET  /api/blog?action=source&slug=x   -> { markdown }   a post's Markdown source
 * POST /api/blog?action=image           -> { sha }        body { data } (base64); stored, not yet committed
 * POST /api/blog?action=commit          -> { commit }     body { message, files: [{ path, content } | { path, sha }], deletes: [path] }
 * GET  /api/blog?action=scheduled       -> { scheduled: [{ slug, at }] }
 * POST /api/blog?action=schedule        -> { ok }         body { slug, at: 'YYYY-MM-DDTHH:MM' (Sydney time), html, htmlJa? }
 * POST /api/blog?action=unschedule      -> { ok }         body { slug }
 * POST /api/blog?action=share         -> { url }        body { slug, html }: a private link to a draft, for 30 days
 * POST /api/blog?action=unshare       -> { ok }         body { slug }
 * GET  /blog/draft/<key>              (public) the shared draft page, never indexed
 * GET  /api/blog?action=cron            the hourly "publish-scheduled" schedule (Authorization: Bearer CRON_SECRET):
 *                                       publishes every scheduled post whose time has come.
 *
 * Writers (people Ruytha invited; any Clerk account listed in blog:writers):
 * GET  /api/blog?action=me              -> { role: 'admin' | 'writer', name, avatar }   (403 for anyone else)
 * POST /api/blog?action=join            -> { ok }   body { code, name, link?, avatar? }: accept an invite link
 * GET  list / source                    only their own posts
 * POST /api/blog?action=image           as above
 * POST /api/blog?action=submit          -> { ok }   body { slug, isNew, review, title, description, tags, series, cover, hero, markdown, ja?, images }
 *                                       saves their post as a draft (review: true sends it to Ruytha). The server writes the
 *                                       files itself; writers never write pages, lists or other people's posts. Changes to a
 *                                       post that's already live wait in <slug>.next.md until Ruytha publishes them.
 * POST /api/blog?action=remove          -> { ok }   body { slug }: delete their own post that was never published
 * Admin only: GET writers, POST invite, POST writer { id, remove | name }, POST sendback { slug, note }
 *
 * A scheduled post is saved as a draft by the editor, and its finished page waits in Redis
 * (blog:scheduled) until the schedule commits it, with the post lists and RSS feed updated.
 */
const crypto = require('crypto');
const { verifyUserToken, getBearerToken } = require('../lib/auth');
const { getFile, createBlob, commitChanges } = require('../lib/github');

const MAX_IMAGE = 4 * 1024 * 1024;        // base64 characters; Vercel caps request bodies at 4.5 MB
// The editor may only write inside blog/, and never over the page shells or the editor itself.
const ALLOWED = /^blog\/(posts\/[a-z0-9-]+(\.next)?(\.ja)?\.md|posts\/index\.json|posts\.json|rss\.xml|sitemap\.xml|og\/[a-z0-9-]+\.jpg|[a-z0-9-]+\.html|images\/[a-z0-9-]+\.(jpg|png|gif|webp))$/;
const SCHEDULED = 'blog:scheduled';
const SITE = 'https://ruytha.dev';
const SHARE = (k) => 'blog:share:' + k;          // shared draft page, by its private key
const SHARE_OF = (slug) => 'blog:sharekey:' + slug; // the key a post's draft is shared under, so re-sharing updates the same link
const SHARE_DAYS = 30;
const WRITERS = 'blog:writers';                   // hash: Clerk user id -> { name, avatar, link, added }
const INVITE = (c) => 'blog:invite:' + c;         // one-use invite codes, 7 days
const RESERVED = ['index', 'write', 'posts', 'images', 'blog', 'draft', 'og'];
const IMG = /^\/blog\/images\/[a-z0-9-]+\.(jpg|png|gif|webp)$/;

function redis(commands) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Scheduling needs the Upstash Redis store connected in Vercel.');
  return fetch(url.replace(/\/$/, '') + '/pipeline', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(commands)
  }).then((r) => { if (!r.ok) throw new Error('Redis returned ' + r.status); return r.json(); });
}
// "Now" as Sydney wall-clock time, in the same YYYY-MM-DDTHH:MM form the editor stores.
function sydneyNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
}
const xml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
// Same list and feed the editor writes.
function publicList(all) {
  return all.filter((p) => !p.draft).sort((a, b) => b.date.localeCompare(a.date))
    .map((p) => ({ slug: p.slug, title: p.title, date: p.date, description: p.description, cover: p.cover, tags: p.tags || [], minutes: p.minutes, ja: !!p.ja, edited: p.edited || undefined, pinned: p.pinned || undefined, series: p.series || undefined, by: p.by || undefined }));
}
function sitemap(list) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    list.map((p) => {
      const mod = '<lastmod>' + (p.edited || p.date) + '</lastmod>';
      return '<url><loc>' + SITE + '/blog/' + p.slug + '</loc>' + mod + '</url>\n' + (p.ja ? '<url><loc>' + SITE + '/blog/' + p.slug + '-ja</loc>' + mod + '</url>\n' : '');
    }).join('') + '</urlset>\n';
}
function rss(list) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel>\n' +
    '<title>Ruytha\'s blog</title>\n<link>' + SITE + '/blog</link>\n<description>Reviews, thoughts and things I\'ve been up to.</description>\n<language>en</language>\n' +
    '<atom:link href="' + SITE + '/blog/rss.xml" rel="self" type="application/rss+xml"/>\n' +
    list.map((p) => {
      const url = SITE + '/blog/' + p.slug;
      return '<item>\n<title>' + xml(p.title) + '</title>\n<link>' + url + '</link>\n<guid isPermaLink="true">' + url + '</guid>\n' +
        '<pubDate>' + new Date(p.date + 'T12:00:00Z').toUTCString() + '</pubDate>\n' +
        (p.description ? '<description>' + xml(p.description) + '</description>\n' : '') +
        (p.tags || []).map((t) => '<category>' + xml(t) + '</category>\n').join('') + '</item>\n';
    }).join('') + '</channel>\n</rss>\n';
}

async function publishDue() {
  const [h] = await redis([['HGETALL', SCHEDULED]]);
  const flat = h.result || [], now = sydneyNow(), due = [];
  for (let i = 0; i < flat.length; i += 2) { try { const v = JSON.parse(flat[i + 1]); if (v.at <= now) due.push(Object.assign({ slug: flat[i] }, v)); } catch (e) { /* skip a broken entry */ } }
  if (!due.length) return [];
  let all = [];
  try { all = JSON.parse((await getFile('blog/posts/index.json')).content); } catch (e) { all = []; }
  const files = [];
  due.forEach((d) => {
    const today = d.at.slice(0, 10);
    all = all.map((p) => (p.slug === d.slug ? Object.assign({}, p, { draft: false, scheduled: undefined, date: today, updated: Date.now() }) : p));
    files.push({ path: 'blog/' + d.slug + '.html', content: d.html });
    if (d.htmlJa) files.push({ path: 'blog/' + d.slug + '-ja.html', content: d.htmlJa });
  });
  files.push(
    { path: 'blog/posts/index.json', content: JSON.stringify(all, null, 2) + '\n' },
    { path: 'blog/posts.json', content: JSON.stringify(publicList(all), null, 2) + '\n' },
    { path: 'blog/rss.xml', content: rss(publicList(all)) },
    { path: 'blog/sitemap.xml', content: sitemap(publicList(all)) }
  );
  await commitChanges(files, 'Publish scheduled post' + (due.length > 1 ? 's' : '') + ': ' + due.map((d) => d.slug).join(', '));
  await redis(due.map((d) => ['HDEL', SCHEDULED, d.slug]));
  return due.map((d) => d.slug);
}
const PROTECTED = ['blog/index.html', 'blog/write.html'];

// ---------- writers ----------
// Same front matter the editor writes (blog/write.html toFile).
function toFile(m, text) {
  return '---\n' + ['title', 'date', 'description', 'cover', 'hero', 'series', 'edited'].map((k) => k + ': ' + JSON.stringify(m[k] || '')).join('\n') +
    '\ntags: ' + JSON.stringify(m.tags || []) + '\nsong: null\ndraft: true\n---\n\n' + String(text || '').replace(/\s+$/, '') + '\n';
}
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
function tagsOf(v) { return (Array.isArray(v) ? v : []).map((t) => clip(t, 30).toLowerCase()).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i).slice(0, 6); }
function httpsUrl(v, hosts) {
  try { const u = new URL(String(v || '')); return u.protocol === 'https:' && (!hosts || hosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))) ? u.href.slice(0, 300) : ''; } catch (e) { return ''; }
}
async function readIndex() { try { return JSON.parse((await getFile('blog/posts/index.json')).content); } catch (e) { return []; } }
async function writerOf(id) {
  try { const [r] = await redis([['HGET', WRITERS, id]]); return r.result ? JSON.parse(r.result) : null; } catch (e) { return null; }
}
async function exists(path) {
  try { await getFile(path); return true; } catch (e) { return !/\(404\)/.test(e.message); }
}
function ping(text) {
  const hook = process.env.DISCORD_WEBHOOK_URL;
  if (!hook) return Promise.resolve();
  return fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) }).catch(() => {});
}

// A writer's post: the server builds every file from what they send, so they can only ever change their own post.
async function submit(me, body) {
  const slug = clip(body.slug, 60);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || RESERVED.includes(slug) || /-ja$/.test(slug)) return [400, 'Pick a different address for this post.'];
  const title = clip(body.title, 140), md = String(body.markdown || '');
  if (!title) return [400, 'Give the post a title first.'];
  if (md.length > 200000) return [400, 'This post is too long to save.'];
  const ja = body.ja && String(body.ja.markdown || '').trim() ? { title: clip(body.ja.title, 140), description: clip(body.ja.description, 200), markdown: String(body.ja.markdown) } : null;
  if (ja && !ja.title) return [400, 'Give the Japanese version a title too.'];
  if (ja && ja.markdown.length > 200000) return [400, 'The Japanese version is too long to save.'];
  const all = await readIndex(), old = all.find((p) => p.slug === slug);
  if (old && (body.isNew || old.author !== me.id)) return [409, body.isNew ? 'There’s already a post at /blog/' + slug + '. Change the address.' : 'That post isn’t yours to change.'];
  const live = !!(old && !old.draft);
  const cover = IMG.test(String(body.cover || '')) ? body.cover : '', hero = IMG.test(String(body.hero || '')) ? body.hero : '';
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 30);
  for (const im of images) {
    if (!im || !IMG.test('/' + String(im.path || '').replace(/^\//, '')) || !/^[0-9a-f]{40}$/.test(String(im.sha || ''))) return [400, 'One of the pictures has a bad name.'];
    if (await exists(String(im.path).replace(/^\//, ''))) return [409, 'A picture with that name already exists. Upload it again.'];
  }
  const m = { title, date: (old && old.date) || sydneyNow().slice(0, 10), description: clip(body.description, 200), cover, hero, series: clip(body.series, 60), tags: tagsOf(body.tags) };
  const words = md.trim().split(/\s+/).filter(Boolean).length;
  const review = body.review ? 'pending' : (old && old.review === 'changes' ? 'changes' : undefined);
  const by = { name: me.name, avatar: me.avatar || undefined, link: me.link || undefined };
  // A live post keeps showing its published version; the new text waits beside it.
  const stem = 'blog/posts/' + slug + (live ? '.next' : '');
  const files = [{ path: stem + '.md', content: toFile(m, md) }];
  if (ja) files.push({ path: stem + '.ja.md', content: toFile(Object.assign({}, m, { title: ja.title, description: ja.description }), ja.markdown) });
  const deletes = [];
  if (!ja && old && (live ? old.nextJa : old.ja)) deletes.push(stem + '.ja.md');
  images.forEach((im) => files.push({ path: String(im.path).replace(/^\//, ''), sha: String(im.sha) }));
  const entry = live
    ? Object.assign({}, old, { pendingEdit: true, nextJa: !!ja || undefined, review, reviewNote: review === 'pending' ? undefined : old.reviewNote, submitted: body.review ? Date.now() : old.submitted, updated: Date.now(), by })
    : { slug, title, date: m.date, description: m.description, cover: cover || hero || '', tags: m.tags, minutes: Math.max(1, Math.round(words / 220)), draft: true, ja: !!ja,
        updated: Date.now(), series: m.series || undefined, author: me.id, by, review, reviewNote: review === 'pending' ? undefined : old && old.reviewNote, submitted: body.review ? Date.now() : old && old.submitted };
  const next = all.filter((p) => p.slug !== slug).concat([entry]);
  files.push({ path: 'blog/posts/index.json', content: JSON.stringify(next, null, 2) + '\n' });
  await commitChanges(files.concat(deletes.map((p) => ({ path: p, delete: true }))), (body.review ? 'Send for review: ' : 'Save draft: ') + title + ' (by ' + me.name + ') via blog editor');
  if (body.review) await ping('📝 **' + me.name + '** sent “' + title + '” for review' + (live ? ' (changes to a live post)' : '') + ': ' + SITE + '/blog/write#edit=' + slug);
  return [200, null];
}

function okPath(p) { return typeof p === 'string' && ALLOWED.test(p) && !PROTECTED.includes(p); }

module.exports = async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const action = String(req.query.action || '');

  if (action === 'cron') {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== 'Bearer ' + secret) { res.status(401).json({ error: 'unauthorized' }); return; }
    try { res.status(200).json({ published: await publishDue() }); }
    catch (err) { res.status(502).json({ error: err && err.message ? err.message : 'Publishing failed' }); }
    return;
  }

  // A shared draft: public, but only with the private key, and kept out of search engines.
  if (action === 'draft') {
    const k = String(req.query.k || '');
    let html = null;
    if (/^[A-Za-z0-9_-]{16,32}$/.test(k)) { try { [{ result: html }] = await redis([['GET', SHARE(k)]]); } catch (e) { html = null; } }
    res.setHeader('x-robots-tag', 'noindex, nofollow');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (!html) {
      res.status(404).send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Link expired · Ruytha</title><link rel="stylesheet" href="/blog/blog.css?v=4"><div class="w narrow"><main class="post"><article><h1>This link doesn’t work any more</h1><p class="sub">Draft links last 30 days, or until Ruytha stops sharing them.</p><p><a href="/blog">Read the blog →</a></p></article></main></div>');
      return;
    }
    html = html.replace('<head>', '<head>\n<meta name="robots" content="noindex, nofollow">')
      .replace(/<script src="\/assets\/hit\.js" defer><\/script>\n?/, '')
      .replace('<body>', '<body>\n<div class="draft-banner" role="note">Draft preview: this post isn’t published yet. Please don’t share the link.</div>');
    res.status(200).send(html);
    return;
  }

  const auth = await verifyUserToken(getBearerToken(req));
  if (!auth.claims) { res.status(auth.status).json({ error: auth.error }); return; }
  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const uid = auth.claims.sub;

  try {
    // Accepting an invite: any signed-in account with a valid code becomes a writer.
    if (req.method === 'POST' && action === 'join') {
      const code = String(body.code || '');
      if (auth.admin) { res.status(400).json({ error: 'You’re the site admin already.' }); return; }
      if (!/^[A-Za-z0-9_-]{16,32}$/.test(code)) { res.status(400).json({ error: 'That invite link isn’t complete.' }); return; }
      const name = clip(body.name, 40);
      if (!name) { res.status(400).json({ error: 'Type the name readers should see.' }); return; }
      const [got] = await redis([['GETDEL', INVITE(code)]]);
      if (!got.result) { res.status(410).json({ error: 'This invite link has expired or was already used. Ask Ruytha for a new one.' }); return; }
      const w = { name, avatar: httpsUrl(body.avatar, ['img.clerk.com', 'images.clerk.dev']) || undefined, link: httpsUrl(body.link) || undefined, added: Date.now() };
      await redis([['HSET', WRITERS, uid, JSON.stringify(w)]]);
      await ping('✍️ **' + name + '** joined the blog as a writer.');
      res.status(200).json({ ok: true });
      return;
    }

    const writer = auth.admin ? null : await writerOf(uid);
    if (!auth.admin && !writer) { res.status(403).json({ error: 'This account can’t write on the blog yet. Ask Ruytha for an invite link.' }); return; }
    const me = auth.admin ? { role: 'admin', id: uid, name: 'Ruytha', avatar: '/assets/img/avatar-96.jpg' } : Object.assign({ role: 'writer', id: uid }, writer);

    if (req.method === 'GET' && action === 'me') { res.status(200).json({ role: me.role, name: me.name, avatar: me.avatar || '', link: me.link || '' }); return; }

    if (req.method === 'GET' && action === 'list') {
      let posts = await readIndex();
      if (!auth.admin) posts = posts.filter((p) => p.author === uid);
      res.status(200).json({ posts });
      return;
    }

    if (req.method === 'GET' && action === 'source') {
      const slug = String(req.query.slug || '');
      if (!/^[a-z0-9-]+$/.test(slug)) { res.status(400).json({ error: 'Bad post name' }); return; }
      const entry = (await readIndex()).find((p) => p.slug === slug);
      if (!auth.admin && (!entry || entry.author !== uid)) { res.status(403).json({ error: 'That post isn’t yours.' }); return; }
      // Changes to a live post that are waiting for review sit in <slug>.next.md
      const next = !!(entry && entry.pendingEdit && req.query.next !== '0'), stem = 'blog/posts/' + slug + (next ? '.next' : '');
      const { content } = await getFile(stem + '.md');
      let ja = '';
      if (next ? entry.nextJa : req.query.ja) { try { ja = (await getFile(stem + '.ja.md')).content; } catch (e) { ja = ''; } }
      res.status(200).json({ markdown: content, ja, next });
      return;
    }

    if (req.method === 'POST' && action === 'image') {
      const data = String(body.data || '');
      if (!data || data.length > MAX_IMAGE || !/^[A-Za-z0-9+/=]+$/.test(data)) {
        res.status(400).json({ error: 'That image is too big or unreadable. Try one under 3 MB.' });
        return;
      }
      res.status(200).json({ sha: await createBlob(data) });
      return;
    }

    if (!auth.admin) {
      if (req.method === 'POST' && action === 'submit') {
        const [code, error] = await submit(me, body);
        res.status(code).json(error ? { error } : { ok: true });
        return;
      }
      if (req.method === 'POST' && action === 'remove') {
        const slug = String(body.slug || ''), all = await readIndex(), p = all.find((x) => x.slug === slug);
        if (!p || p.author !== uid) { res.status(403).json({ error: 'That post isn’t yours.' }); return; }
        if (!p.draft) { res.status(400).json({ error: 'This post is live. Ask Ruytha to take it down.' }); return; }
        await commitChanges([{ path: 'blog/posts/index.json', content: JSON.stringify(all.filter((x) => x.slug !== slug), null, 2) + '\n' },
          { path: 'blog/posts/' + slug + '.md', delete: true }].concat(p.ja ? [{ path: 'blog/posts/' + slug + '.ja.md', delete: true }] : []), 'Delete draft: ' + p.title + ' (by ' + me.name + ') via blog editor');
        res.status(200).json({ ok: true });
        return;
      }
      res.status(403).json({ error: 'Only Ruytha can do that.' });
      return;
    }

    // ---------- admin only from here ----------
    if (req.method === 'GET' && action === 'writers') {
      const [h] = await redis([['HGETALL', WRITERS]]);
      const flat = h.result || [], writers = [];
      for (let i = 0; i < flat.length; i += 2) { try { writers.push(Object.assign({ id: flat[i] }, JSON.parse(flat[i + 1]))); } catch (e) {} }
      res.status(200).json({ writers: writers.sort((a, b) => (a.added || 0) - (b.added || 0)) });
      return;
    }
    if (req.method === 'POST' && action === 'invite') {
      const code = crypto.randomBytes(15).toString('base64url');
      await redis([['SET', INVITE(code), JSON.stringify({ at: Date.now() }), 'EX', 7 * 86400]]);
      res.status(200).json({ url: SITE + '/blog/write?invite=' + code, days: 7 });
      return;
    }
    if (req.method === 'POST' && action === 'writer') {
      const id = String(body.id || '');
      if (!/^user_[A-Za-z0-9]+$/.test(id)) { res.status(400).json({ error: 'Bad writer' }); return; }
      if (body.remove) { await redis([['HDEL', WRITERS, id]]); res.status(200).json({ ok: true }); return; }
      const w = await writerOf(id); if (!w) { res.status(404).json({ error: 'No such writer' }); return; }
      if (body.name) w.name = clip(body.name, 40);
      await redis([['HSET', WRITERS, id, JSON.stringify(w)]]);
      res.status(200).json({ ok: true });
      return;
    }
    if (req.method === 'POST' && action === 'sendback') {
      const slug = String(body.slug || ''), all = await readIndex(), p = all.find((x) => x.slug === slug);
      if (!p || !p.author) { res.status(404).json({ error: 'No writer post at that address.' }); return; }
      p.review = 'changes'; p.reviewNote = clip(body.note, 500) || undefined; p.updated = Date.now();
      await commitChanges([{ path: 'blog/posts/index.json', content: JSON.stringify(all, null, 2) + '\n' }], 'Send back for changes: ' + p.title + ' via blog editor');
      res.status(200).json({ ok: true });
      return;
    }

    if (req.method === 'GET' && action === 'scheduled') {
      const [h] = await redis([['HGETALL', SCHEDULED]]);
      const flat = h.result || [], scheduled = [];
      for (let i = 0; i < flat.length; i += 2) { try { scheduled.push({ slug: flat[i], at: JSON.parse(flat[i + 1]).at }); } catch (e) {} }
      res.status(200).json({ scheduled });
      return;
    }
    if (req.method === 'POST' && action === 'schedule') {
      const slug = String(body.slug || ''), at = String(body.at || '');
      if (!/^[a-z0-9-]+$/.test(slug)) { res.status(400).json({ error: 'Bad post name' }); return; }
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) { res.status(400).json({ error: 'Pick a date and time.' }); return; }
      if (at <= sydneyNow()) { res.status(400).json({ error: 'Pick a time in the future (Sydney time).' }); return; }
      const html = String(body.html || ''), htmlJa = String(body.htmlJa || '');
      if (!html || html.length + htmlJa.length > 900000) { res.status(400).json({ error: 'The post page is missing or too big.' }); return; }
      await redis([['HSET', SCHEDULED, slug, JSON.stringify({ at, html, htmlJa })]]);
      res.status(200).json({ ok: true });
      return;
    }
    if (req.method === 'POST' && action === 'unschedule') {
      const slug = String(body.slug || '');
      await redis([['HDEL', SCHEDULED, slug]]);
      res.status(200).json({ ok: true });
      return;
    }

    if (req.method === 'POST' && action === 'share') {
      const slug = String(body.slug || ''), html = String(body.html || '');
      if (!/^[a-z0-9-]+$/.test(slug)) { res.status(400).json({ error: 'Bad post name' }); return; }
      if (!html || html.length > 600000) { res.status(400).json({ error: 'The page is missing or too big.' }); return; }
      const [old] = await redis([['GET', SHARE_OF(slug)]]);
      const key = old.result && /^[A-Za-z0-9_-]{16,32}$/.test(old.result) ? old.result : crypto.randomBytes(12).toString('base64url');
      const ttl = SHARE_DAYS * 86400;
      await redis([['SET', SHARE(key), html, 'EX', ttl], ['SET', SHARE_OF(slug), key, 'EX', ttl]]);
      res.status(200).json({ url: '/blog/draft/' + key, days: SHARE_DAYS });
      return;
    }
    if (req.method === 'POST' && action === 'unshare') {
      const slug = String(body.slug || '');
      if (!/^[a-z0-9-]+$/.test(slug)) { res.status(400).json({ error: 'Bad post name' }); return; }
      const [old] = await redis([['GET', SHARE_OF(slug)]]);
      const cmds = [['DEL', SHARE_OF(slug)]];
      if (old.result) cmds.push(['DEL', SHARE(old.result)]);
      await redis(cmds);
      res.status(200).json({ ok: true });
      return;
    }

    if (req.method === 'POST' && action === 'commit') {
      const files = Array.isArray(body.files) ? body.files : [];
      const deletes = Array.isArray(body.deletes) ? body.deletes : [];
      const bad = files.map((f) => f && f.path).concat(deletes).find((p) => !okPath(p));
      if (bad !== undefined) { res.status(400).json({ error: 'Not allowed to write "' + bad + '"' }); return; }
      if (!files.length && !deletes.length) { res.status(400).json({ error: 'Nothing to save' }); return; }
      const changes = files.map((f) => (f.sha ? { path: f.path, sha: String(f.sha) } : { path: f.path, content: String(f.content == null ? '' : f.content) }))
        .concat(deletes.map((p) => ({ path: p, delete: true })));
      const message = String(body.message || 'Update blog').slice(0, 120) + ' via blog editor';
      res.status(200).json({ commit: await commitChanges(changes, message) });
      return;
    }

    res.status(405).json({ error: 'method_not_allowed' });
  } catch (err) {
    res.status(502).json({ error: err && err.message ? err.message : 'GitHub request failed' });
  }
};
