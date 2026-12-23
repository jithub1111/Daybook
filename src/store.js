'use strict';
// Daybook note store: one JSON file on disk, merged with Google Drive when signed in.
// The data rules (merge, edits) live in shared/notes-core.js so the phone app uses the same ones.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const core = require('./shared/notes-core');
const { merge, normalize, dayKey, sameData, COLS, emptyData } = core;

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

  list() { return core.list(this.data); }

  // col: a column id ('notes' by default). Every column is stamped the same way.
  add(text, now = new Date(), col = 'notes', atts = []) {
    const id = now.getTime().toString(36) + crypto.randomBytes(4).toString('hex');
    const line = core.addLine(this.data, id, text, now, col, atts);
    if (line) this.changed('local');
    return line;
  }

  // Show a long line shortened to two lines, or in full. Synced like any other change.
  setCollapsed(id, on) { return this.done(core.setCollapsed(this.data, id, on)); }
  setStarred(id, on) { return this.done(core.setStarred(this.data, id, on)); }
  setRemind(id, when) { return this.done(core.setRemind(this.data, id, when)); }
  // The column list ([{ id, name }], Notes first) and changing it. Synced like notes.
  columns() { return core.columns(this.data); }
  setColumns(list, initial) { return this.done(core.setColumns(this.data, list, initial)); }
  // Move a line to another column. It keeps its original time stamp.
  move(id, col) { return this.done(core.move(this.data, id, col)); }
  edit(id, text) { const r = core.edit(this.data, id, text); return r === 'same' ? true : this.done(r); }
  remove(id) { return this.done(core.remove(this.data, id)); }
  restore(id, text, atts) { return this.done(core.restore(this.data, id, text, atts)); }
  // Pictures and recordings on a note.
  addAtts(id, atts) { return this.done(core.addAtts(this.data, id, atts)); }
  removeAtt(id, attId) { return this.done(core.removeAtt(this.data, id, attId)); }
  done(changed) { if (changed) this.changed('local'); return changed; }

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
