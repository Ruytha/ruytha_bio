const { verifyToken } = require('@clerk/backend');

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

function allowedUserIds() {
  return ['user_3JZRY7NAS2DoRVAv9pKjRBa9Qdp', ...(process.env.ADMIN_CLERK_USER_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)];
}

// The admin is deny-by-default: Clerk proves identity and the allow-list
// decides which identities are permitted to commit to the repository.
// Resolves { claims } for an allowed admin, or { status, error } otherwise.
async function verifyAdminToken(token) {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const admins = allowedUserIds();
  if (!token || !secretKey || admins.length === 0) {
    return { status: 401, error: 'Sign in with an authorized Clerk account to continue.' };
  }

  try {
    const options = { secretKey };
    if (process.env.CLERK_AUTHORIZED_PARTIES) {
      options.authorizedParties = process.env.CLERK_AUTHORIZED_PARTIES.split(',').map((value) => value.trim()).filter(Boolean);
    }
    const claims = await verifyToken(token, options);
    if (!admins.includes(claims.sub)) {
      return { status: 403, error: 'This Clerk account is not allowed to manage the site.' };
    }
    return { claims };
  } catch (error) {
    return { status: 401, error: 'Your sign-in session is invalid or has expired.' };
  }
}

// Any signed-in Clerk account (used for blog writers, who aren't admins).
// Resolves { claims, admin } or { status, error }.
async function verifyUserToken(token) {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!token || !secretKey) return { status: 401, error: 'Sign in to continue.' };
  try {
    const options = { secretKey };
    if (process.env.CLERK_AUTHORIZED_PARTIES) {
      options.authorizedParties = process.env.CLERK_AUTHORIZED_PARTIES.split(',').map((value) => value.trim()).filter(Boolean);
    }
    const claims = await verifyToken(token, options);
    return { claims, admin: allowedUserIds().includes(claims.sub) };
  } catch (error) {
    return { status: 401, error: 'Your sign-in session is invalid or has expired.' };
  }
}

async function requireAuth(req, res) {
  const result = await verifyAdminToken(getBearerToken(req));
  if (!result.claims) {
    res.status(result.status).json({ error: result.error });
    return null;
  }
  return result.claims;
}

module.exports = { requireAuth, verifyAdminToken, verifyUserToken, getBearerToken };
