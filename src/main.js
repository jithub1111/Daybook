'use strict';
const { app, BrowserWindow, ipcMain, Menu, shell, safeStorage, screen, nativeTheme, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store, dayKey } = require('./store');
const { GoogleSync } = require('./sync');
const { Updater } = require('./updater');
const { Attachments, ATT_ID } = require('./attachments');
const dictateWin = require('./dictate-win');
const core = require('./shared/notes-core');
const exporter = require('./shared/export');
const { Backups } = require('./backups');

if (process.env.DAYBOOK_DATA_DIR) app.setPath('userData', process.env.DAYBOOK_DATA_DIR);
// One Daybook process; launching it again opens another full window (handy for a second monitor).
if (!app.requestSingleInstanceLock()) { app.quit(); }

const DIR = () => app.getPath('userData');
let store, sync, updater, atts, backups;
let updWin = null; // the window that started an update download
let quitting = false;
// Every Daybook window, keyed by webContents id. spec.view is one of:
//   'all'   a full Daybook window (open as many as you like, one per monitor)
//   'today' a small pad that follows the current day and has a writing box
//   'day'   one day, spec.day = 'YYYY-MM-DD'
//   'note'  one note as a sticky, spec.note = line id. Pinned stickies can also be grouped:
//           spec.link = true     own windows that move together ("Connected")
//           spec.members = [...] several stickies in one window ("Combined"); each member is the
//                                sticky it was before, so it can go back to its own window
//           spec.home            where a connected sticky was before it was connected
const wins = new Map();
const SIZES = { all: { width: 820, height: 860 }, today: { width: 420, height: 560 }, day: { width: 420, height: 560 }, note: { width: 320, height: 220 }, starred: { width: 520, height: 680 } };
const MIN = { all: [380, 420], today: [300, 240], day: [300, 240], note: [220, 130], starred: [300, 240] };

// ---------- remembered windows ----------
const layoutFile = () => path.join(DIR(), 'windows.json');
function readLayout() {
  let l = null;
  try { l = JSON.parse(fs.readFileSync(layoutFile(), 'utf8')); } catch (_) {}
  if (!l) return [];
  if (Array.isArray(l.windows)) return l.windows;
  // version 1.1 and earlier: { main, popouts }
  return [{ view: 'all', bounds: l.main }, ...(l.popouts || [])];
}
let layoutTimer = null;
function saveLayout() {
  if (quitting) return;
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(writeLayout, 400);
}
function writeLayout() {
  const windows = [...wins.values()].filter((w) => !w.win.isDestroyed()).map((w) => ({ ...w.spec, bounds: w.win.getBounds(), onTop: w.win.isAlwaysOnTop() }));
  if (!windows.some((w) => w.view === 'all')) return; // keep the last layout that had a main window
  try { fs.writeFileSync(layoutFile(), JSON.stringify({ windows }, null, 1)); } catch (_) {}
}
function onScreen(b) {
  if (!b || !Number.isFinite(b.x)) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y >= a.y - 10 && b.y < a.y + a.height - 40;
  });
  return visible ? b : null;
}

// ---------- zoom (per window, remembered) ----------
const ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
function setZoom(wc, step) {
  if (!wc || wc.isDestroyed()) return 1;
  const cur = wc.getZoomFactor();
  let next = 1;
  if (step > 0) next = ZOOMS.find((z) => z > cur + 0.001) || ZOOMS[ZOOMS.length - 1];
  else if (step < 0) next = [...ZOOMS].reverse().find((z) => z < cur - 0.001) || ZOOMS[0];
  wc.setZoomFactor(next);
  const w = wins.get(wc.id);
  if (w) { const { zoom, ...rest } = w.spec; w.spec = Math.abs(next - 1) > 0.001 ? { ...rest, zoom: next } : rest; saveLayout(); }
  wc.send('zoom:changed', next);
  return next;
}

// ---------- settings ----------
const settingsFile = () => path.join(DIR(), 'settings.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {}; } catch (_) { return {}; } }
function writeSettings(patch) {
  const s = { ...readSettings(), ...patch };
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 1)); } catch (_) {}
  return s;
}
// Start Daybook when the computer starts, so sticky notes and other windows come back after a reboot.
// On by default in the installed app; the person can turn it off from File or the settings panel.
const canStartAtLogin = () => app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin');
function startAtLogin() { return canStartAtLogin() && readSettings().startAtLogin !== false; }
function applyStartAtLogin(on) {
  writeSettings({ startAtLogin: !!on });
  if (canStartAtLogin()) { try { app.setLoginItemSettings({ openAtLogin: !!on }); } catch (_) {} }
  buildMenu();
  broadcast('settings:changed', settingsNow());
}
const quickInfo = () => ({ quickKey: quickKey(), quickKeyOk });
const settingsNow = () => ({ startAtLogin: startAtLogin(), canStartAtLogin: canStartAtLogin(), ...quickInfo() });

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
const cleanBounds = (b) => (b && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k])) ? { x: b.x, y: b.y, width: b.width, height: b.height } : null);
function cleanSpec(spec) {
  const view = ['all', 'today', 'day', 'note', 'starred'].includes(spec && spec.view) ? spec.view : 'today';
  if (view === 'day' && !/^\d{4}-\d{2}-\d{2}$/.test(spec.day || '')) return { view: 'today' };
  if (view === 'note' && !spec.note) return null;
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
  const st = spec.style || {};
  const font = typeof st.font === 'string' && /^[A-Za-z0-9 ]{1,40}$/.test(st.font) ? { font: st.font } : {};
  const style = view === 'note' && hex(st.bg) && hex(st.fg) ? { style: { bg: st.bg, fg: st.fg, ...font } } : {};
  const z = Number(spec.zoom);
  const zoom = Number.isFinite(z) && z >= 0.5 && z <= 2.5 && Math.abs(z - 1) > 0.001 ? { zoom: Math.round(z * 100) / 100 } : {};
  const op = Number(spec.opacity);
  const opacity = Number.isFinite(op) && op >= 0.2 && op < 1 ? { opacity: Math.round(op * 100) / 100 } : {};
  const locked = view === 'note' && spec.locked === true ? { locked: true } : {}; // sticky text can't be changed until unlocked
  const group = {};
  if (view === 'note') {
    const seen = new Set();
    const members = (Array.isArray(spec.members) ? spec.members : [])
      .filter((m) => m && m.note && !seen.has(String(m.note)) && seen.add(String(m.note)))
      .map((m) => { const { members: _m, link: _l, home: _h, ...one } = cleanSpec({ ...m, view: 'note', members: null }); const b = cleanBounds(m.bounds); return b ? { ...one, bounds: b } : one; });
    if (members.length > 1) group.members = members;
    else if (spec.link === true) { group.link = true; const h = cleanBounds(spec.home); if (h) group.home = h; }
  }
  return { ...zoom, ...opacity, ...locked, ...group, view, ...(view === 'day' ? { day: spec.day } : {}), ...(view === 'note' ? { note: String(spec.note) } : {}), ...style };
}
const mainWindows = () => [...wins.values()].filter((w) => w.spec.view === 'all' && !w.win.isDestroyed()).map((w) => w.win);

// Opens a new window every time, so the same day or note can be open in several places.
function openWindow(spec, at, from, { fit = false } = {}) {
  const clean = cleanSpec(spec);
  if (!clean) return;
  const size = SIZES[clean.view];
  let bounds = onScreen(spec.bounds) || { ...size };
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) bounds = { ...size, x: Math.round(at.x - 60), y: Math.round(at.y - 20) };
  else if (!spec.bounds && from && !from.isDestroyed()) {
    // Cascade from the window that asked, so a new window never lands exactly on top of it.
    const f = from.getBounds();
    bounds = { ...size, x: f.x + 36, y: f.y + 36 };
    if (!onScreen(bounds)) delete bounds.x, delete bounds.y;
  }
  const onTop = spec.onTop != null ? !!spec.onTop : clean.view === 'note';
  // Sticky notes have no system title bar: the note's own top strip is the handle, so the whole note is its color.
  const win = new BrowserWindow(baseOptions({ ...bounds, minWidth: MIN[clean.view][0], minHeight: MIN[clean.view][1], alwaysOnTop: onTop, ...(clean.view === 'note' ? { frame: false, backgroundColor: (clean.style && clean.style.bg) || '#fff4b8' } : {}) }));
  lockDown(win);
  const id = win.webContents.id;
  wins.set(id, { win, spec: clean, pos: win.getBounds(), used: ++useCount });
  const { style, opacity, zoom, locked, members, link, home, ...q } = clean;
  if (zoom) win.webContents.once('did-finish-load', () => { win.webContents.setZoomFactor(zoom); win.webContents.send('zoom:changed', zoom); });
  win.webContents.on('zoom-changed', (_e, dir) => setZoom(win.webContents, dir === 'in' ? 1 : -1));
  if (onTop) win.setAlwaysOnTop(true, 'floating');
  if (clean.opacity) win.setOpacity(clean.opacity);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { ...q, ...(style ? { bg: style.bg, fg: style.fg, ...(style.font ? { font: style.font } : {}) } : {}), ...(locked ? { locked: '1' } : {}), ...(members ? { notes: JSON.stringify(members.map((m) => m.note)) } : {}), ...(fit ? { fit: '1' } : {}), popout: clean.view === 'all' ? '0' : '1' } });
  win.on('resize', () => { const w = wins.get(id); if (w) w.pos = win.getBounds(); saveLayout(); });
  win.on('move', () => { moveConnected(id); saveLayout(); });
  if (clean.view === 'note') { win.on('always-on-top-changed', () => tellStickies()); win.webContents.once('did-finish-load', () => tellStickies()); }
  if (clean.view === 'all') win.on('close', () => { if (mainWindows().length === 1) writeLayout(); });
  win.on('closed', () => {
    wins.delete(id);
    saveLayout();
    if (clean.view === 'note' && !quitting) tellStickies();
    // When the last full Daybook window closes, quit, so pop-outs never get stranded.
    if (!quitting && clean.view === 'all' && mainWindows().length === 0) app.quit();
  });
  saveLayout();
  return win;
}

// ---------- groups of pinned sticky notes ----------
const pinnedStickies = () => [...wins.entries()].filter(([, w]) => w.spec.view === 'note' && !w.win.isDestroyed() && w.win.isAlwaysOnTop()).map(([id, w]) => ({ id, ...w }));
const groupMode = (spec) => (spec.members ? 'combined' : spec.link ? 'connected' : 'separate');
const noteTime = (id) => { const l = store.data.lines[id]; return l ? String(l.t) : ''; };
const byTime = (a, b) => { const x = noteTime(a), y = noteTime(b); return x < y ? -1 : x > y ? 1 : 0; };
// Tells every sticky how many are pinned and how it's grouped, so it can show its Group button.
let tellT = null;
function tellStickies() {
  clearTimeout(tellT);
  tellT = setTimeout(() => {
    if (quitting) return;
    for (const w of wins.values()) if (w.spec.view === 'note' && !w.win.isDestroyed()) w.win.webContents.send('stickies:changed', stickyInfo(w));
  }, 30);
}
const stickyInfo = (w) => ({ count: pinnedStickies().length, mode: groupMode(w.spec), pinned: w.win.isAlwaysOnTop() });
// The sticky this window would be on its own, with the place to put it.
const alone = (w) => { const { members, link, home, ...one } = w.spec; return { ...one, bounds: home || w.win.getBounds(), onTop: true }; };

// Put every sticky back in its own window where it was.
function separateStickies() {
  for (const w of pinnedStickies()) {
    const real = wins.get(w.id);
    if (w.spec.members) {
      for (const m of w.spec.members) openWindow({ ...m, style: m.style || w.spec.style, onTop: true });
      w.win.close();
    } else if (w.spec.link) {
      const { link, home, ...one } = w.spec;
      real.spec = one;
      if (onScreen(home)) { w.win.setBounds(home); real.pos = home; }
    }
  }
}
// Stack the pinned stickies edge to edge under the first one; they then move together.
function connectStickies(at, width) {
  const area = screen.getDisplayMatching(at).workArea;
  const list = pinnedStickies().filter((w) => !w.spec.members).sort((a, b) => byTime(a.spec.note, b.spec.note));
  const boxes = list.map((w) => w.win.getBounds());
  const total = boxes.reduce((n, b) => n + b.height, 0);
  let x = Math.max(area.x, Math.min(at.x, area.x + area.width - width));
  const top = Math.max(area.y, Math.min(at.y, area.y + area.height - total));
  let y = top;
  const dir = x + width * 2 <= area.x + area.width ? 1 : -1; // more than fits top to bottom: next column
  list.forEach((w, i) => {
    const real = wins.get(w.id), h = boxes[i].height;
    if (y > top && y + h > area.y + area.height) { x += dir * width; y = top; }
    real.spec = cleanSpec({ ...w.spec, link: true, home: w.spec.home || boxes[i] });
    real.pos = { x, y, width, height: h };
    w.win.setBounds(real.pos);
    y += h;
  });
}
// One sticky window with all the pinned notes in it, oldest first.
function combineStickies(me) {
  const list = pinnedStickies();
  const members = list.flatMap((w) => w.spec.members || [alone(w)]).sort((a, b) => byTime(a.note, b.note));
  const b = me.win.getBounds();
  const { members: _m, link, home, ...look } = me.spec;
  const spec = { ...look, note: members[0].note, members, locked: list.some((w) => w.spec.locked), onTop: true, bounds: b };
  openWindow(spec, null, null, { fit: true });
  for (const w of list) w.win.close();
}
function arrangeStickies(id, mode) {
  const me = wins.get(id);
  if (!me || me.spec.view !== 'note' || !me.win.isAlwaysOnTop() || mode === groupMode(me.spec) && !pinnedStickies().some((w) => groupMode(w.spec) !== mode)) return;
  const at = me.win.getBounds();
  if (mode === 'separate') separateStickies();
  else if (mode === 'connected') {
    for (const w of pinnedStickies()) if (w.spec.members) { for (const m of w.spec.members) openWindow({ ...m, style: m.style || w.spec.style, onTop: true }); w.win.destroy(); }
    connectStickies(at, at.width);
  } else if (mode === 'combined' && pinnedStickies().flatMap((w) => w.spec.members || [w]).length > 1) combineStickies(me);
  saveLayout(); tellStickies();
}
// A new sticky joins the group that's there, if that's turned on in the Group menu.
function joinGroup(spec) {
  if (!readSettings().stickyJoin) return false;
  const group = pinnedStickies().find((w) => w.spec.members || w.spec.link);
  if (!group) return false;
  const real = wins.get(group.id);
  if (group.spec.members) {
    if (!group.spec.members.some((m) => m.note === String(spec.note))) setMembers(real, [...group.spec.members, { view: 'note', note: spec.note }].sort((a, b) => byTime(a.note, b.note)));
    group.win.moveTop();
    return true;
  }
  const linked = pinnedStickies().filter((w) => w.spec.link);
  const first = linked.map((w) => w.win.getBounds()).sort((a, b) => a.y - b.y)[0];
  const { members, link, home, ...look } = group.spec;
  openWindow({ ...look, locked: false, note: spec.note, onTop: true, bounds: { ...first, x: first.x + 36, y: first.y + 36, height: SIZES.note.height } });
  connectStickies(first, first.width);
  saveLayout(); tellStickies();
  return true;
}
function setMembers(w, members) {
  const { members: _m, ...rest } = w.spec;
  w.spec = cleanSpec({ ...rest, note: members[0].note, ...(members.length > 1 ? { members } : {}) });
  w.win.webContents.send('sticky:notes', members.map((m) => m.note));
  saveLayout(); tellStickies();
}
// Send a note into a sticky window that's already open. With several open, a list asks which one,
// and each window shows its number while the list is up.
const stickyNotes = (w) => (w.spec.members ? w.spec.members.map((m) => m.note) : [w.spec.note]);
function windowLabel(w, i) {
  const ids = stickyNotes(w), l = store.data.lines[ids[0]];
  let t = ((l && !l.deleted && l.text) || '').split('\n')[0].trim() || 'note';
  if (t.length > 34) t = t.slice(0, 33) + '…';
  return `Window ${i + 1}: ${t}${ids.length > 1 ? ` + ${ids.length - 1} more` : ''}`.replace(/&/g, '&&'); // a single & would underline a letter
}
function putInto(w, note, i) {
  if (!w || w.win.isDestroyed()) return null;
  const had = stickyNotes(w).includes(note);
  if (!had) setMembers(w, [...(w.spec.members || [{ ...alone(w) }]), { view: 'note', note }].sort((a, b) => byTime(a.note, b.note)));
  if (w.win.isMinimized()) w.win.restore();
  w.win.moveTop();
  return { window: i + 1, had };
}
function sendToWindow(from, note) {
  const open = [...wins.values()].filter((w) => w.spec.view === 'note' && !w.win.isDestroyed());
  if (!open.length) return { none: true };
  if (open.length === 1) return putInto(open[0], note, 0);
  return new Promise((resolve) => {
    const number = (on) => open.forEach((w, i) => { if (!w.win.isDestroyed()) w.win.webContents.send('sticky:number', on ? i + 1 : 0); });
    number(true);
    Menu.buildFromTemplate(open.map((w, i) => ({ label: windowLabel(w, i), click: () => resolve(putInto(w, note, i)) })))
      .popup({ window: from, callback: () => { number(false); setTimeout(() => resolve(null), 300); } }); // null: closed without picking
  });
}

// Dragging one connected sticky moves the others with it. Only the one you're dragging leads.
function moveConnected(id) {
  const w = wins.get(id); if (!w || w.win.isDestroyed()) return;
  const now = w.win.getBounds(), was = w.pos;
  if (!w.spec.link || !w.win.isFocused()) { if (!w.spec.link) w.pos = now; return; }
  w.pos = now;
  if (now.width !== was.width || now.height !== was.height) return; // resized from the top or left edge
  const dx = now.x - was.x, dy = now.y - was.y;
  if (!dx && !dy) return;
  for (const [oid, o] of wins) {
    if (oid === id || !o.spec.link || o.win.isDestroyed()) continue;
    o.pos = { ...o.pos, x: o.pos.x + dx, y: o.pos.y + dy };
    o.win.setBounds(o.pos);
  }
}

// ---------- bring every Daybook window forward together ----------
// Coming to Daybook from another program (clicking any of its windows) lifts the others above that
// program's windows too, on every monitor. They keep their order; minimized ones stay minimized.
let useCount = 0, daybookActive = false, awayT = null;
function onWindowFocus(win) {
  clearTimeout(awayT);
  if (win === quickWin || win === remindWin) return; // small helpers: they don't bring the rest along
  if (Date.now() - quickHidAt < 400) return; // Windows may pick a Daybook window when the quick note closes
  const me = wins.get(win.webContents.id);
  if (me) me.used = ++useCount;
  if (daybookActive) return;
  daybookActive = true;
  const others = [...wins.values()].filter((w) => w.win !== win && !w.win.isDestroyed() && w.win.isVisible() && !w.win.isMinimized()).sort((a, b) => a.used - b.used);
  for (const w of others) w.win.moveTop();
  if (others.length) win.moveTop();
}
function onWindowBlur() {
  clearTimeout(awayT);
  awayT = setTimeout(() => { if (!BrowserWindow.getFocusedWindow()) daybookActive = false; }, 80);
}

// ---------- small helper windows ----------
// Quick note and the reminder pop-up. They aren't Daybook windows: not remembered, not brought forward.
function helperWindow(view, size, extra) {
  const win = new BrowserWindow(baseOptions({ ...size, frame: false, resizable: false, minimizable: view === 'quick', maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, ...extra }));
  win.setAlwaysOnTop(true, 'pop-up-menu'); // above pinned stickies
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { view, popout: '1' } });
  return win;
}

// Quick note: a shortcut that works in any program opens a small writing box; Enter saves the note
// and goes back to what you were doing.
const QUICK_KEY = 'Control+Alt+N';
let quickWin = null, quickHidAt = 0, quickKeyOk = false;
const quickKey = () => { const k = readSettings().quickKey; return typeof k === 'string' ? k : QUICK_KEY; }; // '' is off
function setQuickKey(key) {
  globalShortcut.unregisterAll();
  quickKeyOk = false;
  if (key) { try { quickKeyOk = globalShortcut.register(key, toggleQuick); } catch (_) {} }
  return quickKeyOk || !key;
}
function toggleQuick() { if (quickWin && !quickWin.isDestroyed() && quickWin.isVisible() && !quickWin.isMinimized()) hideQuick(); else showQuick(); }
function showQuick() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const place = () => {
    const b = quickWin.getBounds();
    quickWin.setOpacity(1);
    if (quickWin.isMinimized()) quickWin.restore();
    quickWin.setBounds({ ...b, x: Math.round(area.x + (area.width - b.width) / 2), y: Math.round(area.y + area.height * 0.25) });
    quickWin.show(); quickWin.focus();
    quickWin.webContents.send('quick:open');
  };
  if (quickWin && !quickWin.isDestroyed()) return place();
  quickWin = helperWindow('quick', { width: 560, height: 120 });
  quickWin.once('ready-to-show', place);
  quickWin.on('closed', () => { quickWin = null; });
}
function hideQuick() {
  if (!quickWin || quickWin.isDestroyed()) return;
  quickHidAt = Date.now();
  // On Windows only minimizing hands the keyboard back to the program you came from.
  if (process.platform === 'win32') { quickWin.setOpacity(0); quickWin.minimize(); }
  quickWin.hide();
}

// Reminders: when one is due, a small window comes up in the corner and stays until you answer it.
// Done takes the reminder off the note, so it's gone on your other computers too.
let remindWin = null;
const remindClosed = new Set(); // closed with × without answering: 'id time', until Daybook restarts
const dueReminders = () => { const now = new Date().toISOString(); return store.list().filter((l) => l.remind && l.remind <= now && !remindClosed.has(l.id + ' ' + l.remind)).sort((a, b) => a.remind.localeCompare(b.remind)); };
let remindSeen = '';
function checkReminders() {
  const due = dueReminders(), key = due.map((l) => l.id + l.remind).join();
  if (!due.length) { remindSeen = ''; if (remindWin && !remindWin.isDestroyed()) remindWin.close(); return; }
  const more = due.some((l) => !remindSeen.includes(l.id + l.remind));
  remindSeen = key;
  if (!remindWin || remindWin.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea, w = 360, h = 170;
    remindWin = helperWindow('remind', { width: w, height: h, x: area.x + area.width - w - 16, y: area.y + area.height - h - 16 });
    const win = remindWin;
    win.once('ready-to-show', () => { if (!win.isDestroyed()) { win.showInactive(); shell.beep(); } }); // doesn't take the keyboard
    win.on('closed', () => { if (remindWin === win) remindWin = null; });
  } else {
    remindWin.webContents.send('remind:changed');
    if (more) { remindWin.showInactive(); shell.beep(); }
  }
}
function fitHelper(win, height, up) {
  if (!win || win.isDestroyed() || !(height > 0)) return;
  const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea, h = Math.min(Math.ceil(height), Math.round(area.height * 0.7));
  if (h !== b.height) win.setBounds({ ...b, height: h, y: up ? b.y + b.height - h : b.y });
}

// ---------- export ----------
async function exportNotes(win, o) {
  o = o || {};
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  const opts = { from: day(o.from), to: day(o.to), col: typeof o.col === 'string' ? o.col : '', starred: !!o.starred };
  const notes = exporter.pick(store.list(), store.columns(), opts);
  if (!notes.length) return { empty: true };
  const pdf = o.format === 'pdf', ext = pdf ? 'pdf' : 'xlsx';
  const col = opts.col && store.columns().find((c) => c.id === opts.col);
  const first = opts.from || notes[0].day, last = opts.to || notes[notes.length - 1].day;
  const name = ['Daybook', col && col.name, first === last ? first : first + ' to ' + last].filter(Boolean).join(' ');
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name.replace(/[\\/:*?"<>|]/g, '-') + '.' + ext), filters: [{ name: pdf ? 'PDF' : 'Excel spreadsheet', extensions: [ext] }] });
  if (r.canceled || !r.filePath) return { canceled: true };
  fs.writeFileSync(r.filePath, pdf ? await makePdf(notes, name, o.use24 !== false) : exporter.xlsx(notes));
  return { ok: true, file: r.filePath, count: notes.length };
}
async function makePdf(notes, title, use24) {
  for (const l of notes) for (const a of l.atts) if (a.kind === 'image' && !atts.has(a.id)) { try { await sync.attFetch(a.id); } catch (_) {} }
  const image = (a) => { const b = atts.read(a.id); return b ? `data:${a.mime};base64,${b.toString('base64')}` : null; };
  const tmp = path.join(app.getPath('temp'), 'daybook-export-' + process.pid + '-' + Date.now() + '.html');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    fs.writeFileSync(tmp, exporter.html(notes, { title, use24, image }));
    await win.loadFile(tmp);
    return await win.webContents.printToPDF({ printBackground: true, margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 }, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888"><span class="pageNumber"></span> / <span class="totalPages"></span></div>' });
  } finally { win.destroy(); try { fs.unlinkSync(tmp); } catch (_) {} }
}

function focusMain() {
  const m = BrowserWindow.getFocusedWindow();
  const target = mainWindows().includes(m) ? m : mainWindows()[0];
  if (target) { if (target.isMinimized()) target.restore(); target.show(); target.focus(); return target; }
  return openWindow({ view: 'all' });
}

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
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => openWindow({ view: 'all' }, null, BrowserWindow.getFocusedWindow()) },
        { label: 'New Today Pad', accelerator: 'CmdOrCtrl+Shift+N', click: () => openWindow({ view: 'today' }, null, BrowserWindow.getFocusedWindow()) },
        { label: 'Quick Note', click: () => showQuick() },
        { label: 'Show Main Window', accelerator: 'CmdOrCtrl+Shift+0', click: () => focusMain() },
        { type: 'separator' },
        { label: 'Open Notes Folder', click: () => shell.openPath(DIR()) },
        { label: 'Sync Now', accelerator: 'CmdOrCtrl+R', click: () => sync.syncNow().catch(() => {}) },
        ...(canStartAtLogin() ? [{ label: 'Start Daybook When Computer Starts', type: 'checkbox', checked: startAtLogin(), click: (item) => applyStartAtLogin(item.checked) }] : []),
        { label: 'Check for Updates…', click: () => { updater.check(); focusMain().webContents.send('ui:showUpdate'); } },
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
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: (_, w) => w && setZoom(w.webContents, 1) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', visible: false, click: (_, w) => w && setZoom(w.webContents, 1) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: (_, w) => w && setZoom(w.webContents, -1) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: (_, w) => w && setZoom(w.webContents, 0) },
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
  ipcMain.handle('notes:add', (_e, text, col, list) => store.add(text, new Date(), col, list));
  ipcMain.handle('notes:addAtts', (_e, id, list) => store.addAtts(id, list));
  ipcMain.handle('notes:removeAtt', (_e, id, attId) => store.removeAtt(id, attId));
  // Pictures and recordings: saved as files here; a note then lists them.
  // Talk to type: Windows voice typing (Win+H) in the window you clicked from.
  ipcMain.handle('dictate:press', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && !w.isFocused()) w.focus();
    return dictateWin.press();
  });
  ipcMain.handle('att:save', (_e, bytes, meta) => {
    const id = core.newAttId();
    const size = atts.write(id, bytes);
    return core.cleanAtt({ ...(meta || {}), id, size });
  });
  ipcMain.handle('att:get', async (_e, id) => {
    if (!ATT_ID.test(String(id))) return null;
    if (!atts.has(id)) { try { await sync.attFetch(id); } catch (_) {} }
    const b = atts.read(id);
    return b ? new Uint8Array(b) : null;
  });
  ipcMain.handle('notes:collapse', (_e, id, on) => store.setCollapsed(id, on));
  ipcMain.handle('notes:star', (_e, id, on) => store.setStarred(id, on));
  ipcMain.handle('notes:remind', (_e, id, when) => store.setRemind(id, when));
  ipcMain.handle('notes:move', (_e, id, col) => store.move(id, col));
  ipcMain.handle('notes:columns', () => store.columns());
  ipcMain.handle('notes:setColumns', (_e, list, initial) => store.setColumns(list, initial));
  ipcMain.handle('notes:edit', (_e, id, text) => store.edit(id, text));
  ipcMain.handle('notes:remove', (_e, id) => store.remove(id));
  ipcMain.handle('notes:restore', (_e, id, text, list) => store.restore(id, text, list));
  ipcMain.handle('notes:today', () => dayKey(new Date()));

  ipcMain.handle('win:popout', (e, spec, at) => {
    // There's one Starred notes window: asking again brings it to the front.
    if (spec && spec.view === 'starred') {
      const open = [...wins.values()].find((w) => w.spec.view === 'starred' && !w.win.isDestroyed());
      if (open) { if (open.win.isMinimized()) open.win.restore(); open.win.show(); open.win.focus(); return; }
    }
    if (spec && spec.view === 'note' && spec.note && joinGroup(spec)) return;
    openWindow(spec || { view: 'today' }, at, sender(e));
  });
  ipcMain.handle('win:newMain', (e) => { openWindow({ view: 'all' }, null, sender(e)); });
  ipcMain.handle('win:close', (e) => { const w = sender(e); if (w) w.close(); });
  ipcMain.handle('win:dock', (e) => { const w = sender(e); if (mainWindows().includes(w)) return; focusMain(); if (w) w.close(); });
  // See-through: 1 is solid, lower lets what's behind the window show through. Saved with the window.
  ipcMain.handle('win:zoom', (e, step) => (step == null ? e.sender.getZoomFactor() : setZoom(e.sender, step)));
  ipcMain.handle('win:opacity', (e, v) => {
    const w = wins.get(e.sender.id); if (!w) return 1;
    if (v != null) {
      const o = Math.min(1, Math.max(0.2, Number(v) || 1));
      w.win.setOpacity(o);
      const { opacity, ...rest } = w.spec;
      w.spec = o < 1 ? { ...rest, opacity: Math.round(o * 100) / 100 } : rest;
      saveLayout();
    }
    return w.win.getOpacity();
  });
  ipcMain.handle('win:setStyle', (e, style) => {
    const w = wins.get(e.sender.id); if (!w) return false;
    const c = cleanSpec({ ...w.spec, style });
    if (c) { w.spec = c; saveLayout(); }
    return true;
  });
  // Lock a sticky note's text (remembered with the window).
  ipcMain.handle('win:lock', (e, on) => {
    const w = wins.get(e.sender.id); if (!w) return false;
    const c = cleanSpec({ ...w.spec, locked: !!on });
    if (c) { w.spec = c; saveLayout(); }
    return !!(c && c.locked);
  });
  // The Group menu on a sticky note. It's a system menu, so it isn't cut off by a small sticky.
  ipcMain.handle('sticky:info', (e) => { const w = wins.get(e.sender.id); return w ? stickyInfo(w) : null; });
  ipcMain.handle('sticky:arrange', (e, mode) => arrangeStickies(e.sender.id, mode));
  ipcMain.handle('sticky:menu', (e) => {
    const id = e.sender.id, w = wins.get(id); if (!w) return;
    const mode = groupMode(w.spec);
    const item = (m, label) => ({ label, type: 'radio', checked: mode === m, click: () => arrangeStickies(id, m) });
    Menu.buildFromTemplate([
      item('separate', 'Separate: each in its own window'),
      item('connected', 'Connected: stacked, move together'),
      item('combined', 'Combined: all in one note'),
      { type: 'separator' },
      { label: 'New sticky notes join the group', type: 'checkbox', checked: !!readSettings().stickyJoin, click: (i) => writeSettings({ stickyJoin: i.checked }) },
    ]).popup({ window: w.win });
  });
  ipcMain.handle('sticky:sendTo', (e, note) => (store.data.lines[note] ? sendToWindow(sender(e), String(note)) : null));
  // Take one note out of a combined sticky, back into its own window.
  ipcMain.handle('sticky:takeOut', (e, note) => {
    const w = wins.get(e.sender.id); if (!w || !w.spec.members) return;
    const m = w.spec.members.find((x) => x.note === note); if (!m) return;
    openWindow({ ...m, style: m.style || w.spec.style, onTop: true }, null, w.win);
    setMembers(w, w.spec.members.filter((x) => x !== m));
  });
  // Make the sticky as tall as its notes, as far as the screen allows.
  ipcMain.handle('sticky:fit', (e, height) => {
    const w = wins.get(e.sender.id); if (!w || !(height > 0)) return;
    const b = w.win.getBounds(), area = screen.getDisplayMatching(b).workArea;
    const h = Math.min(area.height, Math.max(MIN.note[1], Math.ceil(height * e.sender.getZoomFactor())));
    w.win.setBounds({ ...b, height: h, y: Math.max(area.y, Math.min(b.y, area.y + area.height - h)) });
  });
  // Pinning or unpinning never sends the window behind others: it stays in front and keeps focus.
  ipcMain.handle('win:pin', (e, on) => {
    const w = sender(e); if (!w) return false;
    if (on) w.setAlwaysOnTop(true, 'floating'); else w.setAlwaysOnTop(false);
    const s = wins.get(e.sender.id);
    if (!on && s && s.spec.link) { const { link, home, ...one } = s.spec; s.spec = one; s.pos = w.getBounds(); } // unpinned: leaves the group
    w.moveTop(); w.focus();
    saveLayout();
    return w.isAlwaysOnTop();
  });
  ipcMain.handle('win:isPinned', (e) => { const w = sender(e); return !!w && w.isAlwaysOnTop(); });
  ipcMain.handle('win:bounds', (e) => { const w = sender(e); return w ? w.getBounds() : null; });

  ipcMain.handle('sync:status', () => sync.status());
  ipcMain.handle('sync:signin', async () => { try { await sync.signIn(); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('sync:signout', () => sync.signOut());
  ipcMain.handle('sync:now', async () => { try { await sync.syncNow(); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('sync:configure', (_e, id, secret) => { try { sync.saveConfig(id, secret); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle('update:status', () => updater.status());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:download', (e) => { updWin = e.sender.id; return updater.download(); });
  ipcMain.handle('update:install', () => updater.install());
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('settings:get', () => settingsNow());
  ipcMain.handle('settings:startAtLogin', (_e, on) => { applyStartAtLogin(on); return startAtLogin(); });
  ipcMain.handle('settings:quickKey', (_e, key) => {
    const before = quickKey();
    key = String(key || '');
    if (!setQuickKey(key)) { setQuickKey(before); return { ok: false, ...quickInfo() }; } // taken by another program
    writeSettings({ quickKey: key });
    broadcast('settings:changed', settingsNow());
    return { ok: true, ...quickInfo() };
  });
  ipcMain.handle('quick:hide', () => hideQuick());
  ipcMain.handle('quick:fit', (_e, h) => fitHelper(quickWin, h, false));
  ipcMain.handle('remind:due', () => dueReminders());
  ipcMain.handle('remind:close', () => { for (const l of dueReminders()) remindClosed.add(l.id + ' ' + l.remind); checkReminders(); });
  ipcMain.handle('remind:fit', (_e, h) => fitHelper(remindWin, h, true));
  ipcMain.handle('remind:open', (_e, id) => {
    const had = mainWindows().length > 0, w = focusMain();
    const show = () => w.webContents.send('ui:showNote', id);
    if (had) show(); else w.webContents.once('did-finish-load', () => setTimeout(show, 500));
  });
  ipcMain.handle('backups:list', () => { backups.make(); return backups.list(); });
  ipcMain.handle('backups:diff', (_e, name) => backups.diff(name));
  ipcMain.handle('backups:restore', (_e, name, ids) => backups.restore(name, Array.isArray(ids) ? ids.map(String) : []));
  ipcMain.handle('export:save', async (e, o) => { try { return await exportNotes(sender(e), o); } catch (err) { return { error: err.message }; } });
  ipcMain.handle('app:openDataFolder', () => shell.openPath(DIR()));
  ipcMain.handle('app:openSetupGuide', () => shell.openExternal('https://console.cloud.google.com/apis/credentials'));
}

// ---------- start ----------
app.on('second-instance', () => { const w = openWindow({ view: 'all' }, null, BrowserWindow.getFocusedWindow() || mainWindows()[0]); if (w) w.focus(); });
app.on('before-quit', () => { writeLayout(); quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); dictateWin.close(); });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  store = new Store(path.join(DIR(), 'notes.json'));
  atts = new Attachments(path.join(DIR(), 'attachments'));
  sync = new GoogleSync({
    store,
    atts,
    dir: DIR(),
    configPaths: [path.join(DIR(), 'google-oauth.json'), path.join(__dirname, 'google-oauth.json')],
    openBrowser: (url) => shell.openExternal(url),
    crypt: safeStorage,
  });
  updater = new Updater({ app });
  updater.on('status', (s) => {
    broadcast('update:changed', s);
    // Download finished while Daybook was in the background: flash the window that asked for it.
    if (s.state === 'ready' && updWin != null) {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.id === updWin);
      if (w && !w.isFocused()) w.flashFrame(true);
    }
  });
  backups = new Backups(path.join(DIR(), 'backups'), store);
  const backUp = () => { try { backups.make(); } catch (_) {} };
  backUp(); // before anything syncs or changes
  setInterval(backUp, 60 * 60 * 1000);
  store.on('change', () => { broadcast('notes:changed'); checkReminders(); });
  sync.on('status', (s) => broadcast('sync:changed', s));

  registerIpc();
  buildMenu();
  const layout = readLayout();
  if (!layout.some((w) => w.view === 'all')) layout.unshift({ view: 'all' });
  for (const w of layout) openWindow(w);
  if (sync.status().signedIn) sync.syncNow().catch(() => {});
  // Quick looks for phone/other-computer changes while a Daybook window is on screen.
  sync.startPolling({ onScreen: () => BrowserWindow.getAllWindows().some((w) => w.isVisible() && !w.isMinimized()) });
  // Clicking into any Daybook window looks for changes from your other computers.
  // It also checks for a new version if the last check was a while ago.
  app.on('browser-window-blur', onWindowBlur);
  app.on('browser-window-focus', (_e, win) => { onWindowFocus(win); sync.check().catch(() => {}); updater.maybeCheck(); });
  updater.start();
  setQuickKey(quickKey());
  checkReminders(); setInterval(checkReminders, 10000);
  if (canStartAtLogin()) { try { app.setLoginItemSettings({ openAtLogin: startAtLogin() }); } catch (_) {} }
  setInterval(() => { const k = dayKey(new Date()); if (k !== app._day) { app._day = k; broadcast('day:changed', k); } }, 30000);
  app._day = dayKey(new Date());
});
