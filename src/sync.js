'use strict';
// Google sign-in and Google Drive sync.
// Sign-in uses Google's desktop flow: the system browser opens Google's page, and Google
// sends the result back to a one-time server on 127.0.0.1. Notes are kept in the hidden
// "app data" folder of the person's own Google Drive, which only Daybook can see.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { normalize, sameData } = require('./store');
const core = require('./shared/notes-core');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive.appdata'];
const FILE_NAME = 'daybook-notes.json';
const ATT_PREFIX = 'daybook-att-'; // one Drive file per picture or recording
const SEND_AFTER = 300; // ms after a change before it goes up to Drive

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class GoogleSync extends EventEmitter {
  /**
   * @param {object} o
   * @param {import('./store').Store} o.store
   * @param {string} o.dir           folder for account and config files
   * @param {string[]} o.configPaths places to look for google-oauth.json
   * @param {(url:string)=>void} o.openBrowser
   * @param {{isEncryptionAvailable():boolean, encryptString(s:string):Buffer, decryptString(b:Buffer):string}} o.crypt
   */
  constructor({ store, dir, configPaths, openBrowser, crypt, atts = null }) {
    super();
    this.store = store;
    this.atts = atts; // ./attachments (pictures and recordings), optional
    this.dir = dir;
    this.configPaths = configPaths;
    this.openBrowser = openBrowser;
    this.crypt = crypt;
    this.account = null; // { email, refreshToken }
    this.access = null; // { token, expires }
    this.fileId = null;
    this.remoteMod = null; // Drive's modifiedTime for the copy we last saw or wrote
    this.state = 'signed-out'; // signed-out | signing-in | syncing | synced | error
    this.message = '';
    this.lastSync = null;
    this.timer = null;
    this.running = null;
    this.again = false;
    this.loadAccount();
    store.on('change', (source) => { if (source === 'local') this.schedule(SEND_AFTER); });
  }

  // ----- status -----
  status() {
    return {
      configured: !!this.config(),
      signedIn: !!this.account,
      email: this.account ? this.account.email : null,
      state: this.state,
      message: this.message,
      lastSync: this.lastSync,
    };
  }
  set(state, message = '') {
    this.state = state;
    this.message = message;
    this.emit('status', this.status());
  }

  // ----- config (OAuth client) -----
  config() {
    for (const p of this.configPaths) {
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        const c = raw.installed || raw.web || raw; // accepts the file Google lets you download
        if (c.client_id) return { clientId: c.client_id, clientSecret: c.client_secret || '' };
      } catch (_) {}
    }
    return null;
  }
  saveConfig(clientId, clientSecret) {
    clientId = String(clientId || '').trim();
    clientSecret = String(clientSecret || '').trim();
    if (!/\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('That client ID should end in .apps.googleusercontent.com');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'google-oauth.json'), JSON.stringify({ installed: { client_id: clientId, client_secret: clientSecret } }, null, 2));
    this.emit('status', this.status());
  }

  // ----- account file (refresh token, encrypted by the OS keychain when available) -----
  accountFile() { return path.join(this.dir, 'google-account.bin'); }
  loadAccount() {
    try {
      const buf = fs.readFileSync(this.accountFile());
      const json = buf[0] === 0x7b ? buf.toString('utf8') : this.crypt.decryptString(buf);
      const a = JSON.parse(json);
      if (a.refreshToken) { this.account = a; this.state = 'synced'; }
    } catch (_) { this.account = null; }
  }
  saveAccount() {
    fs.mkdirSync(this.dir, { recursive: true });
    const json = JSON.stringify(this.account);
    const data = this.crypt.isEncryptionAvailable() ? this.crypt.encryptString(json) : Buffer.from(json, 'utf8');
    fs.writeFileSync(this.accountFile(), data, { mode: 0o600 });
  }

  // ----- sign in / out -----
  async signIn() {
    const cfg = this.config();
    if (!cfg) throw new Error('Google sign-in is not set up yet.');
    if (this.pendingSignIn) { this.openBrowser(this.pendingSignIn.url); return this.pendingSignIn.promise; }
    this.set('signing-in', 'Finish signing in in your browser');

    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    let server;
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { server.close(); reject(new Error('Sign-in timed out. Try again.')); }, 5 * 60 * 1000);
      server = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/') { res.writeHead(404); res.end(); return; }
        const done = (ok, text) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><meta charset="utf-8"><title>Daybook</title><body style="font:16px system-ui;padding:48px;text-align:center"><h2>${ok ? 'You are signed in to Daybook' : 'Sign-in did not finish'}</h2><p>${text}</p></body>`);
          clearTimeout(timeout);
          server.close();
        };
        if (u.searchParams.get('state') !== state) { done(false, 'This sign-in link is out of date. Start again from Daybook.'); reject(new Error('Sign-in was interrupted. Try again.')); return; }
        if (u.searchParams.get('error')) { done(false, 'Google said: ' + u.searchParams.get('error') + '. You can close this tab.'); reject(new Error('Sign-in was cancelled.')); return; }
        try {
          const port = server.address().port;
          const tok = await this.post(TOKEN_URL, {
            code: u.searchParams.get('code'),
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            code_verifier: verifier,
            redirect_uri: `http://127.0.0.1:${port}`,
            grant_type: 'authorization_code',
          });
          if (!tok.refresh_token) throw new Error('Google did not return a sign-in token.');
          const email = emailFromIdToken(tok.id_token);
          this.account = { email, refreshToken: tok.refresh_token };
          this.access = { token: tok.access_token, expires: Date.now() + (tok.expires_in - 60) * 1000 };
          this.fileId = null;
          this.saveAccount();
          done(true, 'Your notes will sync to ' + escapeHtml(email || 'your Google account') + '. You can close this tab.');
          resolve();
        } catch (e) {
          done(false, escapeHtml(e.message));
          reject(e);
        }
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1');
    });

    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const url = AUTH_URL + '?' + new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: `http://127.0.0.1:${port}`,
      response_type: 'code',
      scope: SCOPES.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent select_account',
    });
    this.pendingSignIn = { url, promise };
    this.openBrowser(url);
    try {
      await promise;
      this.set('syncing', 'Signed in');
      await this.syncNow();
    } catch (e) {
      this.set(this.account ? 'error' : 'signed-out', e.message);
      throw e;
    } finally {
      this.pendingSignIn = null;
    }
  }

  async signOut() {
    const a = this.account;
    this.account = null;
    this.access = null;
    this.fileId = null;
    this.remoteMod = null;
    clearTimeout(this.timer);
    if (this.atts) this.atts.forgetUploads(); // another account would need its own copies
    try { fs.unlinkSync(this.accountFile()); } catch (_) {}
    this.set('signed-out', 'Signed out. Your notes stay on this computer.');
    if (a) { try { await fetch(REVOKE_URL + '?token=' + encodeURIComponent(a.refreshToken), { method: 'POST' }); } catch (_) {} }
  }

  // ----- tokens and HTTP -----
  async post(url, form) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(j.error_description || j.error || 'Google returned ' + r.status);
      err.code = j.error;
      throw err;
    }
    return j;
  }
  async token() {
    if (this.access && this.access.expires > Date.now()) return this.access.token;
    const cfg = this.config();
    if (!cfg) throw new Error('Google sign-in is not set up.');
    try {
      const j = await this.post(TOKEN_URL, { client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: this.account.refreshToken, grant_type: 'refresh_token' });
      this.access = { token: j.access_token, expires: Date.now() + (j.expires_in - 60) * 1000 };
      return this.access.token;
    } catch (e) {
      if (e.code === 'invalid_grant') {
        await this.signOut();
        throw new Error('Your Google sign-in expired. Sign in again to keep syncing.');
      }
      throw e;
    }
  }
  async api(url, opts = {}) {
    const tok = await this.token();
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + tok } });
    if (r.status === 401) { this.access = null; }
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      let msg = 'Google Drive returned ' + r.status;
      try { msg = JSON.parse(text).error.message || msg; } catch (_) {}
      const e = new Error(msg); e.status = r.status; throw e;
    }
    return r;
  }

  // ----- Drive file -----
  // Returns { id, modifiedTime } of the notes file in Drive, or null if there isn't one yet.
  async remoteInfo() {
    if (this.fileId) {
      try { return await (await this.api(`${DRIVE}/files/${this.fileId}?fields=id,modifiedTime,trashed`)).json().then((j) => (j.trashed ? null : j)); }
      catch (e) { if (e.status !== 404) throw e; this.fileId = null; }
    }
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${FILE_NAME}' and trashed = false`, fields: 'files(id,modifiedTime)', orderBy: 'modifiedTime desc' });
    const j = await (await this.api(`${DRIVE}/files?${q}`)).json();
    const f = j.files && j.files[0];
    this.fileId = f ? f.id : null;
    return f || null;
  }
  async download(id) {
    const r = await this.api(`${DRIVE}/files/${id}?alt=media`);
    return r.json();
  }
  async upload(data) {
    const body = JSON.stringify(data);
    if (this.fileId) {
      const r = await this.api(`${UPLOAD}/files/${this.fileId}?uploadType=media&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
      this.remoteMod = (await r.json()).modifiedTime || null;
      return;
    }
    const boundary = 'daybook' + crypto.randomBytes(8).toString('hex');
    const meta = JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' });
    const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const r = await this.api(`${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart });
    const j = await r.json();
    this.fileId = j.id;
    this.remoteMod = j.modifiedTime || null;
  }

  // ----- pictures and recordings -----
  // Each one goes up once, as its own file next to the notes file. Other devices fetch one when
  // they first need to show it.
  async attFind(id) {
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${ATT_PREFIX}${id}' and trashed = false`, fields: 'files(id)' });
    const j = await (await this.api(`${DRIVE}/files?${q}`)).json();
    return (j.files && j.files[0] && j.files[0].id) || null;
  }
  async attUpload(a, bytes) {
    const boundary = 'daybook' + crypto.randomBytes(8).toString('hex');
    const meta = JSON.stringify({ name: ATT_PREFIX + a.id, parents: ['appDataFolder'], mimeType: a.mime.split(';')[0] });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${a.mime.split(';')[0]}\r\n\r\n`),
      Buffer.from(bytes),
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const r = await this.api(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
    return (await r.json()).id;
  }
  async pushAtts() {
    if (!this.atts) return;
    for (const a of core.attList(this.store.data)) {
      if (this.atts.isUploaded(a.id) || !this.atts.has(a.id)) continue;
      try {
        const found = await this.attFind(a.id);
        this.atts.markUploaded(a.id, found || await this.attUpload(a, this.atts.read(a.id)));
      } catch (e) { if (e.status === 401 || e.status === 403) throw e; } // try that one again next time
    }
  }
  // Get a picture or recording from Drive that this computer doesn't have yet.
  async attFetch(id) {
    if (!this.account || !this.atts) return false;
    const fid = await this.attFind(id);
    if (!fid) return false;
    const r = await this.api(`${DRIVE}/files/${fid}?alt=media`);
    this.atts.write(id, Buffer.from(await r.arrayBuffer()));
    this.atts.markUploaded(id, fid);
    return true;
  }

  // ----- sync -----
  // A new or changed note goes up to Drive right away (a third of a second later, so a burst of
  // changes goes up together). Daybook looks for changes from your phone and other computers every
  // 3 seconds while a Daybook window is on screen, every 30 seconds when they're all minimized or
  // hidden, and whenever you click into a window. A look is one small request; notes are only
  // downloaded when the Drive copy has actually changed.
  schedule(ms) {
    if (!this.account) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.syncNow().catch(() => {}), ms);
  }
  startPolling({ fast = 3000, slow = 30000, onScreen = () => true } = {}) {
    clearInterval(this.poller);
    this.poller = setInterval(() => {
      if (onScreen() || !this.lastCheck || Date.now() - this.lastCheck >= slow - fast / 2) this.check().catch(() => {});
    }, fast);
  }
  async check() {
    if (!this.account || this.running) return;
    const now = Date.now();
    if (this.lastCheck && now - this.lastCheck < 1500) return;
    this.lastCheck = now;
    const info = await this.remoteInfo();
    if (!info || info.modifiedTime !== this.remoteMod) await this.syncNow();
  }
  async syncNow() {
    if (!this.account) return;
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      this.set('syncing', 'Syncing…');
      try {
        const info = await this.remoteInfo();
        let remote = null;
        if (info) {
          try { remote = normalize(await this.download(info.id)); this.store.mergeIn(remote); this.remoteMod = info.modifiedTime; }
          catch (e) { if (e.status === 404) { this.fileId = null; remote = null; } else throw e; }
        }
        // Only write when this computer has something Drive doesn't, so computers don't keep re-uploading.
        if (!remote || !sameData(normalize(this.store.data), remote)) await this.upload(this.store.data);
        await this.pushAtts();
        this.lastSync = new Date().toISOString();
        this.set('synced', '');
      } catch (e) {
        if (this.account) this.set('error', e.message || 'Could not reach Google Drive');
        throw e;
      } finally {
        this.running = null;
        if (this.again) { this.again = false; this.schedule(500); }
      }
    })();
    return this.running;
  }
}

function emailFromIdToken(idToken) {
  try { return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64').toString('utf8')).email || null; }
  catch (_) { return null; }
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

module.exports = { GoogleSync, emailFromIdToken };
