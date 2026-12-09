/* ============================================================
   TikTok Wrapped (ttwrapped.html)

   1. Read the export: a ZIP (unzipped here with DecompressionStream),
      user_data_tiktok.json, or the TXT files. Nothing leaves the page.
   2. Find the lists in it (watch history, likes, searches, DMs...) by
      their names, so old and new export layouts both work.
   3. Work out the stats for one year and play them as story slides.
   4. Draw a 1080x1920 summary card to save or share.
   ============================================================ */
(() => {
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Math.round(n).toLocaleString('en-US');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------------- 1. reading files ---------------- */

/* A small ZIP reader: walks the central directory, inflates with the browser's own DecompressionStream. */
function openZip(buf) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That file doesn't look like a ZIP.");
  let count = dv.getUint16(eocd + 10, true);
  let cd = dv.getUint32(eocd + 16, true);
  if ((cd === 0xffffffff || count === 0xffff) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
    const z = Number(dv.getBigUint64(eocd - 12, true));       // zip64 end record
    if (dv.getUint32(z, true) === 0x06064b50) {
      count = Number(dv.getBigUint64(z + 32, true));
      cd = Number(dv.getBigUint64(z + 48, true));
    }
  }
  const dec = new TextDecoder();
  const entries = [];
  let p = cd;
  for (let i = 0; i < count && p + 46 <= buf.byteLength; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    let off = dv.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nlen));
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) {
      for (let x = p + 46 + nlen, end = x + xlen; x + 4 <= end;) {
        const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (off === 0xffffffff) { off = Number(dv.getBigUint64(q, true)); }
        }
        x += 4 + sz;
      }
    }
    if (!name.endsWith('/')) entries.push({ name, method, csize, off });
    p += 46 + nlen + xlen + clen;
  }
  return {
    entries,
    async text(e) {
      const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
      const raw = new Uint8Array(buf, start, e.csize);
      if (e.method === 0) return dec.decode(raw);
      if (e.method !== 8) throw new Error(`Can't unpack ${e.name} (unusual compression). Try unzipping it and dropping the JSON in.`);
      if (typeof DecompressionStream === 'undefined') throw new Error("This browser can't unzip files. Unzip it yourself and drop user_data_tiktok.json in, or update your browser.");
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).text();
    }
  };
}

function freshStore() {
  return { watch: [], like: [], save: [], sound: [], search: [], share: [], comment: [], follow: [], fan: [], login: [], dm: [], post: [], seen: new Set(), username: '' };
}

/* Decide what a list is from the names of the keys (or folders) above it. */
function classify(path) {
  const p = path.toLowerCase().replace(/[\s_\-]/g, '');
  if (/shop|product|adsanddata|offtiktok|tiktoklive|golive|purchase|wallet/.test(p)) return null;
  if (/chathistory|directmessage|inbox/.test(p)) return 'dm';
  if (/browsinghistory|watchhistory/.test(p)) return 'watch';
  if (/favoritevideo|favouritevideo|collection/.test(p)) return 'save';
  if (/favoritesound|favouritesound/.test(p)) return 'sound';
  if (/likelist|itemfavoritelist|likedvideo/.test(p)) return 'like';
  if (/search/.test(p)) return 'search';
  if (/share/.test(p)) return 'share';
  if (/comment/.test(p)) return 'comment';
  if (/following/.test(p)) return 'follow';
  if (/follower|fans/.test(p)) return 'fan';
  if (/login/.test(p)) return 'login';
  if (/(video|post)/.test(p) && !/delete|draft|recently|hashtag|effect|favorite|favourite/.test(p)) return 'post';
  return null;
}

/* TikTok writes times like "2025-03-14 21:07:55" in UTC. */
function parseDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v).trim());
  if (m) return new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

const normKeys = rec => {
  const o = {};
  for (const k in rec) o[k.toLowerCase().replace(/[\s_]/g, '')] = rec[k];
  return o;
};

function chatPartner(path) {
  const last = path.split('>').pop();
  const m = /chat\s*history\s*with\s*(.+?)\s*:*\s*$/i.exec(last);
  return m ? m[1] : last;
}

function addRecords(store, kind, list, path) {
  const chat = kind === 'dm' ? chatPartner(path) : '';
  for (const rec of list) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const o = normKeys(rec);
    const d = parseDate(o.date ?? o.time ?? o.createtime ?? o.timestamp);
    if (!d) continue;
    const t = d.getTime();
    const key = `${kind}|${chat}|${t}|${o.link ?? o.searchterm ?? o.comment ?? o.content ?? o.username ?? ''}|${o.from ?? ''}`;
    if (store.seen.has(key)) continue;
    store.seen.add(key);
    store[kind].push({ t, o, chat });
  }
}

/* Walk the JSON and hand every list of records to addRecords. */
function walkJson(node, path, store) {
  if (Array.isArray(node)) {
    if (node.some(x => x && typeof x === 'object' && !Array.isArray(x))) {
      const kind = classify(path);
      if (kind) addRecords(store, kind, node, path);
    }
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === 'string' && /^user\s*name$/i.test(k) && /profile/i.test(path) && !store.username) store.username = v.trim();
    walkJson(v, path ? `${path}>${k}` : k, store);
  }
}

/* The TXT export: blocks of "Key: value" lines with a blank line between records. */
function readTxt(text, filename, store) {
  const path = filename.replace(/\\/g, '/').split('/').join('>');
  if (/profile/i.test(path) && !store.username) {
    const m = /^user\s*name:\s*(.+)$/im.exec(text);
    if (m) store.username = m[1].trim();
  }
  const kind = classify(path);
  if (!kind) return;
  if (kind === 'dm') {
    let chat = '';
    const msgs = {};
    for (const line of text.split(/\r?\n/)) {
      const h = /chat\s*history\s*with\s*(.+?)\s*:*\s*$/i.exec(line);
      if (h) { chat = h[1]; continue; }
      const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+([^:]+?):\s?(.*)$/.exec(line);
      if (m) (msgs[chat] ||= []).push({ Date: m[1], From: m[2], Content: m[3] });
    }
    for (const [c, list] of Object.entries(msgs)) addRecords(store, 'dm', list, `dm>Chat History with ${c}:`);
    return;
  }
  const recs = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) { if (cur) recs.push(cur); cur = null; continue; }
    const m = /^([A-Za-z][A-Za-z ]{0,40}):\s?(.*)$/.exec(line);
    if (m) {
      if (cur && /^date$/i.test(m[1]) && cur.Date) { recs.push(cur); cur = null; }
      cur ||= {};
      cur[m[1].trim()] = m[2];
    } else if (cur) {
      const ks = Object.keys(cur);
      cur[ks[ks.length - 1]] += '\n' + line;
    }
  }
  if (cur) recs.push(cur);
  addRecords(store, kind, recs, path);
}

async function readText(text, name, store) {
  const t = text.replace(/^﻿/, '').trimStart();
  if (/\.json$/i.test(name) || t.startsWith('{') || t.startsWith('[')) {
    let json;
    try { json = JSON.parse(t); } catch { throw new Error(`${name.split('/').pop()} isn't valid JSON. Is the download finished?`); }
    walkJson(json, '', store);
  } else {
    readTxt(t, name, store);
  }
}

async function readFiles(files) {
  const store = freshStore();
  for (const f of files) {
    const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    if (isZip) {
      const zip = openZip(await f.arrayBuffer());
      const wanted = zip.entries.filter(e => /\.(json|txt)$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name));
      if (!wanted.length) throw new Error("That ZIP has no JSON or TXT files in it. Is it the one from TikTok's Download your data?");
      for (const e of wanted) await readText(await zip.text(e), e.name, store);
    } else {
      await readText(await f.text(), f.name, store);
    }
  }
  return store;
}

/* ---------------- 2. the stats ---------------- */

const DAY = 864e5;
const dayNum = t => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };
const dayDate = n => { const d = new Date(n * DAY); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const hourLabel = h => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
const longDate = d => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const shortDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function yearsIn(store) {
  const ys = new Set();
  for (const k of ['watch', 'like', 'search', 'comment', 'share', 'save', 'dm', 'post']) for (const x of store[k]) ys.add(new Date(x.t).getFullYear());
  return [...ys].filter(y => y > 2015 && y <= new Date().getFullYear() + 1).sort((a, b) => b - a);
}

function topCounts(items, keyFn, n = 5) {
  const m = new Map();
  for (const x of items) {
    const k = keyFn(x);
    if (!k) continue;
    const e = m.get(k.key) || { label: k.label, n: 0 };
    e.n++;
    e.label = k.label;
    m.set(k.key, e);
  }
  return [...m.values()].sort((a, b) => b.n - a.n).slice(0, n);
}

const SHARE_METHODS = { chat_merge: 'in DMs', chat: 'in DMs', message: 'in DMs', copy: 'by copying the link', copylink: 'by copying the link', download: 'by saving it to your camera roll', instagram: 'to Instagram', instagram_story: 'to Instagram stories', whatsapp: 'on WhatsApp', snapchat: 'on Snapchat', sms: 'by text', messenger: 'on Messenger', twitter: 'to X', facebook: 'to Facebook', discord: 'on Discord', telegram: 'on Telegram', more: 'through the share sheet', system: 'through the share sheet' };

function compute(store, year) {
  const inYear = year === 'all' ? () => true : t => new Date(t).getFullYear() === year;
  const get = k => store[k].filter(x => inYear(x.t)).sort((a, b) => a.t - b.t);
  const watch = get('watch'), like = get('like'), save = get('save'), sound = get('sound'), search = get('search'),
    share = get('share'), comment = get('comment'), follow = get('follow'), fan = get('fan'), dm = get('dm'), post = get('post'), login = get('login');
  const S = { year, username: store.username, watch: watch.length, likes: like.length, saves: save.length, sounds: sound.length, searches: search.length,
    shares: share.length, comments: comment.length, follows: follow.length, fans: fan.length, posts: post.length };

  /* watch time and sessions: a gap of up to 10 minutes keeps a session going,
     each video counts as the time until the next one (max 4 min), the last one 25s */
  const GAP = 10 * 6e4, CAP = 4 * 6e4, LAST = 25e3;
  let ms = 0, cur = null, best = null;
  for (let i = 0; i < watch.length; i++) {
    const t = watch[i].t, next = watch[i + 1]?.t;
    cur ||= { start: t, n: 0 };
    cur.n++;
    if (next != null && next - t <= GAP) ms += Math.min(next - t, CAP);
    else {
      ms += LAST;
      cur.end = t + LAST;
      if (!best || cur.end - cur.start > best.end - best.start) best = cur;
      cur = null;
    }
  }
  S.watchMs = ms;
  S.longest = best;

  /* when: hours, weekdays, months, busiest day (from watch history, or all activity if there's none) */
  const timed = watch.length ? watch : [...like, ...search, ...comment, ...share, ...save].sort((a, b) => a.t - b.t);
  S.timedFrom = watch.length ? 'watch' : 'activity';
  S.hours = Array(24).fill(0); S.week = Array(7).fill(0); S.months = Array(12).fill(0);
  const perDay = new Map();
  for (const x of timed) {
    const d = new Date(x.t);
    S.hours[d.getHours()]++; S.week[d.getDay()]++; S.months[d.getMonth()]++;
    const n = dayNum(x.t);
    perDay.set(n, (perDay.get(n) || 0) + 1);
  }
  S.peakHour = S.hours.indexOf(Math.max(...S.hours));
  S.peakDay = S.week.indexOf(Math.max(...S.week));
  S.peakMonth = S.months.indexOf(Math.max(...S.months));
  let bigDay = null;
  for (const [n, c] of perDay) if (!bigDay || c > bigDay.n) bigDay = { day: n, n: c };
  S.bigDay = bigDay;
  if (timed.length) { S.from = timed[0].t; S.to = timed[timed.length - 1].t; }
  S.nightShare = timed.length ? (S.hours.slice(0, 5).reduce((a, b) => a + b, 0) / timed.length) : 0;

  /* streak: days in a row with any activity at all */
  const active = new Set();
  for (const list of [watch, like, search, comment, share, save, login]) for (const x of list) active.add(dayNum(x.t));
  const days = [...active].sort((a, b) => a - b);
  let run = 0, bestRun = 0, runEnd = null;
  for (let i = 0; i < days.length; i++) {
    run = i && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    if (run > bestRun) { bestRun = run; runEnd = days[i]; }
  }
  S.activeDays = days.length;
  S.streak = bestRun;
  S.streakEnd = runEnd;
  S.spanDays = days.length ? days[days.length - 1] - days[0] + 1 : 0;

  /* the one video you kept coming back to */
  const vid = link => { const m = /\/video\/(\d+)/.exec(link || '') || /(\d{15,})/.exec(link || ''); return m ? m[1] : (link || '').trim(); };
  const re = topCounts(watch, x => { const id = vid(x.o.link); return id ? { key: id, label: x.o.link } : null; }, 1)[0];
  S.rewatch = re && re.n >= 3 ? re : null;

  S.topSearches = topCounts(search, x => {
    const s = String(x.o.searchterm ?? x.o.search ?? x.o.term ?? '').trim();
    return s ? { key: s.toLowerCase(), label: s } : null;
  }, 5);

  /* comments: count and favourite emoji */
  const emoji = new Map();
  const emojiRe = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;
  let chars = 0;
  for (const c of comment) {
    const s = String(c.o.comment ?? c.o.content ?? '');
    chars += s.length;
    for (const e of s.match(emojiRe) || []) emoji.set(e, (emoji.get(e) || 0) + 1);
  }
  S.topEmoji = [...emoji.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  S.commentChars = chars;

  const methods = topCounts(share, x => { const m = String(x.o.method ?? '').trim(); return m ? { key: m.toLowerCase(), label: m } : null; }, 1)[0];
  S.shareMethod = methods ? (SHARE_METHODS[methods.label.toLowerCase()] || `on ${methods.label.replace(/_/g, ' ')}`) : '';

  /* DMs: who you are (the sender who shows up in the most chats), and your top chat */
  if (dm.length) {
    const chatsPerSender = new Map();
    for (const m of dm) {
      const f = String(m.o.from ?? '').trim();
      if (!f) continue;
      (chatsPerSender.get(f) || chatsPerSender.set(f, new Set()).get(f)).add(m.chat);
    }
    let me = store.username && chatsPerSender.has(store.username) ? store.username : '';
    if (!me) {
      let bestN = 0;
      for (const [f, set] of chatsPerSender) if (set.size > bestN || (set.size === bestN && f === store.username)) { bestN = set.size; me = f; }
      if (chatsPerSender.size <= 2 && bestN <= 1) me = store.username || '';
    }
    const chats = new Map();
    let sent = 0;
    for (const m of dm) {
      const mine = me && String(m.o.from ?? '').trim() === me;
      if (mine) sent++;
      const c = chats.get(m.chat) || { name: m.chat, n: 0, sent: 0 };
      c.n++; if (mine) c.sent++;
      chats.set(m.chat, c);
    }
    S.dms = dm.length;
    S.dmSent = me ? sent : 0;
    S.chats = [...chats.values()].sort((a, b) => b.n - a.n);
  } else { S.dms = 0; S.chats = []; }

  S.postLikes = post.reduce((a, p) => a + (parseInt(String(p.o.likes ?? p.o.likecount ?? '0').replace(/\D/g, ''), 10) || 0), 0);
  S.devices = new Set(login.map(l => String(l.o.devicemodel ?? '').trim()).filter(Boolean)).size;

  S.persona = persona(S);
  return S;
}

/* ---------------- personality ---------------- */

function persona(S) {
  const h = S.peakHour;
  const when =
    h < 5 ? { name: '3am Doomscroller', emoji: '🌙', line: 'Your phone brightness at 2am is a cry for help.' } :
    h < 11 ? { name: 'Sunrise Scroller', emoji: '🌅', line: "TikTok before coffee. Before brushing your teeth, probably." } :
    h < 15 ? { name: 'Lunch Break Scroller', emoji: '🍱', line: 'One hand on the fork, one thumb on the For You page.' } :
    h < 19 ? { name: 'Golden Hour Scroller', emoji: '🌇', line: 'Afternoons are for unwinding. And for 200 videos.' } :
    { name: 'Prime Time Scroller', emoji: '📺', line: "Who needs TV when there's an endless feed?" };
  const w = Math.max(S.watch, 1);
  const rates = [
    { k: 'like', r: S.likes / w / 0.08 },
    { k: 'share', r: S.shares / w / 0.012 },
    { k: 'comment', r: S.comments / w / 0.006 },
    { k: 'search', r: S.searches / w / 0.012 },
    { k: 'save', r: S.saves / w / 0.012 }
  ].sort((a, b) => b.r - a.r);
  const top = S.watch ? rates[0] : { k: 'like', r: 1 };
  const kinds = {
    like:    { title: 'The Hype Machine', emoji: '💖', line: 'You hand out likes like free samples. Creators love you.' },
    share:   { title: 'The Plug', emoji: '📨', line: "If it's funny, your group chat has seen it within 30 seconds." },
    comment: { title: 'The Commentator', emoji: '💬', line: "You don't just watch. You have notes. Lots of notes." },
    search:  { title: 'The Researcher', emoji: '🔎', line: "You don't wait for the algorithm. You go hunting." },
    save:    { title: 'The Collector', emoji: '📌', line: 'Recipes you will never cook, saved forever. Respect.' },
    lurk:    { title: 'The Silent Lurker', emoji: '👀', line: 'You watch everything and leave no trace. Mysterious.' }
  };
  const who = top.r < 0.45 ? kinds.lurk : kinds[top.k];
  return { ...who, when };
}

/* ---------------- 3. the slides ---------------- */

function equivalents(hours) {
  if (hours >= 24 * 3) return `That's ${fmt(hours / 24)} whole days. Not awake days. Full 24-hour days.`;
  if (hours >= 6) return `Enough to watch ${fmt(hours / 1.6)} movies back to back.`;
  if (hours >= 1) return `About ${fmt(hours * 60 / 22)} sitcom episodes' worth.`;
  return 'A light snack of scrolling.';
}

function buildSlides(S, years) {
  const yearTxt = S.year === 'all' ? 'all time' : S.year;
  const yearIn = S.year === 'all' ? 'so far' : `in ${S.year}`;
  const out = [];
  const add = (theme, html, cls = '') => out.push({ theme, html, cls });
  const hi = S.username ? `hey @${esc(S.username)}` : 'hey you';

  add('t-neon', `
    <p class="kicker r" style="--i:0">${hi}</p>
    <h2 class="big r" style="--i:1">${S.year === 'all' ? 'ALL<br>TIME' : S.year}</h2>
    <p class="unit r" style="--i:2">your TikTok, wrapped</p>
    <p class="note r" style="--i:3">Let's see how bad it got.</p>
    ${years.length > 1 ? `<div class="years r" style="--i:4">${[...years, 'all'].map(y => `<button type="button" data-year="${y}" aria-pressed="${y === S.year}">${y === 'all' ? 'All time' : y}</button>`).join('')}</div>` : ''}
  `, 'intro');

  if (S.watch) {
    add('t-pink', `
      <p class="kicker r" style="--i:0">${S.year === 'all' ? 'All up, you watched' : `${S.year === new Date().getFullYear() ? 'This year' : `In ${S.year}`}, you watched`}</p>
      <h2 class="big r" style="--i:1" data-count="${S.watch}">0</h2>
      <p class="unit r" style="--i:2">videos</p>
      <p class="note r" style="--i:3">${S.activeDays ? `That's about <b>${fmt(S.watch / Math.max(S.activeDays, 1))}</b> every day you opened the app.` : ''}</p>
      ${S.from ? `<p class="tiny r" style="--i:4">Your export has watch history from ${shortDate(new Date(S.from))} to ${shortDate(new Date(S.to))}.</p>` : ''}
    `);
    const hours = S.watchMs / 36e5;
    add('t-blue', `
      <p class="kicker r" style="--i:0">You spent roughly</p>
      <h2 class="big r" style="--i:1" data-count="${Math.round(hours >= 10 ? hours : hours * 60)}">0</h2>
      <p class="unit r" style="--i:2">${hours >= 10 ? 'hours' : 'minutes'} scrolling</p>
      <p class="note r" style="--i:3">${equivalents(hours)}</p>
      <p class="tiny r" style="--i:4">Estimated from the gaps between the videos in your watch history.</p>
    `);
  }

  if (S.bigDay && S.bigDay.n >= 10) {
    add('t-lemon', `
      <p class="kicker r" style="--i:0">Your biggest day was</p>
      <h2 class="big sm r" style="--i:1">${longDate(dayDate(S.bigDay.day))}</h2>
      <p class="unit r" style="--i:2"><span data-count="${S.bigDay.n}">0</span> ${S.timedFrom === 'watch' ? 'videos' : 'things'} in one day</p>
      <p class="note r" style="--i:3">What happened?? Were you sick? Avoiding something? We won't ask.</p>
    `);
  }

  if (S.longest && S.longest.n >= 20) {
    const mins = (S.longest.end - S.longest.start) / 6e4;
    const st = new Date(S.longest.start);
    add('t-red', `
      <p class="kicker r" style="--i:0">Your longest scroll without putting the phone down</p>
      <h2 class="big md r" style="--i:1">${mins >= 90 ? `${(mins / 60).toFixed(1)}h` : `${fmt(mins)}m`}</h2>
      <p class="unit r" style="--i:2"><span data-count="${S.longest.n}">0</span> videos in a row</p>
      <p class="note r" style="--i:3">It started at ${st.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} on ${longDate(st)}. "Just one more."</p>
    `);
  }

  const timedTotal = S.hours.reduce((a, b) => a + b, 0);
  if (timedTotal >= 20) {
    const max = Math.max(...S.hours);
    add('t-night', `
      <p class="kicker r" style="--i:0">You scroll most at</p>
      <h2 class="big md r" style="--i:1">${hourLabel(S.peakHour)}</h2>
      <div class="chart" aria-hidden="true">${S.hours.map((n, i) => `<i style="--h:${(n / max * 100).toFixed(1)}%;--i:${i}" class="${i === S.peakHour ? 'hi' : ''}"></i>`).join('')}</div>
      <div class="axis" aria-hidden="true"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div>
      <p class="note r" style="--i:2">${S.nightShare >= 0.1 ? `<b>${Math.round(S.nightShare * 100)}%</b> of your scrolling happened between midnight and 5am. Go to sleep.` : S.persona.when.line}</p>
    `);
    const wmax = Math.max(...S.week);
    add('t-mint', `
      <p class="kicker r" style="--i:0">Your scrolling day of the week</p>
      <h2 class="big sm r" style="--i:1">${DAYS[S.peakDay]}</h2>
      <div class="chart week" aria-hidden="true">${S.week.map((n, i) => `<i style="--h:${(n / wmax * 100).toFixed(1)}%;--i:${i * 2}" class="${i === S.peakDay ? 'hi' : ''}"></i>`).join('')}</div>
      <div class="axis" aria-hidden="true">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => `<span>${d}</span>`).join('')}</div>
      <p class="note r" style="--i:2">${[0, 6].includes(S.peakDay) ? 'Weekends are for rotting. Fair.' : `${DAYS[S.peakDay]} just hit different, apparently.`}</p>
    `);
    const usedMonths = S.months.filter(Boolean).length;
    if (usedMonths >= 3) {
      const mmax = Math.max(...S.months);
      add('t-lilac', `
        <p class="kicker r" style="--i:0">Your most unhinged month</p>
        <h2 class="big sm r" style="--i:1">${MONTHS_LONG[S.peakMonth]}</h2>
        <div class="chart" aria-hidden="true">${S.months.map((n, i) => `<i style="--h:${(n / mmax * 100).toFixed(1)}%;--i:${i * 2}" class="${i === S.peakMonth ? 'hi' : ''}"></i>`).join('')}</div>
        <div class="axis" aria-hidden="true">${MONTHS.map(m => `<span>${m[0]}</span>`).join('')}</div>
        <p class="note r" style="--i:2"><b>${fmt(S.months[S.peakMonth])}</b> ${S.timedFrom === 'watch' ? 'videos' : 'things'} in ${MONTHS_LONG[S.peakMonth]} alone.</p>
      `);
    }
  }

  if (S.streak >= 3) {
    add('t-peach', `
      <p class="kicker r" style="--i:0">Your longest streak</p>
      <h2 class="big r" style="--i:1" data-count="${S.streak}">0</h2>
      <p class="unit r" style="--i:2">days in a row on TikTok</p>
      <p class="note r" style="--i:3">You opened the app on <b>${fmt(S.activeDays)}</b> of the ${fmt(S.spanDays)} days in your data${S.streakEnd != null ? `. The streak ended on ${shortDate(dayDate(S.streakEnd))}` : ''}.</p>
    `);
  }

  if (S.rewatch) {
    const link = /^https?:\/\//.test(S.rewatch.label) ? S.rewatch.label : '';
    add('t-neon', `
      <p class="kicker r" style="--i:0">There was one video you just couldn't stop watching</p>
      <h2 class="big r" style="--i:1"><span data-count="${S.rewatch.n}">0</span>×</h2>
      <p class="unit r" style="--i:2">the same video</p>
      <p class="note r" style="--i:3">Your number one rewatch. You know exactly which one it is.</p>
      ${link ? `<a class="link-btn r" style="--i:4" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Watch it again ↗</a>` : ''}
    `);
  }

  if (S.likes) {
    const per = S.watch ? S.watch / S.likes : 0;
    add('t-red', `
      <p class="kicker r" style="--i:0">You smashed the like button</p>
      <h2 class="big r" style="--i:1" data-count="${S.likes}">0</h2>
      <p class="unit r" style="--i:2">times</p>
      <p class="note r" style="--i:3">${per >= 1 ? `That's 1 like for every <b>${per < 10 ? per.toFixed(1) : fmt(per)}</b> videos you watched. ${per < 6 ? 'Generous.' : per > 40 ? 'Tough crowd.' : 'Picky, but fair.'}` : 'Every one of them deserved it, surely.'}</p>
      ${S.saves ? `<span class="pill r" style="--i:4">📌 ${fmt(S.saves)} saved to favourites${S.sounds ? ` · 🎵 ${fmt(S.sounds)} sounds` : ''}</span>` : ''}
    `);
  }

  if (S.topSearches.length) {
    add('t-blue', `
      <p class="kicker r" style="--i:0">You searched <b>${fmt(S.searches)}</b> times. Your top searches:</p>
      <ol class="rank">${S.topSearches.map((s, i) => `<li class="r" style="--i:${i + 1}"><span class="txt">${esc(s.label)}</span>${s.n > 1 ? `<small>${fmt(s.n)}×</small>` : ''}</li>`).join('')}</ol>
      <p class="note r" style="--i:7">${S.topSearches[0].n > 2 ? `You looked up "${esc(S.topSearches[0].label)}" ${fmt(S.topSearches[0].n)} times. It's a phase, right?` : 'A curious mind.'}</p>
    `);
  }

  if (S.comments) {
    add('t-lemon', `
      <p class="kicker r" style="--i:0">You left</p>
      <h2 class="big r" style="--i:1" data-count="${S.comments}">0</h2>
      <p class="unit r" style="--i:2">comment${S.comments === 1 ? '' : 's'}</p>
      ${S.topEmoji.length ? `<p class="note r" style="--i:3">Your go-to emoji: <span style="font-size:1.8em;vertical-align:middle">${S.topEmoji.map(e => esc(e[0])).join(' ')}</span></p>` : ''}
      <p class="tiny r" style="--i:4">${fmt(S.commentChars)} characters of pure opinion.</p>
    `);
  }

  if (S.shares) {
    add('t-mint', `
      <p class="kicker r" style="--i:0">You shared</p>
      <h2 class="big r" style="--i:1" data-count="${S.shares}">0</h2>
      <p class="unit r" style="--i:2">video${S.shares === 1 ? '' : 's'}</p>
      <p class="note r" style="--i:3">${S.shareMethod ? `Mostly ${esc(S.shareMethod)}. ` : ''}Your friends are either grateful or exhausted.</p>
    `);
  }

  if (S.chats.length) {
    const bff = S.chats[0];
    add('t-pink', `
      <p class="kicker r" style="--i:0">Your TikTok bestie</p>
      <h2 class="big sm r" style="--i:1">@${esc(bff.name)}</h2>
      <p class="unit r" style="--i:2"><span data-count="${bff.n}">0</span> messages between you</p>
      ${S.chats.length > 1 ? `<ol class="rank rest">${S.chats.slice(1, 4).map((c, i) => `<li class="r" style="--i:${i + 3}"><span class="txt">@${esc(c.name)}</span><small>${fmt(c.n)}</small></li>`).join('')}</ol>` : ''}
      <p class="note r" style="--i:6">${S.dmSent ? `You sent <b>${fmt(S.dmSent)}</b> DMs ${yearIn}.` : `${fmt(S.dms)} DMs ${yearIn}.`}</p>
    `);
  }

  if (S.follows || S.fans) {
    add('t-lilac', `
      <p class="kicker r" style="--i:0">${S.follows ? 'You followed' : 'You gained'}</p>
      <h2 class="big r" style="--i:1" data-count="${S.follows || S.fans}">0</h2>
      <p class="unit r" style="--i:2">${S.follows ? 'new accounts' : 'new followers'}</p>
      ${S.follows && S.fans ? `<p class="note r" style="--i:3">And <b>${fmt(S.fans)}</b> people followed you back into the chaos.</p>` : ''}
    `);
  }

  if (S.posts) {
    add('t-peach', `
      <p class="kicker r" style="--i:0">You weren't just watching. You posted</p>
      <h2 class="big r" style="--i:1" data-count="${S.posts}">0</h2>
      <p class="unit r" style="--i:2">video${S.posts === 1 ? '' : 's'}</p>
      ${S.postLikes ? `<p class="note r" style="--i:3">and they got <b>${fmt(S.postLikes)}</b> likes. Main character behaviour.</p>` : '<p class="note r" style="--i:3">Main character behaviour.</p>'}
    `);
  }

  const P = S.persona;
  add('t-neon', `
    <p class="kicker r" style="--i:0">Your TikTok personality is</p>
    <p class="emoji-big r" style="--i:1">${P.emoji}</p>
    <h2 class="big sm r" style="--i:2">${P.title}</h2>
    <p class="note r" style="--i:3">${P.line}</p>
    <span class="pill r" style="--i:4">${P.when.emoji} ${P.when.name}</span>
  `);

  add('t-night', `<div class="final-slot r" style="--i:0"></div>`, 'final');
  return out;
}

/* ---------------- 4. the share card ---------------- */

async function drawCard(S) {
  try { await Promise.all([document.fonts.load('900 80px Archivo'), document.fonts.load('800 40px "M PLUS Rounded 1c"'), document.fonts.load('500 40px "M PLUS Rounded 1c"')]); } catch {}
  const W = 1080, H = 1920;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  const R = '"M PLUS Rounded 1c", system-ui, sans-serif', A = 'Archivo, "Arial Black", sans-serif';

  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#160a35'); g.addColorStop(1, '#05050f');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const blob = (cx, cy, r, col) => { const rg = x.createRadialGradient(cx, cy, 0, cx, cy, r); rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = rg; x.fillRect(0, 0, W, H); };
  blob(120, 220, 720, 'rgba(63,240,255,0.45)');
  blob(1000, 760, 700, 'rgba(255,79,123,0.45)');
  blob(300, 1750, 760, 'rgba(160,110,255,0.42)');
  x.fillStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i < 70; i++) { const sx = (i * 397) % W, sy = (i * 733) % H; x.beginPath(); x.arc(sx, sy, (i % 3) * 0.7 + 0.8, 0, 7); x.fill(); }

  const fit = (txt, font, size, max) => { let s = size; do { x.font = font.replace('$', s); s -= 4; } while (x.measureText(txt).width > max && s > 20); return s + 4; };
  const rr = (l, t, w, h, r) => { x.beginPath(); x.roundRect(l, t, w, h, r); };
  x.textBaseline = 'alphabetic';
  x.fillStyle = '#fff';

  x.font = `800 40px ${R}`;
  x.fillText('MY TIKTOK WRAPPED', 80, 150);
  const yr = S.year === 'all' ? 'ALL TIME' : String(S.year);
  fit(yr, `900 $px ${A}`, 270, W - 160);
  const tg = x.createLinearGradient(80, 0, W - 80, 0);
  tg.addColorStop(0, '#3ff0ff'); tg.addColorStop(0.5, '#ffb3d9'); tg.addColorStop(1, '#ff4f7b');
  x.fillStyle = tg;
  x.fillText(yr, 72, 400);
  x.fillStyle = 'rgba(255,255,255,0.8)';
  if (S.username) { fit('@' + S.username, `700 $px ${R}`, 44, W - 160); x.fillText('@' + S.username, 80, 470); }

  /* personality */
  const P = S.persona;
  rr(80, 520, W - 160, 230, 40); x.fillStyle = 'rgba(255,255,255,0.12)'; x.fill();
  x.font = `110px ${R}`; x.fillStyle = '#fff'; x.fillText(P.emoji, 116, 680);
  x.font = `800 32px ${R}`; x.fillStyle = 'rgba(255,255,255,0.75)'; x.fillText('PERSONALITY', 270, 595);
  x.fillStyle = '#fff'; fit(P.title, `900 $px ${A}`, 66, W - 160 - 220); x.fillText(P.title, 268, 670);
  x.font = `700 32px ${R}`; x.fillStyle = 'rgba(255,255,255,0.8)'; x.fillText(`${P.when.emoji} ${P.when.name}`, 270, 720);

  /* stat tiles */
  const hours = S.watchMs / 36e5;
  const tiles = [
    S.watch && ['videos watched', fmt(S.watch)],
    S.watch && [hours >= 10 ? 'hours scrolled' : 'minutes scrolled', fmt(hours >= 10 ? hours : hours * 60)],
    S.likes && ['likes given', fmt(S.likes)],
    S.streak && ['day streak', fmt(S.streak)],
    S.hours.some(Boolean) && ['peak hour', hourLabel(S.peakHour)],
    S.bigDay && ['biggest day', shortDate(dayDate(S.bigDay.day))],
    S.searches && ['searches', fmt(S.searches)],
    S.comments && ['comments', fmt(S.comments)],
    S.shares && ['shares', fmt(S.shares)]
  ].filter(Boolean).slice(0, 6);
  const tw = (W - 160 - 24) / 2, th = 170;
  tiles.forEach(([label, val], i) => {
    const l = 80 + (i % 2) * (tw + 24), t = 790 + Math.floor(i / 2) * (th + 24);
    rr(l, t, tw, th, 32); x.fillStyle = 'rgba(255,255,255,0.1)'; x.fill();
    x.fillStyle = '#fff'; fit(val, `900 $px ${A}`, 78, tw - 60); x.fillText(val, l + 32, t + 100);
    x.font = `700 30px ${R}`; x.fillStyle = 'rgba(255,255,255,0.72)'; x.fillText(label, l + 32, t + 144);
  });

  /* top searches, or the bestie, or the emoji */
  let y = 790 + Math.ceil(tiles.length / 2) * (th + 24) + 40;
  const list = S.topSearches.length ? { title: 'TOP SEARCHES', items: S.topSearches.slice(0, 3).map(s => s.label) }
    : S.chats.length ? { title: 'TOP CHATS', items: S.chats.slice(0, 3).map(c => '@' + c.name) } : null;
  if (list && y < H - 330) {
    x.font = `800 32px ${R}`; x.fillStyle = 'rgba(255,255,255,0.75)'; x.fillText(list.title, 80, y);
    list.items.forEach((s, i) => {
      y += 72;
      x.font = `900 48px ${A}`; x.fillStyle = i ? 'rgba(255,255,255,0.5)' : '#3ff0ff'; x.fillText(String(i + 1), 80, y);
      x.fillStyle = '#fff';
      let txt = s;
      x.font = `800 48px ${R}`;
      while (x.measureText(txt).width > W - 250 && txt.length > 3) txt = txt.slice(0, -2);
      if (txt !== s) txt = txt.trimEnd() + '…';
      x.fillText(txt, 150, y);
    });
  }

  x.font = `700 30px ${R}`; x.fillStyle = 'rgba(255,255,255,0.6)';
  x.fillText('ruytha.dev/ttwrapped', 80, H - 90);
  x.textAlign = 'right'; x.fillText('unofficial', W - 80, H - 90);
  return c;
}

/* ---------------- the player ---------------- */

const home = $('#home'), player = $('#player'), slidesEl = $('#slides'), bars = $('#bars');
const DURATION = 6500;
let state = null;

function countUp(root) {
  for (const el of root.querySelectorAll('[data-count]')) {
    const to = +el.dataset.count;
    if (reduced || to < 2) { el.textContent = fmt(to); continue; }
    const t0 = performance.now(), dur = 1300;
    const step = now => {
      const k = Math.min(1, (now - t0) / dur);
      el.textContent = fmt(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

/* shrink a big headline until its longest word fits on the slide */
function fitBig(root) {
  for (const el of root.querySelectorAll('.big')) {
    let size = parseFloat(getComputedStyle(el).fontSize);
    const min = size * 0.35;
    while (el.scrollWidth > el.clientWidth + 1 && size > min) { size *= 0.92; el.style.fontSize = `${size}px`; }
    if (el.scrollWidth > el.clientWidth + 1) el.style.overflowWrap = 'anywhere';
  }
}

function show(i) {
  const st = state;
  st.i = Math.max(0, Math.min(st.slides.length - 1, i));
  st.elapsed = 0;
  st.last = performance.now();
  const s = st.slides[st.i];
  slidesEl.innerHTML = `<section class="slide ${s.theme} ${s.cls}" aria-label="Slide ${st.i + 1} of ${st.slides.length}">${s.html}</section>`;
  const el = slidesEl.firstElementChild;
  for (const c of el.querySelectorAll('[data-count]')) c.textContent = fmt(+c.dataset.count);
  fitBig(el);
  countUp(el);
  if (s.cls === 'final') renderFinal(el.querySelector('.final-slot'));
  [...bars.children].forEach((b, j) => { b.firstChild.style.width = j < st.i ? '100%' : '0%'; });
}

async function renderFinal(slot) {
  const canvas = state.card || (state.card = await drawCard(state.S));
  if (!slot.isConnected) return;
  const url = canvas.toDataURL('image/png');
  const file = `tiktok-wrapped-${state.S.year}.png`;
  slot.parentElement.innerHTML = `
    <img class="r" style="--i:0" src="${url}" alt="Your TikTok Wrapped summary card">
    <div class="actions r" style="--i:1">
      <a href="${url}" download="${file}">Save image</a>
      ${navigator.canShare ? '<button type="button" data-act="share">Share</button>' : ''}
      <button type="button" class="ghost" data-act="replay">Replay</button>
      <button type="button" class="ghost" data-act="close">New file</button>
    </div>`;
}

function tick(now) {
  const st = state;
  if (!st || player.hidden) return;
  if (!st.paused && st.i < st.slides.length - 1) {
    st.elapsed += now - st.last;
    if (st.elapsed >= DURATION) { show(st.i + 1); }
  }
  st.last = now;
  const bar = bars.children[st.i]?.firstChild;
  if (bar) bar.style.width = st.i === st.slides.length - 1 ? '100%' : `${Math.min(100, st.elapsed / DURATION * 100)}%`;
  st.raf = requestAnimationFrame(tick);
}

function setPaused(p) {
  if (!state) return;
  state.paused = p;
  $('#pauseBtn').textContent = p ? '▶' : '❚❚';
  $('#pauseBtn').setAttribute('aria-label', p ? 'Play' : 'Pause');
}

function play(store, year) {
  const years = yearsIn(store);
  const S = compute(store, year);
  cancelAnimationFrame(state?.raf);
  state = { store, S, years, slides: buildSlides(S, years), i: 0, paused: false, elapsed: 0, last: performance.now(), card: null };
  $('#storyYear').textContent = year === 'all' ? 'all time' : year;
  bars.innerHTML = state.slides.map(() => '<i><b></b></i>').join('');
  home.hidden = true;
  player.hidden = false;
  document.body.style.overflow = 'hidden';
  setPaused(false);
  show(0);
  state.raf = requestAnimationFrame(tick);
  $('#nextBtn').focus({ preventScroll: true });
}

function close() {
  cancelAnimationFrame(state?.raf);
  player.hidden = true;
  home.hidden = false;
  document.body.style.overflow = '';
  slidesEl.innerHTML = '';
}

/* tap the left third to go back, anywhere else to go forward; hold to pause */
const interactive = e => e.target.closest('a, button, [data-act], [data-year]');
let holdTimer = 0, held = false;
slidesEl.addEventListener('pointerdown', e => {
  if (interactive(e)) return;
  held = false;
  holdTimer = setTimeout(() => { held = true; setPaused(true); }, 220);
});
const release = () => { clearTimeout(holdTimer); if (held) setPaused(false); };
slidesEl.addEventListener('pointerup', release);
slidesEl.addEventListener('pointercancel', release);
slidesEl.addEventListener('pointerleave', release);
$('#prevBtn').addEventListener('click', () => show(state.i - 1));
$('#nextBtn').addEventListener('click', () => show(state.i + 1));
$('#pauseBtn').addEventListener('click', () => setPaused(!state.paused));
$('#closeBtn').addEventListener('click', close);
slidesEl.addEventListener('click', async e => {
  if (!interactive(e)) {
    if (held) { held = false; return; }
    const r = slidesEl.getBoundingClientRect();
    show(state.i + (e.clientX - r.left < r.width * 0.3 ? -1 : 1));
    return;
  }
  const yb = e.target.closest('[data-year]');
  if (yb) { const y = yb.dataset.year; play(state.store, y === 'all' ? 'all' : +y); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'replay') play(state.store, state.S.year);
  if (act === 'close') close();
  if (act === 'share') {
    const blob = await new Promise(r => state.card.toBlob(r, 'image/png'));
    const file = new File([blob], `tiktok-wrapped-${state.S.year}.png`, { type: 'image/png' });
    const data = { files: [file], title: 'My TikTok Wrapped', text: 'My TikTok Wrapped · ruytha.dev/ttwrapped' };
    if (navigator.canShare(data)) navigator.share(data).catch(() => {});
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); }
  }
});
document.addEventListener('keydown', e => {
  if (player.hidden || !state) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); show(state.i + 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); show(state.i - 1); }
  else if (e.key === ' ' && !e.target.closest('a, [data-act], [data-year]')) { e.preventDefault(); setPaused(!state.paused); }
  else if (e.key === 'Escape') close();
});
document.addEventListener('visibilitychange', () => { if (state) state.last = performance.now(); });

/* ---------------- the upload screen ---------------- */

const drop = $('#drop'), input = $('#file'), status = $('#status');
const say = (msg, err = false) => { status.textContent = msg; status.classList.toggle('err', err); };

async function handle(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  drop.classList.add('busy');
  say('Unwrapping…');
  try {
    const store = await readFiles(files);
    const total = ['watch', 'like', 'search', 'comment', 'share', 'save', 'dm', 'post', 'follow'].reduce((a, k) => a + store[k].length, 0);
    if (!total) throw new Error("Couldn't find any activity in that. Make sure it's the export from TikTok's Download your data (JSON or TXT).");
    const years = yearsIn(store);
    const now = new Date().getFullYear();
    const year = years.includes(now) ? now : (years[0] ?? 'all');
    say('');
    play(store, year);
  } catch (err) {
    console.error(err);
    say(err.message || 'Something went wrong reading that file.', true);
  } finally {
    drop.classList.remove('busy');
    input.value = '';
  }
}

input.addEventListener('change', () => handle(input.files));
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', e => handle(e.dataTransfer.files));
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); if (!player.hidden) return; handle(e.dataTransfer.files); });

/* ---------------- demo data (shaped like a real export, so it goes through the same reader) ---------------- */

function demoExport() {
  let seed = 20261209;
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const pad = n => String(n).padStart(2, '0');
  const stamp = t => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
  const vid = () => `https://www.tiktokv.com/share/video/7${String(Math.floor(rnd() * 1e17)).padStart(18, '0')}/`;
  const year = new Date().getFullYear();
  const start = new Date(year, 0, 1).getTime(), end = Math.min(Date.now(), new Date(year, 11, 31).getTime());
  const hourW = [9, 7, 5, 3, 1, 0.5, 0.5, 1.5, 2, 2, 2, 2.5, 4, 3, 3, 4, 5, 5, 5, 6, 7, 8, 10, 11];
  const hourSum = hourW.reduce((a, b) => a + b, 0);
  const pickHour = () => { let r = rnd() * hourSum; for (let h = 0; h < 24; h++) { r -= hourW[h]; if (r <= 0) return h; } return 23; };
  const rewatch = vid();
  const friends = ['bestie.bea', 'jaydenvlogs', 'mila.mp4', 'noodle_kai', 'sophsoph'];
  const searchTerms = ['wicked tickets', 'easy pasta recipes', 'how to fix sleep schedule', 'cat videos', 'gym split for beginners', 'labubu', 'outfit ideas', 'wicked tickets', 'is it cake', 'room makeover', 'wicked tickets', 'learn japanese', 'cat videos', 'skincare routine', 'labubu'];
  const comments = ['😭😭😭', 'NOT THIS 💀', 'the way i screamed', 'this is so me 😂', 'tutorial pls 🙏', 'obsessed ❤️', 'why is this so accurate 😭', 'part 2??', '💀💀', 'ate and left no crumbs 🔥', 'cutest thing ever 🥹'];
  const methods = ['chat_merge', 'chat_merge', 'chat_merge', 'copy', 'instagram', 'download'];
  const watch = [], likes = [], favs = [], shares = [], comms = [], searches = [], logins = [];
  for (let day = start; day < end; day += DAY) {
    const m = new Date(day).getMonth();
    if (rnd() < 0.06) continue;
    const sessions = 1 + Math.floor(rnd() * (m === 6 || m === 11 ? 5 : 3.4));
    logins.push({ Date: stamp(day + 9 * 36e5), DeviceModel: 'iPhone15,2', DeviceSystem: 'iOS' });
    for (let s = 0; s < sessions; s++) {
      let t = day + pickHour() * 36e5 + rnd() * 36e5;
      const n = Math.floor(6 + rnd() * rnd() * 140);
      for (let k = 0; k < n; k++) {
        t += (6 + rnd() * rnd() * 70) * 1000;
        const link = rnd() < 0.0004 ? rewatch : vid();
        watch.push({ Date: stamp(t), Link: link });
        if (rnd() < 0.09) likes.push({ date: stamp(t + 3000), link });
        if (rnd() < 0.009) favs.push({ Date: stamp(t + 4000), Link: link });
        if (rnd() < 0.013) shares.push({ Date: stamp(t + 5000), SharedContent: 'video', Link: link, Method: pick(methods) });
        if (rnd() < 0.004) comms.push({ date: stamp(t + 6000), comment: pick(comments), photo: 'N/A', url: '' });
      }
      if (rnd() < 0.35) searches.push({ Date: stamp(t + 1000), SearchTerm: pick(searchTerms) });
    }
  }
  const chats = {};
  friends.forEach((f, i) => {
    const list = [];
    const n = Math.floor(900 / (i + 1) + rnd() * 80);
    for (let k = 0; k < n; k++) {
      const t = start + rnd() * (end - start);
      const mine = rnd() < 0.55;
      list.push({ Date: stamp(t), From: mine ? 'you.but.online' : f, Content: mine ? pick(['LMAOO', 'this is literally you', '😭😭', 'WATCH THIS', 'no way']) : pick(['STOPPP', 'why is this us', '💀', 'sending this to everyone', 'ok but same']) });
    }
    chats[`Chat History with ${f}:`] = list;
  });
  const follows = Array.from({ length: 74 }, () => ({ Date: stamp(start + rnd() * (end - start)), UserName: 'acct' + Math.floor(rnd() * 1e6) }));
  const fans = Array.from({ length: 31 }, () => ({ Date: stamp(start + rnd() * (end - start)), UserName: 'fan' + Math.floor(rnd() * 1e6) }));
  const posts = Array.from({ length: 7 }, () => ({ Date: stamp(start + rnd() * (end - start)), Link: vid(), Likes: String(Math.floor(rnd() * rnd() * 2400)) }));
  return {
    Profile: { 'Profile Info': { ProfileMap: { userName: 'you.but.online', bioDescription: 'demo account' } } },
    'Your Activity': {
      'Watch History': { VideoList: watch },
      Searches: { SearchList: searches },
      'Share History': { ShareHistoryList: shares },
      Following: { Following: follows },
      Follower: { FansList: fans },
      'Login History': { LoginHistoryList: logins }
    },
    'Likes and Favorites': {
      'Like List': { ItemFavoriteList: likes },
      'Favorite Videos': { FavoriteVideoList: favs },
      'Favorite Sounds': { FavoriteSoundList: favs.slice(0, 12) }
    },
    Comment: { Comments: { CommentsList: comms } },
    'Direct Message': { 'Direct Messages': { ChatHistory: chats } },
    Post: { Posts: { VideoList: posts } }
  };
}

$('#demo').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(demoExport())], { type: 'application/json' });
  handle([new File([blob], 'user_data_tiktok.json', { type: 'application/json' })]);
});

/* for testing in the console: wrapped.handle([...files]) */
window.wrapped = { handle, readFiles, compute };
})();
