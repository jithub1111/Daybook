'use strict';
// Pictures and voice notes: pasting or picking pictures, recording voice notes, talking to type,
// showing them inside a note, and the picture viewer (window-size, full screen, zoom).
// app.js calls DaybookMedia(...) once and uses what it returns.
window.DaybookMedia = function (ctx) {
  const { api, el, toast, WEB, TOUCH } = ctx;
  const has = (k) => typeof window[k] !== 'undefined';

  // ---------- files ----------
  // A picture or recording as a blob: URL, fetched once (from Drive if this device doesn't have it).
  const urls = new Map();
  function attUrl(a) {
    if (!urls.has(a.id)) {
      urls.set(a.id, (async () => {
        let b = null;
        try { b = await api.att.get(a.id); } catch (_) {}
        if (!b) { urls.delete(a.id); return null; } // try again next time (for example after signing in)
        const blob = b instanceof Blob ? b : new Blob([b], { type: a.mime.split(';')[0] });
        return URL.createObjectURL(blob);
      })());
    }
    return urls.get(a.id);
  }
  async function saveAtt(blob, meta) {
    const bytes = WEB ? blob : new Uint8Array(await blob.arrayBuffer());
    return api.att.save(bytes, { ...meta, mime: meta.mime || blob.type });
  }

  // Copy a picture, full size, to paste into another program. Always as PNG, which they all take.
  const COPY_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M9 9h11v11H9zM15 9V4H4v11h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>';
  async function pngOf(a) {
    const u = await attUrl(a);
    if (!u) throw new Error('This picture isn’t on this device yet');
    const i = new Image(); i.src = u; await i.decode();
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
    c.getContext('2d').drawImage(i, 0, 0);
    return toBlob(c, 'image/png');
  }
  async function copyPicture(a) {
    try {
      // The promise goes in as it is: iPhones only allow copying right at the tap.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(a) })]);
      toast('Picture copied. Paste it anywhere.');
    } catch (_) { toast('That picture couldn’t be copied'); }
  }
  const canCopy = has('ClipboardItem') && !!(navigator.clipboard && navigator.clipboard.write);
  // Right-click on a picture: a one-line menu.
  function copyMenu(e, a) {
    e.preventDefault(); e.stopPropagation();
    closeCopyMenu();
    const m = el('div', 'copymenu'); m.setAttribute('role', 'menu');
    const b = el('button', 'colmenu-item', 'Copy picture'); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => { closeCopyMenu(); copyPicture(a); });
    m.append(b); document.body.append(m);
    m.style.left = Math.max(4, Math.min(e.clientX, innerWidth - m.offsetWidth - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(e.clientY, innerHeight - m.offsetHeight - 4)) + 'px';
    b.focus();
  }
  function closeCopyMenu() { const m = document.querySelector('.copymenu'); if (m) m.remove(); return !!m; }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.copymenu')) closeCopyMenu(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && closeCopyMenu()) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  addEventListener('wheel', closeCopyMenu, { capture: true, passive: true });

  // Pictures are kept at most 2560 pixels on the long side; small ones are kept as they are.
  const MAX_SIDE = 2560, KEEP_BYTES = 1.5 * 1024 * 1024;
  const toBlob = (c, type, q) => new Promise((res) => c.toBlob(res, type, q));
  async function decode(file) {
    if (has('createImageBitmap')) { try { return await createImageBitmap(file); } catch (_) {} }
    return new Promise((res, rej) => {
      const u = URL.createObjectURL(file), i = new Image();
      i.onload = () => { res(i); setTimeout(() => URL.revokeObjectURL(u), 1000); };
      i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('That picture couldn’t be opened.')); };
      i.src = u;
    });
  }
  async function prepImage(file) {
    const bmp = await decode(file);
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new Error('That picture couldn’t be opened.');
    if (file.size <= KEEP_BYTES && Math.max(w, h) <= MAX_SIDE && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      return { blob: file, meta: { kind: 'image', mime: file.type, w, h } };
    }
    const s = Math.min(1, MAX_SIDE / Math.max(w, h)), cw = Math.round(w * s), ch = Math.round(h * s);
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, cw, ch);
    let blob = null;
    // Screenshots stay sharp PNGs when that's not too big; photos become JPEGs.
    if (file.type === 'image/png') { blob = await toBlob(c, 'image/png'); if (blob && blob.size > 3 * 1024 * 1024) blob = null; }
    if (!blob) {
      g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#ffffff'; g.fillRect(0, 0, cw, ch);
      blob = await toBlob(c, 'image/jpeg', 0.86);
    }
    return { blob, meta: { kind: 'image', mime: blob.type || 'image/jpeg', w: cw, h: ch } };
  }
  // Pictures from a paste, a drop or the picture button: saved, then handed to `done`.
  async function takePictures(files, done) {
    const imgs = [...files].filter((f) => f && /^image\//.test(f.type));
    if (!imgs.length) return false;
    const out = [];
    for (const f of imgs.slice(0, 12)) {
      try { const { blob, meta } = await prepImage(f); out.push(await saveAtt(blob, meta)); }
      catch (e) { toast(e.message || 'That picture couldn’t be added'); }
    }
    if (out.length) await done(out);
    return true;
  }
  const imagesIn = (dt) => (dt ? [...(dt.files && dt.files.length ? dt.files : [...(dt.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()))].filter((f) => f && /^image\//.test(f.type)) : []);

  // ---------- showing pictures and recordings in a note ----------
  const fmtDur = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const ICON = {
    play: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" fill="currentColor"/></svg>',
    pic: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.9"/><circle cx="8.6" cy="9.6" r="1.7" fill="currentColor"/><path d="M4.5 17.5l5-5 3.5 3.5 2.5-2.5 4 4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    mic: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    rec: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 12h1.5M7.5 8v8M11 5v14M14.5 8.5v7M18 10.5v3M20.5 12h-.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  };
  const playing = new Set();
  function voicePlayer(a) {
    const wrap = el('div', 'voice');
    const play = el('button', 'vplay'); play.type = 'button'; play.innerHTML = ICON.play;
    play.setAttribute('aria-label', 'Play voice note'); play.title = 'Play';
    const bar = el('input', 'vbar'); bar.type = 'range'; bar.min = '0'; bar.max = '1000'; bar.step = '1'; bar.value = '0';
    bar.setAttribute('aria-label', 'Position in the voice note');
    const time = el('span', 'vtime', fmtDur(a.dur));
    let audio = null;
    const total = () => (audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (a.dur || 0));
    const paint = () => {
      if (!audio) return;
      const t = total();
      bar.value = t ? String(Math.min(1000, Math.round((audio.currentTime / t) * 1000))) : '0';
      bar.style.setProperty('--p', (Number(bar.value) / 10) + '%');
      time.textContent = fmtDur(audio.currentTime) + ' / ' + fmtDur(t);
    };
    const setPlaying = (on) => { play.innerHTML = on ? ICON.pause : ICON.play; play.setAttribute('aria-label', on ? 'Pause' : 'Play voice note'); wrap.classList.toggle('on', on); };
    async function ensure() {
      if (audio) return audio;
      const u = await attUrl(a);
      if (!u) { toast('This voice note isn’t on this device yet. Sign in to Google to get it.'); return null; }
      audio = new Audio(u); audio.preload = 'auto';
      audio.addEventListener('timeupdate', paint);
      audio.addEventListener('play', () => { setPlaying(true); playing.add(audio); });
      audio.addEventListener('pause', () => { setPlaying(false); playing.delete(audio); });
      audio.addEventListener('ended', () => { setPlaying(false); playing.delete(audio); audio.currentTime = 0; paint(); time.textContent = fmtDur(total()); });
      return audio;
    }
    play.addEventListener('click', async (e) => {
      e.stopPropagation();
      const au = await ensure(); if (!au) return;
      if (au.paused) { playing.forEach((p) => p !== au && p.pause()); au.play().catch(() => toast('That voice note couldn’t be played here')); }
      else au.pause();
    });
    bar.addEventListener('input', async () => {
      bar.style.setProperty('--p', (Number(bar.value) / 10) + '%');
      const au = await ensure(); if (!au) return;
      const t = total(); if (t) au.currentTime = (Number(bar.value) / 1000) * t;
    });
    ['pointerdown', 'click'].forEach((k) => bar.addEventListener(k, (e) => e.stopPropagation()));
    wrap.append(play, bar, time);
    return wrap;
  }
  // The pictures and recordings of note `l`. opts: { readOnly }
  function renderAtts(l, opts = {}) {
    const imgs = l.atts.filter((a) => a.kind === 'image');
    const many = imgs.length > 1;
    const box = el('div', 'media' + (many ? ' many' : ''));
    const [BW, BH] = many ? [240, 160] : [420, 260]; // the most room a picture takes in a note
    for (const a of l.atts) {
      const item = el('div', 'media-item ' + a.kind);
      if (a.kind === 'image') {
        const b = el('button', 'pic'); b.type = 'button';
        b.title = opts.short && l.collapsed ? 'Show the whole picture' : 'Open picture'; b.setAttribute('aria-label', b.title);
        const img = el('img'); img.alt = ''; img.decoding = 'async'; img.draggable = false;
        if (a.w && a.h) { img.width = a.w; img.height = a.h; img.style.width = Math.round(a.w * Math.min(1, BW / a.w, BH / a.h)) + 'px'; }
        b.append(img);
        const load = () => attUrl(a).then((u) => {
          if (u) { img.src = u; b.classList.remove('missing'); }
          else { b.classList.add('missing'); b.title = 'This picture isn’t on this device yet. Sign in to Google to get it, then click to try again.'; }
        });
        load();
        b.addEventListener('click', (e) => { e.stopPropagation(); if (b.classList.contains('missing')) return load(); if (opts.short && opts.short()) return opts.unfold(); openViewer(l, imgs.indexOf(a), opts); });
        item.append(b);
        if (canCopy) {
          const c = el('button', 'media-copy'); c.type = 'button'; c.innerHTML = COPY_ICON;
          c.title = 'Copy this picture'; c.setAttribute('aria-label', c.title);
          c.addEventListener('click', (e) => { e.stopPropagation(); copyPicture(a); });
          item.append(c);
          if (!TOUCH) b.addEventListener('contextmenu', (e) => copyMenu(e, a));
        }
      } else item.append(voicePlayer(a));
      if (!opts.readOnly) {
        const x = el('button', 'media-del', '×'); x.type = 'button';
        const what = a.kind === 'image' ? 'picture' : 'voice note';
        x.title = 'Remove this ' + what; x.setAttribute('aria-label', 'Remove this ' + what);
        x.addEventListener('click', (e) => { e.stopPropagation(); removeAtt(l, a); });
        item.append(x);
      }
      box.append(item);
    }
    return box;
  }
  async function removeAtt(l, a) {
    await api.notes.removeAtt(l.id, a.id);
    const what = a.kind === 'image' ? 'Picture' : 'Voice note';
    toast(what + ' removed', { label: 'Undo', run: async () => {
      if (!(await api.notes.addAtts(l.id, [a]))) await api.notes.restore(l.id, l.text, [a]);
    } });
  }

  // ---------- picture viewer: fills the window; full screen; zoom ----------
  const V = el('div', 'viewer'); V.hidden = true; V.setAttribute('role', 'dialog'); V.setAttribute('aria-label', 'Picture');
  V.innerHTML = '<div class="v-stage"><img class="v-img" alt="" draggable="false"></div>'
    + '<div class="v-bar">'
    + '<button type="button" data-v="prev" aria-label="Previous picture">‹</button><span class="v-count"></span><button type="button" data-v="next" aria-label="Next picture">›</button>'
    + '<span class="v-sp"></span>'
    + '<button type="button" data-v="out" aria-label="Zoom out" title="Zoom out (−)">−</button><button type="button" data-v="fit" class="v-zoom" title="Fit to the window (0)">Fit</button><button type="button" data-v="in" aria-label="Zoom in" title="Zoom in (+)">+</button>'
    + '<button type="button" data-v="full" title="Full screen (F)">Full screen</button>'
    + '<button type="button" data-v="copy" title="Copy this picture (Ctrl+C)">Copy</button>'
    + '<button type="button" data-v="save" title="Save a copy">Save</button>'
    + '<button type="button" data-v="del" title="Remove this picture from the note">Remove</button>'
    + '<button type="button" data-v="close" class="v-close" aria-label="Close" title="Close (Esc)">×</button>'
    + '</div>';
  document.body.append(V);
  const vImg = V.querySelector('.v-img'), vStage = V.querySelector('.v-stage');
  const vb = (k) => V.querySelector(`[data-v="${k}"]`);
  if (!document.fullscreenEnabled) vb('full').hidden = true; // iPhones can't make a page full screen
  if (!canCopy) vb('copy').hidden = true;
  vStage.addEventListener('contextmenu', (e) => { if (canCopy && cur && !TOUCH) copyMenu(e, cur.list[cur.i]); });
  let cur = null; // { l, list, i, opts }
  let z = 1, tx = 0, ty = 0;
  const MAXZ = 8;
  function paintZ() {
    vImg.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
    vb('fit').textContent = z === 1 ? 'Fit' : Math.round(z * 100) + '%';
    V.classList.toggle('zoomed', z > 1);
  }
  // Zoom to `nz`, keeping the point (px, py) of the stage (from its center) where it is.
  function zoomTo(nz, px = 0, py = 0) {
    nz = Math.min(MAXZ, Math.max(1, nz));
    if (nz < 1.04) nz = 1; // snap back to fitting the window
    tx = px - (px - tx) * (nz / z); ty = py - (py - ty) * (nz / z); z = nz;
    if (z === 1) { tx = 0; ty = 0; }
    clampPan(); paintZ();
  }
  function clampPan() {
    const r = vStage.getBoundingClientRect(), w = vImg.offsetWidth * z, h = vImg.offsetHeight * z;
    const mx = Math.max(0, (w - r.width) / 2), my = Math.max(0, (h - r.height) / 2);
    tx = Math.min(mx, Math.max(-mx, tx)); ty = Math.min(my, Math.max(-my, ty));
  }
  const center = (e) => { const r = vStage.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
  async function show(i) {
    const { list } = cur;
    cur.i = (i + list.length) % list.length;
    z = 1; tx = 0; ty = 0; paintZ();
    vImg.removeAttribute('src');
    const u = await attUrl(list[cur.i]);
    if (u) vImg.src = u;
    vb('prev').hidden = vb('next').hidden = list.length < 2;
    V.querySelector('.v-count').textContent = list.length > 1 ? (cur.i + 1) + ' / ' + list.length : '';
  }
  let lastFocus = null;
  function openViewer(l, i, opts = {}) {
    const list = l.atts.filter((a) => a.kind === 'image');
    if (!list.length) return;
    cur = { l, list, i: 0, opts };
    vb('del').hidden = !!opts.readOnly;
    lastFocus = document.activeElement;
    V.hidden = false; document.body.classList.add('viewing');
    show(Math.max(0, i));
    vb('close').focus();
  }
  function closeViewer() {
    if (document.fullscreenElement === V) document.exitFullscreen().catch(() => {});
    V.hidden = true; document.body.classList.remove('viewing'); cur = null;
    if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (_) {}
  }
  V.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) { if (e.target === V || e.target === vStage) { if (!moved) closeViewer(); } return; }
    const k = b.dataset.v;
    if (k === 'close') closeViewer();
    else if (k === 'prev') show(cur.i - 1);
    else if (k === 'next') show(cur.i + 1);
    else if (k === 'in') zoomTo(z * 1.5);
    else if (k === 'out') zoomTo(z / 1.5);
    else if (k === 'fit') zoomTo(1);
    else if (k === 'full') { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else V.requestFullscreen().catch(() => {}); }
    else if (k === 'copy') copyPicture(cur.list[cur.i]);
    else if (k === 'save') {
      const a = cur.list[cur.i];
      attUrl(a).then((u) => { if (!u) return; const d = el('a'); d.href = u; d.download = 'Daybook picture ' + a.id + '.' + (a.mime.split('/')[1] || 'png').replace('jpeg', 'jpg').split(';')[0]; document.body.append(d); d.click(); d.remove(); });
    } else if (k === 'del') {
      const a = cur.list[cur.i], l = cur.l;
      closeViewer(); removeAtt(l, a);
    }
  });
  document.addEventListener('fullscreenchange', () => { vb('full').textContent = document.fullscreenElement === V ? 'Exit full screen' : 'Full screen'; });
  document.addEventListener('keydown', (e) => {
    if (V.hidden) return;
    if (e.key === 'Escape') { if (!document.fullscreenElement) closeViewer(); e.preventDefault(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { if (canCopy) copyPicture(cur.list[cur.i]); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') show(cur.i - 1);
    else if (e.key === 'ArrowRight') show(cur.i + 1);
    else if (e.key === '+' || e.key === '=') zoomTo(z * 1.5);
    else if (e.key === '-' || e.key === '_') zoomTo(z / 1.5);
    else if (e.key === '0') zoomTo(1);
    else if ((e.key === 'f' || e.key === 'F') && !vb('full').hidden) vb('full').click();
    else return;
    e.stopPropagation();
  }, true);
  vStage.addEventListener('wheel', (e) => { e.preventDefault(); const [px, py] = center(e); zoomTo(z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), px, py); }, { passive: false });
  // Drag to move a zoomed picture; two fingers to pinch.
  const pts = new Map(); let moved = false, pinch = null, lastTap = 0, tapZoomAt = 0;
  // A double tap on a phone also makes a double click; the tap already zoomed, so skip that one.
  vStage.addEventListener('dblclick', (e) => { if (Date.now() - tapZoomAt < 600) return; const [px, py] = center(e); zoomTo(z > 1 ? 1 : 2.5, px, py); });
  vStage.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false;
    try { vStage.setPointerCapture(e.pointerId); } catch (_) {}
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z }; }
  });
  vStage.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      const [px, py] = center({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      zoomTo(pinch.z * (d / pinch.d), px, py);
    } else if (z > 1) { tx += dx; ty += dy; clampPan(); paintZ(); }
  });
  const up = (e) => {
    pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
    // Double tap on a phone zooms in or back out.
    if (e.pointerType === 'touch' && !moved && e.type === 'pointerup') {
      const now = Date.now();
      if (now - lastTap < 300) { const [px, py] = center(e); zoomTo(z > 1 ? 1 : 2.5, px, py); lastTap = 0; tapZoomAt = now; moved = true; }
      else lastTap = now;
    }
  };
  vStage.addEventListener('pointerup', up); vStage.addEventListener('pointercancel', up);
  window.addEventListener('resize', () => { if (!V.hidden) { clampPan(); paintZ(); } });

  // ---------- voice notes ----------
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && has('MediaRecorder'));
  const REC_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  const recType = () => (MediaRecorder.isTypeSupported ? REC_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) : '') || '';
  const MAX_REC = 10 * 60; // seconds
  let rec = null; // { form, mr, stream, chunks, start, timer, cancel }
  async function startRecording(form, onDone) {
    if (rec) return stopRecording();
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { toast(e && e.name === 'NotAllowedError' ? 'Daybook isn’t allowed to use the microphone' : 'No microphone found'); return; }
    const type = recType();
    const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : undefined);
    rec = { form, mr, stream, chunks: [], start: Date.now(), cancel: false, onDone };
    mr.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); });
    mr.addEventListener('stop', finishRecording);
    mr.start(1000);
    form.classList.add('recording');
    paintRec();
    rec.timer = setInterval(() => { paintRec(); if ((Date.now() - rec.start) / 1000 >= MAX_REC) stopRecording(); }, 250);
  }
  function paintRec() {
    if (!rec) return;
    const bar = rec.form.querySelector('.recbar');
    bar.hidden = false;
    bar.querySelector('.rec-time').textContent = fmtDur((Date.now() - rec.start) / 1000);
  }
  function stopRecording(cancel) {
    if (!rec) return;
    rec.cancel = !!cancel;
    try { rec.mr.stop(); } catch (_) { finishRecording(); }
  }
  async function finishRecording() {
    const r = rec; if (!r) return;
    rec = null;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    r.form.classList.remove('recording');
    r.form.querySelector('.recbar').hidden = true;
    if (r.cancel) { toast('Recording thrown away'); return; }
    const dur = (Date.now() - r.start) / 1000;
    const blob = new Blob(r.chunks, { type: (r.mr.mimeType || r.chunks[0] && r.chunks[0].type || 'audio/webm') });
    if (dur < 0.6 || !blob.size) { toast('That was too short to keep'); return; }
    try { const a = await saveAtt(blob, { kind: 'audio', mime: blob.type, dur: Math.round(dur * 10) / 10 }); await r.onDone([a]); }
    catch (e) { toast(e.message || 'The voice note couldn’t be saved'); }
  }

  // ---------- talk to type ----------
  // Phones (and browsers) that can turn speech into text do it as you talk. On a Windows
  // computer the button opens Windows voice typing (Win+H, see dictate-win.js), which types
  // into the writing box as you talk.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const canDictate = () => !!(WEB ? SR : api.dictate && api.dictate.available);
  let dict = null; // { form, ta, stop }
  function insertText(ta, text) {
    if (!text) return;
    const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? ta.value.length;
    const before = ta.value.slice(0, s), after = ta.value.slice(e);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    ta.value = before + pad + text + after;
    const p = (before + pad + text).length; ta.setSelectionRange(p, p);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function paintDict(form, state, hint) {
    form.classList.toggle('dictating', state === 'on');
    form.classList.toggle('dict-busy', state === 'busy');
    const h = form.querySelector('.dicthint');
    h.hidden = !hint; h.textContent = hint || '';
    const b = form.querySelector('.ct-dict');
    b.setAttribute('aria-pressed', String(state === 'on'));
    b.title = state === 'on' ? 'Stop talking to type' : 'Talk to type';
  }
  function startDictation(form) {
    if (dict) { const same = dict.form === form; dict.stop(); if (same) return; }
    const ta = form.querySelector('textarea');
    if (WEB) {
      const r = new SR();
      r.lang = navigator.language || 'en-US'; r.continuous = true; r.interimResults = true;
      let stopped = false;
      r.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) insertText(ta, res[0].transcript.trim()); else interim += res[0].transcript;
        }
        paintDict(form, 'on', interim.trim() ? interim.trim() + '…' : 'Listening…');
      };
      r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Daybook isn’t allowed to use the microphone'); else if (e.error !== 'no-speech' && e.error !== 'aborted') toast('Talk to type stopped (' + e.error + ')'); };
      r.onend = () => { if (dict && dict.r === r) { dict = null; paintDict(form, 'off'); } };
      dict = { form, r, stop: () => { stopped = true; try { r.stop(); } catch (_) {} dict = null; paintDict(form, 'off'); } };
      try { r.start(); paintDict(form, 'on', 'Listening…'); ta.focus(); } catch (_) { dict = null; toast('Talk to type isn’t available here'); }
      return;
    }
    // Windows: voice typing has its own panel that shows when it's listening, so the button
    // just presses Win+H (again to stop) and a hint says what to do.
    ta.focus();
    api.dictate.press().then((ok) => {
      if (!ok) { toast('Talk to type isn’t available here'); return; }
      clearTimeout(form.dictHintT);
      paintDict(form, 'off', 'Windows voice typing: talk and your words appear here. Click the microphone again (or press Win+H) to stop.');
      form.dictHintT = setTimeout(() => paintDict(form, 'off'), 8000);
    });
  }

  // ---------- the writing box ----------
  // Adds the picture, talk-to-type and voice-note buttons to a writing box, a row for pictures
  // waiting to be added, and paste/drop handling. `send(text, atts)` adds the note.
  function wireCompose(form, send) {
    const ta = form.querySelector('textarea'), add = form.querySelector('.add');
    const tray = el('div', 'tray'); tray.hidden = true;
    const recbar = el('div', 'recbar'); recbar.hidden = true;
    recbar.innerHTML = '<span class="rec-dot" aria-hidden="true"></span><span class="rec-label">Recording</span><span class="rec-time">0:00</span><span class="v-sp"></span>';
    const recCancel = el('button', 'btn rec-cancel', 'Cancel'); recCancel.type = 'button';
    const recStop = el('button', 'btn rec-stop', 'Stop and save'); recStop.type = 'button';
    recbar.append(recCancel, recStop);
    const hint = el('div', 'dicthint'); hint.hidden = true; hint.setAttribute('aria-live', 'polite');
    form.prepend(tray, recbar, hint);
    const tools = el('span', 'ctools');
    const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.multiple = true; file.hidden = true;
    const bPic = el('button', 'ct ct-pic'); bPic.type = 'button'; bPic.innerHTML = ICON.pic; bPic.title = 'Add a picture (or paste one)'; bPic.setAttribute('aria-label', 'Add a picture');
    const bDict = el('button', 'ct ct-dict'); bDict.type = 'button'; bDict.innerHTML = ICON.mic; bDict.title = 'Talk to type'; bDict.setAttribute('aria-label', 'Talk to type'); bDict.setAttribute('aria-pressed', 'false');
    const bRec = el('button', 'ct ct-rec'); bRec.type = 'button'; bRec.innerHTML = ICON.rec; bRec.title = 'Record a voice note'; bRec.setAttribute('aria-label', 'Record a voice note');
    if (!canRecord) bRec.hidden = true;
    bDict.hidden = !canDictate();
    tools.append(file, bPic, bDict, bRec);
    // Clicking these keeps the cursor in the writing box (talk to type types there).
    tools.addEventListener('mousedown', (e) => { if (e.target.closest('.ct')) e.preventDefault(); });
    form.insertBefore(tools, add);

    const pending = [];
    function paintTray() {
      tray.textContent = '';
      tray.hidden = !pending.length;
      for (const a of pending) {
        const t = el('span', 'thumb');
        const img = el('img'); img.alt = ''; attUrl(a).then((u) => { if (u) img.src = u; });
        const x = el('button', 'thumb-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Don’t add this picture');
        x.addEventListener('click', () => { pending.splice(pending.indexOf(a), 1); paintTray(); });
        t.append(img, x); tray.append(t);
      }
      ta.dispatchEvent(new Event('input', { bubbles: true })); // updates the Add button
    }
    const addPending = async (list) => { pending.push(...list); paintTray(); ta.focus(); };
    ta.addEventListener('paste', (e) => {
      const imgs = imagesIn(e.clipboardData);
      if (!imgs.length) return;
      e.preventDefault();
      takePictures(imgs, addPending);
    });
    form.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.items || [])].some((i) => i.kind === 'file')) { e.preventDefault(); form.classList.add('drop'); } });
    form.addEventListener('dragleave', () => form.classList.remove('drop'));
    form.addEventListener('drop', (e) => {
      form.classList.remove('drop');
      const imgs = imagesIn(e.dataTransfer);
      if (!imgs.length) return;
      e.preventDefault(); takePictures(imgs, addPending);
    });
    bPic.addEventListener('click', () => file.click());
    file.addEventListener('change', () => { takePictures(file.files, addPending); file.value = ''; });
    bDict.addEventListener('click', () => startDictation(form));
    bRec.addEventListener('click', () => {
      if (rec) return stopRecording();
      if (dict) dict.stop();
      startRecording(form, async (atts) => {
        const text = ta.value.replace(/\s+$/, '');
        ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true }));
        await send(text, atts);
      });
    });
    recCancel.addEventListener('click', () => stopRecording(true));
    recStop.addEventListener('click', () => stopRecording());
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape' && rec && rec.form === form) { e.preventDefault(); stopRecording(true); } });
    return {
      pending: () => pending.slice(),
      clear: () => { pending.length = 0; paintTray(); if (dict && dict.form === form) dict.stop(); },
    };
  }
  // Pasting a picture while editing a note adds it to that note.
  function wireNotePaste(l, tx) {
    tx.addEventListener('paste', (e) => {
      const imgs = imagesIn(e.clipboardData);
      if (!imgs.length) return;
      e.preventDefault();
      takePictures(imgs, async (atts) => { tx.blur(); await api.notes.addAtts(l.id, atts); toast(atts.length > 1 ? 'Pictures added' : 'Picture added'); });
    });
  }
  window.addEventListener('beforeunload', () => { if (rec) stopRecording(true); });

  return { renderAtts, wireCompose, wireNotePaste, openViewer, closeViewer, canRecord, canDictate, refreshTools: () => document.querySelectorAll('.ct-dict').forEach((b) => { b.hidden = !canDictate(); }) };
};
