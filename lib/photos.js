/**
 * The photo gallery (/photos). Photos live in Cloudflare R2:
 *   p/<id>.jpg   the large copy (up to 3200 px), what the viewer shows
 *   t/<id>.jpg   the thumbnail (up to 900 px), what the grid shows
 *   index.json   the list of photos with their captions, albums and camera details
 * The browser shrinks each photo and uploads both copies straight to R2 with signed links,
 * so big camera files never pass through Vercel. Re-encoding drops all EXIF data, GPS included;
 * only the camera details below are kept, read in the browser before upload.
 */
const r2 = require('./r2');

const INDEX = 'index.json';
const ID = /^\d{8}-[a-z0-9]{10}$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const MAX_PHOTOS = 5000;

const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

function newId() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let r = '';
  for (const b of require('crypto').randomBytes(10)) r += abc[b % abc.length];
  return `${day}-${r}`;
}

function cleanExif(e) {
  if (!e || typeof e !== 'object') return undefined;
  const out = {};
  for (const k of ['camera', 'lens', 'f', 's', 'iso', 'mm']) { const v = str(e[k], 60); if (v) out[k] = v; }
  return Object.keys(out).length ? out : undefined;
}

function cleanTaken(v) {
  const t = str(v, 30);
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) || d.getFullYear() < 1900 ? null : d.toISOString();
}

async function readIndex() {
  const { text, etag } = await r2.getText(INDEX);
  if (!text) return { photos: [], etag: null };
  try { const j = JSON.parse(text); return { photos: Array.isArray(j.photos) ? j.photos : [], etag }; }
  catch (e) { throw new Error('index.json in R2 is not valid JSON, so nothing was changed.'); }
}

// Applies `change(photos)` and saves, retrying if another save landed in between.
async function updateIndex(change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { photos, etag } = await readIndex();
    const next = await change(photos.slice());
    const body = JSON.stringify({ updated: new Date().toISOString(), photos: next });
    const { conflict } = await r2.putText(INDEX, body, etag ? { ifMatch: etag } : { ifNoneMatch: '*' });
    if (!conflict) return next;
  }
  throw new Error('The photo list kept changing while saving. Try again.');
}

const sortKey = (p) => Date.parse(p.taken || '') || p.added || 0;
const byNewest = (a, b) => sortKey(b) - sortKey(a);

// What visitors get: shown photos only, newest first.
async function publicList() {
  const { photos } = await readIndex();
  return {
    base: r2.settings().publicUrl,
    photos: photos.filter((p) => !p.hidden).sort(byNewest)
      .map(({ id, w, h, color, caption, album, taken, exif }) => ({ id, w, h, color, caption, album, taken, exif })),
  };
}

async function adminList() {
  const { photos } = await readIndex();
  return { base: r2.settings().publicUrl, photos: photos.sort(byNewest) };
}

// Hands out ids and signed upload links for `count` new photos (each a large copy and a thumbnail).
function signUploads(count) {
  const n = Math.max(1, Math.min(int(count, 1, 50) || 1, 50));
  return Array.from({ length: n }, () => {
    const id = newId();
    return {
      id,
      large: r2.presignPut(`p/${id}.jpg`, 'image/jpeg', IMMUTABLE),
      thumb: r2.presignPut(`t/${id}.jpg`, 'image/jpeg', IMMUTABLE),
    };
  });
}

// Adds uploaded photos to the list, after checking both copies really are in R2.
async function addPhotos(list) {
  const items = (Array.isArray(list) ? list : []).slice(0, 50);
  const ready = [];
  for (const p of items) {
    const id = str(p && p.id, 40);
    if (!ID.test(id)) throw new Error('A photo had a bad id.');
    const w = int(p.w, 1, 20000), h = int(p.h, 1, 20000);
    if (!w || !h) throw new Error('A photo was missing its size.');
    if (!(await r2.exists(`p/${id}.jpg`)) || !(await r2.exists(`t/${id}.jpg`))) throw new Error('A photo did not finish uploading. Try it again.');
    ready.push({
      id, w, h,
      color: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color.toLowerCase() : '#1b2140',
      caption: str(p.caption, 300) || undefined,
      album: str(p.album, 40) || undefined,
      taken: cleanTaken(p.taken),
      exif: cleanExif(p.exif),
      hidden: p.hidden ? true : undefined,
      added: Date.now(),
    });
  }
  await updateIndex((photos) => {
    const have = new Set(photos.map((x) => x.id));
    const next = photos.concat(ready.filter((x) => !have.has(x.id)));
    if (next.length > MAX_PHOTOS) throw new Error(`The gallery is full (${MAX_PHOTOS} photos).`);
    return next;
  });
  return ready.length;
}

async function editPhoto(body) {
  const id = str(body && body.id, 40);
  if (!ID.test(id)) throw new Error('Bad photo id.');
  let found = false;
  await updateIndex((photos) => photos.map((p) => {
    if (p.id !== id) return p;
    found = true;
    const next = { ...p };
    if ('caption' in body) next.caption = str(body.caption, 300) || undefined;
    if ('album' in body) next.album = str(body.album, 40) || undefined;
    if ('taken' in body) next.taken = cleanTaken(body.taken);
    if ('hidden' in body) next.hidden = body.hidden ? true : undefined;
    return next;
  }));
  if (!found) throw new Error('That photo is not in the gallery any more.');
}

async function deletePhoto(body) {
  const id = str(body && body.id, 40);
  if (!ID.test(id)) throw new Error('Bad photo id.');
  await updateIndex((photos) => photos.filter((p) => p.id !== id));
  await r2.remove(`p/${id}.jpg`);
  await r2.remove(`t/${id}.jpg`);
}

module.exports = { publicList, adminList, signUploads, addPhotos, editPhoto, deletePhoto, missing: r2.missing };
