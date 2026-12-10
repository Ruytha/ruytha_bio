// Piano Practice uploads: reads a .mid file here in the browser, turns its notes into seconds
// with the file's tempo map, and uploads them to /api/midi/<spotify track id>, where Spicy
// Lyrics' Piano Practice picks them up for that song.

const $ = (s) => document.querySelector(s);
const PART_COLORS = ['#7AA2FF', '#FF8FC7', '#5FD3C4', '#FFC46B', '#B58CFF', '#9BE07A'];

let clerk = null;
let trackId = '';
let title = '';
let artist = '';
/** The file as read: parts [{ name, notes: [[t, d, pitch, vel]], on }]. */
let parts = [];
let fileName = '';

function status(text, kind = '') {
  const el = $('#status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

// ─── MIDI ────────────────────────────────────────────────────────────────────

function readMidi(buffer) {
  const data = new DataView(buffer);
  let pos = 0;
  const u8 = () => data.getUint8(pos++);
  const u16 = () => { const v = data.getUint16(pos); pos += 2; return v; };
  const u32 = () => { const v = data.getUint32(pos); pos += 4; return v; };
  const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(u8()); return s; };
  const vlq = () => { let v = 0, b; do { b = u8(); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };

  if (str(4) !== 'MThd') throw new Error('Not a MIDI file');
  const headerLen = u32();
  const headerEnd = pos + headerLen;
  u16(); // format: 0 and 1 read the same way here
  const trackCount = u16();
  const division = u16();
  pos = headerEnd;
  // SMPTE time: ticks are a fixed fraction of a second.
  const tickSeconds = division & 0x8000 ? 1 / ((256 - (division >> 8)) * (division & 0xff)) : 0;
  const ppq = division & 0x8000 ? 0 : division;

  const tempos = [{ tick: 0, us: 500000 }];
  const raw = []; // { track, channel, pitch, vel, on, off }
  const names = [];

  for (let t = 0; t < trackCount && pos < data.byteLength; t++) {
    if (str(4) !== 'MTrk') throw new Error('The file is damaged (track ' + (t + 1) + ')');
    const len = u32();
    const end = pos + len;
    let tick = 0;
    let running = 0;
    const open = new Map();
    while (pos < end) {
      tick += vlq();
      let statusByte = data.getUint8(pos);
      if (statusByte & 0x80) pos++; else statusByte = running;
      if (statusByte === 0xff) {
        const type = u8();
        const mlen = vlq();
        if (type === 0x51 && mlen === 3) tempos.push({ tick, us: (u8() << 16) | (u8() << 8) | u8() });
        else if (type === 0x03 && !names[t]) names[t] = str(mlen).trim();
        else pos += mlen;
        continue;
      }
      if (statusByte === 0xf0 || statusByte === 0xf7) { pos += vlq(); continue; }
      running = statusByte;
      const kind = statusByte & 0xf0;
      const channel = statusByte & 0x0f;
      if (kind === 0xc0 || kind === 0xd0) { pos += 1; continue; }
      const a = u8();
      const b = u8();
      const key = channel * 128 + a;
      if (kind === 0x90 && b > 0) {
        if (!open.has(key)) open.set(key, []);
        open.get(key).push({ tick, vel: b });
      } else if (kind === 0x80 || (kind === 0x90 && b === 0)) {
        const started = open.get(key)?.shift();
        if (started) raw.push({ track: t, channel, pitch: a, vel: started.vel, on: started.tick, off: tick });
      }
    }
    // Notes never released end with their track.
    for (const [key, list] of open) for (const s of list) raw.push({ track: t, channel: Math.floor(key / 128), pitch: key % 128, vel: s.vel, on: s.tick, off: Math.max(tick, s.tick + 1) });
    pos = end;
  }

  // Ticks to seconds through the tempo map.
  tempos.sort((x, y) => x.tick - y.tick);
  const marks = [];
  let seconds = 0;
  for (let i = 0; i < tempos.length; i++) {
    const prev = marks[marks.length - 1];
    if (prev) seconds += ((tempos[i].tick - prev.tick) * prev.us) / 1e6 / ppq;
    marks.push({ tick: tempos[i].tick, us: tempos[i].us, seconds });
  }
  const toSeconds = (tick) => {
    if (!ppq) return tick * tickSeconds;
    let m = marks[0];
    for (const mark of marks) { if (mark.tick <= tick) m = mark; else break; }
    return m.seconds + ((tick - m.tick) * m.us) / 1e6 / ppq;
  };

  // One part per track and channel, drums (channel 10) left out.
  const groups = new Map();
  for (const n of raw) {
    if (n.channel === 9) continue;
    const key = n.track + ':' + n.channel;
    if (!groups.has(key)) groups.set(key, { track: n.track, channel: n.channel, notes: [] });
    const t0 = toSeconds(n.on);
    groups.get(key).notes.push([t0, Math.max(0.02, toSeconds(n.off) - t0), n.pitch, n.vel]);
  }
  const multiChannel = new Set();
  const seen = new Map();
  for (const g of groups.values()) { if (seen.has(g.track)) multiChannel.add(g.track); seen.set(g.track, true); }
  return [...groups.values()]
    .sort((x, y) => x.track - y.track || x.channel - y.channel)
    .map((g) => ({
      name: (names[g.track] || `Track ${g.track + 1}`) + (multiChannel.has(g.track) ? ` · ch ${g.channel + 1}` : ''),
      notes: g.notes.sort((x, y) => x[0] - y[0]),
      on: true,
    }));
}

// ─── Track ───────────────────────────────────────────────────────────────────

function parseTrackId(value) {
  const v = value.trim();
  const m = v.match(/track[/:]([A-Za-z0-9]{22})/) || v.match(/^([A-Za-z0-9]{22})$/);
  return m ? m[1] : '';
}
function renderTrack() {
  $('#trackName').textContent = title ? `${title}${artist ? ' · ' + artist : ''}` : trackId ? 'Untitled track' : 'No track yet';
}
async function lookupTrack(id) {
  // Spotify's oEmbed gives the title without a sign-in.
  try {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent('https://open.spotify.com/track/' + id)}`);
    if (!res.ok || trackId !== id) return;
    const data = await res.json();
    title = data.title || '';
    renderTrack();
  } catch {}
}
function setTrack(id) {
  trackId = id;
  title = artist = '';
  $('#trackInput').value = id ? `spotify:track:${id}` : '';
  $('#trackInput').classList.remove('bad');
  renderTrack();
  if (id) lookupTrack(id);
}
$('#trackInput').addEventListener('change', (e) => {
  const id = parseTrackId(e.target.value);
  if (!id) { e.target.classList.add('bad'); status('That is not a Spotify track link or id', 'err'); return; }
  setTrack(id);
  status('');
});

// ─── File ────────────────────────────────────────────────────────────────────

async function loadFile(file) {
  if (!file) return;
  try {
    const read = readMidi(await file.arrayBuffer());
    if (!read.length) throw new Error('No notes in this file');
    parts = read;
    fileName = file.name;
    $('#offset').value = 0;
    render();
    status('');
  } catch (err) {
    status(err.message || 'Could not read the file', 'err');
  }
}
$('#midiFile').addEventListener('change', (e) => loadFile(e.target.files[0]));
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); loadFile(e.dataTransfer.files[0]); });

function offsetSec() {
  const v = Number($('#offset').value);
  return Number.isFinite(v) ? v / 1000 : 0;
}
$('#offset').addEventListener('input', drawOverview);
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
  $('#offset').value = Math.round(Number($('#offset').value || 0) + Number(b.dataset.nudge));
  drawOverview();
}));
$('#alignFirst').addEventListener('click', () => {
  const first = firstNote();
  if (first === null) return;
  const answer = prompt('Where does the first note fall in the song? (seconds, e.g. 12.4)');
  const at = Number(answer);
  if (!answer || !Number.isFinite(at)) return;
  $('#offset').value = Math.round((at - first) * 1000);
  drawOverview();
});

function firstNote() {
  let first = null;
  for (const p of parts) if (p.on && p.notes.length && (first === null || p.notes[0][0] < first)) first = p.notes[0][0];
  return first;
}

function fmt(s) {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = (p) => NOTE_NAMES[p % 12] + (Math.floor(p / 12) - 1);

function render() {
  $('#dropTitle').textContent = fileName || 'Drop a .mid file here';
  $('#dropSub').textContent = fileName ? 'Drop or click to choose another' : 'or click to choose one';
  const has = parts.length > 0;
  $('#partsCard').hidden = $('#syncCard').hidden = $('#facts').hidden = !has;
  if (!has) return;
  const all = parts.flatMap((p) => p.notes);
  let lo = 127, hi = 0, end = 0;
  for (const n of all) { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); end = Math.max(end, n[0] + n[1]); }
  $('#facts').innerHTML = `<span><b>${all.length}</b> notes</span><span><b>${parts.length}</b> parts</span><span>Length <b>${fmt(end)}</b></span><span>First note <b>${fmt(firstNote() ?? 0)}</b></span><span>Range <b>${noteName(lo)}–${noteName(hi)}</b></span>`;
  const list = $('#parts');
  list.innerHTML = '';
  parts.forEach((p, i) => {
    const row = document.createElement('label');
    row.className = 'part';
    row.innerHTML = `<input type="checkbox"><span class="sw"></span><input type="text"><span class="count"></span>`;
    row.querySelector('input[type=checkbox]').checked = p.on;
    row.querySelector('.sw').style.background = p.on ? PART_COLORS[shownIndex(i) % PART_COLORS.length] : 'transparent';
    row.querySelector('.sw').style.border = p.on ? '0' : '1px solid var(--border-strong)';
    row.querySelector('input[type=text]').value = p.name;
    row.querySelector('.count').textContent = `${p.notes.length} notes`;
    row.querySelector('input[type=checkbox]').addEventListener('change', (e) => { p.on = e.target.checked; render(); });
    row.querySelector('input[type=text]').addEventListener('input', (e) => { p.name = e.target.value; });
    list.append(row);
  });
  drawOverview();
}
/** A part's index among the parts that are kept: its colour in Spotify. */
function shownIndex(i) {
  let n = 0;
  for (let j = 0; j < i; j++) if (parts[j].on) n++;
  return n;
}

function drawOverview() {
  const canvas = $('#overview');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const kept = parts.filter((p) => p.on);
  const notes = kept.flatMap((p) => p.notes);
  if (!notes.length) return;
  const off = offsetSec();
  let lo = 127, hi = 0, end = 0;
  for (const n of notes) { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); end = Math.max(end, n[0] + n[1] + off); }
  end = Math.max(end, 1);
  const rows = hi - lo + 1;
  const rowH = (h - 20) / rows;
  // Seconds grid every 10 s.
  g.fillStyle = 'rgba(255,255,255,.35)';
  g.font = '10px IBM Plex Mono, monospace';
  for (let s = 0; s <= end; s += 10) {
    const x = (s / end) * w;
    g.fillRect(x, 0, 1, h - 16);
    g.fillText(fmt(s), x + 3, h - 4);
  }
  kept.forEach((p, i) => {
    g.fillStyle = PART_COLORS[i % PART_COLORS.length];
    for (const n of p.notes) {
      const x = ((n[0] + off) / end) * w;
      g.fillRect(x, (hi - n[2]) * rowH, Math.max(1, (n[1] / end) * w), Math.max(1, rowH - 0.5));
    }
  });
}
window.addEventListener('resize', drawOverview);

// ─── Upload ──────────────────────────────────────────────────────────────────

async function apiHeaders() {
  if (!clerk?.session) throw new Error('Sign in again to upload.');
  return { Authorization: 'Bearer ' + (await clerk.session.getToken()), 'Content-Type': 'application/json' };
}

async function upload() {
  if (!trackId) { status('Add the Spotify track first', 'err'); $('#trackInput').focus(); return; }
  const kept = parts.filter((p) => p.on && p.notes.length);
  if (!kept.length) { status('Choose a MIDI file with notes first', 'err'); return; }
  const body = {
    v: 1,
    title,
    artist,
    offsetMs: Math.round(offsetSec() * 1000),
    parts: kept.map((p) => ({ name: p.name })),
    notes: kept.flatMap((p, i) => p.notes.map((n) => [+n[0].toFixed(3), +n[1].toFixed(3), n[2], n[3], i])),
  };
  status('Uploading…');
  try {
    const res = await fetch(`/api/midi/${trackId}`, { method: 'PUT', headers: await apiHeaders(), body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Upload failed (${res.status})`);
    status('Uploaded. Spotify picks it up within a few minutes.', 'ok');
  } catch (err) {
    status(err.message, 'err');
  }
}
$('#uploadBtn').addEventListener('click', upload);

async function openList() {
  const dialog = $('#openDialog');
  const list = $('#openList');
  list.textContent = 'Loading…';
  dialog.showModal();
  let remote = [];
  try { remote = (await (await fetch('/api/midi', { cache: 'no-store' })).json()).parts || []; } catch {}
  if (!remote.length) { list.textContent = 'Nothing uploaded yet.'; return; }
  list.innerHTML = '';
  for (const p of remote) {
    const row = document.createElement('div');
    row.className = 'open-row';
    row.innerHTML = `<div><div class="t"></div><small></small></div><button type="button" class="btn small">Use track</button><button type="button" class="btn small danger">Delete</button>`;
    row.querySelector('.t').textContent = p.title || 'Untitled track';
    row.querySelector('small').textContent = `${p.trackId} · ${p.notes} notes · ${new Date(p.updatedAt).toLocaleString()}`;
    row.querySelectorAll('button')[0].addEventListener('click', () => { setTrack(p.trackId); dialog.close(); });
    row.querySelectorAll('button')[1].addEventListener('click', async () => {
      if (!confirm(`Delete the piano part for “${p.title || p.trackId}”? This can't be undone.`)) return;
      try {
        const res = await fetch(`/api/midi/${p.trackId}`, { method: 'DELETE', headers: await apiHeaders() });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Delete failed');
        row.remove();
        status('Deleted', 'ok');
      } catch (err) { status(err.message, 'err'); }
    });
    list.append(row);
  }
}
$('#openBtn').addEventListener('click', openList);

// ─── Sign-in, as on /admin: Clerk proves who you are, /api/auth checks the allow-list ───

function clerkFrontendApi(key) {
  const encoded = key.replace(/^pk_(?:test|live)_/, '').replace(/-/g, '+').replace(/_/g, '/');
  return atob(encoded + '='.repeat((4 - (encoded.length % 4)) % 4)).replace(/\$$/, '');
}
function loadScript(src, attrs = {}) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.crossOrigin = 'anonymous';
    Object.entries(attrs).forEach(([k, v]) => s.setAttribute(k, v));
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Clerk.'));
    document.head.append(s);
  });
}
function start() {
  $('#lock').hidden = true;
  $('#app').hidden = false;
  const id = parseTrackId(new URLSearchParams(location.search).get('track') || '');
  if (id) setTrack(id);
}
let started = false;
async function enter() {
  if (started || !clerk?.session) return;
  const res = await fetch('/api/auth', { headers: { Authorization: 'Bearer ' + (await clerk.session.getToken()) } });
  if (!res.ok) {
    const box = $('#authSetup');
    box.hidden = false;
    box.textContent = (await res.json().catch(() => ({}))).error || 'This account cannot upload piano parts.';
    return;
  }
  started = true;
  clerk.mountUserButton($('#userButton'));
  start();
}
async function boot() {
  // Local testing only: open with ?dev on localhost to skip sign-in (uploads still need it).
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('dev')) { start(); return; }
  const box = $('#authSetup');
  try {
    const config = await (await fetch('/api/auth-config')).json();
    if (!config.configured) throw new Error('Clerk is not configured on this site.');
    const api = clerkFrontendApi(config.publishableKey);
    await loadScript(`https://${api}/npm/@clerk/ui@1/dist/ui.browser.js`);
    await loadScript(`https://${api}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, { 'data-clerk-publishable-key': config.publishableKey });
    clerk = window.Clerk;
    await clerk.load({ publishableKey: config.publishableKey, ui: { ClerkUI: window.__internal_ClerkUICtor } });
    if (clerk.session) await enter();
    else clerk.mountSignIn($('#clerkSignIn'), { afterSignInUrl: location.href, afterSignUpUrl: location.href });
    clerk.addListener(({ session }) => { if (session) enter(); });
  } catch (err) {
    box.hidden = false;
    box.textContent = err.message || 'Sign-in could not start.';
  }
}
boot();
