// Custom edits for Spicy Lyrics' Edit Mode, one per Spotify track, made in /edits/editor.
//
//   GET    /api/edits             -> { edits: [{ trackId, title, artist, updatedAt, size }] }
//   GET    /api/edits/:trackId    -> the edit (JSON), or 404
//   PUT    /api/edits/:trackId    -> { ok, updatedAt }   admins only (Clerk, same allow-list as /admin)
//   DELETE /api/edits/:trackId    -> { ok }              admins only
//
// Reads are public and open to any origin: Spicy Lyrics fetches them from inside Spotify.
// Stored in the same Upstash Redis as the rest of the site (KV_REST_API_URL / KV_REST_API_TOKEN).
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import auth from '../auth.js';
import { cmd, useRedis } from './redis.js';

const MAX_BYTES = 512 * 1024;
const KEY = (id) => `edits:v1:${id}`;
const INDEX = 'edits:v1:index';
const TRACK_ID = /^[A-Za-z0-9]{22}$/;

export const edits = new Hono();

edits.use('*', cors({ origin: '*', allowMethods: ['GET', 'PUT', 'DELETE', 'OPTIONS'], allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86400 }));

edits.use('*', async (c, next) => {
  if (!useRedis()) return c.json({ error: 'Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN).' }, 503);
  await next();
});

async function admin(c) {
  const header = c.req.header('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  const result = await auth.verifyAdminToken(match ? match[1] : null);
  return result.claims ? null : c.json({ error: result.error }, result.status);
}

edits.get('/', async (c) => {
  const raw = (await cmd('HGETALL', INDEX)) || [];
  const list = [];
  for (let i = 0; i < raw.length; i += 2) {
    try { list.push({ trackId: raw[i], ...JSON.parse(raw[i + 1]) }); } catch {}
  }
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  c.header('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=300');
  return c.json({ edits: list });
});

edits.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  const body = await cmd('GET', KEY(id));
  // Short caching: an upload shows up in Spotify within a minute.
  c.header('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=120');
  if (!body) return c.json({ error: 'No edit for this track' }, 404);
  return c.body(body, 200, { 'content-type': 'application/json; charset=utf-8' });
});

edits.put('/:id', async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: `The edit is over ${MAX_BYTES / 1024} KB` }, 413);
  let edit;
  try { edit = JSON.parse(text); } catch { return c.json({ error: 'Not JSON' }, 400); }
  if (!edit || typeof edit !== 'object' || edit.v !== 1 || !Array.isArray(edit.clips)) {
    return c.json({ error: 'Not a custom edit (v1)' }, 400);
  }
  // The player checks every field again when it loads an edit; this only stamps it.
  edit.trackId = id;
  edit.updatedAt = Date.now();
  const body = JSON.stringify(edit);
  const meta = JSON.stringify({ title: String(edit.title || '').slice(0, 200), artist: String(edit.artist || '').slice(0, 200), updatedAt: edit.updatedAt, size: body.length });
  await cmd('SET', KEY(id), body);
  await cmd('HSET', INDEX, id, meta);
  return c.json({ ok: true, updatedAt: edit.updatedAt });
});

edits.delete('/:id', async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const id = c.req.param('id');
  if (!TRACK_ID.test(id)) return c.json({ error: 'Not a Spotify track id' }, 400);
  await cmd('DEL', KEY(id));
  await cmd('HDEL', INDEX, id);
  return c.json({ ok: true });
});
