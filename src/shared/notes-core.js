// Daybook note data, shared by the desktop app (Node) and the phone app (browser).
// Every line keeps an `updated` time and deletions leave a tombstone, so two copies
// can be merged line by line with the newest edit winning.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DaybookCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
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
        starred: !!l.starred,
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
      else if (x.deleted || y.deleted) out.lines[id] = x.deleted ? x : y;
      // Same edit on both sides. An older Daybook that doesn't know a field (like stars) drops it
      // without changing the time, so keep the field from whichever copy has it.
      else out.lines[id] = { ...y, starred: x.starred || y.starred, collapsed: x.collapsed || y.collapsed };
    }
    return out;
  }

  function sortKeys(d) {
    const lines = {};
    for (const id of Object.keys(d.lines).sort()) lines[id] = d.lines[id];
    return { version: d.version, lines };
  }
  function sameData(a, b) {
    return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
  }

  // Lines that are not deleted, oldest first.
  function list(data) {
    return Object.values(data.lines)
      .filter((l) => !l.deleted)
      .sort((a, b) => a.t.localeCompare(b.t))
      .map(({ id, day, t, text, col, collapsed, starred }) => ({ id, day, t, text, col, collapsed, starred }));
  }

  // The edits below change `data` in place and return true when something changed.
  const bump = (l) => { l.updated = Math.max(Date.now(), l.updated + 1); };
  const clean = (text) => String(text || '').replace(/\s+$/, '');

  function addLine(data, id, text, now, col) {
    text = clean(text);
    if (!text.trim()) return null;
    const line = { id, day: dayKey(now), t: now.toISOString(), text, updated: Date.now(), deleted: false, col: colOf(col), collapsed: false, starred: false };
    data.lines[id] = line;
    return { id, day: line.day, t: line.t, text, col: line.col };
  }
  function setCollapsed(data, id, on) {
    const l = data.lines[id];
    if (!l || l.deleted || l.collapsed === !!on) return false;
    l.collapsed = !!on; bump(l); return true;
  }
  // A star marks a note as important. Synced like any other change.
  function setStarred(data, id, on) {
    const l = data.lines[id];
    if (!l || l.deleted || l.starred === !!on) return false;
    l.starred = !!on; bump(l); return true;
  }
  function move(data, id, col) {
    const l = data.lines[id];
    col = colOf(col);
    if (!l || l.deleted || l.col === col) return false;
    l.col = col; bump(l); return true;
  }
  function remove(data, id) {
    const l = data.lines[id];
    if (!l || l.deleted) return false;
    l.deleted = true; l.text = ''; bump(l); return true;
  }
  // Undo a delete: bring the line back with the text it had. It keeps its time stamp and column.
  function restore(data, id, text) {
    const l = data.lines[id];
    text = clean(text);
    if (!l || !l.deleted || !text.trim()) return false;
    l.deleted = false; l.text = text; bump(l); return true;
  }
  // Returns true (changed), 'same' (nothing to do) or false (no such line). Blank text deletes.
  function edit(data, id, text) {
    const l = data.lines[id];
    if (!l || l.deleted) return false;
    text = clean(text);
    if (!text.trim()) return remove(data, id);
    if (text === l.text) return 'same';
    l.text = text; bump(l); return true;
  }

  return { COLS, colOf, dayKey, emptyData, normalize, merge, sameData, list, addLine, setCollapsed, setStarred, move, remove, restore, edit };
});
