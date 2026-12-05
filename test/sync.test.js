const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const { Store } = require('../src/store');
const { GoogleSync } = require('../src/sync');

// A fake Google: token endpoint + Drive appDataFolder holding one file.
function fakeGoogle() {
  const drive = { file: null, uploads: 0, downloads: 0, mod: null, n: 0 };
  const bump = () => { drive.mod = '2026-12-05T00:00:' + String(++drive.n).padStart(2, '0') + '.000Z'; };
  const idToken = 'x.' + Buffer.from(JSON.stringify({ email: 'george@gmail.com' })).toString('base64url') + '.y';
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url); const m = opts.method || 'GET';
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
    if (u.href.startsWith('http://127.0.0.1')) return realFetch(url, opts);
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      const p = new URLSearchParams(opts.body.toString());
      if (p.get('grant_type') === 'authorization_code') { assert.ok(p.get('code_verifier')); return json({ access_token: 'A1', refresh_token: 'R1', expires_in: 3600, id_token: idToken }); }
      return json({ access_token: 'A2', expires_in: 3600 });
    }
    if (u.pathname === '/oauth2/v2/auth') throw new Error('should open in browser');
    assert.match(opts.headers.Authorization, /^Bearer /);
    if (u.pathname === '/drive/v3/files' && m === 'GET') return json({ files: drive.file ? [{ id: 'F1', modifiedTime: drive.mod }] : [] });
    if (u.pathname === '/drive/v3/files/F1' && m === 'GET') {
      if (u.searchParams.get('alt') === 'media') { drive.downloads++; return json(drive.file); }
      return json({ id: 'F1', modifiedTime: drive.mod });
    }
    if (u.pathname === '/upload/drive/v3/files' && m === 'POST') {
      const body = opts.body; const part = body.split('\r\n\r\n')[2].split('\r\n--')[0];
      drive.file = JSON.parse(part); drive.uploads++; bump(); return json({ id: 'F1', modifiedTime: drive.mod });
    }
    if (u.pathname === '/upload/drive/v3/files/F1' && m === 'PATCH') { drive.file = JSON.parse(opts.body); drive.uploads++; bump(); return json({ id: 'F1', modifiedTime: drive.mod }); }
    return json({ error: { message: 'unexpected ' + m + ' ' + u.pathname } }, 400);
  };
  return { drive, restore: () => { global.fetch = realFetch; } };
}
const crypt = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };
function device(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daybook-' + name));
  fs.writeFileSync(path.join(dir, 'google-oauth.json'), JSON.stringify({ installed: { client_id: 'abc.apps.googleusercontent.com', client_secret: 's' } }));
  const store = new Store(path.join(dir, 'notes.json'));
  const sync = new GoogleSync({ store, dir, configPaths: [path.join(dir, 'google-oauth.json')], crypt,
    openBrowser: (url) => { // play the browser: Google redirects back with a code
      const u = new URL(url);
      http.get(u.searchParams.get('redirect_uri') + '/?code=C1&state=' + u.searchParams.get('state'), (r) => r.resume());
    } });
  return { dir, store, sync };
}

test('sign in, sync between two computers, and sign out', async () => {
  const g = fakeGoogle();
  try {
    const pc1 = device('pc1'); const pc2 = device('pc2');
    pc1.store.add('written on laptop');
    await pc1.sync.signIn();
    assert.equal(pc1.sync.status().email, 'george@gmail.com');
    assert.equal(pc1.sync.status().state, 'synced');
    assert.ok(fs.existsSync(path.join(pc1.dir, 'google-account.bin')));
    pc2.store.add('written on desktop');
    await pc2.sync.signIn();
    assert.deepEqual(pc2.store.list().map(l => l.text).sort(), ['written on desktop', 'written on laptop']);
    // pc1 picks up pc2's note on its next check, without uploading anything itself
    let up = g.drive.uploads;
    pc1.sync.lastCheck = 0; await pc1.sync.check();
    assert.equal(pc1.store.list().length, 2);
    assert.equal(g.drive.uploads, up, 'nothing new on pc1, so no upload');
    // a check with no remote change downloads nothing
    const dl = g.drive.downloads;
    pc1.sync.lastCheck = 0; await pc1.sync.check();
    assert.equal(g.drive.downloads, dl, 'unchanged Drive copy is not downloaded again');
    // an edit on pc1 reaches pc2 on pc2's next check
    pc1.store.add('typed on laptop later');
    await pc1.sync.syncNow();
    pc2.sync.lastCheck = 0; await pc2.sync.check();
    assert.ok(pc2.store.list().some((l) => l.text === 'typed on laptop later'));
    // a fresh start reads the saved sign-in
    const again = new GoogleSync({ store: pc1.store, dir: pc1.dir, configPaths: [path.join(pc1.dir, 'google-oauth.json')], crypt, openBrowser() {} });
    assert.equal(again.status().signedIn, true);
    clearTimeout(again.timer);
    await pc1.sync.signOut();
    assert.equal(pc1.sync.status().signedIn, false);
    assert.equal(pc1.store.list().length, 3, 'notes stay after sign-out');
    for (const s of [pc1.sync, pc2.sync]) clearTimeout(s.timer);
  } finally { g.restore(); }
});

test('a new note reaches the other device within seconds while its window is on screen', async () => {
  const g = fakeGoogle();
  try {
    const pc = device('pcfast'); const phone = device('phonefast');
    await pc.sync.signIn(); await phone.sync.signIn();
    let onScreen = true;
    pc.sync.startPolling({ fast: 100, slow: 2000, onScreen: () => onScreen });
    pc.sync.lastCheck = 0;
    const t0 = Date.now();
    phone.store.add('typed on the phone'); // Enter on the phone: goes up right away
    const arrived = async (text, limit) => { while (Date.now() - t0 < limit) { if (pc.store.list().some((l) => l.text === text)) return Date.now() - t0; await new Promise((r) => setTimeout(r, 50)); } return null; };
    const took = await arrived('typed on the phone', 2500);
    assert.ok(took !== null && took < 2500, 'arrived in ' + took + ' ms');
    // windows minimized: only the slow look
    onScreen = false;
    const checks = []; const orig = pc.sync.check.bind(pc.sync); pc.sync.check = () => { checks.push(Date.now()); return orig(); };
    pc.sync.lastCheck = Date.now();
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(checks.length, 0, 'no quick looks while hidden');
    clearInterval(pc.sync.poller); clearTimeout(pc.sync.timer); clearTimeout(phone.sync.timer);
  } finally { g.restore(); }
});
