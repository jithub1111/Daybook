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

  // Pictures and voice recordings: a note can carry a few. The files themselves are kept next to
  // the notes (and in Drive as daybook-att-<id>); the note only lists them.
  const ATT_ID = /^[a-z0-9-]{6,48}$/;
  const MAX_ATTS = 12;
  const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 100) / 100 : undefined);
  function cleanAtt(a) {
    if (!a || typeof a.id !== 'string' || !ATT_ID.test(a.id)) return null;
    const kind = a.kind === 'audio' ? 'audio' : a.kind === 'image' ? 'image' : null;
    if (!kind) return null;
    const mime = typeof a.mime === 'string' && /^(image|audio)\/[a-z0-9.+-]{1,40}(;[ a-z0-9=.,"-]{0,60})?$/i.test(a.mime) ? a.mime : (kind === 'image' ? 'image/png' : 'audio/webm');
    const out = { id: a.id, kind, mime };
    const w = num(a.w, 20000), h = num(a.h, 20000), dur = num(a.dur, 36000), size = num(a.size, 1e9);
    if (w) out.w = w; if (h) out.h = h; if (dur) out.dur = dur; if (size) out.size = size;
    return out;
  }
  function cleanAtts(list) {
    const out = [], seen = new Set();
    for (const a of Array.isArray(list) ? list : []) { const c = cleanAtt(a); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } }
    return out.slice(0, MAX_ATTS);
  }
  const newAttId = () => 'a' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

  // A reminder is one moment, kept as an ISO time.
  const cleanTime = (v) => { const n = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(n) ? new Date(n).toISOString() : null; };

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
      const atts = cleanAtts(l.atts);
      if (atts.length) out.lines[id].atts = atts;
      const remind = cleanTime(l.remind);
      if (remind && !l.deleted) out.lines[id].remind = remind;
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
      else {
        out.lines[id] = { ...y, starred: x.starred || y.starred, collapsed: x.collapsed || y.collapsed, col: y.col === 'notes' ? x.col : y.col };
        const atts = y.atts || x.atts; // an older version drops pictures without changing the time
        if (atts) out.lines[id].atts = atts;
        const remind = y.remind || x.remind; // same for reminders
        if (remind) out.lines[id].remind = remind;
      }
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
      .map(({ id, day, t, text, col, collapsed, starred, atts, remind }) => ({ id, day, t, text, col, collapsed, starred, atts: atts || [], remind: remind || null }));
  }

  // The edits below change `data` in place and return true when something changed.
  const bump = (l) => { l.updated = Math.max(Date.now(), l.updated + 1); };
  const clean = (text) => String(text || '').replace(/\s+$/, '');

  function addLine(data, id, text, now, col, atts) {
    text = clean(text);
    atts = cleanAtts(atts);
    if (!text.trim() && !atts.length) return null;
    const line = { id, day: dayKey(now), t: now.toISOString(), text, updated: Date.now(), deleted: false, col: colOf(col), collapsed: false, starred: false };
    if (atts.length) line.atts = atts;
    data.lines[id] = line;
    return { id, day: line.day, t: line.t, text, col: line.col, atts };
  }
  // Add pictures or recordings to a note, or take one away.
  function addAtts(data, id, atts) {
    const l = data.lines[id];
    atts = cleanAtts(atts);
    if (!l || l.deleted || !atts.length) return false;
    const next = cleanAtts([...(l.atts || []), ...atts]);
    if (next.length === (l.atts || []).length) return false;
    l.atts = next; bump(l); return true;
  }
  function removeAtt(data, id, attId) {
    const l = data.lines[id];
    if (!l || l.deleted || !(l.atts || []).some((a) => a.id === attId)) return false;
    l.atts = l.atts.filter((a) => a.id !== attId);
    if (!l.atts.length) delete l.atts;
    if (!l.text.trim() && !l.atts) { l.deleted = true; l.text = ''; }
    bump(l); return true;
  }
  // Every picture or recording a note that isn't deleted points to.
  function attList(data) {
    const out = [];
    for (const l of Object.values(data.lines)) if (!l.deleted) for (const a of l.atts || []) out.push(a);
    return out;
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
  // Remind about a note at a time; null takes the reminder away.
  function setRemind(data, id, when) {
    const l = data.lines[id], next = cleanTime(when);
    if (!l || l.deleted || (l.remind || null) === next) return false;
    if (next) l.remind = next; else delete l.remind;
    bump(l); return true;
  }
  // Put the notes `ids` back as they are in `old` (a backup). Returns how many changed.
  function bringBack(data, old, ids) {
    let n = 0;
    for (const id of ids) {
      const was = old.lines[id], cur = data.lines[id];
      if (!was || was.deleted || (cur && !cur.deleted && cur.text === was.text)) continue;
      const { remind, ...line } = was; // an old reminder shouldn't go off again
      data.lines[id] = { ...line, updated: cur ? cur.updated : was.updated };
      bump(data.lines[id]); n++;
    }
    return n;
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
    l.deleted = true; l.text = ''; delete l.atts; delete l.remind; bump(l); return true;
  }
  // Undo a delete: bring the line back with the text it had. It keeps its time stamp and column.
  function restore(data, id, text, atts) {
    const l = data.lines[id];
    text = clean(text);
    atts = cleanAtts(atts);
    if (!l || !l.deleted || (!text.trim() && !atts.length)) return false;
    l.deleted = false; l.text = text;
    if (atts.length) l.atts = atts; else delete l.atts;
    bump(l); return true;
  }
  // Returns true (changed), 'same' (nothing to do) or false (no such line). Blank text deletes.
  function edit(data, id, text) {
    const l = data.lines[id];
    if (!l || l.deleted) return false;
    text = clean(text);
    if (!text.trim() && !(l.atts && l.atts.length)) return remove(data, id); // a note with a picture can have no words
    if (!text.trim()) text = '';
    if (text === l.text) return 'same';
    l.text = text; bump(l); return true;
  }

  return { cleanAtt, cleanAtts, newAttId, addAtts, removeAtt, attList, MAX_ATTS, COLS, MAX_COLS, colOf, dayKey, emptyData, normalize, merge, sameData, list, columns, setColumns, newColumnId, addLine, setCollapsed, setStarred, setRemind, bringBack, move, remove, restore, edit };
});
