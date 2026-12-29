// Rebuilds lib/ncs-songs.json with yt-dlp (titles and ids only, nothing is downloaded):
//   node lib/ncs-update.mjs
// Not needed often: lib/ncs.js adds new uploads by itself from NCS's feed.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { parseTitle } = createRequire(import.meta.url)('./ncs.js');

const out = execFileSync('yt-dlp', ['--flat-playlist', '--no-warnings', '--encoding', 'utf-8', '--print', '%(.{id,duration,title})j',
  'https://www.youtube.com/@NoCopyrightSounds/videos'], { encoding: 'utf8', maxBuffer: 64e6 });
const songs = out.trim().split('\n').map((l) => JSON.parse(l))
  .filter((v) => v.duration >= 60 && v.duration <= 480)
  .map((v) => ({ id: v.id, ...parseTitle(v.title) })).filter((s) => s.title)
  .map((s) => [s.id, s.artist, s.title, s.genre]);
if (songs.length < 1000) throw new Error('Only ' + songs.length + ' songs found, so the old list was kept');
writeFileSync(new URL('./ncs-songs.json', import.meta.url), '[\n' + songs.map((s) => JSON.stringify(s)).join(',\n') + '\n]\n');
console.log(songs.length + ' songs saved');
