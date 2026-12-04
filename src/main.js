'use strict';
const { app, BrowserWindow, ipcMain, Menu, shell, safeStorage, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store, dayKey } = require('./store');
const { GoogleSync } = require('./sync');
const { Updater } = require('./updater');

if (process.env.DAYBOOK_DATA_DIR) app.setPath('userData', process.env.DAYBOOK_DATA_DIR);
if (!app.requestSingleInstanceLock()) { app.quit(); }

const DIR = () => app.getPath('userData');
let store, sync, updater;
let mainWin = null;
let quitting = false;
const popouts = new Map(); // webContents.id -> { win, spec }

// ---------- remembered windows ----------
const layoutFile = () => path.join(DIR(), 'windows.json');
function readLayout() {
  try { return JSON.parse(fs.readFileSync(layoutFile(), 'utf8')); } catch (_) { return { main: null, popouts: [] }; }
}
let layoutTimer = null;
function saveLayout() {
  if (quitting) return;
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(writeLayout, 400);
}
function writeLayout() {
  const layout = {
    main: mainWin && !mainWin.isDestroyed() ? mainWin.getBounds() : readLayout().main,
    popouts: [...popouts.values()].filter((p) => !p.win.isDestroyed()).map((p) => ({ ...p.spec, bounds: p.win.getBounds(), onTop: p.win.isAlwaysOnTop() })),
  };
  try { fs.writeFileSync(layoutFile(), JSON.stringify(layout, null, 1)); } catch (_) {}
}
function onScreen(b) {
  if (!b) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y >= a.y - 10 && b.y < a.y + a.height - 40;
  });
  return visible ? b : null;
}

// ---------- windows ----------
const bg = () => (nativeTheme.shouldUseDarkColors ? '#11151b' : '#eef1f4');
function baseOptions(extra) {
  return {
    backgroundColor: bg(),
    show: false,
    autoHideMenuBar: true,
    title: 'Daybook',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
    ...extra,
  };
}
function lockDown(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win.show());
}

function createMain() {
  const saved = onScreen(readLayout().main);
  mainWin = new BrowserWindow(baseOptions({ width: 820, height: 860, minWidth: 380, minHeight: 420, ...(saved || {}) }));
  lockDown(mainWin);
  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { view: 'all' } });
  mainWin.on('resize', saveLayout);
  mainWin.on('move', saveLayout);
  mainWin.on('close', () => { writeLayout(); });
  mainWin.on('closed', () => {
    mainWin = null;
    // Closing the main window quits the app on every platform, so pop-outs never get stranded.
    if (!quitting) app.quit();
  });
}

// spec: { view: 'today' } follows the current day and has a writing box;
//       { view: 'day', day: 'YYYY-MM-DD' } shows one earlier day.
function openPopout(spec, at) {
  for (const p of popouts.values()) {
    if (p.spec.view === spec.view && p.spec.day === spec.day && !p.win.isDestroyed()) { p.win.focus(); return; }
  }
  let bounds = onScreen(spec.bounds) || { width: 420, height: 560 };
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) bounds = { ...bounds, x: Math.round(at.x - 60), y: Math.round(at.y - 20) };
  const win = new BrowserWindow(baseOptions({ ...bounds, minWidth: 300, minHeight: 240, alwaysOnTop: !!spec.onTop }));
  lockDown(win);
  const clean = { view: spec.view === 'day' ? 'day' : 'today', ...(spec.view === 'day' ? { day: spec.day } : {}) };
  const id = win.webContents.id;
  popouts.set(id, { win, spec: clean });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { ...clean, popout: '1' } });
  win.on('resize', saveLayout);
  win.on('move', saveLayout);
  win.on('closed', () => { popouts.delete(id); saveLayout(); broadcast('windows:changed', popoutList()); });
  broadcast('windows:changed', popoutList());
  saveLayout();
}
const popoutList = () => [...popouts.values()].map((p) => p.spec);

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}

// ---------- menu ----------
function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Today Pad', accelerator: 'CmdOrCtrl+Shift+N', click: () => openPopout({ view: 'today' }) },
        { label: 'Show Main Window', accelerator: 'CmdOrCtrl+0', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } else createMain(); } },
        { type: 'separator' },
        { label: 'Open Notes Folder', click: () => shell.openPath(DIR()) },
        { label: 'Sync Now', accelerator: 'CmdOrCtrl+R', click: () => sync.syncNow().catch(() => {}) },
        { label: 'Check for Updates…', click: () => { updater.check(); if (mainWin) mainWin.webContents.send('ui:showUpdate'); } },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Find', accelerator: 'CmdOrCtrl+F', click: (_, w) => w && w.webContents.send('ui:find') },
        { type: 'separator' },
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------
function registerIpc() {
  const sender = (e) => BrowserWindow.fromWebContents(e.sender);
  ipcMain.handle('notes:list', () => store.list());
  ipcMain.handle('notes:add', (_e, text) => store.add(text));
  ipcMain.handle('notes:edit', (_e, id, text) => store.edit(id, text));
  ipcMain.handle('notes:remove', (_e, id) => store.remove(id));
  ipcMain.handle('notes:today', () => dayKey(new Date()));

  ipcMain.handle('win:popout', (_e, spec, at) => openPopout(spec || { view: 'today' }, at));
  ipcMain.handle('win:list', () => popoutList());
  ipcMain.handle('win:dock', (e) => { const w = sender(e); if (mainWin) { mainWin.show(); mainWin.focus(); } if (w && w !== mainWin) w.close(); });
  ipcMain.handle('win:pin', (e, on) => { const w = sender(e); if (!w) return false; w.setAlwaysOnTop(!!on); saveLayout(); return w.isAlwaysOnTop(); });
  ipcMain.handle('win:isPinned', (e) => { const w = sender(e); return !!w && w.isAlwaysOnTop(); });
  ipcMain.handle('win:bounds', (e) => { const w = sender(e); return w ? w.getBounds() : null; });

  ipcMain.handle('sync:status', () => sync.status());
  ipcMain.handle('sync:signin', async () => { try { await sync.signIn(); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('sync:signout', () => sync.signOut());
  ipcMain.handle('sync:now', async () => { try { await sync.syncNow(); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('sync:configure', (_e, id, secret) => { try { sync.saveConfig(id, secret); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('update:status', () => updater.status());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => updater.install());
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:openDataFolder', () => shell.openPath(DIR()));
  ipcMain.handle('app:openSetupGuide', () => shell.openExternal('https://console.cloud.google.com/apis/credentials'));
}

// ---------- start ----------
app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.show(); mainWin.focus(); } });
app.on('before-quit', () => { writeLayout(); quitting = true; });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  store = new Store(path.join(DIR(), 'notes.json'));
  sync = new GoogleSync({
    store,
    dir: DIR(),
    configPaths: [path.join(DIR(), 'google-oauth.json'), path.join(__dirname, 'google-oauth.json')],
    openBrowser: (url) => shell.openExternal(url),
    crypt: safeStorage,
  });
  updater = new Updater({ app });
  updater.on('status', (s) => broadcast('update:changed', s));
  store.on('change', () => broadcast('notes:changed'));
  sync.on('status', (s) => broadcast('sync:changed', s));

  registerIpc();
  buildMenu();
  const layout = readLayout();
  createMain();
  for (const p of layout.popouts || []) openPopout(p);
  if (sync.status().signedIn) sync.syncNow().catch(() => {});
  updater.start();
  setInterval(() => { const k = dayKey(new Date()); if (k !== app._day) { app._day = k; broadcast('day:changed', k); } }, 30000);
  app._day = dayKey(new Date());
});
