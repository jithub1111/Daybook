'use strict';
// Daybook note store: one JSON file on disk, merged with Google Drive when signed in.
// Every line keeps an `updated` time and deletions leave a tombstone, so two copies
// can be merged line by line with the newest edit winning.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const pad = (n) => String(n).padStart(2, '0');
const COLS = ['notes', 'trades'];
const colOf = (c) => (COLS.includes(c) ? c : 'notes');
const dayKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

function emptyData() {
  return { version: 1, lines: {} };
}

function normalize(data) {
  if (!data || typeof data !== 'object' || typeof data.lines !== 'object' || !data.lines) return emptyData();
  const out = emptyData();
  for (const [id, l] of Object.entries(data.lines)) {
    if (!l || typeof l.t !== 'string' || typeof l.day !== 'string') continue;
    out.lines[id] = {
      id,
      day: l.day,
      t: l.t,
      text: typeof l.text === 'string' ? l.text : '',
      updated: typeof l.updated === 'number' ? l.updated : Date.parse(l.t) || 0,
      deleted: !!l.deleted,
      col: colOf(l.col),
      collapsed: !!l.collapsed,
    };
  }
  return out;
}

// Merge two data sets. For each line the copy with the newer `updated` wins;
// on a tie a deletion wins so a removed note never comes back.
function merge(a, b) {
  a = normalize(a);
  b = normalize(b);
  const out = emptyData();
  const ids = new Set([...Object.keys(a.lines), ...Object.keys(b.lines)]);
  for (const id of ids) {
    const x = a.lines[id];
    const y = b.lines[id];
    if (!x) out.lines[id] = y;
    else if (!y) out.lines[id] = x;
    else if (x.updated !== y.updated) out.lines[id] = x.updated > y.updated ? x : y;
    else out.lines[id] = x.deleted ? x : y;
  }
  return out;
}

function sameData(a, b) {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}
function sortKeys(d) {
  const lines = {};
  for (const id of Object.keys(d.lines).sort()) lines[id] = d.lines[id];
  return { version: d.version, lines };
}

class Store extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.data = emptyData();
    this.load();
  }

  load() {
    try {
      this.data = normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // Keep a copy of an unreadable file rather than overwrite it.
        try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now()); } catch (_) {}
      }
      this.data = emptyData();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }

  changed(source) {
    this.save();
    this.emit('change', source);
  }

  // Lines that are not deleted, oldest first.
  list() {
    return Object.values(this.data.lines)
      .filter((l) => !l.deleted)
      .sort((a, b) => a.t.localeCompare(b.t))
      .map(({ id, day, t, text, col, collapsed }) => ({ id, day, t, text, col, collapsed }));
  }

  // col: 'notes' (default) or 'trades'. Both columns are stamped the same way.
  add(text, now = new Date(), col = 'notes') {
    col = colOf(col);
    text = String(text || '').replace(/\s+$/, '');
    if (!text.trim()) return null;
    const id = now.getTime().toString(36) + crypto.randomBytes(4).toString('hex');
    const line = { id, day: dayKey(now), t: now.toISOString(), text, updated: Date.now(), deleted: false, col };
    this.data.lines[id] = line;
    this.changed('local');
    return { id, day: line.day, t: line.t, text, col };
  }

  // Show a long line shortened to two lines, or in full. Synced like any other change.
  setCollapsed(id, on) {
    const l = this.data.lines[id];
    if (!l || l.deleted || l.collapsed === !!on) return false;
    l.collapsed = !!on;
    l.updated = Math.max(Date.now(), l.updated + 1);
    this.changed('local');
    return true;
  }

  // Move a line to the other column. It keeps its original time stamp.
  move(id, col) {
    const l = this.data.lines[id];
    col = colOf(col);
    if (!l || l.deleted || l.col === col) return false;
    l.col = col;
    l.updated = Math.max(Date.now(), l.updated + 1);
    this.changed('local');
    return true;
  }

  edit(id, text) {
    const l = this.data.lines[id];
    if (!l || l.deleted) return false;
    text = String(text || '').replace(/\s+$/, '');
    if (!text.trim()) return this.remove(id);
    if (text === l.text) return true;
    l.text = text;
    l.updated = Math.max(Date.now(), l.updated + 1);
    this.changed('local');
    return true;
  }

  remove(id) {
    const l = this.data.lines[id];
    if (!l || l.deleted) return false;
    l.deleted = true;
    l.text = '';
    l.updated = Math.max(Date.now(), l.updated + 1);
    this.changed('local');
    return true;
  }

  // Bring in another copy (from Google Drive). Returns true when local notes changed.
  mergeIn(remote) {
    const merged = merge(this.data, remote);
    if (sameData(merged, this.data)) return false;
    this.data = merged;
    this.changed('remote');
    return true;
  }
}

module.exports = { Store, merge, normalize, dayKey, sameData, COLS };
