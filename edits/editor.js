// Edit Studio: makes custom edits for Spicy Lyrics' Edit Mode and uploads them to
// /api/edits/<spotify track id>, where Spicy Lyrics picks them up for that song.
//
// The edit is drawn by player.js (built from Spicy Lyrics' CustomEditPlayer.ts), the same
// code that plays it in Spotify, so the preview here is what Edit Mode shows.
import {
  ANIMS, ASPECTS, BACKGROUNDS, CAMERA_PROPS, CLIP_PROPS, CustomEditPlayer, EASES, EFFECTS, FONTS,
  NewClip, NewEdit, REVEALS, Sample, ValidateEdit, WORD_ANIMS,
} from './player.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const DRAFT_PREFIX = 'editstudio:draft:';
const KF_NEAR = 25; // ms: a keyframe this close to the playhead counts as "at" it

// ─── State ───────────────────────────────────────────────────────────────────

let edit = NewEdit();
let selection = null; // { kind: 'clip' | 'effect' | 'bg' | 'camera', id }
let zoom = 90; // px per second
let clerk = null;

const audio = new Audio();
let audioName = '';
let peaks = null; // Float32Array, one peak per 10 ms
let clock = { playing: false, at: 0, since: 0 }; // used when no audio is loaded

const undoStack = [];
const redoStack = [];
let lastSaved = JSON.stringify(edit);

const player = new CustomEditPlayer($('#preview'));
player.load(edit);

// ─── Clock ───────────────────────────────────────────────────────────────────

const hasAudio = () => !!audio.src && Number.isFinite(audio.duration);
const rate = () => Number($('#rate').value) || 1;
function now() {
  if (hasAudio()) return audio.currentTime * 1000;
  return clock.playing ? clock.at + (performance.now() - clock.since) * rate() : clock.at;
}
const playing = () => (hasAudio() ? !audio.paused : clock.playing);
function duration() {
  const clipEnd = Math.max(0, ...edit.clips.map((c) => c.end), ...edit.backgrounds.map((b) => b.end), ...edit.effects.map((e) => e.t + e.dur));
  return Math.max(edit.durationMs || 0, hasAudio() ? audio.duration * 1000 : 0, clipEnd + 5000, 30000);
}
function seek(ms) {
  ms = Math.max(0, Math.min(duration(), ms));
  if (hasAudio()) audio.currentTime = ms / 1000;
  clock.at = ms;
  clock.since = performance.now();
}
function togglePlay() {
  if (hasAudio()) {
    if (audio.paused) audio.play(); else audio.pause();
  } else {
    clock.at = now();
    clock.since = performance.now();
    clock.playing = !clock.playing;
  }
}
const fmt = (ms, cs = true) => {
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${(cs ? r.toFixed(2) : Math.floor(r).toString()).padStart(cs ? 5 : 2, '0')}`;
};

// ─── History ─────────────────────────────────────────────────────────────────

/** Call after every finished change: saves an undo step, the draft, and redraws. */
function commit({ inspector = false } = {}) {
  const json = JSON.stringify(edit);
  if (json !== lastSaved) {
    undoStack.push(lastSaved);
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    lastSaved = json;
    saveDraft();
  }
  refresh({ inspector });
}
function restore(json) {
  edit = ValidateEdit(JSON.parse(json)) || NewEdit();
  lastSaved = json;
  if (selection && !findSelected()) selection = null;
  saveDraft();
  refresh({ inspector: true });
}
function undo() { if (undoStack.length) { redoStack.push(lastSaved); restore(undoStack.pop()); } }
function redo() { if (redoStack.length) { undoStack.push(lastSaved); restore(redoStack.pop()); } }

/** Redraws everything from the edit (the inspector only when asked: it may be mid-typing). */
function refresh({ inspector = false } = {}) {
  player.load(edit);
  renderTimeline();
  if (inspector) renderInspector();
  renderTrack();
}

// ─── Drafts ──────────────────────────────────────────────────────────────────

let draftTimer = 0;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try { localStorage.setItem(DRAFT_PREFIX + (edit.trackId || 'untitled'), JSON.stringify(edit)); } catch {}
  }, 400);
}
function drafts() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key.startsWith(DRAFT_PREFIX)) continue;
      const e = ValidateEdit(JSON.parse(localStorage.getItem(key)));
      if (e) out.push({ key, edit: e });
    }
  } catch {}
  return out;
}

// ─── Track ───────────────────────────────────────────────────────────────────

function parseTrackId(value) {
  const v = value.trim();
  const m = v.match(/track[/:]([A-Za-z0-9]{22})/) || v.match(/^([A-Za-z0-9]{22})$/);
  return m ? m[1] : '';
}
function renderTrack() {
  const input = $('#trackInput');
  if (document.activeElement !== input) input.value = edit.trackId ? `spotify:track:${edit.trackId}` : '';
  input.classList.remove('bad');
  $('#trackName').textContent = edit.title ? `${edit.title}${edit.artist ? ' · ' + edit.artist : ''}` : edit.trackId ? 'Untitled track' : 'No track yet';
}
async function lookupTrack(id) {
  // Spotify's oEmbed gives the title and cover without a sign-in.
  try {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent('https://open.spotify.com/track/' + id)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (edit.trackId !== id) return;
    if (!edit.title && data.title) edit.title = data.title;
    if (data.thumbnail_url) coverUrl = data.thumbnail_url;
    commit({ inspector: !selection });
  } catch {}
}
let coverUrl = '';
$('#trackInput').addEventListener('change', (e) => {
  const id = parseTrackId(e.target.value);
  if (!id) { e.target.classList.add('bad'); status('That is not a Spotify track link or id', 'err'); return; }
  edit.trackId = id;
  commit({ inspector: !selection });
  lookupTrack(id);
});

// ─── Status ──────────────────────────────────────────────────────────────────

let statusTimer = 0;
function status(text, kind = '') {
  const el = $('#status');
  el.textContent = text;
  el.className = 'status ' + kind;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.textContent = ''; }, 5000);
}

// ─── Lyrics files ────────────────────────────────────────────────────────────

const lrcTime = (s) => { const [m, rest] = s.split(':'); return (Number(m) * 60 + Number(rest)) * 1000; };
function ttmlTime(s) {
  if (!s) return NaN;
  if (/s$/.test(s)) return parseFloat(s) * 1000;
  const parts = s.split(':').map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return sec * 1000;
}

/** Lines of { start, end, text, words? } (ms) from an LRC, enhanced LRC, TTML or SRT/VTT file. */
function parseLyrics(text, name) {
  const t = text.replace(/^﻿/, '');
  if (/<tt[\s>]/.test(t) || /\.(ttml|xml)$/i.test(name)) return parseTTML(t);
  if (/-->/.test(t)) return parseSRT(t);
  return parseLRC(t);
}
function parseLRC(t) {
  const lines = [];
  for (const raw of t.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+:\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    let body = raw.replace(/\[\d+:\d+(?:\.\d+)?\]/g, '');
    let words;
    if (/<\d+:\d+(?:\.\d+)?>/.test(body)) {
      words = [];
      const re = /<(\d+:\d+(?:\.\d+)?)>([^<]*)/g;
      let m;
      while ((m = re.exec(body))) {
        const w = m[2].trim();
        if (w) words.push({ text: w, start: lrcTime(m[1]), end: lrcTime(m[1]) });
      }
      for (let i = 0; i < words.length; i++) words[i].end = words[i + 1]?.start ?? words[i].start + 400;
      body = words.map((w) => w.text).join(' ');
    }
    body = body.trim();
    for (const s of stamps) lines.push({ start: lrcTime(s[1]), end: NaN, text: body, words: words?.map((w) => ({ ...w })) });
  }
  lines.sort((a, b) => a.start - b.start);
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1]?.start;
    const lastWord = lines[i].words?.at(-1)?.end;
    lines[i].end = Math.min(next ?? Infinity, (lastWord ?? lines[i].start + 4000) + 600);
  }
  return lines.filter((l) => l.text);
}
function parseTTML(t) {
  const doc = new DOMParser().parseFromString(t, 'application/xml');
  const lines = [];
  for (const p of doc.getElementsByTagName('p')) {
    const start = ttmlTime(p.getAttribute('begin'));
    const end = ttmlTime(p.getAttribute('end'));
    const words = [];
    let joinNext = false;
    for (const node of p.childNodes) {
      if (node.nodeType === 3) { if (/\s/.test(node.textContent)) joinNext = false; continue; }
      if (node.nodeType !== 1 || node.localName !== 'span') continue;
      if ((node.getAttribute('ttm:role') || '').startsWith('x-')) continue; // backing vocals, translations
      const text = node.textContent.trim();
      if (!text) continue;
      const ws = ttmlTime(node.getAttribute('begin'));
      const we = ttmlTime(node.getAttribute('end'));
      // Syllables with no space between belong to one word.
      if (joinNext && words.length) { words.at(-1).text += text; words.at(-1).end = we; }
      else words.push({ text, start: ws, end: we });
      joinNext = true;
    }
    const timed = words.length && words.every((w) => Number.isFinite(w.start));
    const text = timed ? words.map((w) => w.text).join(' ') : p.textContent.replace(/\s+/g, ' ').trim();
    if (text && Number.isFinite(start)) lines.push({ start, end: Number.isFinite(end) ? end : start + 3000, text, words: timed ? words : undefined });
  }
  return lines.sort((a, b) => a.start - b.start);
}
function parseSRT(t) {
  const lines = [];
  const time = (s) => { const [h, m, rest] = s.replace(',', '.').split(':'); return ((Number(h) * 60 + Number(m)) * 60 + Number(rest)) * 1000; };
  for (const block of t.split(/\r?\n\r?\n/)) {
    const m = block.match(/(\d+:\d+:\d+[.,]\d+)\s*-->\s*(\d+:\d+:\d+[.,]\d+)[^\n]*\n([\s\S]+)/);
    if (m) lines.push({ start: time(m[1]), end: time(m[2]), text: m[3].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() });
  }
  return lines;
}

function addLyrics(lines) {
  if (!lines.length) { status('No timed lines found in that file', 'err'); return; }
  if (edit.clips.length && !confirm(`Replace the ${edit.clips.length} text clips with ${lines.length} lines from the file?\n(Cancel adds them alongside.)`)) {
    // keep existing
  } else edit.clips = [];
  for (const l of lines) edit.clips.push(NewClip(Math.round(l.start), Math.round(l.end), l.text, l.words?.map((w) => ({ text: w.text, start: Math.round(w.start), end: Math.round(w.end) }))));
  edit = ValidateEdit(JSON.parse(JSON.stringify(edit)));
  commit({ inspector: true });
  status(`Added ${lines.length} lines`, 'ok');
}

// ─── Audio ───────────────────────────────────────────────────────────────────

async function loadAudio(file) {
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(file);
  audioName = file.name;
  audio.playbackRate = rate();
  await new Promise((r) => audio.addEventListener('loadedmetadata', r, { once: true }));
  if (!edit.durationMs) edit.durationMs = Math.round(audio.duration * 1000);
  peaks = null;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const data = buf.getChannelData(0);
    const per = Math.max(1, Math.floor(buf.sampleRate / 100));
    peaks = new Float32Array(Math.ceil(data.length / per));
    for (let i = 0; i < peaks.length; i++) {
      let max = 0;
      for (let j = i * per, end = Math.min(data.length, j + per); j < end; j++) { const v = Math.abs(data[j]); if (v > max) max = v; }
      peaks[i] = max;
    }
    ctx.close();
  } catch {}
  commit();
  status(`Loaded ${file.name}`, 'ok');
}

// ─── Selection helpers ───────────────────────────────────────────────────────

function findSelected() {
  if (!selection) return null;
  if (selection.kind === 'camera') return edit.camera;
  const list = selection.kind === 'clip' ? edit.clips : selection.kind === 'effect' ? edit.effects : edit.backgrounds;
  return list.find((x) => x.id === selection.id) || null;
}
function select(kind, id) {
  selection = kind ? { kind, id } : null;
  renderTimeline();
  renderInspector();
}
function removeSelected() {
  if (!selection || selection.kind === 'camera') return;
  const key = selection.kind === 'clip' ? 'clips' : selection.kind === 'effect' ? 'effects' : 'backgrounds';
  edit[key] = edit[key].filter((x) => x.id !== selection.id);
  selection = null;
  commit({ inspector: true });
}
function duplicateSelected() {
  const item = findSelected();
  if (!item || selection.kind === 'camera') return;
  const copy = JSON.parse(JSON.stringify(item));
  copy.id = uid();
  const len = selection.kind === 'effect' ? copy.dur : copy.end - copy.start;
  const shift = selection.kind === 'effect' ? len + 100 : len;
  if (selection.kind === 'effect') copy.t += shift;
  else { copy.start += shift; copy.end += shift; copy.words?.forEach((w) => { w.start += shift; w.end += shift; }); }
  const key = selection.kind === 'clip' ? 'clips' : selection.kind === 'effect' ? 'effects' : 'backgrounds';
  edit[key].push(copy);
  selection = { kind: selection.kind, id: copy.id };
  commit({ inspector: true });
}
function splitSelected() {
  const c = findSelected();
  const t = Math.round(now());
  if (!c || selection.kind !== 'clip' || t <= c.start + 50 || t >= c.end - 50) { status('Put the playhead inside the selected text to split it', 'err'); return; }
  const right = JSON.parse(JSON.stringify(c));
  right.id = uid();
  right.start = t;
  c.end = t;
  if (c.words) {
    const before = c.words.filter((w) => w.start < t);
    const after = c.words.filter((w) => w.start >= t);
    if (before.length && after.length) {
      c.words = before; c.text = before.map((w) => w.text).join(' ');
      right.words = after; right.text = after.map((w) => w.text).join(' ');
    }
  }
  // Keyframes stay on the side they fall on, re-timed to the new clip's start.
  const offset = t - c.start;
  for (const prop of Object.keys(c.keyframes)) {
    const all = c.keyframes[prop];
    c.keyframes[prop] = all.filter((k) => k.t < offset);
    right.keyframes[prop] = all.filter((k) => k.t >= offset).map((k) => ({ ...k, t: k.t - offset }));
  }
  edit.clips.push(right);
  commit({ inspector: true });
}

function addText(at = now()) {
  const t = Math.round(at);
  const c = NewClip(t, t + 2000, 'Text');
  edit.clips.push(c);
  selection = { kind: 'clip', id: c.id };
  commit({ inspector: true });
}
function addEffect(type = 'flash', at = now(), quiet = false) {
  const dur = { flash: 350, strobe: 600, shake: 400, punch: 300, rgb: 400, invert: 200, blur: 400 }[type] || 300;
  const e = { id: uid(), t: Math.round(at), dur, type, amount: type === 'flash' ? 0.8 : 1, color: '#ffffff' };
  edit.effects.push(e);
  if (!quiet) selection = { kind: 'effect', id: e.id };
  commit({ inspector: !quiet });
}
function addBackground(at = now()) {
  const t = Math.round(at);
  const b = { id: uid(), start: t, end: t + 4000, kind: 'stripes', colors: ['#111111', '#f5a3a3', '#ffffff'], image: '', speed: 1 };
  edit.backgrounds.push(b);
  selection = { kind: 'bg', id: b.id };
  commit({ inspector: true });
}

// ─── Keyframes ───────────────────────────────────────────────────────────────

/** The keyframe store, clock offset and plain values for whichever has keyframes: a clip or the camera. */
function animTarget() {
  const item = findSelected();
  if (!item) return null;
  if (selection.kind === 'camera') return { item, base: 0, props: CAMERA_PROPS };
  if (selection.kind === 'clip') return { item, base: item.start, props: CLIP_PROPS };
  return null;
}
function valueAt(target, prop) {
  return Sample(target.item.keyframes[prop], now() - target.base, target.item.props[prop]);
}
function keyAt(target, prop) {
  const local = now() - target.base;
  return (target.item.keyframes[prop] || []).find((k) => Math.abs(k.t - local) <= KF_NEAR);
}
/** Sets a property at the playhead: a keyframe when it's animated, its plain value when not. */
function setProp(target, prop, value) {
  const list = target.item.keyframes[prop];
  if (list && list.length) {
    const k = keyAt(target, prop);
    if (k) k.v = value;
    else {
      list.push({ t: Math.round(now() - target.base), v: value, ease: 'inOut' });
      list.sort((a, b) => a.t - b.t);
    }
  } else target.item.props[prop] = value;
}
function toggleKey(target, prop) {
  const list = (target.item.keyframes[prop] ||= []);
  const k = keyAt(target, prop);
  if (k) list.splice(list.indexOf(k), 1);
  else {
    list.push({ t: Math.round(now() - target.base), v: valueAt(target, prop), ease: 'inOut' });
    list.sort((a, b) => a.t - b.t);
  }
  if (!list.length) {
    // Back to a plain value: keep what it showed last.
    delete target.item.keyframes[prop];
  }
}

// ─── Inspector ───────────────────────────────────────────────────────────────

const PROP_INFO = {
  x: ['X', 0.5, '%'], y: ['Y', 0.5, '%'], scale: ['Scale', 0.05, '×'], rotate: ['Rotate', 1, '°'],
  rotateX: ['Tilt X', 1, '°'], rotateY: ['Tilt Y', 1, '°'], opacity: ['Opacity', 0.05, ''], blur: ['Blur', 0.5, 'px'],
  skew: ['Skew', 1, '°'], spacing: ['Spacing', 1, ''],
};
const CAMERA_INFO = { ...PROP_INFO, x: ['Pan X', 0.5, '%'], y: ['Pan Y', 0.5, '%'], scale: ['Zoom', 0.05, '×'] };
const opts = (list, value, labels = {}) => list.map((v) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(labels[v] || v)}</option>`).join('');
const sec = (ms) => (ms / 1000).toFixed(3);

function field(label, html, extra = '') { return `<label class="f"><span>${label}</span>${html}${extra || '<i></i>'}</label>`; }
function colorField(label, key, value, optional = false) {
  const none = optional ? `<label class="chk"><input type="checkbox" data-none="${key}"${value ? '' : ' checked'}>none</label>` : '';
  return field(label, `<input type="color" data-k="${key}" value="${esc(toHex(value || '#ffffff'))}">`, none);
}
function toHex(c) {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((x) => x + x).join('');
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = c;
  return /^#/.test(ctx.fillStyle) ? ctx.fillStyle : '#ffffff';
}
function propRows(target, info) {
  return target.props.map((p) => {
    const [label, step, unit] = info[p];
    return `<div class="f" data-prop="${p}"><span>${label}${unit ? ` <small class="faint">${unit}</small>` : ''}</span>` +
      `<div class="pair"><input type="number" step="${step}" data-prop-input="${p}"><select class="ease" data-ease="${p}" title="Ease out of this keyframe" hidden>${opts(EASES, 'inOut')}</select></div>` +
      `<button type="button" class="kf" data-kf="${p}" title="Keyframe at the playhead">◇</button></div>`;
  }).join('');
}

function renderInspector() {
  const el = $('#inspector');
  const item = findSelected();
  if (!selection || !item) {
    el.innerHTML = `<h3>Edit</h3>
      ${field('Title', `<input type="text" data-e="title" value="${esc(edit.title)}">`)}
      ${field('Artist', `<input type="text" data-e="artist" value="${esc(edit.artist)}">`)}
      ${field('Frame', `<select data-e="aspect">${opts(ASPECTS, edit.aspect, { fill: 'Fill the page' })}</select>`)}
      ${field('Offset', `<input type="number" step="10" data-e="offsetMs" value="${edit.offsetMs}">`, '<small class="faint">ms</small>')}
      ${field('Length', `<input type="number" step="0.1" data-e="durationS" value="${sec(edit.durationMs)}">`, '<small class="faint">s</small>')}
      <h4>Background</h4>
      <p class="note">Shown wherever no background clip is on the timeline.</p>
      ${bgFields(edit.base, 'base')}
      <h4>Camera</h4>
      <div class="row"><button class="btn small" data-act="camera">Edit camera keyframes</button></div>
      <h4>Shortcuts</h4>
      <p class="note">Space play · T text · F flash · S split · Ctrl+D duplicate · Delete remove · ←/→ nudge playhead · Ctrl+Z undo. Drag text on the preview to move it. Audio stays on this computer; only the edit is uploaded.</p>`;
    return;
  }
  if (selection.kind === 'clip') {
    const c = item;
    const s = c.style;
    el.innerHTML = `<h3>Text</h3>
      <label class="f"><span>Text</span><textarea data-c="text">${esc(c.text)}</textarea></label>
      ${c.words ? `<p class="note">Timed word by word from the lyrics file (${c.words.length} words).</p>` : ''}
      ${field('Start / end', `<div class="pair"><input type="number" step="0.01" data-c="start" value="${sec(c.start)}"><input type="number" step="0.01" data-c="end" value="${sec(c.end)}"></div>`, '<small class="faint">s</small>')}
      ${field('Reveal', `<select data-c="reveal">${opts(REVEALS, c.reveal, { line: 'Whole line', word: 'Word by word', letter: 'Letter by letter' })}</select>`)}
      ${field('Word motion', `<select data-c="wordAnim">${opts(WORD_ANIMS, c.wordAnim)}</select>`)}
      ${field('Enter', `<div class="pair"><select data-c="enter.type">${opts(ANIMS, c.enter.type)}</select><input type="number" step="10" data-c="enter.dur" value="${c.enter.dur}"></div>`, '<small class="faint">ms</small>')}
      ${field('Exit', `<div class="pair"><select data-c="exit.type">${opts(ANIMS, c.exit.type)}</select><input type="number" step="10" data-c="exit.dur" value="${c.exit.dur}"></div>`, '<small class="faint">ms</small>')}
      ${field('Layer', `<input type="number" step="1" data-c="layer" value="${c.layer}">`)}
      <h4>Look</h4>
      ${field('Font', `<select data-s="font">${opts(Object.keys(FONTS), s.font)}</select>`)}
      ${field('Size', `<input type="range" min="2" max="40" step="0.5" data-s="size" value="${s.size}">`, `<small class="faint">${s.size}</small>`)}
      ${field('Width', `<input type="range" min="20" max="100" step="1" data-s="width" value="${s.width}">`)}
      ${field('Align', `<select data-s="align">${opts(['left', 'center', 'right'], s.align)}</select>`)}
      <div class="f"><span>Style</span><div class="pair"><label class="chk"><input type="checkbox" data-s="upper"${s.upper ? ' checked' : ''}>CAPS</label><label class="chk"><input type="checkbox" data-s="italic"${s.italic ? ' checked' : ''}>Italic</label></div><i></i></div>
      ${colorField('Colour', 's.color', s.color)}
      ${colorField('Sung word', 's.activeColor', s.activeColor, true)}
      ${colorField('Outline', 's.stroke', s.stroke, true)}
      ${field('Outline width', `<input type="range" min="0" max="12" step="0.5" data-s="strokeWidth" value="${s.strokeWidth}">`)}
      ${field('Glow', `<input type="range" min="0" max="1" step="0.05" data-s="glow" value="${s.glow}">`)}
      ${colorField('Box', 's.box', s.box, true)}
      <h4>Motion <small class="faint">◇ adds a keyframe at the playhead</small></h4>
      ${propRows(animTarget(), PROP_INFO)}
      <div class="row">
        <button class="btn small" data-act="styleAll" title="Give every text clip this look and motion">Use look on all text</button>
        <button class="btn small" data-act="dup">Duplicate</button>
        <button class="btn small" data-act="split">Split</button>
        <button class="btn small danger" data-act="del">Delete</button>
      </div>`;
  } else if (selection.kind === 'effect') {
    const e = item;
    el.innerHTML = `<h3>Effect</h3>
      ${field('Type', `<select data-x="type">${opts(EFFECTS, e.type)}</select>`)}
      ${field('Start', `<input type="number" step="0.01" data-x="t" value="${sec(e.t)}">`, '<small class="faint">s</small>')}
      ${field('Length', `<input type="number" step="10" data-x="dur" value="${e.dur}">`, '<small class="faint">ms</small>')}
      ${field('Amount', `<input type="range" min="0" max="3" step="0.05" data-x="amount" value="${e.amount}">`)}
      ${['flash', 'strobe'].includes(e.type) ? colorField('Colour', 'x.color', e.color) : ''}
      <div class="row"><button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="del">Delete</button></div>`;
  } else if (selection.kind === 'bg') {
    el.innerHTML = `<h3>Background</h3>
      ${field('Start / end', `<div class="pair"><input type="number" step="0.01" data-b="start" value="${sec(item.start)}"><input type="number" step="0.01" data-b="end" value="${sec(item.end)}"></div>`, '<small class="faint">s</small>')}
      ${bgFields(item, 'b')}
      <div class="row"><button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="del">Delete</button></div>`;
  } else if (selection.kind === 'camera') {
    el.innerHTML = `<h3>Camera</h3><p class="note">Moves the whole frame. Set a value with ◇ on to keyframe it at the playhead.</p>
      ${propRows(animTarget(), CAMERA_INFO)}
      <div class="row"><button class="btn small" data-act="deselect">Done</button></div>`;
  }
  updateInspectorValues();
}

function bgFields(b, prefix) {
  return `${field('Kind', `<select data-${prefix}="kind">${opts(BACKGROUNDS, b.kind)}</select>`)}
    ${colorField('Colour 1', `${prefix}.colors.0`, b.colors[0])}
    ${colorField('Colour 2', `${prefix}.colors.1`, b.colors[1])}
    ${colorField('Colour 3', `${prefix}.colors.2`, b.colors[2])}
    ${b.kind === 'image' ? field('Image URL', `<input type="text" data-${prefix}="image" value="${esc(b.image)}" placeholder="https://…">`, coverUrl ? `<button type="button" class="btn small" data-cover="${prefix}">Cover</button>` : '') : ''}
    ${field('Speed', `<input type="range" min="0" max="6" step="0.1" data-${prefix}="speed" value="${b.speed}">`)}`;
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys.at(-1)] = value;
}
const readValue = (input) => (input.type === 'checkbox' ? input.checked : input.type === 'number' || input.type === 'range' ? Number(input.value) : input.value);

const editHandlers = {
  input: (ev) => {
    const input = ev.target;
    if (input.dataset.e) {
      const v = readValue(input);
      if (input.dataset.e === 'durationS') edit.durationMs = Math.round(v * 1000);
      else edit[input.dataset.e] = v;
    } else if (input.dataset.base) setPath(edit.base, input.dataset.base, readValue(input));
    else if (input.dataset.k?.startsWith('base.')) setPath(edit, input.dataset.k, input.value);
    else return;
    refresh();
  },
  change: (ev) => {
    if (ev.target.dataset.base === 'kind') { commit({ inspector: true }); return; }
    commit();
  },
  click: (ev) => {
    const act = ev.target.dataset.act;
    if (act === 'camera') select('camera', 'camera');
    const cover = ev.target.dataset.cover;
    if (cover) { edit.base.image = coverUrl; commit({ inspector: true }); }
  },
};

const itemHandlers = {
  input: (ev) => {
    const input = ev.target;
    const item = findSelected();
    if (!item) return;
    const v = readValue(input);
    const d = input.dataset;
    if (d.c) {
      if (d.c === 'start' || d.c === 'end') {
        const ms = Math.round(v * 1000);
        if (d.c === 'start') {
          const shift = ms - item.start;
          item.start = Math.min(ms, item.end - 50);
          item.words?.forEach((w) => { w.start += shift; w.end += shift; });
        } else item.end = Math.max(ms, item.start + 50);
      } else if (d.c === 'text') {
        const words = v.split(/\s+/).filter(Boolean);
        if (item.words && words.length === item.words.length) words.forEach((w, i) => { item.words[i].text = w; });
        else if (item.words) delete item.words;
        item.text = v;
      } else setPath(item, d.c, v);
    } else if (d.s) {
      item.style[d.s] = v;
      if (d.s === 'size') input.closest('.f').querySelector('small').textContent = v;
    } else if (d.x) {
      if (d.x === 't') item.t = Math.round(v * 1000); else item[d.x] = v;
    } else if (d.b) {
      if (d.b === 'start' || d.b === 'end') item[d.b] = Math.round(v * 1000); else item[d.b] = v;
    } else if (d.k) {
      const [scope, ...rest] = d.k.split('.');
      setPath(item, scope === 's' ? 'style.' + rest.join('.') : rest.join('.'), input.value);
      const none = input.closest('.f').querySelector('[data-none]');
      if (none) none.checked = false;
    } else if (d.none) {
      const [scope, ...rest] = d.none.split('.');
      if (input.checked) setPath(item, scope === 's' ? 'style.' + rest.join('.') : rest.join('.'), '');
      else setPath(item, scope === 's' ? 'style.' + rest.join('.') : rest.join('.'), input.closest('.f').querySelector('input[type=color]').value);
    } else if (d.propInput) {
      setProp(animTarget(), d.propInput, v);
    } else if (d.ease) {
      const k = keyAt(animTarget(), d.ease);
      if (k) k.ease = v;
    } else return;
    refresh();
  },
  change: (ev) => {
    const d = ev.target.dataset;
    // Choices that change which fields show rebuild the panel.
    commit({ inspector: d.x === 'type' || d.b === 'kind' || d.c === 'text' });
  },
  click: (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    if (btn.dataset.kf) { toggleKey(animTarget(), btn.dataset.kf); commit(); updateInspectorValues(true); return; }
    if (btn.dataset.cover) { findSelected().image = coverUrl; commit({ inspector: true }); return; }
    const act = btn.dataset.act;
    if (act === 'del') removeSelected();
    else if (act === 'dup') duplicateSelected();
    else if (act === 'split') splitSelected();
    else if (act === 'deselect') select(null);
    else if (act === 'styleAll') {
      const src = findSelected();
      for (const c of edit.clips) {
        if (c === src) continue;
        c.style = { ...src.style };
        c.enter = { ...src.enter };
        c.exit = { ...src.exit };
        c.wordAnim = src.wordAnim;
        c.reveal = c.words || src.reveal !== 'line' ? src.reveal : c.reveal;
      }
      commit();
      status(`Look copied to ${edit.clips.length - 1} clips`, 'ok');
    }
  },
};
// One set of listeners for the panel, whatever it shows: the edit's fields, or the selection's.
for (const type of ['input', 'change', 'click']) {
  $('#inspector').addEventListener(type, (ev) => (findSelected() ? itemHandlers : editHandlers)[type](ev));
}

/** Keeps the motion fields showing the value at the playhead (skipping the one being typed in). */
function updateInspectorValues(force = false) {
  const target = animTarget();
  if (!target) return;
  for (const row of $('#inspector').querySelectorAll('[data-prop]')) {
    const prop = row.dataset.prop;
    const input = row.querySelector('[data-prop-input]');
    if (force || document.activeElement !== input) {
      const v = valueAt(target, prop);
      const text = String(Math.round(v * 1000) / 1000);
      if (input.value !== text) input.value = text;
    }
    const animated = !!target.item.keyframes[prop]?.length;
    const k = animated && keyAt(target, prop);
    const kf = row.querySelector('.kf');
    kf.textContent = k ? '◆' : '◇';
    kf.className = 'kf' + (k ? ' on' : animated ? ' animated' : '');
    const ease = row.querySelector('.ease');
    ease.hidden = !k;
    if (k && document.activeElement !== ease) ease.value = k.ease || 'inOut';
  }
}

// ─── Timeline ────────────────────────────────────────────────────────────────

const px = (ms) => (ms / 1000) * zoom;
const ms = (pixels) => (pixels / zoom) * 1000;

/** Text clips spread over as few rows as fit without overlapping. */
function clipLanes() {
  const lanes = [];
  const place = new Map();
  for (const c of [...edit.clips].sort((a, b) => a.start - b.start)) {
    let i = lanes.findIndex((end) => end <= c.start);
    if (i < 0) { i = lanes.length; lanes.push(0); }
    lanes[i] = c.end;
    place.set(c.id, i);
  }
  return { count: Math.max(1, lanes.length), place };
}

function renderTimeline() {
  const width = px(duration()) + 200;
  const inner = $('#tlInner');
  inner.style.width = width + 'px';

  // Ruler: a label every second, or further apart when zoomed out.
  const every = zoom >= 60 ? 1 : zoom >= 25 ? 5 : 10;
  let ruler = '';
  for (let s = 0; s * 1000 <= duration(); s += every) ruler += `<span style="left:${px(s * 1000)}px">${fmt(s * 1000, false)}</span>`;
  $('#tlRuler').innerHTML = ruler;

  const { count, place } = clipLanes();
  const heads = ['Camera', ...Array.from({ length: count }, (_, i) => `Text ${i + 1}`), 'Effects', 'Background', 'Audio'];
  $('#tlHeads').innerHTML = heads.map((h) => `<div>${h}</div>`).join('');

  const sel = (kind, id) => (selection?.kind === kind && selection.id === id ? ' sel' : '');
  let rows = '';
  // Camera keyframes, every property's at once.
  const camTimes = [...new Set(Object.values(edit.camera.keyframes).flat().map((k) => k.t))];
  rows += `<div data-lane="camera">${camTimes.map((t) => `<b class="camkf" data-camkf="${t}" style="left:${px(t)}px" title="Camera keyframe at ${fmt(t)}"></b>`).join('')}</div>`;
  for (let lane = 0; lane < count; lane++) {
    rows += `<div data-lane="text">`;
    for (const c of edit.clips) {
      if (place.get(c.id) !== lane) continue;
      const times = [...new Set(Object.values(c.keyframes).flat().map((k) => k.t))];
      rows += `<div class="item clip${sel('clip', c.id)}" data-kind="clip" data-id="${c.id}" style="left:${px(c.start)}px;width:${Math.max(6, px(c.end - c.start))}px" title="${esc(c.text)}">` +
        `<i class="h l" data-edge="l"></i>${esc(c.text) || '&nbsp;'}<i class="h r" data-edge="r"></i>` +
        times.map((t) => `<b class="k" data-kft="${t}" style="left:${px(t)}px"></b>`).join('') + `</div>`;
    }
    rows += `</div>`;
  }
  rows += `<div data-lane="effect">${edit.effects.map((e) => `<div class="item effect${sel('effect', e.id)}" data-kind="effect" data-id="${e.id}" style="left:${px(e.t)}px;width:${Math.max(8, px(e.dur))}px" title="${e.type}">${px(e.dur) > 34 ? e.type : ''}<i class="h r" data-edge="r"></i></div>`).join('')}</div>`;
  rows += `<div data-lane="bg">${edit.backgrounds.map((b) => `<div class="item bg${sel('bg', b.id)}" data-kind="bg" data-id="${b.id}" style="left:${px(b.start)}px;width:${Math.max(6, px(b.end - b.start))}px"><i class="h l" data-edge="l"></i>${b.kind}<i class="h r" data-edge="r"></i></div>`).join('')}</div>`;
  rows += `<div data-lane="audio"><canvas id="wave"></canvas></div>`;
  $('#tlRows').innerHTML = rows;
  drawWave();
}

function drawWave() {
  const canvas = $('#wave');
  if (!canvas) return;
  const scroll = $('#tlScroll');
  const w = Math.min(scroll.clientWidth + 400, 16000);
  const left = Math.max(0, scroll.scrollLeft - 200);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = 34 * dpr;
  canvas.style.width = w + 'px';
  canvas.style.left = left + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  if (!peaks) {
    ctx.fillStyle = '#646D93';
    ctx.font = '11px Inter';
    ctx.fillText(hasAudio() ? audioName : 'Load the song with Audio to see it here and play along', scroll.scrollLeft - left + 8, 21);
    return;
  }
  ctx.fillStyle = 'rgba(122,162,255,.55)';
  for (let x = 0; x < w; x++) {
    const from = Math.floor(ms(left + x) / 10);
    const to = Math.max(from + 1, Math.floor(ms(left + x + 1) / 10));
    let p = 0;
    for (let i = from; i < to && i < peaks.length; i++) if (peaks[i] > p) p = peaks[i];
    const h = p * 30;
    ctx.fillRect(x, 17 - h / 2, 1, Math.max(1, h));
  }
}
$('#tlScroll').addEventListener('scroll', () => { $('#tlHeads').scrollTop = $('#tlScroll').scrollTop; drawWave(); });

// Dragging on the timeline: move, trim, retime keyframes, or scrub on the ruler.
let drag = null;
$('#tlRows').addEventListener('pointerdown', (ev) => {
  const camkf = ev.target.closest('[data-camkf]');
  if (camkf) {
    selection = { kind: 'camera', id: 'camera' };
    drag = { mode: 'camkf', t: Number(camkf.dataset.camkf), x: ev.clientX, snap: JSON.stringify(edit.camera.keyframes) };
    renderInspector();
  } else {
    const item = ev.target.closest('.item');
    if (!item) {
      const lane = ev.target.closest('[data-lane]')?.dataset.lane;
      if (lane === 'camera') select('camera', 'camera');
      else select(null);
      const rect = $('#tlInner').getBoundingClientRect();
      seek(ms(ev.clientX - rect.left));
      return;
    }
    const kind = item.dataset.kind;
    const id = item.dataset.id;
    if (selection?.kind !== kind || selection.id !== id) { selection = { kind, id }; renderInspector(); }
    const obj = findSelected();
    const kft = ev.target.dataset.kft;
    drag = { mode: kft ? 'kf' : ev.target.dataset.edge || 'move', kind, id, x: ev.clientX, kft: kft ? Number(kft) : 0, snap: JSON.stringify(obj) };
  }
  ev.target.setPointerCapture(ev.pointerId);
  ev.preventDefault();
});
$('#tlRows').addEventListener('pointermove', (ev) => {
  if (!drag) return;
  const dt = Math.round(ms(ev.clientX - drag.x));
  if (drag.mode === 'camkf') {
    const keys = JSON.parse(drag.snap);
    for (const list of Object.values(keys)) for (const k of list) if (k.t === drag.t) k.t = Math.max(0, k.t + dt);
    for (const list of Object.values(keys)) list.sort((a, b) => a.t - b.t);
    edit.camera.keyframes = keys;
    refresh();
    return;
  }
  const orig = JSON.parse(drag.snap);
  const obj = findSelected();
  if (!obj) return;
  if (drag.kind === 'effect') {
    if (drag.mode === 'r') obj.dur = Math.max(20, orig.dur + dt);
    else obj.t = Math.max(0, orig.t + dt);
  } else if (drag.mode === 'kf') {
    for (const [prop, list] of Object.entries(orig.keyframes)) {
      obj.keyframes[prop] = list.map((k) => (k.t === drag.kft ? { ...k, t: Math.max(0, k.t + dt) } : k)).sort((a, b) => a.t - b.t);
    }
  } else if (drag.mode === 'l') {
    obj.start = Math.max(0, Math.min(orig.end - 50, orig.start + dt));
    // Keyframes keep their place on the song's clock.
    if (obj.keyframes) for (const [prop, list] of Object.entries(orig.keyframes)) obj.keyframes[prop] = list.map((k) => ({ ...k, t: k.t - (obj.start - orig.start) }));
  } else if (drag.mode === 'r') {
    obj.end = Math.max(orig.start + 50, orig.end + dt);
  } else {
    const shift = Math.max(-orig.start, dt);
    obj.start = orig.start + shift;
    obj.end = orig.end + shift;
    if (orig.words) obj.words = orig.words.map((w) => ({ ...w, start: w.start + shift, end: w.end + shift }));
  }
  refresh();
});
const endDrag = () => { if (drag) { drag = null; commit({ inspector: true }); } };
$('#tlRows').addEventListener('pointerup', endDrag);
$('#tlRows').addEventListener('pointercancel', endDrag);
$('#tlRows').addEventListener('dblclick', (ev) => {
  if (ev.target.closest('.item')) return;
  const lane = ev.target.closest('[data-lane]')?.dataset.lane;
  const t = ms(ev.clientX - $('#tlInner').getBoundingClientRect().left);
  if (lane === 'text') addText(t);
  else if (lane === 'effect') addEffect('flash', t);
  else if (lane === 'bg') addBackground(t);
});

let scrubbing = false;
$('#tlRuler').addEventListener('pointerdown', (ev) => {
  scrubbing = true;
  ev.target.setPointerCapture(ev.pointerId);
  seek(ms(ev.clientX - $('#tlInner').getBoundingClientRect().left));
});
$('#tlRuler').addEventListener('pointermove', (ev) => { if (scrubbing) seek(ms(ev.clientX - $('#tlInner').getBoundingClientRect().left)); });
$('#tlRuler').addEventListener('pointerup', () => { scrubbing = false; });

$('#zoom').addEventListener('input', (ev) => {
  const scroll = $('#tlScroll');
  const anchor = ms(scroll.scrollLeft + scroll.clientWidth / 2);
  zoom = Number(ev.target.value);
  renderTimeline();
  scroll.scrollLeft = px(anchor) - scroll.clientWidth / 2;
});

// ─── Preview: click to select text, drag to move it ──────────────────────────

let move = null;
$('#preview').addEventListener('pointerdown', (ev) => {
  const hits = [...$('#preview').querySelectorAll('.CE_Clip')].filter((el) => {
    const r = el.getBoundingClientRect();
    return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
  });
  hits.sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex));
  const id = hits[0]?.dataset.id;
  if (!id) { select(null); return; }
  if (selection?.kind !== 'clip' || selection.id !== id) select('clip', id);
  const target = animTarget();
  const frame = $('#preview .CE_Frame');
  move = { x: ev.clientX, y: ev.clientY, fx: valueAt(target, 'x'), fy: valueAt(target, 'y'), w: frame.clientWidth, h: frame.clientHeight };
  $('#preview').setPointerCapture(ev.pointerId);
});
$('#preview').addEventListener('pointermove', (ev) => {
  if (!move) return;
  const target = animTarget();
  if (!target) return;
  setProp(target, 'x', Math.round((move.fx + ((ev.clientX - move.x) / move.w) * 100) * 10) / 10);
  setProp(target, 'y', Math.round((move.fy + ((ev.clientY - move.y) / move.h) * 100) * 10) / 10);
  refresh();
});
$('#preview').addEventListener('pointerup', () => { if (move) { move = null; commit(); } });

function drawSelectionBox() {
  let box = $('#preview .sel-box');
  const el = selection?.kind === 'clip' && $(`#preview .CE_Clip[data-id="${selection.id}"]`);
  if (!el || !el.isConnected) { box?.remove(); return; }
  if (!box) { box = document.createElement('div'); box.className = 'sel-box'; $('#preview').append(box); }
  const r = el.getBoundingClientRect();
  const p = $('#preview').getBoundingClientRect();
  Object.assign(box.style, { left: r.left - p.left - 3 + 'px', top: r.top - p.top - 3 + 'px', width: r.width + 6 + 'px', height: r.height + 6 + 'px' });
}

// ─── Frame loop ──────────────────────────────────────────────────────────────

let lastShown = -1;
function frame() {
  const t = now();
  if (!hasAudio() && clock.playing && t >= duration()) { clock.playing = false; clock.at = duration(); }
  player.render(t);
  $('#playhead').style.transform = `translateX(${px(t)}px)`;
  $('#timeNow').textContent = fmt(t);
  $('#playBtn').textContent = playing() ? '❚❚' : '▶';
  if (Math.abs(t - lastShown) > 1) { updateInspectorValues(); lastShown = t; }
  drawSelectionBox();
  // Keep the playhead in view while playing.
  if (playing()) {
    const scroll = $('#tlScroll');
    const x = px(t);
    if (x > scroll.scrollLeft + scroll.clientWidth - 60 || x < scroll.scrollLeft) scroll.scrollLeft = x - 120;
  }
  requestAnimationFrame(frame);
}

// ─── Commands ────────────────────────────────────────────────────────────────

async function apiHeaders() {
  if (!clerk?.session) throw new Error('Sign in again to upload.');
  return { Authorization: 'Bearer ' + (await clerk.session.getToken()), 'Content-Type': 'application/json' };
}

async function upload() {
  if (!edit.trackId) { status('Add the Spotify track first', 'err'); $('#trackInput').focus(); return; }
  status('Uploading…');
  try {
    const res = await fetch(`/api/edits/${edit.trackId}`, { method: 'PUT', headers: await apiHeaders(), body: JSON.stringify(edit) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    edit.updatedAt = data.updatedAt;
    lastSaved = JSON.stringify(edit);
    saveDraft();
    status('Uploaded. Spicy Lyrics plays it in Edit Mode within a minute.', 'ok');
  } catch (err) { status('Upload failed: ' + err.message, 'err'); }
}

async function openDialog() {
  const dialog = $('#openDialog');
  const list = $('#openList');
  list.textContent = 'Loading…';
  dialog.showModal();
  let remote = [];
  try { remote = (await (await fetch('/api/edits', { cache: 'no-store' })).json()).edits || []; } catch {}
  const local = drafts();
  const row = (title, sub, actions) => `<div class="open-item"><div class="meta"><b>${esc(title)}</b><small>${esc(sub)}</small></div>${actions}</div>`;
  list.innerHTML =
    `<div class="group">Uploaded</div>` +
    (remote.length ? remote.map((e) => row(e.title || 'Untitled', `${e.trackId} · ${new Date(e.updatedAt).toLocaleString()}`,
      `<button type="button" class="btn small" data-open="${e.trackId}">Open</button><button type="button" class="btn small danger" data-remove="${e.trackId}">Delete</button>`)).join('') : `<p class="note">Nothing uploaded yet.</p>`) +
    `<div class="group">Drafts on this computer</div>` +
    (local.length ? local.map((d) => row(d.edit.title || 'Untitled', d.edit.trackId || 'no track',
      `<button type="button" class="btn small" data-draft="${esc(d.key)}">Open</button><button type="button" class="btn small danger" data-forget="${esc(d.key)}">Forget</button>`)).join('') : `<p class="note">No drafts.</p>`);
}
$('#openList').addEventListener('click', async (ev) => {
  const d = ev.target.dataset;
  try {
    if (d.open) {
      const e = ValidateEdit(await (await fetch(`/api/edits/${d.open}`, { cache: 'no-store' })).json());
      if (!e) throw new Error('That edit could not be read');
      load(e);
      $('#openDialog').close();
    } else if (d.draft) {
      load(ValidateEdit(JSON.parse(localStorage.getItem(d.draft))));
      $('#openDialog').close();
    } else if (d.remove) {
      if (!confirm('Delete this edit from the site? Spicy Lyrics stops playing it.')) return;
      const res = await fetch(`/api/edits/${d.remove}`, { method: 'DELETE', headers: await apiHeaders() });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
      openDialog();
    } else if (d.forget) {
      localStorage.removeItem(d.forget);
      openDialog();
    }
  } catch (err) { status(err.message, 'err'); }
});

function load(e) {
  if (!e) return;
  undoStack.push(lastSaved);
  edit = e;
  lastSaved = JSON.stringify(edit);
  selection = null;
  refresh({ inspector: true });
  if (edit.trackId) lookupTrack(edit.trackId);
}

const commands = {
  new: () => { if (confirm('Start a new edit? The current one stays in your drafts.')) load(NewEdit()); },
  open: openDialog,
  audio: () => $('#audioFile').click(),
  lyrics: () => $('#lyricsFile').click(),
  import: () => $('#jsonFile').click(),
  export: () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(edit, null, 2)], { type: 'application/json' }));
    a.download = `${(edit.title || edit.trackId || 'edit').replace(/[^\w -]+/g, '')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  upload,
  start: () => seek(0),
  play: togglePlay,
  addText: () => addText(),
  addEffect: () => addEffect(),
  addBg: () => addBackground(),
  split: splitSelected,
  undo, redo,
};
document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-cmd]');
  if (btn) commands[btn.dataset.cmd]?.();
});
$('#audioFile').addEventListener('change', (ev) => { const f = ev.target.files[0]; if (f) loadAudio(f); ev.target.value = ''; });
$('#lyricsFile').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (f) addLyrics(parseLyrics(await f.text(), f.name));
});
$('#jsonFile').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try { const e = ValidateEdit(JSON.parse(await f.text())); if (!e) throw new Error(); load(e); status('Edit loaded', 'ok'); }
  catch { status('That file is not a custom edit', 'err'); }
});
$('#rate').addEventListener('change', () => { clock.at = now(); clock.since = performance.now(); audio.playbackRate = rate(); });

const EFFECT_KEYS = { f: 'flash', h: 'shake', p: 'punch', r: 'rgb', i: 'invert', b: 'blur', o: 'strobe' };
document.addEventListener('keydown', (ev) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName) || ev.target.isContentEditable;
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === 's') { ev.preventDefault(); saveDraft(); status('Draft saved on this computer', 'ok'); return; }
  if (typing || $('#openDialog').open) return;
  const key = ev.key.toLowerCase();
  if (mod && key === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { ev.preventDefault(); redo(); return; }
  if (mod && key === 'd') { ev.preventDefault(); duplicateSelected(); return; }
  if (mod) return;
  if (ev.key === ' ') { ev.preventDefault(); togglePlay(); }
  else if (ev.key === 'Delete' || ev.key === 'Backspace') removeSelected();
  else if (ev.key === 'ArrowLeft') seek(now() - (ev.shiftKey ? 1000 : 100));
  else if (ev.key === 'ArrowRight') seek(now() + (ev.shiftKey ? 1000 : 100));
  else if (ev.key === 'Home') seek(0);
  else if (ev.key === 'Escape') select(null);
  else if (key === 't') addText();
  else if (key === 's') splitSelected();
  else if (EFFECT_KEYS[key]) addEffect(EFFECT_KEYS[key], now(), playing());
});
window.addEventListener('resize', () => drawWave());

// ─── Start ───────────────────────────────────────────────────────────────────

function start() {
  $('#lock').hidden = true;
  $('#app').hidden = false;
  // Pick up where the last session left off.
  const last = drafts().sort((a, b) => (b.edit.updatedAt || 0) - (a.edit.updatedAt || 0))[0];
  try {
    const recent = localStorage.getItem('editstudio:last');
    const draft = recent && localStorage.getItem(recent);
    const e = draft ? ValidateEdit(JSON.parse(draft)) : last?.edit;
    if (e) { edit = e; lastSaved = JSON.stringify(edit); }
  } catch {}
  refresh({ inspector: true });
  $('#timeEnd').textContent = fmt(duration(), false);
  setInterval(() => { $('#timeEnd').textContent = fmt(duration(), false); try { localStorage.setItem('editstudio:last', DRAFT_PREFIX + (edit.trackId || 'untitled')); } catch {} }, 1000);
  if (edit.trackId) lookupTrack(edit.trackId);
  requestAnimationFrame(frame);
}

// Sign-in, as on /admin: Clerk proves who you are, /api/auth checks the allow-list.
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
let started = false;
async function enter() {
  if (started || !clerk?.session) return;
  const res = await fetch('/api/auth', { headers: { Authorization: 'Bearer ' + (await clerk.session.getToken()) } });
  if (!res.ok) {
    const box = $('#authSetup');
    box.hidden = false;
    box.textContent = (await res.json().catch(() => ({}))).error || 'This account cannot use the editor.';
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
