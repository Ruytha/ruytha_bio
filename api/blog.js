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
 * A scheduled post is saved as a draft by the editor, and its finished page waits in Redis
 * (blog:scheduled) until the schedule commits it, with the post lists and RSS feed updated.
 */
const crypto = require('crypto');
const { requireAuth } = require('../lib/auth');
const { getFile, createBlob, commitChanges } = require('../lib/github');

const MAX_IMAGE = 4 * 1024 * 1024;        // base64 characters; Vercel caps request bodies at 4.5 MB
// The editor may only write inside blog/, and never over the page shells or the editor itself.
const ALLOWED = /^blog\/(posts\/[a-z0-9-]+(\.ja)?\.md|posts\/index\.json|posts\.json|rss\.xml|sitemap\.xml|og\/[a-z0-9-]+\.jpg|[a-z0-9-]+\.html|images\/[a-z0-9-]+\.(jpg|png|gif|webp))$/;
const SCHEDULED = 'blog:scheduled';
const SITE = 'https://ruytha.dev';
const SHARE = (k) => 'blog:share:' + k;          // shared draft page, by its private key
const SHARE_OF = (slug) => 'blog:sharekey:' + slug; // the key a post's draft is shared under, so re-sharing updates the same link
const SHARE_DAYS = 30;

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
    .map((p) => ({ slug: p.slug, title: p.title, date: p.date, description: p.description, cover: p.cover, tags: p.tags || [], minutes: p.minutes, ja: !!p.ja, edited: p.edited || undefined, pinned: p.pinned || undefined, series: p.series || undefined }));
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

  if (!(await requireAuth(req, res))) return;
  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }

  try {
    if (req.method === 'GET' && action === 'list') {
      let posts = [];
      try { posts = JSON.parse((await getFile('blog/posts/index.json')).content); } catch (e) { posts = []; }
      res.status(200).json({ posts });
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

    if (req.method === 'GET' && action === 'source') {
      const slug = String(req.query.slug || '');
      if (!/^[a-z0-9-]+$/.test(slug)) { res.status(400).json({ error: 'Bad post name' }); return; }
      const { content } = await getFile('blog/posts/' + slug + '.md');
      // The Japanese version, when the post has one, sits beside it as <slug>.ja.md
      let ja = '';
      if (req.query.ja) { try { ja = (await getFile('blog/posts/' + slug + '.ja.md')).content; } catch (e) { ja = ''; } }
      res.status(200).json({ markdown: content, ja });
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
