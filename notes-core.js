// Daybook note data, shared by the desktop app (Node) and the phone app (browser).
// Every line keeps an `updated` time and deletions leave a tombstone, so two copies
// can be merged line by line with the newest edit winning.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DaybookCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');
  // Columns: 'notes' is always the first one; 'trades' is the second one older versions had
  // (shown as "Log" by default); columns you add get ids like 'c-k3x9a'. A line keeps its column id.
  const COLS = ['notes', 'trades'];
  const COL_ID = /^[a-z0-9_-]{1,40}$/;
  const MAX_COLS = 8;
  const colOf = (c) => (typeof c === 'string' && COL_ID.test(c) ? c : 'notes');
  const defaultColumns = () => ({ list: [{ id: 'notes', name: 'Notes' }, { id: 'trades', name: 'Log' }], updated: 0 });
  const cleanName = (v, dflt) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 24) || dflt;
  // A tidy column list: valid ids, no repeats, names filled in, Notes first, at most MAX_COLS.
  function cleanColumns(list) {
    const out = [], seen = new Set();
    for (const c of Array.isArray(list) ? list : []) {
      if (!c || typeof c.id !== 'string' || !COL_ID.test(c.id) || seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({ id: c.id, name: cleanName(c.name, c.id === 'notes' ? 'Notes' : c.id === 'trades' ? 'Log' : 'Column') });
    }
    const i = out.findIndex((c) => c.id === 'notes');
    const first = i >= 0 ? out.splice(i, 1)[0] : { id: 'notes', name: 'Notes' };
    return [first, ...out].slice(0, MAX_COLS);
  }
  function normalizeColumns(c) {
    if (!c || typeof c !== 'object' || !Array.isArray(c.list)) return defaultColumns();
    return { list: cleanColumns(c.list), updated: typeof c.updated === 'number' ? c.updated : 0 };
  }
  const dayKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  function emptyData() {
    return { version: 1, lines: {}, columns: defaultColumns() };
  }

  function normalize(data) {
    if (!data || typeof data !== 'object' || typeof data.lines !== 'object' || !data.lines) return emptyData();
    const out = emptyData();
    out.columns = normalizeColumns(data.columns);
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
    // The column list is one setting: the newer one wins (on a tie, this copy's).
    out.columns = b.columns.updated > a.columns.updated ? b.columns : a.columns;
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
      // Older versions only know Notes and Log, and put a line from another column in Notes without
      // changing its time; keep the real column.
      else out.lines[id] = { ...y, starred: x.starred || y.starred, collapsed: x.collapsed || y.collapsed, col: y.col === 'notes' ? x.col : y.col };
    }
    return out;
  }

  function sortKeys(d) {
    const lines = {};
    for (const id of Object.keys(d.lines).sort()) lines[id] = d.lines[id];
    return { version: d.version, lines, columns: d.columns };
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
  // The columns, in order: [{ id, name }]. Notes is always first.
  function columns(data) { return normalizeColumns(data.columns).list; }
  // Change the column list (add, rename, remove). `initial` only fills in a list that was never set
  // (used once, to carry over column names an older version kept on this computer).
  function setColumns(data, list, initial) {
    const cur = normalizeColumns(data.columns);
    if (initial && cur.updated) return false;
    const next = cleanColumns(list);
    if (JSON.stringify(next) === JSON.stringify(cur.list)) return false;
    data.columns = { list: next, updated: initial ? 1 : Math.max(Date.now(), cur.updated + 1) };
    return true;
  }
  const newColumnId = () => 'c-' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5);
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

  return { COLS, MAX_COLS, colOf, dayKey, emptyData, normalize, merge, sameData, list, columns, setColumns, newColumnId, addLine, setCollapsed, setStarred, move, remove, restore, edit };
});
