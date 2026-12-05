'use strict';
// In-app updates. New versions are published as GitHub releases. Daybook checks on its own
// (at start-up, every 5 minutes, after the computer wakes, and when you click into a window
// if it has been 2 minutes since the last check). A new version shows a red "Update" badge: clicking it asks to
// download, and once the download is done Daybook asks to restart and install.
// If the person quits instead of restarting, a downloaded update installs on the way out.

const { EventEmitter } = require('events');

const EVERY = 5 * 60 * 1000; // background check
const ON_FOCUS_AFTER = 2 * 60 * 1000; // check on window focus if the last check is older than this

class Updater extends EventEmitter {
  constructor({ app, autoUpdater = null }) {
    super();
    this.app = app;
    this.state = { state: 'idle', current: app.getVersion(), version: null, percent: 0, message: '' };
    this.lastCheck = 0;
    this.enabled = !!autoUpdater || (app.isPackaged && process.platform !== 'linux' ? true : !!process.env.APPIMAGE);
    this.au = autoUpdater;
    if (!this.enabled) return;
    if (!this.au) {
      try { this.au = require('electron-updater').autoUpdater; } catch (_) { this.enabled = false; return; }
    }
    const au = this.au;
    au.autoDownload = false; // download only when the person says so
    au.autoInstallOnAppQuit = true;
    au.allowPrerelease = false;
    au.on('checking-for-update', () => { if (!this.busy()) this.set({ state: 'checking', message: '' }); });
    au.on('update-not-available', () => { if (!this.busy()) this.set({ state: 'current', version: null, message: '' }); });
    au.on('update-available', (i) => { if (this.state.state !== 'downloading' && this.state.state !== 'ready') this.set({ state: 'available', version: i.version, percent: 0, message: '' }); });
    au.on('download-progress', (p) => this.set({ state: 'downloading', percent: Math.round(p.percent || 0) }));
    au.on('update-downloaded', (i) => this.set({ state: 'ready', version: i.version, percent: 100, message: '' }));
    au.on('error', (e) => this.failed(e));
  }

  // An update is waiting for the person (offered, downloading or downloaded): keep showing it.
  busy() { return ['available', 'downloading', 'ready'].includes(this.state.state); }
  status() { return { ...this.state, enabled: this.enabled }; }
  set(patch) { this.state = { ...this.state, ...patch }; this.emit('status', this.status()); }

  failed(e) {
    if (this.state.state === 'downloading') this.set({ state: 'available', percent: 0, message: 'The download didn’t finish. ' + friendly(e) });
    else if (this.state.state === 'available' || this.state.state === 'ready') return; // a background check failed; keep the offer
    else this.set({ state: 'error', message: friendly(e) });
  }

  start() {
    if (!this.enabled) return;
    setTimeout(() => this.check(), 5000);
    setInterval(() => this.check(), EVERY);
    try { require('electron').powerMonitor.on('resume', () => setTimeout(() => this.check(), 15000)); } catch (_) {}
  }

  // Called when a Daybook window gets focus.
  maybeCheck() {
    if (this.enabled && Date.now() - this.lastCheck > ON_FOCUS_AFTER) this.check();
  }

  async check() {
    if (!this.enabled) { this.set({ state: 'error', message: 'Updates only work in the installed app.' }); return this.status(); }
    if (this.state.state === 'downloading' || this.state.state === 'ready' || this.state.state === 'checking') return this.status();
    this.lastCheck = Date.now();
    try { await this.au.checkForUpdates(); } catch (e) { this.failed(e); }
    return this.status();
  }

  async download() {
    if (this.state.state !== 'available') return this.status();
    this.set({ state: 'downloading', percent: 0, message: '' });
    try { await this.au.downloadUpdate(); } catch (e) { this.failed(e); }
    return this.status();
  }

  install() {
    if (this.state.state !== 'ready') return false;
    // Silent install: no installer window, Daybook just closes and reopens on the new version.
    setImmediate(() => this.au.quitAndInstall(true, true));
    return true;
  }
}

function friendly(e) {
  const m = String((e && e.message) || e || '');
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|net::ERR/i.test(m)) return 'Couldn’t reach the update server. Daybook will try again later.';
  if (/404|latest\.yml|no published versions/i.test(m)) return 'No updates have been published yet.';
  return 'Something went wrong. Daybook will try again later.';
}

module.exports = { Updater };
