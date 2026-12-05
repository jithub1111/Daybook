'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Updater } = require('../src/updater');

function fakeAu({ version = '9.9.9', failDownload = false, failCheck = false } = {}) {
  const au = new EventEmitter();
  au.calls = [];
  au.checkForUpdates = async () => {
    au.calls.push('check');
    au.emit('checking-for-update');
    if (failCheck) { const e = new Error('net::ERR_INTERNET_DISCONNECTED'); au.emit('error', e); throw e; }
    au.emit('update-available', { version });
  };
  au.downloadUpdate = async () => {
    au.calls.push('download');
    au.emit('download-progress', { percent: 42.4 });
    if (failDownload) { const e = new Error('ECONNRESET'); au.emit('error', e); throw e; }
    au.emit('update-downloaded', { version });
  };
  au.quitAndInstall = () => au.calls.push('install');
  return au;
}
const app = { getVersion: () => '1.8.0', isPackaged: false };

test('a new version is offered, not downloaded, until the person says so', async () => {
  const au = fakeAu();
  const u = new Updater({ app, autoUpdater: au });
  assert.strictEqual(au.autoDownload, false);
  const seen = [];
  u.on('status', (s) => seen.push(s.state + (s.state === 'downloading' ? ':' + s.percent : '')));
  await u.check();
  assert.strictEqual(u.status().state, 'available');
  assert.strictEqual(u.status().version, '9.9.9');
  assert.deepStrictEqual(au.calls, ['check']);
  assert.strictEqual(u.install(), false, 'cannot install before downloading');

  await u.download();
  assert.strictEqual(u.status().state, 'ready');
  assert.deepStrictEqual(seen, ['checking', 'available', 'downloading:0', 'downloading:42', 'ready']);

  // A later background check doesn't hide the downloaded update.
  await u.check();
  assert.strictEqual(u.status().state, 'ready');
  assert.deepStrictEqual(au.calls, ['check', 'download']);

  assert.strictEqual(u.install(), true);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(au.calls, ['check', 'download', 'install']);
});

test('a failed download goes back to offering the update with a message', async () => {
  const u = new Updater({ app, autoUpdater: fakeAu({ failDownload: true }) });
  await u.check();
  await u.download();
  assert.strictEqual(u.status().state, 'available');
  assert.match(u.status().message, /didn’t finish/);
});

test('a failed background check keeps an update that is already offered', async () => {
  const au = fakeAu();
  const u = new Updater({ app, autoUpdater: au });
  await u.check();
  au.checkForUpdates = async () => { au.emit('checking-for-update'); const e = new Error('ETIMEDOUT'); au.emit('error', e); throw e; };
  await u.check();
  assert.strictEqual(u.status().state, 'available');
  assert.strictEqual(u.status().message, '');
});

test('checking when a window gets focus waits 10 minutes between checks', async () => {
  const au = fakeAu({ failCheck: true });
  const u = new Updater({ app, autoUpdater: au });
  u.maybeCheck(); await new Promise((r) => setImmediate(r));
  u.maybeCheck(); await new Promise((r) => setImmediate(r));
  assert.strictEqual(au.calls.length, 1);
  u.lastCheck -= 11 * 60 * 1000;
  u.maybeCheck(); await new Promise((r) => setImmediate(r));
  assert.strictEqual(au.calls.length, 2);
});
