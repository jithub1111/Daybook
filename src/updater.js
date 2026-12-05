'use strict';
// In-app updates. New versions are published as GitHub releases; Daybook checks at start-up
// and every few hours, downloads a new version in the background, and offers "Restart to update".
// If the person just quits instead, the update installs on the way out.

const { EventEmitter } = require('events');

class Updater extends EventEmitter {
  constructor({ app }) {
    super();
    this.app = app;
    this.state = { state: 'idle', current: app.getVersion(), version: null, percent: 0, message: '' };
    this.enabled = app.isPackaged && process.platform !== 'linux' ? true : !!process.env.APPIMAGE;
    this.au = null;
    if (!this.enabled) return;
    try {
      this.au = require('electron-updater').autoUpdater;
    } catch (_) { this.enabled = false; return; }
    const au = this.au;
    au.autoDownload = true;
    au.autoInstallOnAppQuit = true;
    au.allowPrerelease = false;
    au.on('checking-for-update', () => this.set({ state: 'checking', message: '' }));
    au.on('update-not-available', () => this.set({ state: 'current', version: null, message: '' }));
    au.on('update-available', (i) => this.set({ state: 'downloading', version: i.version, percent: 0 }));
    au.on('download-progress', (p) => this.set({ state: 'downloading', percent: Math.round(p.percent || 0) }));
    au.on('update-downloaded', (i) => this.set({ state: 'ready', version: i.version, percent: 100 }));
    au.on('error', (e) => this.set({ state: 'error', message: friendly(e) }));
  }

  status() { return { ...this.state, enabled: this.enabled }; }
  set(patch) { this.state = { ...this.state, ...patch }; this.emit('status', this.status()); }

  start() {
    if (!this.enabled) return;
    setTimeout(() => this.check(), 8000);
    setInterval(() => this.check(), 4 * 60 * 60 * 1000);
  }

  async check() {
    if (!this.enabled) { this.set({ state: 'error', message: 'Updates only work in the installed app.' }); return this.status(); }
    if (this.state.state === 'downloading' || this.state.state === 'ready') return this.status();
    try { await this.au.checkForUpdates(); } catch (e) { this.set({ state: 'error', message: friendly(e) }); }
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
  return 'The update check didn’t work. Daybook will try again later.';
}

module.exports = { Updater };
