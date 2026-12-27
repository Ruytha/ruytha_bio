/* My profile picture as a little 3D scene (first screen of / and /ja).
   Three small files in assets/img make it: pfp3d-me.webp (me, cut out), pfp3d-bg.webp (the trees
   and road behind) and pfp3d-depth.png (how near each part is: red = me, green = background).
   Both pictures are bent into relief and seen through the ring like a window, so my head and elbow
   lean out of it. Follows the mouse, drag to spin, click to boop. Petals drift through (snow at
   Christmas, hearts in femboy mode) and the light takes the album colours.
   Without WebGL2, or if anything fails to load, the normal picture simply stays. */
(function () {
  'use strict';
  const me = document.querySelector('.hero .me');
  if (!me || !window.WebGL2RenderingContext) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;

  const W = 1268, H = 1241, CX = 600, CY = 800, R = 490;   // the ring, in pixels of the original picture
  const DIST = 4.4, VIEW = 1.65;                            // camera distance; half the canvas, in ring radii
  const HAT = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='480' height='400' viewBox='0 0 120 100'%3E%3Cpath d='M14 76C22 30 62 6 102 14c-12 12-6 30 6 52z' fill='%23e63946'/%3E%3Cpath d='M8 68q52 24 104-4l5 20q-56 30-114 4z' fill='%23fff'/%3E%3Ccircle cx='103' cy='14' r='12' fill='%23fff'/%3E%3C/svg%3E";

  const HEAD = `#version 300 es
precision highp float;`;
  // every point sits on the line from the camera through its pixel, so straight on it looks exactly like the picture
  const VERT = HEAD + `
layout(location=0) in vec3 pos; layout(location=1) in vec2 uv; layout(location=2) in vec3 nor;
uniform mat3 rot; uniform float pop, size; out vec3 P, N; out vec2 T;
void main(){
  P = pos; if (P.z > 0.0) P.z *= pop;
  N = nor; T = uv; vec3 q = rot * P * size;
  gl_Position = vec4(q.xy * ${DIST.toFixed(1)} / ${VIEW.toFixed(1)}, -q.z * 1.2, ${DIST.toFixed(1)} - q.z);
}`;
  // anything behind the ring only shows through the hole; `edge` is how far from the middle of the hole we look
  const HOLE = `
in vec3 P, N; in vec2 T; out vec4 o; uniform vec3 eye, c1, c2; uniform mat3 rot;
float hole(){ vec3 q = eye + (P - eye) * (eye.z / (eye.z - P.z)); return length(q.xy); }`;
  const FRAG = {
    bg: HEAD + HOLE + `
uniform sampler2D tex;
void main(){
  float edge = hole(); if (edge > 1.01) discard;
  vec2 t = abs(mod(T + 1.0, 2.0) - 1.0);
  vec3 c = texture(tex, t).rgb;
  c = pow(c, vec3(0.86)) * mix(1.3, 0.62, smoothstep(0.72, 1.02, edge));
  o = vec4(c + mix(c1, c2, T.x) * 0.05, 1.0);
}`,
    me: HEAD + HOLE + `
uniform sampler2D tex;
void main(){
  if (P.z < 0.02 && hole() > 1.01) discard;
  vec4 c = texture(tex, T); if (c.a < 0.01) discard;
  vec3 n = normalize(rot * N);
  float left = 1.0 - textureLod(tex, T + vec2(-0.012, -0.012), 3.0).a, right = 1.0 - textureLod(tex, T + vec2(0.014, -0.006), 3.0).a;
  vec3 light = c1 * left * 0.36 + c2 * right * 0.3 + mix(c2, c1, n.x * 0.5 + 0.5) * pow(1.0 - max(n.z, 0.0), 2.0) * 0.16;
  c.rgb = c.rgb * (0.97 + 0.16 * dot(n, normalize(vec3(-0.35, 0.5, 0.35)))) + light * c.a;
  o = c;
}`,
    ring: HEAD + HOLE + `
uniform sampler2D tex;
void main(){
  vec3 n = normalize(rot * N);
  float a = atan(P.y, P.x);
  vec3 tint = mix(c1, c2, 0.5 + 0.5 * sin(a - 0.8));
  float up = 0.5 + 0.5 * dot(n, normalize(vec3(-0.4, 0.8, 0.5)));
  vec3 c = mix(tint * 0.62, mix(vec3(1.0), tint, 0.22), smoothstep(0.1, 0.8, up));
  c += pow(max(dot(n, normalize(vec3(-0.3, 0.55, 0.85))), 0.0), 40.0) * 0.6;
  float shade = textureLod(tex, T + vec2(0.012, -0.03), 4.5).a
    * max(smoothstep(0.2, -0.2, P.x), smoothstep(0.25, 0.5, P.y));   // only where I'm in front of it
  o = vec4(c * (1.0 - 0.55 * shade), 1.0);
}`,
    bit: HEAD + HOLE + `
uniform vec3 tint; uniform float fade, blur; uniform int kind;
void main(){
  if (P.z < 0.0 && hole() > 1.0) discard;
  vec2 p = T * 2.0 - 1.0; float d, s = 1.0;
  if (kind == 1) d = length(p) - 0.62;
  else if (kind == 2) { vec2 h = vec2(abs(p.x), p.y + 0.18) * 1.15; float k = h.y - sqrt(h.x) * 0.62; d = sqrt(h.x * h.x + k * k) - 0.62; }
  else { vec2 h = vec2(p.x * (1.55 + 0.5 * p.y), p.y); d = length(h) - 0.86; d = max(d, 0.2 - length(vec2(p.x * 1.4, p.y - 0.92))); s = 0.84 + 0.16 * smoothstep(-0.8, 0.7, p.y); }
  float a = (1.0 - smoothstep(-0.06 - blur, 0.03 + blur * 0.5, d)) * fade;
  if (a < 0.005) discard;
  o = vec4(tint * s, 1.0) * a;
}`,
    hat: HEAD + HOLE + `
uniform sampler2D tex;
void main(){
  vec4 c = texture(tex, T); if (c.a < 0.01) discard;
  c.rgb *= 0.8 + 0.28 * smoothstep(1.0, 0.1, T.y) - 0.12 * smoothstep(0.55, 1.0, T.x);
  o = c;
}`
  };

  let gl, canvas, prog = {}, mesh = {}, tex = {};
  const frame = { w: 0 };

  function image(src) {
    return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
  }
  function program(fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  function texture(source) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // a (cols+1) x (rows+1) sheet; at(u, v) gives [x, y, z, texture u, texture v]
  function sheet(cols, rows, at) {
    const n = (cols + 1) * (rows + 1), v = new Float32Array(n * 8), idx = [];
    for (let j = 0, k = 0; j <= rows; j++) for (let i = 0; i <= cols; i++, k += 8) v.set(at(i / cols, j / rows), k);
    const row = cols + 1, get = (i, j, c) => v[(Math.min(rows, Math.max(0, j)) * row + Math.min(cols, Math.max(0, i))) * 8 + c];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const a = [0, 1, 2].map((c) => get(i + 1, j, c) - get(i - 1, j, c)), b = [0, 1, 2].map((c) => get(i, j - 1, c) - get(i, j + 1, c));
      const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0], l = Math.hypot(x, y, z) || 1;
      v.set([x / l, y / l, z / l], (j * row + i) * 8 + 5);
      if (i < cols && j < rows) { const p = j * row + i; idx.push(p, p + row, p + 1, p + 1, p + row, p + row + 1); }
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    [[0, 3, 0], [1, 2, 12], [2, 3, 20]].forEach(([l, s, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, 32, o); });
    gl.bindVertexArray(null);
    return { vao, n: idx.length };
  }
  const onRay = (px, py, z) => { const k = (DIST - z) / DIST; return [(px - CX) / R * k, (CY - py) / R * k, z]; };

  function build(depth, meImg, bgImg, hatImg, earImg) {
    const c = document.createElement('canvas'); c.width = depth.width; c.height = depth.height;
    const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(depth, 0, 0);
    const D = cx.getImageData(0, 0, c.width, c.height).data, n = c.width - 1;
    const near = (u, v, ch) => {
      u = Math.min(1, Math.max(0, u)) * n; v = Math.min(1, Math.max(0, v)) * n;
      const x = Math.min(n - 1, u | 0), y = Math.min(n - 1, v | 0), fx = u - x, fy = v - y, g = (a, b) => D[(b * (n + 1) + a) * 4 + ch] / 255;
      return (g(x, y) * (1 - fx) + g(x + 1, y) * fx) * (1 - fy) + (g(x, y + 1) * (1 - fx) + g(x + 1, y + 1) * fx) * fy;
    };
    mesh.me = sheet(128, 128, (u, v) => [...onRay(u * W, v * H, near(u, v, 0) * 1.3 - 0.6), u, v]);
    // wider than the picture (it mirrors past the edges), so turning never shows the end of it
    mesh.bg = sheet(96, 96, (a, b) => { const u = a * 1.9 - 0.45, v = b * 1.9 - 0.45; return [...onRay(u * W, v * H, near(u, v, 1) * 1.8 - 1.8), u, v]; });
    mesh.ring = sheet(160, 18, (u, v) => {
      const a = u * Math.PI * 2, t = -v * Math.PI * 2, r = 1.015 + Math.cos(t) * 0.034, x = Math.cos(a) * r, y = Math.sin(a) * r;
      return [x, y, Math.sin(t) * 0.034, (x * R + CX) / W, (CY - y * R) / H];
    });
    mesh.ears = sheet(24, 24, (u, v) => [...onRay(u * W, v * H, 0.1), u, v]);   // cat ears for femboy mode, drawn on the same picture area
    mesh.bit = sheet(1, 1, (u, v) => [u * 2 - 1, v * 2 - 1, 0, u, v]);
    const ca = Math.cos(-0.62), sa = Math.sin(-0.62);
    mesh.hat = sheet(16, 16, (u, v) => {
      const x = (u - 0.5) * 350, y = (v - 0.5) * 292, bulge = Math.sin(u * Math.PI) * 0.1;
      return [...onRay(340 + x * ca - y * sa, 276 + x * sa + y * ca, 0.2 + v * 0.18 + bulge), u, v];
    });
    tex.me = texture(meImg); tex.bg = texture(bgImg);
    const h = document.createElement('canvas'); h.width = 480; h.height = 400; h.getContext('2d').drawImage(hatImg, 0, 0, 480, 400); tex.hat = texture(h);
    const e = document.createElement('canvas'); e.width = e.height = 1024; e.getContext('2d').drawImage(earImg, 0, 0, 1024, 1024); tex.ears = texture(e);
    for (const k in FRAG) prog[k] = program(FRAG[k]);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  }

  /* ---------- colours, read from the page so album art, femboy mode and Christmas all carry over ---------- */
  const dot = document.createElement('canvas').getContext('2d');
  function css(name, back) {
    dot.fillStyle = back; dot.fillStyle = getComputedStyle(root).getPropertyValue(name).trim() || back;
    const m = /^#(..)(..)(..)$/.exec(dot.fillStyle);
    return m ? m.slice(1).map((x) => parseInt(x, 16) / 255) : (dot.fillStyle.match(/[\d.]+/g) || [255, 255, 255]).slice(0, 3).map((x) => x / 255);
  }
  const look = { c1: null, c2: null, t1: null, t2: null, kind: 0, tint: null, at: -1e9 };
  function readLook(now) {
    if (now - look.at < 400) return;
    look.at = now; look.t1 = css('--np1', '#ffb3d9'); look.t2 = css('--np2', '#a8d8ff');
    look.kind = root.classList.contains('xmas') ? 1 : root.classList.contains('femboy') ? 2 : 0;
    look.tint = look.kind === 1 ? [1, 1, 1] : look.kind === 2 ? [1, 0.56, 0.78] : [1, 0.76, 0.87];
    if (!look.c1) { look.c1 = look.t1.slice(); look.c2 = look.t2.slice(); }
  }

  /* ---------- petals ---------- */
  const rnd = (a, b) => a + Math.random() * (b - a);
  const bits = [];
  function newBit(b, anywhere) {
    b.x = rnd(-1.5, 1.2); b.y = anywhere ? rnd(-1.4, 1.4) : 1.5; b.z = rnd(-0.8, 1.05);
    b.s = rnd(0.032, 0.06); b.vx = rnd(0.03, 0.13); b.vy = -rnd(0.1, 0.24); b.vz = 0; b.a = rnd(0, 6.3); b.b = rnd(0, 6.3); b.wa = rnd(-1.1, 1.1); b.wb = rnd(0.5, 1.7); b.life = null;
    return b;
  }
  function burst() {
    for (let i = 0; i < 14; i++) {
      const a = rnd(0, 6.3), b = newBit({}, true), v = rnd(0.7, 1.7);
      Object.assign(b, { x: Math.cos(a) * 0.5 - 0.1, y: Math.sin(a) * 0.5 + 0.3, z: rnd(0.55, 0.8), vx: Math.cos(a) * v, vy: Math.sin(a) * v + 0.5, vz: rnd(0, 0.5), life: 1.5 });
      bits.push(b);
    }
  }

  /* ---------- movement: springs, so it swings and settles ---------- */
  const spring = (x, k, c) => ({ x, v: 0, to: 0, k, c });
  const yaw = spring(-1.15, 60, 9), pitch = spring(0.2, 60, 9), pop = spring(0, 170, 9);
  const aim = { x: 0, y: 0 }, drag = { on: false, x: 0, y: 0, dx: 0, dy: 0, moved: 0 };
  const soft = (v, max) => max * Math.tanh(v / max);
  function step(s, dt) { s.v += ((s.to - s.x) * s.k - s.v * s.c) * dt; s.x += s.v * dt; }

  function mat(y, x) {   // turn left/right, then up/down; column by column
    const a = Math.cos(y), b = Math.sin(y), c = Math.cos(x), d = Math.sin(x);
    return [a, d * b, -c * b, 0, c, d, b, -d * a, c * a];
  }
  function use(name, rot, size) {
    const { p, u } = prog[name]; gl.useProgram(p);
    gl.uniformMatrix3fv(u.rot, false, rot); gl.uniform1f(u.size, size); gl.uniform1f(u.pop, 1 + pop.x);
    if (u.eye) gl.uniform3f(u.eye, rot[2] * DIST / size, rot[5] * DIST / size, rot[8] * DIST / size);
    if (u.c1) gl.uniform3fv(u.c1, look.c1); if (u.c2) gl.uniform3fv(u.c2, look.c2);
    return u;
  }
  function put(m, t) {
    if (t) gl.bindTexture(gl.TEXTURE_2D, t);
    gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
  }

  function resize() {
    const px = Math.min(1400, Math.round(me.clientWidth * VIEW * Math.min(2, devicePixelRatio || 1)));
    if (px && px !== frame.w) { frame.w = canvas.width = canvas.height = px; gl.viewport(0, 0, px, px); }
  }

  function draw(now, dt) {
    readLook(now); resize();
    for (let i = 0; i < 3; i++) { look.c1[i] += (look.t1[i] - look.c1[i]) * Math.min(1, dt * 2); look.c2[i] += (look.t2[i] - look.c2[i]) * Math.min(1, dt * 2); }
    const t = now / 1000, idle = still.matches ? 0 : 1;
    yaw.to = drag.on ? soft(drag.dx * 0.0085, 0.8) : aim.x * 0.36 + Math.sin(t * 0.7) * 0.09 * idle;
    pitch.to = drag.on ? soft(drag.dy * 0.0085, 0.5) : aim.y * 0.22 + Math.sin(t * 0.93 + 1) * 0.05 * idle;
    if (still.matches && !drag.on) { yaw.x = yaw.to; pitch.x = pitch.to; yaw.v = pitch.v = pop.x = pop.v = 0; }
    else for (let s = 0; s < 4; s++) { step(yaw, dt / 4); step(pitch, dt / 4); step(pop, dt / 4); }

    const rot = mat(yaw.x, pitch.x), size = 1 + pop.x * 0.07;
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    use('bg', rot, size); put(mesh.bg, tex.bg);
    use('ring', rot, size); put(mesh.ring, tex.me);
    if (look.kind === 2) { gl.disable(gl.DEPTH_TEST); use('hat', rot, size); put(mesh.ears, tex.ears); gl.enable(gl.DEPTH_TEST); }   // before me, so the hair covers where they start
    use('me', rot, size); put(mesh.me, tex.me);
    if (look.kind === 1) { gl.disable(gl.DEPTH_TEST); use('hat', rot, size); put(mesh.hat, tex.hat); gl.enable(gl.DEPTH_TEST); }
    if (idle) drawBits(rot, size, t, dt);
  }

  // petals live in the same space as me: each one is a small tilted square, moved on the processor
  const quad = new Float32Array(32);
  function drawBits(rot, size, t, dt) {
    const u = use('bit', rot, size); gl.uniform1f(u.pop, 1);
    gl.uniform3fv(u.tint, look.tint); gl.uniform1i(u.kind, look.kind);
    gl.depthMask(false); gl.bindVertexArray(bitVao.vao); gl.bindBuffer(gl.ARRAY_BUFFER, bitVao.buf);
    bits.sort((a, b) => a.z - b.z);
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      if (b.life !== null) { b.life -= dt; b.vx *= 1 - 1.6 * dt; b.vy = b.vy * (1 - 1.6 * dt) - 0.9 * dt; if (b.life <= 0) { bits.splice(i, 1); continue; } }
      b.x += (b.vx + Math.sin(t * 1.3 + b.b) * 0.06) * dt; b.y += b.vy * dt; b.z += b.vz * dt; b.a += b.wa * dt; b.b += b.wb * dt;
      if (b.life === null && (b.y < -1.5 || b.x > 1.6)) newBit(b, false);
    }
    for (const b of bits) {
      const ca = Math.cos(b.a), sa = Math.sin(b.a), flip = look.kind === 1 ? 1 : 0.35 + 0.65 * Math.abs(Math.cos(b.b)), lean = look.kind === 1 ? 0 : Math.sin(b.b) * 0.6;
      for (let k = 0; k < 4; k++) {
        const lx = (k & 1 ? 1 : -1) * b.s * flip, ly = (k & 2 ? 1 : -1) * b.s;
        quad.set([b.x + lx * ca - ly * sa, b.y + lx * sa + ly * ca, b.z + lx * lean, k & 1, k >> 1, 0, 0, 1], k * 8);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, quad);
      const far = 1 - Math.min(1, Math.max(0, (Math.hypot(b.x, b.y) * (1 + b.z * 0.25) - 1.05) / 0.35));
      gl.uniform1f(u.fade, far * (b.life === null ? 0.92 : Math.min(1, b.life * 2)));
      gl.uniform1f(u.blur, Math.min(0.45, Math.max(0, b.z - 0.5) * 0.7 + Math.max(0, -b.z - 0.2) * 0.4));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.depthMask(true); gl.bindVertexArray(null);
  }
  let bitVao;
  function bitBuffer() {
    const vao = gl.createVertexArray(), buf = gl.createBuffer(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, quad.byteLength, gl.DYNAMIC_DRAW);
    [[0, 3, 0], [1, 2, 12], [2, 3, 20]].forEach(([l, s, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, 32, o); });
    gl.bindVertexArray(null); return { vao, buf };
  }

  /* ---------- the loop: only while it's on screen ---------- */
  let raf = 0, last = 0, seen = true, dead = false;
  function tick(now) {
    raf = 0; const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
    draw(now, dt); wake();
  }
  function wake() { if (!raf && seen && !dead && !document.hidden) raf = requestAnimationFrame(tick); }

  function listen() {
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
      addEventListener('pointermove', (e) => {
        if (still.matches || !seen) return;
        const r = me.getBoundingClientRect();
        aim.x = soft((e.clientX - r.left - r.width / 2) / (innerWidth * 0.4), 1); aim.y = soft((e.clientY - r.top - r.height / 2) / (innerHeight * 0.45), 1);
      }, { passive: true });
      root.addEventListener('pointerleave', () => { aim.x = aim.y = 0; });
    }
    me.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      Object.assign(drag, { on: true, x: e.clientX, y: e.clientY, dx: yaw.x / 0.0085, dy: pitch.x / 0.0085, moved: 0 });
      try { me.setPointerCapture(e.pointerId); } catch (err) {}
      me.classList.add('held');
    });
    me.addEventListener('pointermove', (e) => {
      if (!drag.on) return;
      drag.dx += e.clientX - drag.x; drag.dy += e.clientY - drag.y; drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const drop = (e) => {
      if (!drag.on) return;
      drag.on = false; me.classList.remove('held');
      if (e.type === 'pointerup' && drag.moved < 6 && !still.matches) { pop.v += 9; pitch.v -= 1.6; burst(); }
    };
    me.addEventListener('pointerup', drop); me.addEventListener('pointercancel', drop);
    me.addEventListener('dragstart', (e) => e.preventDefault());
    document.addEventListener('visibilitychange', () => { last = 0; wake(); });
    new IntersectionObserver((en) => { seen = en[en.length - 1].isIntersecting; last = 0; wake(); }).observe(me);
  }

  function start() {
    const dir = '/assets/img/pfp3d-';
    Promise.all([image(dir + 'depth.png'), image(dir + 'me.webp'), image(dir + 'bg.webp'), image(HAT), image('/assets/img/fem-ears.svg')]).then((all) => {
      canvas = document.createElement('canvas'); canvas.className = 'me-3d'; canvas.setAttribute('aria-hidden', 'true');
      gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true });
      if (!gl || gl.isContextLost()) return;
      build(...all); bitVao = bitBuffer();
      const n = innerWidth < 700 ? 9 : 16;
      for (let i = 0; i < n; i++) bits.push(newBit({}, true));
      canvas.addEventListener('webglcontextlost', () => { dead = true; me.classList.remove('d3'); canvas.remove(); });
      me.querySelector('img').after(canvas);
      listen(); draw(performance.now(), 0.001); me.classList.add('d3'); wake();
    }).catch((e) => { if (window.console) console.warn('3D picture off:', e); });
  }
  if (document.readyState === 'complete') start(); else addEventListener('load', start);
})();
