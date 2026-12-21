/**
 * Signed-in admins only.
 *   GET  /api/files                        -> { files }     every file in the repo
 *   GET  /api/files?action=commits         -> { commits }   the latest commits, newest first
 *   POST /api/files?action=revert&sha=x    -> { commit }    undo one commit with a new commit
 *
 * The photo gallery (lib/photos.js, stored in Cloudflare R2):
 *   GET  /api/files?action=photos           -> { base, photos }  public: the photos shown on /photos
 *   GET  /photos/<id>  (rewritten to ?action=photo-page&id=)  the photos page, with that photo's link preview
 *   GET  /api/files?action=photos-admin     -> { base, photos, missing }  every photo, hidden ones too
 *   POST /api/files?action=photos-sign      -> { uploads }   body { count }: ids and signed upload links
 *   POST /api/files?action=photos-add       -> { added }     body { photos: [{ id, w, h, color, caption, album, taken, exif }] }
 *   POST /api/files?action=photos-edit      -> { ok }        body { id, caption?, album?, taken?, hidden? }
 *   POST /api/files?action=photos-delete    -> { ok }        body { id }
 */
const { requireAuth } = require('../lib/auth');
const { listFiles, listCommits, revertCommit } = require('../lib/github');
const photos = require('../lib/photos');
const fs = require('fs');
const path = require('path');

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// One photo's link preview (Discord, iMessage, X...): the photos page with its title, image and the same
// date and camera line the viewer shows. The page itself then opens that photo.
async function photoPage(req, res) {
  const id = String(req.query.id || '');
  let html = fs.readFileSync(path.join(process.cwd(), 'photos.html'), 'utf8');
  let p = null, base = '';
  if (/^[\w-]{4,64}$/.test(id) && !photos.missing().length) {
    try { const list = await photos.publicList(); base = list.base; p = list.photos.find((x) => x.id === id) || null; }
    catch (e) { /* R2 is having a moment: the plain page still works */ }
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (!p || !base) {
    res.setHeader('cache-control', 'public, max-age=0, s-maxage=60');
    res.status(p === null && /^[\w-]{4,64}$/.test(id) ? 200 : 404).send(html);
    return;
  }
  const e = p.exif || {};
  const when = p.taken ? new Date(p.taken).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' }) : '';
  const line = [when, p.album, e.camera, e.lens, [e.mm, e.f, e.s, e.iso].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const title = p.caption || 'A photo by Ruytha';
  const url = 'https://ruytha.dev/photos/' + encodeURIComponent(p.id);
  const img = base + '/p/' + p.id + '.jpg';
  const set = (re, tag) => { html = re.test(html) ? html.replace(re, tag) : html.replace('</head>', tag + '\n</head>'); };
  set(/<title>[^<]*<\/title>/, `<title>${esc(title)} · Photos · Ruytha</title>`);
  set(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(line || 'A photo by Ruytha.')}">`);
  set(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${esc(url)}">`);
  set(/<meta property="og:type"[^>]*>/, '<meta property="og:type" content="article">');
  set(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${esc(title)}">`);
  set(/<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${esc(line || 'A photo by Ruytha.')}">`);
  set(/<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${esc(url)}">`);
  set(/<meta property="og:image"[^>]*>/, `<meta property="og:image" content="${esc(img)}">\n` +
    (p.w && p.h ? `<meta property="og:image:width" content="${p.w}">\n<meta property="og:image:height" content="${p.h}">\n` : '') +
    `<meta property="og:image:alt" content="${esc(p.caption || 'Photo')}">\n<meta property="og:site_name" content="Ruytha · Photos">\n` +
    `<meta name="twitter:image" content="${esc(img)}">`);
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400');
  res.status(200).send(html);
}

function jsonBody(req) {
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  return req.body || {};
}

module.exports = async (req, res) => {
  const action = String(req.query.action || '');

  if (req.method === 'GET' && action === 'photo-page') return photoPage(req, res);

  // The public gallery list: cached by Vercel's CDN for a minute, so new photos show up quickly.
  if (req.method === 'GET' && action === 'photos') {
    if (photos.missing().length) { res.setHeader('cache-control', 'no-store'); res.status(200).json({ base: '', photos: [] }); return; }
    try {
      res.setHeader('cache-control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=600');
      res.status(200).json(await photos.publicList());
    } catch (err) {
      res.setHeader('cache-control', 'no-store');
      res.status(502).json({ error: 'Could not load the photos right now.' });
    }
    return;
  }

  res.setHeader('cache-control', 'no-store');
  if (!(await requireAuth(req, res))) return;
  try {
    if (action.startsWith('photos-')) {
      const missing = photos.missing();
      if (action === 'photos-admin') {
        res.status(200).json(missing.length ? { base: '', photos: [], missing } : { ...(await photos.adminList()), missing });
        return;
      }
      if (missing.length) { res.status(503).json({ error: 'Photo storage is not set up yet. Missing in Vercel: ' + missing.join(', ') }); return; }
      if (req.method !== 'POST') { res.status(405).json({ error: 'Use POST' }); return; }
      const body = jsonBody(req);
      if (action === 'photos-sign') { res.status(200).json({ uploads: photos.signUploads(body.count) }); return; }
      if (action === 'photos-add') { res.status(200).json({ added: await photos.addPhotos(body.photos) }); return; }
      if (action === 'photos-edit') { await photos.editPhoto(body); res.status(200).json({ ok: true }); return; }
      if (action === 'photos-delete') { await photos.deletePhoto(body); res.status(200).json({ ok: true }); return; }
      res.status(400).json({ error: 'Unknown photo action' });
      return;
    }
    if (req.method === 'GET' && action === 'commits') {
      res.status(200).json({ commits: await listCommits(parseInt(req.query.count, 10) || 25) });
      return;
    }
    if (req.method === 'POST' && action === 'revert') {
      const sha = String(req.query.sha || '');
      if (!/^[0-9a-f]{7,40}$/.test(sha)) { res.status(400).json({ error: 'Bad commit id' }); return; }
      res.status(200).json({ commit: await revertCommit(sha) });
      return;
    }
    const files = await listFiles();
    res.status(200).json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
