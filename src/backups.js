'use strict';
// Backups of the notes on this computer, in <userData>/backups/notes-YYYY-MM-DD-HHMM.json.
// Daybook makes one when it starts and then every hour, but only when something changed. It keeps
// them all for 2 days, then the last one of each day for 90 days.
//
// Going back never throws anything away: notes that were deleted or changed since a backup can be
// brought back, and notes written after it stay.

const fs = require('fs');
const path = require('path');
const core = require('./shared/notes-core');

const NAME = /^notes-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\.json$/;
const pad = (n) => String(n).padStart(2, '0');
const DAY = 24 * 60 * 60 * 1000;

class Backups {
  constructor(dir, store) { this.dir = dir; this.store = store; }

  // [{ name, time (ms), notes }], newest first
  names() {
    let files = []; try { files = fs.readdirSync(this.dir); } catch (_) {}
    return files.map((name) => { const m = NAME.exec(name); return m && { name, day: m.slice(1, 4).join('-'), time: new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime() }; })
      .filter(Boolean).sort((a, b) => b.time - a.time);
  }
  read(name) {
    if (!NAME.test(String(name))) return null;
    try { return core.normalize(JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'))); } catch (_) { return null; }
  }
  list() { return this.names().map(({ name, time }) => { const d = this.read(name); return d && { name, time, notes: core.list(d).length }; }).filter(Boolean); }

  make(now = new Date()) {
    const data = this.store.data;
    if (!Object.keys(data.lines).length) return null;
    const last = this.names()[0], before = last && this.read(last.name);
    if (before && core.sameData(before, core.normalize(data))) return null;
    const name = `notes-${core.dayKey(now)}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
    fs.mkdirSync(this.dir, { recursive: true });
    const f = path.join(this.dir, name);
    if (fs.existsSync(f)) return null; // one a minute is plenty
    fs.writeFileSync(f + '.tmp', JSON.stringify(data));
    fs.renameSync(f + '.tmp', f);
    this.tidy(now);
    return name;
  }
  tidy(now = new Date()) {
    const seen = new Set();
    for (const b of this.names()) { // newest first, so the first of a day is its last one
      const age = now.getTime() - b.time;
      const keep = age < 2 * DAY || (age < 90 * DAY && !seen.has(b.day));
      seen.add(b.day);
      if (!keep) try { fs.unlinkSync(path.join(this.dir, b.name)); } catch (_) {}
    }
  }

  // What's different now for the notes in a backup: [{ id, t, text, now, deleted, atts }], newest first.
  diff(name) {
    const old = this.read(name); if (!old) return [];
    const cur = this.store.data.lines;
    return core.list(old).filter((l) => { const c = cur[l.id]; return !c || c.deleted || c.text !== l.text; })
      .map((l) => { const c = cur[l.id]; return { id: l.id, day: l.day, t: l.t, text: l.text, atts: l.atts.length, deleted: !c || c.deleted, now: c && !c.deleted ? c.text : '' }; })
      .reverse();
  }
  // Bring back these notes as they were. Counts as a new edit, so it reaches your other devices too.
  restore(name, ids) {
    const old = this.read(name); if (!old) return 0;
    this.make();
    const n = core.bringBack(this.store.data, old, ids);
    if (n) this.store.changed('local');
    return n;
  }
}
module.exports = { Backups };
