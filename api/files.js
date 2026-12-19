/**
 * Signed-in admins only.
 *   GET  /api/files                        -> { files }     every file in the repo
 *   GET  /api/files?action=commits         -> { commits }   the latest commits, newest first
 *   POST /api/files?action=revert&sha=x    -> { commit }    undo one commit with a new commit
 *
 * The photo gallery (lib/photos.js, stored in Cloudflare R2):
 *   GET  /api/files?action=photos           -> { base, photos }  public: the photos shown on /photos
 *   GET  /api/files?action=photos-admin     -> { base, photos, missing }  every photo, hidden ones too
 *   POST /api/files?action=photos-sign      -> { uploads }   body { count }: ids and signed upload links
 *   POST /api/files?action=photos-add       -> { added }     body { photos: [{ id, w, h, color, caption, album, taken, exif }] }
 *   POST /api/files?action=photos-edit      -> { ok }        body { id, caption?, album?, taken?, hidden? }
 *   POST /api/files?action=photos-delete    -> { ok }        body { id }
 */
const { requireAuth } = require('../lib/auth');
const { listFiles, listCommits, revertCommit } = require('../lib/github');
const photos = require('../lib/photos');

function jsonBody(req) {
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  return req.body || {};
}

module.exports = async (req, res) => {
  const action = String(req.query.action || '');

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
