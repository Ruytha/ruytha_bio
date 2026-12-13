/**
 * Signed-in admins only.
 *   GET  /api/files                        -> { files }     every file in the repo
 *   GET  /api/files?action=commits         -> { commits }   the latest commits, newest first
 *   POST /api/files?action=revert&sha=x    -> { commit }    undo one commit with a new commit
 */
const { requireAuth } = require('../lib/auth');
const { listFiles, listCommits, revertCommit } = require('../lib/github');

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  if (!(await requireAuth(req, res))) return;
  const action = String(req.query.action || '');
  try {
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
