/**
 * GET /api/motion-cover?artist=The%20Weeknd&album=After%20Hours[&upc=00602508939602][&country=gb]
 *   -> 200 video/webm   the album's Apple Music animated cover (square), as VP8 WebM
 *   -> 404 { found: false }   no animated cover, or the album isn't on Apple Music
 *   -> 403 / 429   not from Spotify, or too many new conversions
 * Add &shape=tall for the tall (3:4) version, which fills the full-height stage beside the
 * lyrics; albums without one get the square version.
 * Add &check=1 for a quick { found: true|false } without converting anything, so the
 * player knows whether to show a loading state.
 *
 * The album is found by its barcode (upc) when given, which is exact, then by name.
 * `country` is the listener's store; the US store is tried after it.
 *
 * For Spicy Lyrics: Ruytha Edition. Spotify's player can't read Apple's pages (no CORS)
 * and can't decode Apple's video (H.264/HEVC only), so this finds the cover on
 * music.apple.com and converts it to WebM, which it can play.
 *
 * Every answer is cached at Vercel's edge, but that cache starts empty after each deploy,
 * and a conversion takes about 12 s of CPU (the Hobby plan has 4 hours a month). So each
 * converted cover is also kept in Cloudflare R2 under motion/, and is only converted once.
 * Without the R2 settings (see lib/r2.js), or if R2 is down, it converts every time.
 *
 * Only uncached requests reach this code. A request must come from Spotify's player, and
 * each IP gets RATE_PER_IP conversions an hour (all IPs together, RATE_TOTAL); checks,
 * stored covers and albums without a cover don't count. The counters live in the same Upstash Redis as
 * /api/stats; without it the limits are skipped.
 * Needs ffmpeg-static (in package.json; vercel.json bundles its binary and allows 60 s).
 * FFMPEG_PATH overrides the binary for local testing.
 */

const { spawn } = require('node:child_process');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const r2 = require('../lib/r2');

// Vercel caps a function's response at 4.5 MB; the bitrate is picked to stay under this.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_BITRATE = 1600 * 1000;
// Apple's renditions go up to 1080x1080; the cover shows at about 500px. The tall version
// fills the page's full height, so it takes a larger rendition (830x1106).
const MAX_SIDE = 768;
const MAX_TALL_SIDE = 830;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const ONE_YEAR = 31536000;
// At most this many editions are opened looking for an animated cover, to bound the wait.
const MAX_EDITIONS = 4;
const ONE_DAY = 86400;

const ALLOWED_ORIGIN = 'https://xpui.app.spotify.com';
const RATE_PER_IP = 30;
const RATE_TOTAL = 600;
const RATE_WINDOW_S = 3600;

// Covers are up to 4 MB, so this many take at most 6 GB of R2's free 10 GB, which the
// photo gallery shares. Past it, new covers still work but aren't stored.
const MAX_STORED = 1500;

module.exports = async function handler(req, res) {
  res.setHeader('access-control-allow-origin', ALLOWED_ORIGIN);
  res.setHeader('vary', 'origin');
  // Refusals are never cached, or a refusal would be served to Spotify too.
  if (req.headers.origin !== ALLOWED_ORIGIN) {
    res.setHeader('cache-control', 'no-store');
    res.status(403).json({ error: 'forbidden', message: 'Only Spicy Lyrics: Ruytha Edition can use this.' });
    return;
  }

  const artist = clean(req.query.artist);
  const album = clean(req.query.album);
  const upc = /^\d{8,14}$/.test(String(req.query.upc || '')) ? String(req.query.upc) : null;
  const country = /^[a-z]{2}$/i.test(String(req.query.country || '')) ? String(req.query.country).toLowerCase() : 'us';
  const tall = req.query.shape === 'tall';
  if (!artist || !album) {
    res.status(400).json({ error: 'artist and album are required' });
    return;
  }

  try {
    const master = await findMotion(artist, album, upc, country, tall);
    if (req.query.check) {
      // Albums rarely gain an animated cover; ask again tomorrow.
      res.setHeader('cache-control', `public, s-maxage=${ONE_DAY}`);
      res.status(200).json({ found: !!master });
      return;
    }
    if (!master) {
      res.setHeader('cache-control', `public, s-maxage=${ONE_DAY}`);
      res.status(404).json({ found: false });
      return;
    }

    const key = storeKey(master);
    const stored = await loadCover(key);
    if (stored) {
      sendCover(res, stored);
      return;
    }

    if (await overLimit(clientIp(req))) {
      res.setHeader('cache-control', 'no-store');
      res.setHeader('retry-after', String(RATE_WINDOW_S));
      res.status(429).json({ error: 'rate_limited' });
      return;
    }

    const webm = await convert(await downloadVideo(master.url, master.tall ? MAX_TALL_SIDE : MAX_SIDE));
    await saveCover(key, webm);
    sendCover(res, webm);
  } catch (err) {
    // Not cached: Apple or ffmpeg hiccups shouldn't stick.
    res.setHeader('cache-control', 'no-store');
    res.status(502).json({ error: 'failed', message: String(err && err.message || err) });
  }
};

function sendCover(res, webm) {
  res.setHeader('content-type', 'video/webm');
  res.setHeader('cache-control', `public, max-age=${ONE_DAY}, s-maxage=${ONE_YEAR}, immutable`);
  res.status(200).send(webm);
}

/**
 * Where a cover is kept in R2. It goes by Apple's video rather than the album name, so
 * every spelling, edition and country that leads to the same video shares one file.
 * Change v1 when the conversion settings change, to have covers converted again.
 */
function storeKey(master) {
  const id = createHash('sha256').update(master.url).digest('hex').slice(0, 40);
  return `motion/v1/${id}-${master.tall ? 'tall' : 'square'}.webm`;
}

/** The stored cover, or null when there is none or R2 can't be reached. */
async function loadCover(key) {
  if (r2.missing().length) return null;
  try {
    const webm = await r2.getBytes(key);
    return webm && webm.length ? webm : null;
  } catch (err) {
    console.warn('motion-cover: could not read the stored cover:', err.message);
    return null;
  }
}

/** Stores a cover. If that fails, the listener still gets theirs. */
async function saveCover(key, webm) {
  if (r2.missing().length) return;
  try {
    const count = await redis([['INCR', 'motion:stored']]);
    if (count && count[0].result > MAX_STORED) return;
    await r2.putBytes(key, webm, { contentType: 'video/webm', cacheControl: `public, max-age=${ONE_YEAR}, immutable` });
  } catch (err) {
    console.warn('motion-cover: could not store the cover:', err.message);
  }
}

function clean(value) {
  return String(value || '').trim().slice(0, 200);
}

/** Lowercase, without "(Deluxe)", "- Single" and the like, punctuation or spaces. */
function normalize(name) {
  return name
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]\s*/g, ' ')
    .replace(/\s+-\s+(single|ep)$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The album's animated cover: its master playlist, or null. Apple editions are tried by
 * barcode first, then by name, in each store. The barcode can match an edition that has no
 * animated cover while another edition of the same album does (a remaster, a bonus-tracks
 * release), so a page without one moves on to the next edition rather than ending the search.
 */
async function findMotion(artist, album, upc, country, tall) {
  const tried = new Set();
  for (const page of await albumPages(artist, album, upc, country)) {
    if (tried.has(page)) continue;
    tried.add(page);
    if (tried.size > MAX_EDITIONS) break;
    const master = await findMotionPlaylist(page, tall);
    if (master) return master;
  }
  return null;
}

/** music.apple.com URLs of the album's editions, best match first. */
async function albumPages(artist, album, upc, country) {
  const stores = country === 'us' ? ['us'] : [country, 'us'];
  const pages = [];
  for (const store of stores) {
    if (upc) {
      const byUpc = await itunes(`https://itunes.apple.com/lookup?entity=album&country=${store}&upc=${upc}`);
      const hit = byUpc.find((r) => r.collectionViewUrl);
      if (hit) pages.push(hit.collectionViewUrl.replace(/\?.*$/, ''));
    }
    const byName = await itunes(
      `https://itunes.apple.com/search?entity=album&limit=25&country=${store}&term=` +
        encodeURIComponent(`${artist} ${album}`)
    );
    for (const hit of rankByName(byName, artist, album)) pages.push(hit.collectionViewUrl.replace(/\?.*$/, ''));
    // One store's editions are enough once any were found.
    if (pages.length) break;
  }
  return pages;
}

async function itunes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`iTunes ${res.status}`);
  const { results = [] } = await res.json();
  return results;
}

/** Editions with the same artist and album name, the exactly named one first. */
function rankByName(results, artist, album) {
  const wantArtist = normalize(artist);
  const wantAlbum = normalize(album);
  const exact = (r) => r.collectionName.toLowerCase() === album.toLowerCase();
  const sameArtist = (r) => normalize(r.artistName).includes(wantArtist) || wantArtist.includes(normalize(r.artistName));
  const candidates = results.filter((r) => r.collectionViewUrl && sameArtist(r) && normalize(r.collectionName) === wantAlbum);
  return [...candidates.filter(exact), ...candidates.filter((r) => !exact(r))];
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(req.headers['x-real-ip'] || 'unknown');
}

/** Runs commands on the Upstash Redis; null when it isn't set up or can't be reached. */
async function redis(commands) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  try {
    const upstream = await fetch(url.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(commands),
    });
    return upstream.ok ? await upstream.json() : null;
  } catch {
    return null;
  }
}

/** Counts this conversion; true once the IP or everyone together is over the hour's limit. */
async function overLimit(ip) {
  const hour = Math.floor(Date.now() / 1000 / RATE_WINDOW_S);
  const ipKey = `motion:ip:${ip}:${hour}`;
  const totalKey = `motion:total:${hour}`;
  const results = await redis([
    ['INCR', ipKey],
    ['EXPIRE', ipKey, RATE_WINDOW_S],
    ['INCR', totalKey],
    ['EXPIRE', totalKey, RATE_WINDOW_S],
  ]);
  // Redis down: let it through rather than break covers for everyone.
  if (!results) return false;
  return results[0].result > RATE_PER_IP || results[2].result > RATE_TOTAL;
}

/**
 * The master playlist of the album's animated cover, or null: the square version, or with
 * `tall` the tall one when the album has it.
 */
async function findMotionPlaylist(pageUrl, tall) {
  const res = await fetch(pageUrl, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`Apple Music page ${res.status}`);
  const html = (await res.text()).replace(/\\u002F/g, '/');
  const find = (key) => {
    const match = html.match(new RegExp(`"${key}":\\{.*?"video":"(https:[^"]+?\\.m3u8)"`, 's'));
    return match ? match[1] : null;
  };
  const tallUrl = tall ? find('motionDetailTall') : null;
  if (tallUrl) return { url: tallUrl, tall: true };
  const squareUrl = find('motionDetailSquare');
  return squareUrl ? { url: squareUrl, tall: false } : null;
}

/** Downloads the widest H.264 rendition up to `maxSide` wide as one fragmented MP4. */
async function downloadVideo(masterUrl, maxSide) {
  const master = await text(masterUrl);
  const variants = [];
  const lines = master.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const codecs = /CODECS="([^"]+)"/.exec(line);
    const size = /RESOLUTION=(\d+)x(\d+)/.exec(line);
    const bandwidth = /[^-]BANDWIDTH=(\d+)/.exec(line);
    if (!codecs || !codecs[1].startsWith('avc1') || !size) continue;
    variants.push({
      side: Number(size[1]),
      bandwidth: bandwidth ? Number(bandwidth[1]) : 0,
      url: new URL(lines[i + 1].trim(), masterUrl).href,
    });
  }
  const fitting = variants.filter((v) => v.side <= maxSide);
  const pick = (fitting.length ? fitting : variants).sort((a, b) => b.side - a.side || b.bandwidth - a.bandwidth)[0];
  if (!pick) throw new Error('No H.264 rendition');

  // The media playlist is an init section plus segments, usually byte ranges of one file.
  const media = await text(pick.url);
  const files = [];
  for (const line of media.split('\n')) {
    const map = /^#EXT-X-MAP:URI="([^"]+)"/.exec(line);
    const uri = map ? map[1] : !line.startsWith('#') && line.trim() ? line.trim() : null;
    if (!uri) continue;
    const href = new URL(uri, pick.url).href;
    if (!files.includes(href)) files.push(href);
  }
  const parts = await Promise.all(files.map(async (href) => {
    const res = await fetch(href);
    if (!res.ok) throw new Error(`Segment ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }));
  const durationS = media
    .split('\n')
    .filter((l) => l.startsWith('#EXTINF:'))
    .reduce((sum, l) => sum + parseFloat(l.slice(8)), 0);
  return { mp4: Buffer.concat(parts), durationS: durationS || 20 };
}

async function text(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res.text();
}

function ffmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  return require('ffmpeg-static');
}

/** H.264 MP4 -> VP8 WebM, sized to fit the response limit. */
async function convert({ mp4, durationS }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'motion-'));
  const input = path.join(dir, 'in.mp4');
  const output = path.join(dir, 'out.webm');
  try {
    await writeFile(input, mp4);
    const bitrate = Math.min(MAX_BITRATE, Math.floor((MAX_BYTES * 8 * 0.9) / durationS));
    await run(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', input,
      '-an',
      '-c:v', 'libvpx',
      '-b:v', String(bitrate), '-maxrate', String(bitrate), '-bufsize', String(bitrate * 2),
      // 12 encodes about 30% faster than 5 at the same quality (SSIM 0.893 vs 0.894);
      // past that, quality drops visibly.
      '-deadline', 'realtime', '-cpu-used', '12',
      '-auto-alt-ref', '0',
      '-f', 'webm', output,
    ]);
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${stderr.slice(-300)}`))));
  });
}
