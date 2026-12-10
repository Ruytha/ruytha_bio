// Piano parts for Spicy Lyrics' Piano Practice, one per Spotify track, uploaded from /edits/piano.
// The page reads the .mid file in the browser and sends its notes in seconds, so nothing here
// parses MIDI.
//
//   GET    /api/midi             -> { parts: [{ trackId, title, artist, updatedAt, notes, size }] }
//   GET    /api/midi/:trackId    -> the part (JSON), or 404
//   PUT    /api/midi/:trackId    -> { ok, updatedAt }   admins only (Clerk, same allow-list as /admin)
//   DELETE /api/midi/:trackId    -> { ok }              admins only
//
// Reads are public and open to any origin: Spicy Lyrics fetches them from inside Spotify.
// Stored in the same Upstash Redis as the edits (KV_REST_API_URL / KV_REST_API_TOKEN).
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import auth from '../auth.js';
import { cmd, useRedis } from './redis.js';

const MAX_BYTES = 1024 * 1024;
const MAX_NOTES = 40000;
const KEY = (id) => `midi:v1:${id}`;
const INDEX = 'midi:v1:index';
const TRACK_ID = /^[A-Za-z0-9]{22}$/;

export const midi = new Hono();

midi.use('*', cors({ origin: '*', allowMethods: ['GET', 'PUT', 'DELETE', 'OPTIONS'], allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86400 }));

midi.use('*', async (c, next) => {
  if (!useRedis()) return c.json({ error: 'Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN).' }, 503);
  await next();
});

async function admin(c) {
  const header = c.req.header('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  const result = await auth.verifyAdminToken(match ? match[1] : null);
  return result.claims ? null : c.json({ error: result.error }, result.status);
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);

// Keeps only well-formed notes: [start s, length s, pitch 0-127, velocity 1-127, part index].
function cleanPart(body) {
  if (!body || typeof body !== 'object' || body.v !== 1 || !Array.isArray(body.notes) || !Array.isArray(body.parts)) return null;
  const parts = body.parts.slice(0, 16).map((p, i) => ({ name: String(p?.name || `Part ${i + 1}`).slice(0, 60) }));
  if (!parts.length) return null;
  const notes = [];
  for (const n of body.notes) {
    if (!Array.isArray(n) || n.length < 5) continue;
    const [t, d, p, v, part] = n;
    if (!num(t) || !num(d) || !num(p) || !num(v) || !num(part)) continue;
    if (t < 0 || d <= 0 || p < 0 || p > 127 || part < 0 || part >= parts.length) continue;
    notes.push([Math.round(t * 1000) / 1000, Math.round(Math.min(d, 60) * 1000) / 1000, Math.round(p), Math.max(1, Math.min(127, Math.round(v))), Math.round(part)]);
    if (notes.length > MAX_NOTES) return null;
  }
  if (!notes.length) return null;
  notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  return {
    v: 1,
    title: String(body.title || '').slice(0, 200),
    artist: String(body.artist || '').slice(0, 200),
    offsetMs: num(body.offsetMs) ? Math.max(-60000, Math.min(60000, Math.round(body.offsetMs))) : 0,
    parts,
    notes,
  };
}

midi.get('/', async (c) => {
  const raw = (await cmd('HGETALL', INDEX)) || [];
  const list = [];
  for (let i = 0; i < raw.length; i += 2) {
    try { list.push({ trackId: raw[i], ...JSON.parse(raw[i + 1]) }); } catch {}
  }
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  c.header('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=300');
  return c.json({ parts: list });
});

midi.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  const body = await cmd('GET', KEY(id));
  // Short caching: an upload shows up in Spotify within a minute.
  c.header('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=120');
  if (!body) return c.json({ error: 'No piano part for this track' }, 404);
  return c.body(body, 200, { 'content-type': 'application/json; charset=utf-8' });
});

midi.put('/:id', async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: `The part is over ${MAX_BYTES / 1024} KB` }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Not JSON' }, 400); }
  const part = cleanPart(body);
  if (!part) return c.json({ error: `Not a piano part (v1), or it has no notes or more than ${MAX_NOTES}` }, 400);
  part.trackId = id;
  part.updatedAt = Date.now();
  const stored = JSON.stringify(part);
  const meta = JSON.stringify({ title: part.title, artist: part.artist, updatedAt: part.updatedAt, notes: part.notes.length, size: stored.length });
  await cmd('SET', KEY(id), stored);
  await cmd('HSET', INDEX, id, meta);
  return c.json({ ok: true, updatedAt: part.updatedAt });
});

midi.delete('/:id', async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  await cmd('DEL', KEY(id));
  await cmd('HDEL', INDEX, id);
  return c.json({ ok: true });
});
