/**
 * Signed-in admins only.
 *   POST /api/deploy   -> asks Vercel to deploy production again (VERCEL_DEPLOY_HOOK_URL)
 *   GET  /api/deploy   -> { deployments: [{ id, state, url, created, message, commit, target }] }
 *                         the latest deploys and whether each one built (VERCEL_TOKEN + VERCEL_PROJECT_ID,
 *                         plus VERCEL_TEAM_ID if the project belongs to a team)
 */
const { requireAuth } = require('../lib/auth');

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  if (!(await requireAuth(req, res))) return;

  if (req.method === 'GET') {
    const token = process.env.VERCEL_TOKEN, project = process.env.VERCEL_PROJECT_ID;
    if (!token || !project) {
      res.status(503).json({ error: 'not_configured', message: 'Add VERCEL_TOKEN and VERCEL_PROJECT_ID in Vercel to see deploys here.' });
      return;
    }
    try {
      const q = new URLSearchParams({ projectId: project, limit: '12' });
      if (process.env.VERCEL_TEAM_ID) q.set('teamId', process.env.VERCEL_TEAM_ID);
      const r = await fetch('https://api.vercel.com/v6/deployments?' + q, { headers: { authorization: 'Bearer ' + token } });
      if (!r.ok) throw new Error('Vercel returned ' + r.status);
      const data = await r.json();
      res.status(200).json({
        deployments: (data.deployments || []).map((d) => ({
          id: d.uid, state: d.state || d.readyState, url: d.url ? 'https://' + d.url : '', created: d.created || d.createdAt,
          target: d.target || 'preview',
          message: (d.meta && (d.meta.githubCommitMessage || '').split('\n')[0]) || '',
          commit: (d.meta && (d.meta.githubCommitSha || '').slice(0, 7)) || '',
          inspect: d.inspectorUrl || '',
        })),
      });
    } catch (error) {
      res.status(502).json({ error: error.message || 'Could not read deploys from Vercel.' });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const hookUrl = process.env.VERCEL_DEPLOY_HOOK_URL;
  if (!hookUrl) {
    res.status(503).json({ error: 'Production deploy is not configured. Add VERCEL_DEPLOY_HOOK_URL in Vercel.' });
    return;
  }

  try {
    const deployResponse = await fetch(hookUrl, { method: 'POST' });
    if (!deployResponse.ok) throw new Error(`Vercel deploy hook returned ${deployResponse.status}`);
    res.status(202).json({ ok: true, message: 'Production deployment has been requested.' });
  } catch (error) {
    res.status(502).json({ error: error.message || 'Could not request a production deployment.' });
  }
};
