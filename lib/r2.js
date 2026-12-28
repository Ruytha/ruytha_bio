/**
 * A tiny Cloudflare R2 client (R2 speaks the S3 API), used by the photo gallery and for
 * keeping converted album covers (api/motion-cover.js).
 * It signs requests with AWS Signature V4 using Node's own crypto, so no SDK is needed.
 *
 * Settings, all in Vercel's environment variables:
 *   R2_ACCOUNT_ID         the Cloudflare account ID (in the R2 page's S3 API address)
 *   R2_ACCESS_KEY_ID      from an R2 API token with "Object Read & Write" on the bucket
 *   R2_SECRET_ACCESS_KEY  from the same token
 *   R2_BUCKET             optional, defaults to ruytha-photos
 *   R2_PUBLIC_URL         optional, defaults to https://photos.ruytha.dev (the bucket's custom domain)
 *   R2_ENDPOINT           optional, for EU-jurisdiction buckets (https://<account>.eu.r2.cloudflarestorage.com)
 */
const crypto = require('crypto');

const REGION = 'auto';
const SERVICE = 's3';

function settings() {
  return {
    account: (process.env.R2_ACCOUNT_ID || '').trim(),
    keyId: (process.env.R2_ACCESS_KEY_ID || '').trim(),
    secret: (process.env.R2_SECRET_ACCESS_KEY || '').trim(),
    bucket: (process.env.R2_BUCKET || 'ruytha-photos').trim(),
    publicUrl: (process.env.R2_PUBLIC_URL || 'https://photos.ruytha.dev').trim().replace(/\/+$/, ''),
    endpoint: (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, ''),
  };
}

// Which required settings are missing (empty = ready).
function missing() {
  const s = settings();
  return [['R2_ACCOUNT_ID', s.account || s.endpoint], ['R2_ACCESS_KEY_ID', s.keyId], ['R2_SECRET_ACCESS_KEY', s.secret]]
    .filter(([, v]) => !v).map(([k]) => k);
}

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function stamp(date) {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { amz: iso, day: iso.slice(0, 8) };   // 20261219T101500Z, 20261219
}

function signingKey(secret, day) {
  return hmac(hmac(hmac(hmac('AWS4' + secret, day), REGION), SERVICE), 'aws4_request');
}

// Builds and signs one request. `query` and `headers` are plain objects; `presign` moves the
// signature into the query string (for links the browser uses directly).
function sign({ method, key, query = {}, headers = {}, payloadHash = 'UNSIGNED-PAYLOAD', presign = 0 }) {
  const s = settings();
  const origin = s.endpoint || `https://${s.account}.r2.cloudflarestorage.com`;
  const host = new URL(origin).host;
  const path = '/' + [s.bucket, ...String(key || '').split('/').filter(Boolean)].map(enc).join('/');
  const { amz, day } = stamp(new Date());
  const scope = `${day}/${REGION}/${SERVICE}/aws4_request`;

  const h = { host };
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v).trim();
  if (!presign) { h['x-amz-date'] = amz; h['x-amz-content-sha256'] = payloadHash; }
  const names = Object.keys(h).sort();
  const signedHeaders = names.join(';');

  const q = { ...query };
  if (presign) {
    Object.assign(q, {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${s.keyId}/${scope}`,
      'X-Amz-Date': amz,
      'X-Amz-Expires': String(presign),
      'X-Amz-SignedHeaders': signedHeaders,
    });
  }
  const queryString = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');

  const canonical = [method, path, queryString, names.map((n) => `${n}:${h[n]}\n`).join(''), signedHeaders, payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, sha256(canonical)].join('\n');
  const signature = crypto.createHmac('sha256', signingKey(s.secret, day)).update(toSign).digest('hex');

  let url = `${new URL(origin).origin}${path}`;
  if (presign) return { url: `${url}?${queryString}&X-Amz-Signature=${signature}`, headers: {} };
  if (queryString) url += '?' + queryString;
  delete h.host;
  h.authorization = `AWS4-HMAC-SHA256 Credential=${s.keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { url, headers: h };
}

// A link the browser can PUT one file to for the next `seconds`. The browser must send exactly
// these content-type and cache-control headers, so only a JPEG with long caching can be stored.
function presignPut(key, contentType, cacheControl, seconds = 900) {
  return sign({ method: 'PUT', key, headers: { 'content-type': contentType, 'cache-control': cacheControl }, presign: seconds }).url;
}

async function send(method, key, { body, headers = {}, signal } = {}) {
  const data = body == null ? '' : body;
  const signed = sign({ method, key, headers, payloadHash: sha256(data) });
  const res = await fetch(signed.url, { method, headers: signed.headers, body: method === 'GET' || method === 'HEAD' ? undefined : data, signal });
  return res;
}

async function getText(key) {
  const res = await send('GET', key);
  if (res.status === 404) return { status: 404, text: null, etag: null };
  if (!res.ok) throw new Error(`R2 said ${res.status} when reading ${key}: ${(await res.text()).slice(0, 200)}`);
  // Cloudflare marks the etag weak (W/"...") when it compresses the reply; If-Match needs the plain one.
  const etag = (res.headers.get('etag') || '').replace(/^W\//, '') || null;
  return { status: 200, text: await res.text(), etag };
}

// Writes text. `ifMatch` (an etag) or `ifNoneMatch: '*'` makes the write fail with status 412
// if someone else changed the file first, so two saves never overwrite each other.
async function putText(key, text, { contentType = 'application/json', cacheControl = 'no-cache', ifMatch, ifNoneMatch } = {}) {
  const headers = { 'content-type': contentType, 'cache-control': cacheControl };
  if (ifMatch) headers['if-match'] = ifMatch;
  if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch;
  const res = await send('PUT', key, { body: text, headers });
  if (res.status === 412) return { conflict: true };
  if (!res.ok) throw new Error(`R2 said ${res.status} when saving ${key}: ${(await res.text()).slice(0, 200)}`);
  return { conflict: false };
}

// A stored file's bytes, or null when it isn't there. Gives up after `timeout` ms.
async function getBytes(key, { timeout = 8000 } = {}) {
  const res = await send('GET', key, { signal: AbortSignal.timeout(timeout) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`R2 said ${res.status} when reading ${key}`);
  return Buffer.from(await res.arrayBuffer());
}

async function putBytes(key, bytes, { contentType, cacheControl, timeout = 10000 }) {
  const headers = { 'content-type': contentType, 'cache-control': cacheControl };
  const res = await send('PUT', key, { body: bytes, headers, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`R2 said ${res.status} when saving ${key}`);
}

async function exists(key) {
  const res = await send('HEAD', key);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`R2 said ${res.status} when checking ${key}`);
  return true;
}

async function remove(key) {
  const res = await send('DELETE', key);
  if (!res.ok && res.status !== 404) throw new Error(`R2 said ${res.status} when deleting ${key}`);
}

module.exports = { settings, missing, presignPut, getText, putText, getBytes, putBytes, exists, remove };
