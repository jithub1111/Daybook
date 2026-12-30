'use strict';
// Daybook for phones (a web app you add to your Home Screen). It runs the same screen code as
// the desktop app (app.js) and gives it the same `window.daybook` API:
// - notes are kept on the phone (IndexedDB) using the same rules as the desktop (notes-core.js);
// - they sync with the same Google Drive file as the desktop app ("app data" folder);
// - a service worker keeps the app working offline and brings in new versions.
(function () {
  const Core = window.DaybookCore;
  const CFG = window.DAYBOOK_WEB || {};
  const VERSION = CFG.version || 'dev'; // e.g. 1.9.0+abc1234 (the part after + changes with every publish)
  const shortV = (v) => String(v || '').split('+')[0];
  const BASE = new URL('./', location.href).href; // the app's address
  // Where Google sends you back: the exact address registered with Google (same site), else this page.
  const REDIRECT = (() => {
    try { const r = new URL(CFG.redirectUri); if (r.origin === location.origin) return r.href; } catch (_) {}
    return BASE;
  })();
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} },
    json(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } },
  };
  function emitter() {
    const fns = new Set();
    return {
      on: (fn) => { fns.add(fn); return () => fns.delete(fn); },
      emit: (p) => fns.forEach((f) => { try { f(p); } catch (e) { console.error(e); } }),
    };
  }
  const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  document.body.classList.add('web');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) document.body.classList.add('standalone');

  // ---------- notes on the phone ----------
  const idb = {
    db: null,
    open() {
      if (!this.db) this.db = new Promise((res, rej) => {
        const r = indexedDB.open('daybook', 2);
        r.onupgradeneeded = () => {
          const names = r.result.objectStoreNames;
          if (!names.contains('kv')) r.result.createObjectStore('kv');
          if (!names.contains('att')) r.result.createObjectStore('att'); // pictures and recordings, by id
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      return this.db;
    },
    async get(k, store = 'kv') {
      const db = await this.open();
      return new Promise((res, rej) => { const q = db.transaction(store).objectStore(store).get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    },
    async put(k, v, store = 'kv') {
      const db = await this.open();
      return new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
    },
  };
  const notesEv = emitter(), dayEv = emitter();
  let data = Core.emptyData();
  let saving = Promise.resolve();
  async function loadData() {
    try { const d = await idb.get('data'); if (d) return Core.normalize(d); } catch (_) {}
    return Core.normalize(LS.json('daybook.data'));
  }
  const ready = loadData().then((d) => { data = d; });
  // Ask the phone not to clear Daybook's storage when space runs low.
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) {}
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('daybook') : null;
  function save() {
    const snap = JSON.parse(JSON.stringify(data));
    saving = saving.then(() => idb.put('data', snap)).catch(() => LS.set('daybook.data', JSON.stringify(snap)));
    return saving;
  }
  function changed(source) {
    save().then(() => { if (bc) bc.postMessage('changed'); });
    notesEv.emit();
    if (source === 'local') sync.schedule(300); // up to Drive right away
  }
  if (bc) bc.onmessage = async () => { data = await loadData(); notesEv.emit(); };
  const done = (r) => { if (r === true) changed('local'); return r === 'same' ? true : r; };

  const notes = {
    list: async () => { await ready; return Core.list(data); },
    add: async (text, col, atts) => {
      await ready;
      const now = new Date();
      const line = Core.addLine(data, now.getTime().toString(36) + rand(4), text, now, col, atts || []);
      if (line) changed('local');
      return line;
    },
    move: async (id, col) => { await ready; return done(Core.move(data, id, col)); },
    columns: async () => { await ready; return Core.columns(data); },
    setColumns: async (list, initial) => { await ready; return done(Core.setColumns(data, list, !!initial)); },
    collapse: async (id, on) => { await ready; return done(Core.setCollapsed(data, id, on)); },
    star: async (id, on) => { await ready; return done(Core.setStarred(data, id, on)); },
    remind: async (id, when) => { await ready; return done(Core.setRemind(data, id, when)); },
    edit: async (id, text) => { await ready; return done(Core.edit(data, id, text)); },
    remove: async (id) => { await ready; return done(Core.remove(data, id)); },
    restore: async (id, text, atts) => { await ready; return done(Core.restore(data, id, text, atts || [])); },
    addAtts: async (id, atts) => { await ready; return done(Core.addAtts(data, id, atts)); },
    removeAtt: async (id, attId) => { await ready; return done(Core.removeAtt(data, id, attId)); },
    today: async () => Core.dayKey(new Date()),
    onChange: notesEv.on,
    onDayChange: dayEv.on,
  };
  let day = Core.dayKey(new Date());
  setInterval(() => { const k = Core.dayKey(new Date()); if (k !== day) { day = k; dayEv.emit(k); } }, 30000);

  // ---------- Google sign-in and Drive sync ----------
  // Same file and folder as the desktop app. Sign-in uses Google's web flow: Daybook goes to
  // Google's page and Google sends you straight back with a pass that lasts about an hour.
  // When it runs out, Daybook quietly gets a new one the next time you open it.
  const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
  const REVOKE = 'https://oauth2.googleapis.com/revoke';
  const USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
  const DRIVE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const SCOPES = 'openid email ' + DRIVE_SCOPE;
  const FILE_NAME = 'daybook-notes.json';
  const ATT_PREFIX = 'daybook-att-'; // one Drive file per picture or recording (same as the desktop)
  const ACC_KEY = 'daybook.google';

  const sync = {
    ev: emitter(),
    acc: LS.json(ACC_KEY), // { email, token, expires }
    state: 'signed-out',
    message: '',
    lastSync: LS.get('daybook.lastSync'),
    fileId: null,
    remoteMod: null,
    running: null,
    again: false,
    timer: null,
    lastCheck: 0,
    clientId() { return CFG.clientId || LS.get('daybook.clientId') || ''; },
    status() {
      return { configured: !!this.clientId(), signedIn: !!this.acc, email: this.acc ? this.acc.email : null, state: this.state, message: this.message, lastSync: this.lastSync };
    },
    set(state, message = '') { this.state = state; this.message = message; this.ev.emit(this.status()); },
    saveAcc() { if (this.acc) LS.set(ACC_KEY, JSON.stringify(this.acc)); else LS.del(ACC_KEY); },
    tokenValid() { return !!(this.acc && this.acc.token && this.acc.expires > Date.now() + 60000); },

    // Go to Google. prompt 'none' comes straight back without asking anything (or with an error).
    async go(prompt) {
      const st = rand(16);
      LS.set('daybook.oauth', JSON.stringify({ st, prompt, at: Date.now() }));
      const q = { client_id: this.clientId(), redirect_uri: REDIRECT, response_type: 'token', scope: SCOPES, include_granted_scopes: 'true', state: st };
      if (prompt) q.prompt = prompt;
      if (this.acc && this.acc.email) q.login_hint = this.acc.email;
      await saving; // notes are on the phone before leaving the page
      location.assign(AUTH + '?' + new URLSearchParams(q));
      return new Promise(() => {}); // the page is leaving
    },
    // Coming back from Google: the result is in the address after '#'.
    async handleReturn() {
      const h = location.hash.slice(1);
      if (!/(^|&)(access_token|error)=/.test(h)) return;
      const p = new URLSearchParams(h);
      history.replaceState(null, '', location.pathname + location.search);
      const saved = LS.json('daybook.oauth'); LS.del('daybook.oauth');
      if (!saved || p.get('state') !== saved.st) { this.set(this.acc ? 'error' : 'signed-out', 'Sign-in was interrupted. Try again.'); return; }
      if (p.get('error')) {
        if (this.acc) this.set('error', 'Google needs you to sign in again. Open Settings → Sync and tap Sync now.');
        else this.set('signed-out', p.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in didn’t finish. Try again.');
        return;
      }
      const granted = (p.get('scope') || '').split(' ');
      if (!granted.includes(DRIVE_SCOPE)) {
        this.set(this.acc ? 'error' : 'signed-out', 'Daybook needs permission to use its own folder in your Google Drive. Sign in again and leave that box ticked.');
        return;
      }
      const acc = { email: this.acc ? this.acc.email : null, token: p.get('access_token'), expires: Date.now() + (Number(p.get('expires_in')) || 3600) * 1000 };
      if (!acc.email || saved.prompt !== 'none') {
        try { const r = await fetch(USERINFO, { headers: { Authorization: 'Bearer ' + acc.token } }); if (r.ok) acc.email = (await r.json()).email || acc.email; } catch (_) {}
      }
      const fresh = !this.acc || this.acc.email !== acc.email;
      this.acc = acc; this.saveAcc();
      if (fresh) { this.fileId = null; this.remoteMod = null; }
      this.set('syncing', fresh ? 'Signed in' : '');
      this.syncNow().catch(() => {});
    },
    // Nobody is in the middle of typing, so leaving for Google for a second is safe.
    idle() {
      const a = document.activeElement;
      if (a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) return false;
      return ![...document.querySelectorAll('.compose textarea')].some((t) => t.value.trim());
    },
    // Get a new pass quietly when the old one ran out (at most once every 10 minutes).
    refreshQuietly() {
      if (!this.acc || this.tokenValid() || !this.clientId() || !navigator.onLine) return false;
      if (document.visibilityState !== 'visible' || !this.idle()) return false;
      const last = Number(LS.get('daybook.lastQuiet')) || 0;
      if (Date.now() - last < 10 * 60 * 1000) return false;
      LS.set('daybook.lastQuiet', String(Date.now()));
      this.go('none');
      return true;
    },
    async signIn() {
      if (!this.clientId()) throw new Error('Phone sync isn’t set up yet.');
      this.set('signing-in', 'Opening Google…');
      return this.go(this.acc ? '' : 'select_account');
    },
    // ----- pictures and recordings: each goes up once as its own file; fetched when first shown -----
    async attFind(id) {
      const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${ATT_PREFIX}${id}' and trashed = false`, fields: 'files(id)' });
      const j = await (await this.api(`${DRIVE}/files?${q}`)).json();
      return (j.files && j.files[0] && j.files[0].id) || null;
    },
    async attUpload(a, blob) {
      const boundary = 'daybook' + rand(8), type = a.mime.split(';')[0];
      const meta = JSON.stringify({ name: ATT_PREFIX + a.id, parents: ['appDataFolder'], mimeType: type });
      const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, blob, `\r\n--${boundary}--`]);
      const r = await this.api(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
      return (await r.json()).id;
    },
    async pushAtts() {
      const up = (await idb.get('attUploaded').catch(() => null)) || {};
      let changed = false;
      for (const a of Core.attList(data)) {
        if (up[a.id]) continue;
        const rec = await idb.get(a.id, 'att').catch(() => null);
        if (!rec || !rec.blob) continue;
        try { up[a.id] = (await this.attFind(a.id)) || (await this.attUpload(a, rec.blob)); changed = true; }
        catch (e) { if (e.needsAuth || e.status === 401 || e.status === 403) throw e; }
      }
      if (changed) await idb.put('attUploaded', up).catch(() => {});
    },
    async attFetch(id) {
      if (!this.acc || !this.tokenValid()) return null;
      const fid = await this.attFind(id);
      if (!fid) return null;
      const blob = await (await this.api(`${DRIVE}/files/${fid}?alt=media`)).blob();
      await idb.put(id, { blob, mime: blob.type }, 'att').catch(() => {});
      const up = (await idb.get('attUploaded').catch(() => null)) || {}; up[id] = fid; await idb.put('attUploaded', up).catch(() => {});
      return blob;
    },
    async signOut() {
      idb.put('attUploaded', {}).catch(() => {});
      const a = this.acc;
      this.acc = null; this.saveAcc(); this.fileId = null; this.remoteMod = null; clearTimeout(this.timer);
      this.set('signed-out', 'Signed out. Your notes stay on this phone.');
      if (a && a.token) { try { await fetch(REVOKE + '?token=' + encodeURIComponent(a.token), { method: 'POST' }); } catch (_) {} }
    },
    async api(url, opts = {}) {
      if (!this.tokenValid()) { const e = new Error('Reconnecting to Google…'); e.needsAuth = true; throw e; }
      const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + this.acc.token } });
      if (r.status === 401) { this.acc.token = null; this.saveAcc(); const e = new Error('Reconnecting to Google…'); e.needsAuth = true; throw e; }
      if (!r.ok) {
        let msg = 'Google Drive returned ' + r.status;
        try { msg = (await r.json()).error.message || msg; } catch (_) {}
        const e = new Error(msg); e.status = r.status; throw e;
      }
      return r;
    },
    async remoteInfo() {
      if (this.fileId) {
        try { const j = await (await this.api(`${DRIVE}/files/${this.fileId}?fields=id,modifiedTime,trashed`)).json(); return j.trashed ? null : j; }
        catch (e) { if (e.status !== 404) throw e; this.fileId = null; }
      }
      const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${FILE_NAME}' and trashed = false`, fields: 'files(id,modifiedTime)', orderBy: 'modifiedTime desc' });
      const j = await (await this.api(`${DRIVE}/files?${q}`)).json();
      const f = j.files && j.files[0];
      this.fileId = f ? f.id : null;
      return f || null;
    },
    async upload(d) {
      const body = JSON.stringify(d);
      if (this.fileId) {
        const r = await this.api(`${UPLOAD}/files/${this.fileId}?uploadType=media&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
        this.remoteMod = (await r.json()).modifiedTime || null;
        return;
      }
      const boundary = 'daybook' + rand(8);
      const meta = JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' });
      const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
      const r = await this.api(`${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart });
      const j = await r.json();
      this.fileId = j.id; this.remoteMod = j.modifiedTime || null;
    },
    schedule(ms) {
      if (!this.acc) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.syncNow().catch(() => {}), ms);
    },
    async check() {
      if (!this.acc || this.running || document.visibilityState !== 'visible') return;
      if (Date.now() - this.lastCheck < 1500) return;
      this.lastCheck = Date.now();
      if (!this.tokenValid()) { if (!this.refreshQuietly()) this.waiting(); return; }
      try {
        const info = await this.remoteInfo();
        if (!info || info.modifiedTime !== this.remoteMod) await this.syncNow();
      } catch (e) { this.failed(e); }
    },
    waiting() { this.set('error', 'Not synced yet. Open Settings → Sync and tap Sync now.'); },
    failed(e) {
      if (!this.acc) return;
      if (e.needsAuth) { if (!this.refreshQuietly()) this.waiting(); return; }
      this.set('error', navigator.onLine ? (e.message || 'Could not reach Google Drive') : 'Offline. Your notes are saved on this phone and will sync when you’re back online.');
    },
    async syncNow() {
      if (!this.acc) return;
      if (this.running) { this.again = true; return this.running; }
      this.running = (async () => {
        await ready;
        this.set('syncing', 'Syncing…');
        try {
          const info = await this.remoteInfo();
          let remote = null;
          if (info) {
            try {
              remote = Core.normalize(await (await this.api(`${DRIVE}/files/${info.id}?alt=media`)).json());
              const merged = Core.merge(data, remote);
              if (!Core.sameData(merged, data)) { data = merged; changed('remote'); }
              this.remoteMod = info.modifiedTime;
            } catch (e) { if (e.status === 404) { this.fileId = null; remote = null; } else throw e; }
          }
          if (!remote || !Core.sameData(Core.normalize(data), remote)) await this.upload(data);
          await this.pushAtts();
          this.lastSync = new Date().toISOString(); LS.set('daybook.lastSync', this.lastSync);
          this.set('synced', '');
        } catch (e) {
          this.failed(e);
          throw e;
        } finally {
          this.running = null;
          if (this.again) { this.again = false; this.schedule(500); }
        }
      })();
      return this.running;
    },
  };
  if (sync.acc) sync.state = 'synced';
  const returning = sync.handleReturn();
  returning.then(() => {
    if (!sync.acc) return;
    // Opening Daybook: get a fresh Google pass if needed, then sync.
    if (!sync.tokenValid()) { if (!sync.refreshQuietly()) sync.waiting(); }
    else sync.syncNow().catch(() => {});
  });
  setInterval(() => sync.check(), 3000); // a quick look every 3 seconds while Daybook is on screen (check() skips when hidden)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync.check(); });
  window.addEventListener('online', () => sync.check());

  // ---------- updates (service worker) ----------
  // A new version downloads by itself in the background; the small tag under the sync status
  // turns red and says Update. Tapping it reloads Daybook on the new version.
  const updEv = emitter();
  const canUpdate = 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  let upd = { state: 'idle', current: shortV(VERSION), version: null, percent: 0, message: '', enabled: canUpdate };
  const setU = (p) => { upd = { ...upd, ...p }; updEv.emit(upd); };
  let reg = null, reloading = false, lastUpdCheck = 0;
  async function waitingFound() {
    let v = null;
    try { v = (await (await fetch('version.json', { cache: 'no-store' })).json()).version; } catch (_) {}
    setU({ state: 'ready', version: v && shortV(v) !== shortV(VERSION) ? shortV(v) : 'new', message: '' });
  }
  function watch(w) {
    if (!w) return;
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) waitingFound();
      if (w.state === 'redundant' && upd.state === 'checking') setU({ state: 'current' });
    });
  }
  async function checkUpdate() {
    if (!reg) return upd;
    lastUpdCheck = Date.now();
    if (upd.state !== 'ready') setU({ state: 'checking', message: '' });
    try {
      await reg.update();
      if (reg.waiting && navigator.serviceWorker.controller) await waitingFound();
      else if (reg.installing) watch(reg.installing);
      else if (upd.state === 'checking') setU({ state: 'current' });
    } catch (e) {
      if (upd.state === 'checking') setU({ state: navigator.onLine ? 'error' : 'current', message: 'Couldn’t check for updates. Daybook will try again later.' });
    }
    return upd;
  }
  if (canUpdate) {
    navigator.serviceWorker.register('sw.js').then((r) => {
      reg = r;
      if (r.waiting && navigator.serviceWorker.controller) waitingFound();
      r.addEventListener('updatefound', () => watch(r.installing));
      setTimeout(checkUpdate, 5000);
      setInterval(checkUpdate, 5 * 60 * 1000);
    }).catch(() => setU({ enabled: false }));
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (upd.installing && !reloading) { reloading = true; location.reload(); } });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastUpdCheck > 2 * 60 * 1000) checkUpdate(); });
  }
  const updates = {
    status: async () => upd,
    check: () => checkUpdate(),
    download: async () => upd,
    install: async () => {
      if (!reg || !reg.waiting) return false;
      upd.installing = true;
      reg.waiting.postMessage({ type: 'skipWaiting' });
      setTimeout(() => { if (!reloading) { reloading = true; location.reload(); } }, 3000);
      return true;
    },
    onChange: updEv.on,
  };

  // ---------- "Add to Home Screen" help ----------
  // In the browser (not yet installed), show a small banner with how to install Daybook.
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; showInstall(); });
  function showInstall() {
    if (standalone || LS.get('daybook.installHidden') === '1') return;
    let b = document.getElementById('installBar');
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/.test(navigator.userAgent);
    if (!installEvent && !ios && !android) return;
    if (!b) {
      b = document.createElement('div'); b.id = 'installBar'; b.className = 'installbar';
      document.body.prepend(b);
    }
    b.textContent = '';
    const msg = document.createElement('span');
    if (installEvent) msg.textContent = 'Install Daybook on this phone so it opens like an app.';
    else if (ios) msg.innerHTML = 'Install Daybook: tap <b>Share</b> <span class="share-ico" aria-hidden="true">⬆︎</span> then <b>Add to Home Screen</b>.';
    else msg.innerHTML = 'Install Daybook: open the browser menu <b>⋮</b> and tap <b>Add to Home screen</b> or <b>Install app</b>.';
    b.append(msg);
    if (installEvent) {
      const go = document.createElement('button'); go.type = 'button'; go.className = 'btn primary'; go.textContent = 'Install';
      go.addEventListener('click', async () => { installEvent.prompt(); try { await installEvent.userChoice; } catch (_) {} installEvent = null; b.remove(); });
      b.append(go);
    }
    const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'Hide');
    x.addEventListener('click', () => { LS.set('daybook.installHidden', '1'); b.remove(); });
    b.append(x);
  }
  setTimeout(showInstall, 1500);

  const noop = () => () => {};
  // Pictures and recordings on this phone.
  const att = {
    async save(bytes, meta) {
      const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: (meta && meta.mime) || '' });
      const id = Core.newAttId();
      await idb.put(id, { blob, mime: blob.type || (meta && meta.mime) }, 'att');
      return Core.cleanAtt({ ...(meta || {}), id, size: blob.size });
    },
    async get(id) {
      const rec = await idb.get(id, 'att').catch(() => null);
      if (rec && rec.blob) return rec.blob;
      try { return await sync.attFetch(id); } catch (_) { return null; }
    },
  };
  // Export: phones save a spreadsheet, through the share sheet when there is one.
  async function exportNotes(o) {
    await ready;
    const X = window.DaybookExport, notes = X.pick(Core.list(data), Core.columns(data), o);
    if (!notes.length) return { empty: true };
    const name = 'Daybook ' + notes[0].day + (notes[notes.length - 1].day !== notes[0].day ? ' to ' + notes[notes.length - 1].day : '') + '.xlsx';
    const file = new File([X.xlsx(notes)], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return { ok: true }; } catch (e) { if (e.name === 'AbortError') return { canceled: true }; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return { ok: true };
  }
  window.daybook = {
    exportNotes,
    platform: 'web',
    notes,
    att,
    windows: {
      popout: async () => null, newMain: async () => null, close: async () => null, dock: async () => null,
      pin: async () => false, isPinned: async () => false, bounds: async () => null,
      // Zoom for the whole app on this phone, in 10% steps, kept per screen size (see viewport.js).
      zoom: async (step) => {
        const Z = window.DaybookZoom; if (!Z) return 1;
        if (step == null) return Z.get();
        return step === 0 ? Z.set(1) : Z.set(Z.get() + step * 0.1);
      },
      // Folding or unfolding switches to that screen's zoom.
      onZoom: (cb) => { const f = (e) => cb(e.detail); addEventListener('daybook-zoom', f); return () => removeEventListener('daybook-zoom', f); },
      opacity: async () => 1, setStyle: async () => null, lock: async () => false,
    },
    sync: {
      status: async () => { await returning.catch(() => {}); return sync.status(); },
      signIn: async () => { try { await sync.signIn(); return { ok: true }; } catch (e) { sync.set('signed-out', e.message); return { ok: false, message: e.message }; } },
      signOut: async () => { await sync.signOut(); return { ok: true }; },
      now: async () => {
        if (!sync.acc) return { ok: false, message: 'Sign in first.' };
        if (!sync.tokenValid()) { await sync.go(''); return { ok: true }; }
        try { await sync.syncNow(); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; }
      },
      configure: async (id) => {
        id = String(id || '').trim();
        if (!/\.apps\.googleusercontent\.com$/.test(id)) return { ok: false, message: 'That client ID should end in .apps.googleusercontent.com' };
        LS.set('daybook.clientId', id); sync.set(sync.state); return { ok: true };
      },
      onChange: sync.ev.on,
    },
    updates,
    app: {
      version: async () => shortV(VERSION),
      settings: async () => ({ canStartAtLogin: false, startAtLogin: false }),
      setStartAtLogin: async () => false,
      onSettings: noop,
      openDataFolder: async () => null,
      openSetupGuide: async () => null,
    },
    ui: { onFind: noop, onShowUpdate: noop },
  };
})();
