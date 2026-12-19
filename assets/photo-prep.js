/* Gets a photo ready for the gallery, all in the browser (used by the admin's Photos tab).
   PhotoPrep.prepare(file) resolves {
     large, thumb   JPEG blobs, at most 3200 px and 900 px on the long edge
     w, h           the large copy's size
     color          the photo's average colour, shown while it loads
     exif           { camera, lens, f, s, iso, mm }, whichever the file has
     taken          when it was taken (ISO string), or null
   }
   Drawing the photo onto a canvas and saving it again throws away every bit of EXIF data,
   GPS location included. Only the camera details above are read, and location is never read. */
(function () {
  'use strict';
  const LARGE = 3200, THUMB = 900;

  // ---------- EXIF (JPEG only; phones convert HEIC to JPEG when uploading from the photo library) ----------
  function readExif(buf) {
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o + 10 < v.byteLength) {
      const marker = v.getUint16(o);
      if ((marker & 0xFF00) !== 0xFF00) return null;
      const len = v.getUint16(o + 2);
      if (marker === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) return readTiff(v, o + 10);
      if (marker === 0xFFDA) return null;   // image data starts: no EXIF
      o += 2 + len;
    }
    return null;
  }

  function readTiff(v, t) {
    const le = v.getUint16(t) === 0x4949;
    const u16 = (p) => v.getUint16(p, le), u32 = (p) => v.getUint32(p, le), s32 = (p) => v.getInt32(p, le);
    const out = {};
    function value(type, count, at) {
      if (type === 2) {   // text
        const start = count > 4 ? t + u32(at) : at;
        let s = '';
        for (let i = 0; i < count - 1 && start + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(start + i));
        return s.replace(/\0+$/, '').trim();
      }
      if (type === 3) return u16(at);
      if (type === 4) return u32(at);
      if (type === 5 || type === 10) {
        const p = t + u32(at), num = type === 5 ? u32(p) : s32(p), den = type === 5 ? u32(p + 4) : s32(p + 4);
        return den ? num / den : null;
      }
      return null;
    }
    function ifd(off, tags) {
      const n = u16(t + off);
      for (let i = 0; i < n; i++) {
        const e = t + off + 2 + i * 12, name = tags[u16(e)];
        if (name) out[name] = value(u16(e + 2), u32(e + 4), e + 8);
      }
    }
    // IFD0, then the Exif sub-IFD. The GPS sub-IFD (0x8825) is deliberately never opened.
    ifd(u32(t + 4), { 0x010F: 'make', 0x0110: 'model', 0x8769: 'exifAt' });
    if (out.exifAt) ifd(out.exifAt, { 0x829A: 'exposure', 0x829D: 'fnumber', 0x8827: 'iso', 0x9003: 'taken', 0x9011: 'offset', 0x920A: 'focal', 0xA405: 'focal35', 0xA434: 'lens' });
    return out;
  }

  function tidyMake(make) {
    const m = String(make || '').replace(/\b(corporation|corp\.?|co\.,? ?ltd\.?|imaging|electric|optical|company)\b/gi, '').replace(/[,.]+$/, '').trim();
    const rest = /^[A-Z0-9 -]+$/.test(m) && m.length > 3 ? m.slice(1).toLowerCase() : m.slice(1);   // SONY -> Sony, NIKON -> Nikon
    return m.charAt(0).toUpperCase() + rest;
  }

  function describe(raw) {
    if (!raw) return { exif: {}, taken: null };
    const make = tidyMake(raw.make), model = String(raw.model || '').trim();
    const exif = {};
    const named = /^(iphone|ipad|pixel|galaxy)/i.test(model) || (make && model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0]));
    if (model) exif.camera = make && !named ? `${make} ${model}` : model;
    else if (make) exif.camera = make;
    if (raw.lens && !(model && raw.lens.toLowerCase().startsWith(model.toLowerCase()))) exif.lens = raw.lens;   // phones repeat their own name here
    if (raw.fnumber) exif.f = 'f/' + (Math.round(raw.fnumber * 10) / 10);
    if (raw.exposure) exif.s = raw.exposure >= 1 ? (Math.round(raw.exposure * 10) / 10) + 's' : '1/' + Math.round(1 / raw.exposure) + 's';
    if (raw.iso) exif.iso = 'ISO ' + raw.iso;
    const phone = /^(iphone|ipad|pixel|galaxy|sm-)/i.test(model);
    if (phone && raw.focal35) exif.mm = raw.focal35 + 'mm';   // phones: the full-frame equivalent people know (24mm, not 7mm)
    else if (raw.focal) exif.mm = Math.round(raw.focal) + 'mm';
    let taken = null;
    const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.taken || '');
    if (m && m[1] !== '0000') {
      const off = /^[+-]\d{2}:\d{2}$/.test(raw.offset || '') ? raw.offset : '';
      const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${off}`);
      if (!Number.isNaN(d.getTime())) taken = d.toISOString();
    }
    return { exif, taken };
  }

  // ---------- decoding and resizing ----------
  async function decode(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* try an <img> instead (Safari opens HEIC this way) */ }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } catch (e) {
      const heic = /\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type);
      const raw = /\.(cr2|cr3|nef|arw|raf|orf|rw2|dng|raw)$/i.test(file.name);
      throw new Error(heic ? 'This browser can’t open HEIC photos. Upload from your phone’s photo library (it converts them), or use Safari.'
        : raw ? 'RAW files can’t be shown on the web. Export it as a JPEG first.'
        : 'This file couldn’t be opened as a photo.');
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }

  function fit(w, h, max) {
    const k = Math.min(1, max / Math.max(w, h));
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }

  function draw(src, w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);   // PNGs with see-through parts get a black background, not a broken one
    g.drawImage(src, 0, 0, w, h);
    return c;
  }

  // Halves the size step by step, which keeps small copies sharp instead of crunchy.
  function shrink(src, sw, sh, w, h) {
    let cur = src, cw = sw, ch = sh;
    while (cw / 2 > w && ch / 2 > h) { cw = Math.round(cw / 2); ch = Math.round(ch / 2); cur = draw(cur, cw, ch); }
    return draw(cur, w, h);
  }

  const toJpeg = (canvas, q) => new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser couldn’t save the resized photo.'))), 'image/jpeg', q));

  function average(canvas) {
    const g = draw(canvas, 1, 1).getContext('2d');
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
    return '#' + [r, gr, b].map((x) => x.toString(16).padStart(2, '0')).join('');
  }

  async function prepare(file) {
    if (file.size > 200 * 1024 * 1024) throw new Error('That file is over 200 MB.');
    let meta = { exif: {}, taken: null };
    try { meta = describe(readExif(await file.slice(0, 512 * 1024).arrayBuffer())); } catch (e) { /* no readable EXIF: fine */ }
    const src = await decode(file);
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const [w, h] = fit(sw, sh, LARGE), [tw, th] = fit(sw, sh, THUMB);
    const largeCanvas = shrink(src, sw, sh, w, h);
    const thumbCanvas = shrink(largeCanvas, w, h, tw, th);
    if (src.close) src.close();
    return {
      large: await toJpeg(largeCanvas, 0.88),
      thumb: await toJpeg(thumbCanvas, 0.8),
      w, h,
      color: average(thumbCanvas),
      exif: meta.exif,
      taken: meta.taken,
    };
  }

  window.PhotoPrep = { prepare, readExif, describe };
})();
