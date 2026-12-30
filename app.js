'use strict';
(function () {
  const api = window.daybook;
  // The phone version (a web app) runs this same code with its own window.daybook.
  const WEB = api.platform === 'web';
  const TOUCH = !!(window.matchMedia && matchMedia('(hover: none)').matches);
  const params = new URLSearchParams(location.search);
  const VIEW = params.get('view') || 'all'; // all | today | day | note
  const VIEW_NOTE = params.get('note');
  let stickyIds = [VIEW_NOTE]; // the notes on this sticky; more than one when stickies are combined
  try { stickyIds = JSON.parse(params.get('notes')) || stickyIds; } catch (_) {}
  const VIEW_DAY = params.get('day');
  const POPOUT = params.get('popout') === '1';
  const PREF_KEY = 'daybook.fmt';

  const $ = (id) => document.getElementById(id);
  const daysEl = $('days'), entry = $('entry');
  const COLS_KEY = 'daybook.cols';
  let twoCols = false;
  try { twoCols = localStorage.getItem(COLS_KEY) === '2'; } catch (_) {}
  // Columns: add, rename and remove them in Settings → General. The list is kept in the notes file,
  // so it's the same on every computer and phone. Notes is always first; a note whose column was
  // removed shows in Notes. Whether they're side by side is per computer.
  const MAX_COLS = 8;
  let cols = [{ id: 'notes', name: 'Notes' }, { id: 'trades', name: 'Log' }];
  const colIdx = (id) => { const i = cols.findIndex((c) => c.id === id); return i < 0 ? 0 : i; };
  const colAt = (id) => cols[colIdx(id)].id; // where a line shows
  const nm = (id) => cols[colIdx(id)].name;
  // Each column after the first gets its own color (the second keeps Log's green).
  const COL_COLORS = [null, 'var(--trade)', '#7048e8', '#e8590c', '#d63384', '#0f8b8d', '#c99a06', '#2b55c9'];
  function tint(e, id) {
    const c = COL_COLORS[colIdx(id)];
    if (!c) return e;
    e.style.setProperty('--colc', c);
    e.style.setProperty('--colc-soft', colIdx(id) === 1 ? 'var(--trade-soft)' : 'color-mix(in srgb, ' + c + ' 16%, var(--sheet))');
    e.classList.add('tinted');
    return e;
  }
  async function setColumns(list, msg) {
    await api.notes.setColumns(list.map(({ id, name }) => ({ id, name })));
    if (msg) toast(msg);
  }
  function rename(id, v) {
    const name = String(v || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!name || name === nm(id)) { paintNames(); return; }
    setColumns(cols.map((c) => (c.id === id ? { ...c, name } : c)), 'Column renamed');
  }

  let lines = [];
  const BELL = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let today = null;
  let use24 = true;
  let query = '';
  let freshId = null;
  let syncStatus = null;

  try { use24 = localStorage.getItem(PREF_KEY) !== '12'; } catch (_) {}
  if (POPOUT) document.body.classList.add('popout');
  if (VIEW === 'day' || VIEW === 'note' || VIEW === 'starred') $('composer').hidden = true;
  // Starred notes: its own window on the desktop; on a phone the main screen switches to it.
  let starredOnly = VIEW === 'starred';
  if (VIEW === 'note') document.body.classList.add('sticky');
  if (VIEW === 'quick' || VIEW === 'remind') document.body.classList.add('helper', VIEW);

  // ---------- formatting ----------
  const pad = (n) => String(n).padStart(2, '0');
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const keyOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  function fmtTime(iso) {
    const d = new Date(iso);
    if (use24) return pad(d.getHours()) + ':' + pad(d.getMinutes());
    return (d.getHours() % 12 || 12) + ':' + pad(d.getMinutes()) + (d.getHours() < 12 ? ' am' : ' pm');
  }
  const fmtDate = (k) => parseKey(k).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const fmtShort = (k) => parseKey(k).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const fmtWeekday = (k) => parseKey(k).toLocaleDateString(undefined, { weekday: 'long' });
  function relLabel(k) {
    if (k === today) return 'Today';
    const y = parseKey(today); y.setDate(y.getDate() - 1);
    return k === keyOf(y) ? 'Yesterday' : '';
  }
  // A short message at the bottom. With an action it gets a button and stays up longer.
  function toast(msg, action) {
    const t = $('toast'); t.textContent = msg;
    t.classList.toggle('has-action', !!action);
    if (action) {
      const b = el('button', 'toast-btn', action.label); b.type = 'button';
      b.addEventListener('click', () => { t.classList.remove('show'); action.run(); });
      t.append(b);
    }
    t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), action ? 8000 : 1800);
  }
  // Delete a note, with an Undo delete button in case it was an accident.
  async function deleteNote(l) {
    const text = l.text, atts = l.atts || [];
    await api.notes.remove(l.id);
    toast('Note deleted', { label: 'Undo delete', run: async () => { if (await api.notes.restore(l.id, text, atts)) toast('Note restored'); } });
  }
  // Pictures and voice notes (media.js).
  const media = window.DaybookMedia({ api, el, toast, WEB, TOUCH });
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // ---------- window title ----------
  function setTitle() {
    if (VIEW === 'today') document.title = 'Today · ' + fmtShort(today) + ' — Daybook';
    else if (VIEW === 'day') document.title = fmtDate(VIEW_DAY) + ' — Daybook';
    else if (starredOnly) document.title = 'Starred notes — Daybook';
    else if (VIEW === 'note') { const l = lines.find((x) => x.id === stickyIds[0]); document.title = (l ? l.text.split('\n')[0].slice(0, 40) : 'Note') + (stickyIds.length > 1 ? ' +' + (stickyIds.length - 1) : '') + ' — Daybook'; }
    else document.title = 'Daybook';
    if (POPOUT) $('brand').innerHTML = VIEW === 'today' ? 'Today <em>pad</em>' : VIEW === 'starred' ? 'Starred <em>notes</em>' : 'Day<em>book</em>';
  }

  // ---------- render ----------
  function highlight(node, text) {
    node.textContent = '';
    if (!query) { node.textContent = text; return; }
    const lower = text.toLowerCase(), q = query.toLowerCase();
    let i = 0, j;
    while ((j = lower.indexOf(q, i)) !== -1) {
      node.append(text.slice(i, j));
      node.append(el('mark', null, text.slice(j, j + q.length)));
      i = j + q.length;
    }
    node.append(text.slice(i));
  }

  // Drag something out of the window and let go outside it: call fn with the screen point.
  function tearOff(handle, label, fn) {
    if (WEB) return; // no separate windows on a phone
    handle.draggable = true;
    handle.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', label); e.dataTransfer.effectAllowed = 'move'; });
    handle.addEventListener('dragend', (e) => {
      const outside = e.screenX < window.screenX || e.screenX > window.screenX + window.outerWidth || e.screenY < window.screenY || e.screenY > window.screenY + window.outerHeight;
      if (outside && e.dataTransfer.dropEffect === 'none') fn({ x: e.screenX, y: e.screenY });
    });
  }

  // A note's text, edited in place. Enter saves, Escape cancels, clearing it deletes the note.
  function editableText(l, cls) {
    const tx = el('div', cls);
    highlight(tx, l.text);
    tx.contentEditable = 'plaintext-only';
    tx.spellcheck = true;
    tx.setAttribute('role', 'textbox');
    tx.setAttribute('aria-label', 'Note at ' + fmtTime(l.t));
    tx.addEventListener('focus', () => { if (query) tx.textContent = l.text; });
    tx.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); tx.blur(); }
      if (e.key === 'Escape') { tx.textContent = l.text; tx.blur(); }
    });
    // On a phone a note becomes editable when you tap it, so holding it can show its buttons instead.
    if (TOUCH) {
      tx.contentEditable = 'false';
      tx.addEventListener('click', (e) => {
        if (tx.isContentEditable) return;
        tx.contentEditable = 'plaintext-only';
        tx.focus();
        const r = document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY);
        if (r && tx.contains(r.startContainer)) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
      });
    }
    tx.addEventListener('blur', async () => {
      if (TOUCH) tx.contentEditable = 'false';
      const v = tx.innerText.replace(/\n+$/, '');
      if (v === l.text) { highlight(tx, l.text); return; }
      if (!v.trim() && !(l.atts && l.atts.length)) { await deleteNote(l); return; } // a picture note can have no words
      await api.notes.edit(l.id, v); toast('Note updated');
    });
    return tx;
  }
  // A locked sticky note: the text shows but can't be changed. Clicking it points at the lock.
  function lockedText(l) {
    const tx = el('div', 'text sticky-text locked');
    highlight(tx, l.text);
    tx.title = 'Locked so it can’t be changed by accident. Click the lock at the top to unlock.';
    tx.addEventListener('click', () => { const b = $('lockBtn'); b.classList.remove('nudge'); void b.offsetWidth; b.classList.add('nudge'); });
    return tx;
  }
  // A new sticky looks like the notebook it came from; its gear changes it from there.
  const stickOut = (l, at) => api.windows.popout({ view: 'note', note: l.id, style: notebookStyle() }, at);

  function dayBlock(k, dayLines) {
    const sec = el('section', 'day');
    sec.dataset.day = k;
    const head = el('div', 'day-head');
    head.append(el('h2', 'day-date', fmtDate(k)), el('span', 'day-weekday', fmtWeekday(k)));
    const rel = relLabel(k);
    if (rel) head.append(el('span', 'day-tag', rel));
    const tools = el('div', 'day-tools');
    const counts = cols.map((c) => [c.name, dayLines.filter((l) => colAt(l.col) === c.id).length]).filter(([, n]) => n);
    const nAll = dayLines.length;
    tools.append(el('span', 'day-count', counts.length > 1 ? counts.map(([n, k]) => n + ' ' + k).join(' · ') : nAll + (nAll === 1 ? ' line' : ' lines')));
    const cp = el('button', 'linkbtn', 'Copy'); cp.type = 'button'; cp.title = 'Copy this day as text';
    cp.addEventListener('click', () => copyDay(k));
    tools.append(cp);
    if (VIEW === 'all') {
      const ex = el('button', 'linkbtn', 'Export'); ex.type = 'button'; ex.title = 'Save this day as a PDF or spreadsheet';
      ex.addEventListener('click', () => { openSettings('export'); $('exRange').value = 'pick'; $('exFrom').value = $('exTo').value = k; paintExport(); });
      tools.append(ex);
    }
    // Every pop-out is a new window, so the same day can be open in several places at once.
    const pop = el('button', 'linkbtn pop-day', 'Pop out ↗'); pop.type = 'button'; pop.title = 'Open this day in another window';
    pop.addEventListener('click', () => popOut(k));
    tools.append(pop);
    tearOff(head, fmtDate(k), (at) => popOut(k, at));
    head.append(tools);
    sec.append(head);

    if (sideBySide()) {
      const box = el('div', 'cols');
      for (const { id: col } of cols) {
        const items = dayLines.filter((l) => colAt(l.col) === col);
        const c = tint(el('div', 'col'), col);
        c.dataset.col = col;
        const h = el('div', 'col-head');
        h.append(colTitle(col), el('span', 'n', String(items.length)));
        const none = 'Nothing in ' + nm(col) + ' yet';
        c.append(h);
        if (items.length) { const ol = el('ol', 'lines'); items.forEach((l) => ol.append(lineItem(l, false))); c.append(ol); }
        else c.append(el('div', 'col-empty', none));
        box.append(c);
      }
      sec.append(box);
    } else {
      const ol = el('ol', 'lines');
      dayLines.forEach((l) => ol.append(lineItem(l, true)));
      sec.append(ol);
    }
    return sec;
  }

  // Click a column title to rename it. Enter saves, Escape cancels, empty goes back to the default.
  function colTitle(col) {
    const t = el('span', 'col-title', nm(col));
    t.tabIndex = 0;
    t.title = 'Click to rename this column';
    t.setAttribute('role', 'button');
    const start = () => {
      if (t.isContentEditable) return;
      t.contentEditable = 'plaintext-only';
      t.focus();
      const r = document.createRange(); r.selectNodeContents(t); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    };
    t.addEventListener('click', start);
    t.addEventListener('keydown', (e) => {
      if (!t.isContentEditable) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(); } return; }
      if (e.key === 'Enter') { e.preventDefault(); t.blur(); }
      if (e.key === 'Escape') { t.textContent = nm(col); t.blur(); }
    });
    t.addEventListener('blur', () => {
      if (!t.isContentEditable) return;
      t.contentEditable = 'false';
      if (t.textContent.trim() !== nm(col)) { rename(col, t.textContent); toast('Column renamed'); }
      else t.textContent = nm(col);
    });
    return t;
  }

  function lineItem(l, tagTrades) {
    const li = el('li', 'line' + (l.id === freshId ? ' fresh' : '') + (l.collapsed && !query ? ' collapsed' : '') + (l.starred ? ' starred' : ''));
    li.dataset.id = l.id;
    // A yellow star right before the time marks an important note.
    if (l.starred) { const m = el('span', 'star-mark', '★'); m.title = 'Starred'; m.setAttribute('aria-label', 'Starred'); li.append(m); }
    const st = el('time', 'stamp', fmtTime(l.t)); st.dateTime = l.t;
    st.title = new Date(l.t).toLocaleString() + ' · drag out of the window to make a sticky note';
    tearOff(st, l.text, (at) => stickOut(l, at));
    const tx = editableText(l, 'text');
    const body = el('div', 'text-wrap');
    if (tagTrades && colIdx(l.col) > 0) body.append(tint(el('span', 'tag-trade', nm(l.col)), l.col));
    body.append(tx);
    media.wireNotePaste(l, tx);
    if (l.atts && l.atts.length) { li.classList.add('has-atts');
      if (l.atts.some((a) => a.kind === 'image')) li.classList.add('has-pic');
      // In a shortened note a picture is cut to a strip; clicking it opens the note up.
      body.append(media.renderAtts(l, { short: () => li.matches('.collapsed:not(.editing)'), unfold: () => api.notes.collapse(l.id, false) }));
    }
    if (l.remind) body.append(remindChip(l));
    // Collapsed lines show two lines and a small arrow at the end that opens the rest.
    const more = el('button', 'more', '▾'); more.type = 'button';
    more.title = 'Show the whole line';
    more.setAttribute('aria-label', 'Show the whole line at ' + fmtTime(l.t));
    more.addEventListener('click', () => api.notes.collapse(l.id, false));
    body.append(more);
    tx.addEventListener('focus', () => li.classList.add('editing'));
    tx.addEventListener('blur', () => li.classList.remove('editing'));
    // Move to another column: straight across when there are two, a short list when there are more.
    const others = cols.filter((c) => c.id !== colAt(l.col));
    const mv = el('button', 'move', '⇄'); mv.type = 'button';
    mv.title = others.length === 1 ? 'Move to ' + others[0].name + ' (keeps its time)' : 'Move to another column (keeps its time)';
    mv.setAttribute('aria-label', mv.title);
    mv.hidden = !others.length;
    const moveTo = async (c) => { await api.notes.move(l.id, c.id); toast('Moved to ' + c.name); };
    mv.addEventListener('click', (e) => {
      e.stopPropagation();
      if (others.length === 1) return moveTo(others[0]);
      colMenu(mv, others, moveTo);
    });
    const stick = el('button', 'stick', '↗'); stick.type = 'button';
    stick.title = 'Pop out as a sticky note';
    stick.setAttribute('aria-label', 'Pop out the note at ' + fmtTime(l.t) + ' as a sticky note');
    stick.addEventListener('click', () => stickOut(l));
    // Arrow into a square: put this note in a sticky window that's already open.
    const into = el('button', 'stick into'); into.type = 'button';
    into.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M11 5h9v14h-9v-3M11 8V5M3 12h11M10.5 8.5 14 12l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    into.title = 'Put in a sticky window that’s already open';
    into.setAttribute('aria-label', 'Put the note at ' + fmtTime(l.t) + ' in a sticky window that’s already open');
    into.addEventListener('click', async () => {
      const r = await api.stickies.sendTo(l.id);
      if (!r) return;
      if (r.none) { stickOut(l); toast('No sticky was open, so it got its own'); }
      else toast(r.had ? 'Already in window ' + r.window : 'Added to window ' + r.window);
    });
    const del = el('button', 'del', '×'); del.type = 'button';
    del.setAttribute('aria-label', 'Delete note at ' + fmtTime(l.t));
    del.addEventListener('click', () => deleteNote(l));
    const fold = el('button', 'fold', l.collapsed ? '▾' : '▴'); fold.type = 'button';
    fold.title = l.collapsed ? 'Show the whole line' : 'Shorten to two lines';
    fold.setAttribute('aria-label', fold.title + ' (' + fmtTime(l.t) + ')');
    fold.addEventListener('click', () => api.notes.collapse(l.id, !l.collapsed));
    const star = el('button', 'star', '★'); star.type = 'button';
    star.title = l.starred ? 'Remove the star' : 'Star this note so it stands out';
    star.setAttribute('aria-label', (l.starred ? 'Remove the star from' : 'Star') + ' the note at ' + fmtTime(l.t));
    star.setAttribute('aria-pressed', String(!!l.starred));
    star.addEventListener('click', async () => { await api.notes.star(l.id, !l.starred); toast(l.starred ? 'Star removed' : 'Starred'); });
    const acts = el('span', 'acts'); 
    const bell = el('button', 'stick bell'); bell.type = 'button'; bell.innerHTML = BELL;
    bell.title = l.remind ? 'Change the reminder' : 'Remind me about this note';
    bell.setAttribute('aria-label', bell.title);
    bell.addEventListener('click', (e) => { e.stopPropagation(); remindMenu(bell, l); });
    acts.append(star, bell, fold, mv, into, stick, del);
    // Touch screens have no hover: hold a note (or tap its time) to show its buttons.
    if (TOUCH) {
      st.addEventListener('click', () => showActs(li, !li.classList.contains('show-acts')));
      let holdT = null, sx = 0, sy = 0;
      const cancel = () => clearTimeout(holdT);
      li.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' || e.target.closest('.acts') || e.target.isContentEditable) return;
        sx = e.clientX; sy = e.clientY; cancel();
        holdT = setTimeout(() => {
          holdUntil = Infinity; // the tap that ends the hold mustn't press a button or start editing
          showActs(li, true);
          try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
        }, 450);
      });
      li.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel(); });
      li.addEventListener('pointerup', cancel);
      li.addEventListener('pointercancel', cancel);
      li.addEventListener('contextmenu', (e) => { if (!e.target.isContentEditable) e.preventDefault(); });
    }
    li.append(st, body, acts);
    return li;
  }

  function showActs(li, on) {
    daysEl.querySelectorAll('.line.show-acts').forEach((x) => x.classList.remove('show-acts'));
    li.classList.toggle('show-acts', on);
  }
  // Lifting the finger after a hold: swallow the click it makes.
  let holdUntil = 0;
  if (TOUCH) {
    const release = () => { if (holdUntil === Infinity) holdUntil = Date.now() + 500; };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    document.addEventListener('click', (e) => { if (Date.now() < holdUntil) { e.preventDefault(); e.stopPropagation(); holdUntil = 0; } }, true);
  }
  // Tapping anywhere else hides a note's buttons again.
  if (TOUCH) document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest || e.target.closest('.line.show-acts') || e.target.closest('.colmenu')) return;
    daysEl.querySelectorAll('.line.show-acts').forEach((x) => x.classList.remove('show-acts'));
  }, true);

  function emptyState(title, text) {
    const e = el('div', 'empty');
    e.append(el('h2', null, title), el('p', null, text));
    return e;
  }

  // One note on a sticky; `part` when it shares the sticky with others.
  function stickyCard(l, part) {
    const card = el('article', 'sticky-card' + (part ? ' part' : ''));
    const meta = el('div', 'sticky-meta');
    const tm = el('time', 'stamp', fmtTime(l.t)); tm.dateTime = l.t;
    if (l.starred) meta.append(el('span', 'star-inline', '★'));
    meta.append(tm, el('span', null, fmtWeekday(l.day) + ', ' + fmtDate(l.day)));
    if (colIdx(l.col) > 0) meta.append(tint(el('span', 'tag-trade', nm(l.col)), l.col));
    if (l.remind) meta.append(remindChip(l));
    const tx = stickyLocked ? lockedText(l) : editableText(l, 'text sticky-text');
    card.append(tx);
    if (!stickyLocked) media.wireNotePaste(l, tx);
    if (l.atts && l.atts.length) { card.classList.add('has-atts'); card.append(media.renderAtts(l, { readOnly: stickyLocked })); }
    card.append(meta);
    if (part) {
      const out = el('button', 'takeout', '↗'); out.type = 'button';
      out.title = 'Take this note out into its own sticky'; out.setAttribute('aria-label', out.title);
      out.addEventListener('click', () => api.stickies.takeOut(l.id));
      card.append(out);
    }
    return card;
  }

  function render() {
    // Don't redraw under someone who is editing a note.
    const active = document.activeElement;
    if (active && active.classList && active.classList.contains('text')) { render.pending = true; return; }
    render.pending = false;

    const scroller = document.scrollingElement;
    const atBottom = scroller.scrollTop + window.innerHeight >= scroller.scrollHeight - 80;
    daysEl.textContent = '';

    const byDay = new Map();
    for (const l of lines) { if (!byDay.has(l.day)) byDay.set(l.day, []); byDay.get(l.day).push(l); }
    const match = (l) => !query || l.text.toLowerCase().includes(query.toLowerCase());

    if (VIEW === 'quick') return;
    if (VIEW === 'remind') { paintDue(); return; }
    if (VIEW === 'note') {
      const found = stickyIds.map((id) => lines.find((x) => x.id === id)).filter(Boolean);
      document.body.classList.toggle('combined', stickyIds.length > 1);
      if (!found.length) {
        const e = emptyState('Note deleted', 'This note isn’t in Daybook any more.');
        const c = el('button', 'btn', 'Close'); c.type = 'button'; c.addEventListener('click', () => api.windows.close());
        e.append(c); daysEl.append(e);
      }
      for (const l of found) daysEl.append(stickyCard(l, stickyIds.length > 1));
      setTitle();
    } else if (VIEW === 'today' || VIEW === 'day') {
      const k = VIEW === 'today' ? today : VIEW_DAY;
      const dl = (byDay.get(k) || []).filter(match);
      if (dl.length) daysEl.append(dayBlock(k, dl));
      else if (query) daysEl.append(emptyState('No matches', 'Nothing on this day matches “' + query + '”.'));
      else if (VIEW === 'today') daysEl.append(emptyState(fmtDate(k), 'Nothing yet today. Type below and press Enter.'));
      else daysEl.append(emptyState(fmtDate(k), 'This day has no notes left.'));
    } else {
      const keys = [...byDay.keys()].sort();
      if (starredOnly) {
        let shown = 0;
        for (const k of keys) {
          const dl = byDay.get(k).filter((l) => l.starred && match(l));
          if (!dl.length) continue;
          shown++;
          daysEl.append(dayBlock(k, dl));
        }
        if (!shown) daysEl.append(query ? emptyState('No matches', 'No starred notes match “' + query + '”.') : emptyState('No starred notes yet', (TOUCH ? 'Hold a note' : 'Hover a note') + ' and click the yellow ★ to star it. Starred notes show up here.'));
      } else if (!keys.length) {
        daysEl.append(emptyState('Start today’s page', 'Type a note below and press Enter. Today’s date goes at the top of the page and every line gets the time you wrote it.'));
      } else {
        let shown = 0;
        for (const k of keys) {
          const dl = byDay.get(k).filter(match);
          if (!dl.length) continue;
          shown++;
          daysEl.append(dayBlock(k, dl));
        }
        if (!shown) daysEl.append(emptyState('No matches', 'No notes match “' + query + '”.'));
      }
    }
    if (picked.size) { const ids = new Set(lines.map((l) => l.id)); picked.forEach((id) => { if (!ids.has(id)) picked.delete(id); }); paintPicked(); }
    markLong();
    if ((atBottom || freshId) && !query && VIEW !== 'note') scroller.scrollTop = scroller.scrollHeight;
    freshId = null;
  }
  document.addEventListener('focusout', () => { setTimeout(() => { if (render.pending) render(); }, 0); });

  // Only lines taller than two lines get the shorten button.
  function markLong() {
    for (const li of daysEl.querySelectorAll('.line')) {
      const tx = li.querySelector('.text');
      const lh = parseFloat(getComputedStyle(tx).lineHeight) || 22;
      li.classList.toggle('long', li.classList.contains('collapsed') || li.classList.contains('has-pic') || tx.scrollHeight > lh * 2.4);
    }
  }
  let resizeT = null;
  window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(markLong, 150); });

  async function refresh() {
    const [ls, cs] = await Promise.all([api.notes.list(), api.notes.columns()]);
    lines = ls;
    if (JSON.stringify(cs) !== JSON.stringify(cols)) { cols = cs; paintCols(); paintNames(); paintComposers(); }
    render();
  }

  // ---------- actions ----------
  function popOut(k, at) {
    api.windows.popout(k === today ? { view: 'today' } : { view: 'day', day: k }, at);
  }
  const st = (l) => (l.starred ? '★ ' : '');
  // Pictures and voice notes show as [picture] and [voice note 0:12] in the copied text.
  const attTxt = (l) => (l.atts || []).map((a) => (a.kind === 'image' ? ' [picture]' : ' [voice note ' + Math.floor((a.dur || 0) / 60) + ':' + String(Math.round(a.dur || 0) % 60).padStart(2, '0') + ']')).join('');
  const tagged = (l) => st(l) + fmtTime(l.t) + '  ' + (colIdx(l.col) > 0 ? '[' + nm(l.col) + '] ' : '') + (l.text + attTxt(l)).trim();
  const dayTitle = (k) => fmtWeekday(k) + ', ' + fmtDate(k);
  function copyDay(k) {
    const dl = lines.filter((l) => l.day === k);
    const fmtLines = (ls) => ls.map((l) => st(l) + fmtTime(l.t) + '  ' + (l.text + attTxt(l)).trim()).join('\n');
    const text = dayTitle(k) + '\n' + (sideBySide()
      ? cols.map((c) => { const ls = dl.filter((l) => colAt(l.col) === c.id); return ls.length ? '\n' + c.name + '\n' + fmtLines(ls) : ''; }).join('')
      : dl.map(tagged).join('\n'));
    navigator.clipboard.writeText(text).then(() => toast('Copied ' + fmtShort(k)), () => toast('Could not copy'));
  }

  // ---------- highlight several notes ----------
  // Press on a note and drag up or down past it: whole notes highlight, and the page scrolls when
  // you reach the top or bottom. Shift+click stretches the highlight. Ctrl+C or the Copy button
  // copies them; Escape or a click anywhere lets go. In side by side columns it stays in its column.
  let picked = new Set(), pickFrom = null; // note ids; the one the highlight started at
  const pickLines = (li) => { const c = li.closest('.col'); return [...daysEl.querySelectorAll(c ? '.col[data-col="' + CSS.escape(c.dataset.col) + '"] .line' : '.line')]; };
  const lineOf = (id) => daysEl.querySelector('.line[data-id="' + CSS.escape(id) + '"]');
  function paintPicked() {
    daysEl.querySelectorAll('.line').forEach((li) => li.classList.toggle('picked', picked.has(li.dataset.id)));
    let bar = $('pickBar');
    if (!picked.size) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = el('div', 'pickbar'); bar.id = 'pickBar'; bar.setAttribute('role', 'status');
      const cp = el('button', 'btn primary', 'Copy'); cp.type = 'button'; cp.title = 'Copy these notes (Ctrl+C)'; cp.addEventListener('click', copyPicked);
      const x = el('button', 'btn', '×'); x.type = 'button'; x.title = 'Let go (Esc)'; x.setAttribute('aria-label', x.title); x.addEventListener('click', unpick);
      bar.append(el('span'), cp, x); document.body.append(bar);
    }
    const c = $('composer');
    bar.style.bottom = (c.hidden ? 14 : c.offsetHeight + 10) + 'px';
    bar.firstChild.textContent = picked.size + (picked.size === 1 ? ' note' : ' notes');
  }
  function unpick() { if (!picked.size) return; picked = new Set(); pickFrom = null; paintPicked(); }
  // Highlight from the starting note to the one at height `y`.
  function pickTo(y) {
    const from = pickFrom && lineOf(pickFrom); if (!from) return;
    const all = pickLines(from), a = all.indexOf(from);
    let b = a;
    if (y < from.getBoundingClientRect().top) { while (b > 0 && all[b - 1].getBoundingClientRect().bottom > y) b--; }
    else while (b < all.length - 1 && all[b + 1].getBoundingClientRect().top < y) b++;
    picked = new Set(all.slice(Math.min(a, b), Math.max(a, b) + 1).map((li) => li.dataset.id));
    paintPicked();
  }
  function copyPicked() {
    const ls = lines.filter((l) => picked.has(l.id)), days = [...new Set(ls.map((l) => l.day))];
    const text = days.map((k) => dayTitle(k) + '\n' + ls.filter((l) => l.day === k).map(tagged).join('\n')).join('\n\n');
    navigator.clipboard.writeText(text).then(() => { toast(ls.length === 1 ? 'Copied 1 note' : 'Copied ' + ls.length + ' notes'); unpick(); }, () => toast('Could not copy'));
  }
  if (!TOUCH) {
    let press = null, y = 0, raf = 0; // press: { id, on } while the mouse button is down on a note
    const step = () => { // runs while dragging, so it keeps scrolling when the mouse is held at the edge
      if (!press || !press.on) { raf = 0; return; }
      const top = (document.body.classList.contains('bar-away') ? 0 : document.querySelector('header.top').offsetHeight) + 36, bottom = innerHeight - ($('composer').hidden ? 0 : $('composer').offsetHeight) - 36;
      const by = y < top ? y - top : y > bottom ? y - bottom : 0;
      if (by) window.scrollBy(0, Math.max(-28, Math.min(28, by / 3)));
      pickTo(Math.max(top - 36, Math.min(bottom + 36, y)));
      raf = requestAnimationFrame(step);
    };
    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.pickbar')) return;
      const li = e.target.closest('.line');
      if (li && e.shiftKey && pickFrom && picked.size && lineOf(pickFrom)) { e.preventDefault(); pickTo(e.clientY); return; }
      unpick();
      if (!li || !daysEl.contains(li) || e.target.closest('button, input, .stamp[draggable="true"], .media, .acts')) return;
      press = { id: li.dataset.id, on: false }; y = e.clientY;
    }, true);
    document.addEventListener('mousemove', (e) => {
      if (!press) return;
      if (!(e.buttons & 1)) { press = null; document.body.classList.remove('picking'); return; }
      y = e.clientY;
      if (!press.on) {
        const li = lineOf(press.id); if (!li) { press = null; return; }
        const r = li.getBoundingClientRect();
        if (y >= r.top - 2 && y <= r.bottom + 2) return; // still inside one note: selects its words as usual
        press.on = true; pickFrom = press.id;
        const a = document.activeElement; if (a && a !== document.body) a.blur(); // keeps what was typed
        getSelection().removeAllRanges();
        document.body.classList.add('picking');
      }
      e.preventDefault();
      if (!raf) raf = requestAnimationFrame(step);
    }, true);
    document.addEventListener('mouseup', () => { if (press && press.on) { pickTo(Math.max(0, Math.min(innerHeight, y))); getSelection().removeAllRanges(); } press = null; document.body.classList.remove('picking'); }, true);
    document.addEventListener('selectstart', (e) => { if (press && press.on) e.preventDefault(); }, true);
    document.addEventListener('copy', (e) => { if (picked.size && getSelection().isCollapsed) { e.preventDefault(); copyPicked(); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picked.size) unpick(); });
  }

  // ---------- account / sync ----------
  const G_ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

  function chipText(s) {
    if (!s.signedIn) return s.state === 'signing-in' ? 'Signing in…' : 'On this computer';
    if (s.state === 'syncing') return 'Syncing…';
    if (s.state === 'error') return 'Not synced: ' + (s.message || 'try again');
    return 'Synced · ' + (s.email || 'Google Drive');
  }
  function paintChip() {
    if (!syncStatus) return;
    $('account').dataset.state = syncStatus.signedIn ? syncStatus.state : (syncStatus.state === 'signing-in' ? 'signing-in' : 'signed-out');
    $('accountText').textContent = chipText(syncStatus);
    if ($('settingsDialog').open) paintDialog();
  }
  function btn(label, cls, onClick, html) {
    const b = el('button', 'btn' + (cls ? ' ' + cls : '')); b.type = 'button';
    if (html) b.innerHTML = html; else b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  function showErr(msg) { const e = $('accErr'); e.textContent = msg || ''; e.hidden = !msg; }
  function paintDialog() {
    const s = syncStatus, body = $('accBody'), actions = $('accActions');
    body.textContent = ''; actions.textContent = '';

    if (s.signedIn) {
      body.append(el('p', null, 'Your notes are saved on this computer and synced to your Google account. Sign in with the same account on another computer to see them there too.'));
      const dl = el('dl', 'where');
      dl.append(el('dt', null, 'Account'), el('dd', null, s.email || 'Google account'));
      dl.append(el('dt', null, 'Last synced'), el('dd', null, s.lastSync ? new Date(s.lastSync).toLocaleString() : (s.state === 'syncing' ? 'Syncing now…' : 'Not yet')));
      dl.append(el('dt', null, 'Stored in'), el('dd', null, 'A private Daybook folder in your Google Drive that other apps can’t see'));
      body.append(dl);
      showErr(s.state === 'error' ? s.message : '');
      actions.append(
        btn('Sign out', '', async () => { await api.sync.signOut(); toast('Signed out'); }),
        btn('Sync now', 'primary', async () => { const r = await api.sync.now(); if (!r.ok) showErr(r.message); else toast('Synced'); }),
      );
      return;
    }

    if (!s.configured && WEB) {
      body.append(el('p', null, 'Your notes are saved on this phone. To also sync them with your computers, Daybook needs its Google sign-in key for phones (a Web client ID). You only do this once.'));
      const idL = el('label', null, 'Web client ID'); const id = el('input'); id.id = 'clientId'; id.placeholder = '1234-abc.apps.googleusercontent.com'; idL.append(id);
      body.append(idL);
      showErr('');
      actions.append(btn('Save', 'primary', async () => {
        const r = await api.sync.configure(id.value, '');
        if (!r.ok) { showErr(r.message); return; }
        syncStatus = await api.sync.status(); paintDialog(); paintChip();
      }));
      return;
    }
    if (!s.configured) {
      body.append(el('p', null, 'Your notes are saved on this computer. To also sync them to your Google account, Daybook needs a Google sign-in key. You only do this once.'));
      const steps = el('ol');
      ['In Google Cloud Console, create a project and turn on the Google Drive API.',
       'Under OAuth consent screen, choose External, fill in the app name, then click Publish app (otherwise Google signs you out every 7 days).',
       'Under Credentials, create an OAuth client ID of type Desktop app.',
       'Paste its client ID and client secret here.'].forEach((t) => steps.append(el('li', null, t)));
      body.append(steps);
      const idL = el('label', null, 'Client ID'); const id = el('input'); id.id = 'clientId'; id.placeholder = '1234-abc.apps.googleusercontent.com'; idL.append(id);
      const secL = el('label', null, 'Client secret'); const sec = el('input'); sec.id = 'clientSecret'; sec.placeholder = 'GOCSPX-…'; secL.append(sec);
      body.append(idL, secL);
      showErr('');
      actions.append(
        btn('Open Google Cloud Console', '', () => api.app.openSetupGuide()),
        btn('Save', 'primary', async () => {
          const r = await api.sync.configure(id.value, sec.value);
          if (!r.ok) { showErr(r.message); return; }
          syncStatus = await api.sync.status(); paintDialog(); paintChip();
        }),
      );
      return;
    }

    body.append(el('p', null, 'Your notes are saved on this computer. Sign in with Google to back them up to your Google Drive and see them on your other computers.'));
    body.append(el('p', 'muted', 'Daybook only asks for its own private folder in your Drive. It can’t see your other files or your email.'));
    if (s.state === 'signing-in') body.append(el('p', 'muted', 'A Google sign-in page is open in your browser. Finish there and come back.'));
    showErr(s.state !== 'signing-in' ? s.message && /sign/i.test(s.message) && !/Signed out/.test(s.message) ? s.message : '' : '');
    actions.append(
      btn('', 'primary gbtn', async () => {
        showErr('');
        const r = await api.sync.signIn();
        if (!r.ok) showErr(r.message); else { toast('Signed in'); }
      }, G_ICON + '<span>' + (s.state === 'signing-in' ? 'Open sign-in page again' : 'Sign in with Google') + '</span>'),
    );
  }
  $('account').addEventListener('click', () => openSettings('sync'));
  // Clicking the dark area outside any box closes it (a press that started inside the box doesn't count,
  // so dragging a slider past the edge won't close it).
  for (const d of document.querySelectorAll('dialog')) {
    let downOutside = false;
    const outside = (e) => {
      if (e.target !== d) return false;
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    d.addEventListener('mousedown', (e) => { downOutside = outside(e); });
    d.addEventListener('click', (e) => { if (downOutside && outside(e)) d.close(); downOutside = false; });
  }

  // ---------- updates ----------
  let upd = null, version = '';
  function updText(s) {
    if (!s.enabled) return 'Updates work in the installed app';
    switch (s.state) {
      case 'checking': return 'Checking for updates…';
      case 'available': return 'Version ' + s.version + ' is available';
      case 'downloading': return 'Downloading version ' + s.version + '… ' + (s.percent || 0) + '%';
      case 'ready': return 'Version ' + s.version + ' is downloaded';
      case 'current': return 'You have the latest version';
      case 'error': return s.message;
      default: return '';
    }
  }
  const OFFERED = ['available', 'downloading', 'ready'];
  function paintUpdate() {
    if (!upd) return;
    // One tiny tag under the sync status: a white "Check for updates" that checks when clicked,
    // which turns into a red badge while a new version is waiting: Update, the download %, then Restart.
    const m = $('checkMini');
    const offered = OFFERED.includes(upd.state);
    m.hidden = !upd.enabled;
    m.dataset.state = upd.state;
    m.classList.toggle('red', offered);
    if (upd.state === 'available') { m.textContent = 'Update'; m.title = 'Daybook ' + upd.version + ' is available. Click to download it.'; }
    else if (upd.state === 'downloading') { m.textContent = '↓ ' + (upd.percent || 0) + '%'; m.title = 'Downloading Daybook ' + upd.version + '…'; }
    else if (upd.state === 'ready') { m.textContent = WEB ? 'Update' : 'Restart'; m.title = WEB ? 'A new version of Daybook is ready. Tap to update.' : 'Daybook ' + upd.version + ' is downloaded. Click to restart and install it.'; }
    else {
      m.textContent = manualCheck ? 'Checking…' : checkNote || 'Check for updates';
      m.title = upd.state === 'error' && checkNote ? upd.message : 'Check for a new version of Daybook';
    }
    const t = updText(upd);
    $('verText').textContent = 'Daybook ' + version + (t ? ' · ' + t : '');
    const c = $('checkUpd');
    c.hidden = !upd.enabled || upd.state === 'downloading' || upd.state === 'checking';
    c.textContent = upd.state === 'available' ? 'Download update' : upd.state === 'ready' ? (WEB ? 'Update now' : 'Restart and install') : 'Check for updates';
    if ($('updDialog').open) paintUpdDialog();
  }
  // One dialog, three steps: download? → downloading… → restart and install?
  let askRestart = false; // this window started the download, so it asks to restart when it is done
  function paintUpdDialog() {
    const s = upd || {};
    const go = $('updGo'), later = $('updLater');
    $('updBar').hidden = s.state !== 'downloading';
    $('updErr').hidden = !s.message; $('updErr').textContent = s.message || '';
    go.hidden = false; go.disabled = false;
    if (s.state === 'available') {
      $('updTitle').textContent = 'Update available';
      $('updText').textContent = 'Daybook ' + s.version + ' is available (you have ' + version + '). Do you want to download it?';
      $('updNote').textContent = 'It downloads in the background, so you can keep writing. Daybook asks before it restarts.';
      go.textContent = s.message ? 'Try again' : 'Download'; later.textContent = 'Not now';
    } else if (s.state === 'downloading') {
      $('updTitle').textContent = 'Downloading update';
      $('updText').textContent = 'Downloading Daybook ' + s.version + '… ' + (s.percent || 0) + '%';
      $('updFill').style.width = (s.percent || 0) + '%';
      $('updNote').textContent = 'You can close this and keep writing. Daybook will ask you to restart when the download is done.';
      go.hidden = true; later.textContent = 'Hide';
    } else if (s.state === 'ready' && WEB) {
      $('updTitle').textContent = 'Update Daybook?';
      $('updText').textContent = 'A new version of Daybook is ready' + (s.version && s.version !== 'new' ? ' (' + s.version + ')' : '') + '. Update now?';
      $('updNote').textContent = 'Your notes are saved. Daybook reloads in a second.';
      go.textContent = 'Update now'; later.textContent = 'Later';
    } else if (s.state === 'ready') {
      $('updTitle').textContent = 'Restart to install?';
      $('updText').textContent = 'Daybook ' + s.version + ' is downloaded. Do you want to restart Daybook and install it now?';
      $('updNote').textContent = 'Your notes are saved. Daybook closes for a few seconds and reopens your windows where they were.';
      go.textContent = 'Restart and install'; later.textContent = 'Later';
    } else {
      $('updDialog').close();
    }
  }
  function openUpdDialog() {
    if (!upd || !OFFERED.includes(upd.state)) return;
    if ($('settingsDialog').open) $('settingsDialog').close();
    paintUpdDialog();
    if (!$('updDialog').open) $('updDialog').showModal();
    if (!$('updGo').hidden) $('updGo').focus();
  }
  // Clicking "Check for updates" checks now and says "Up to date" for a moment, or the red Update badge appears.
  let manualCheck = false, checkNote = '', noteT = null;
  function showNote(text) {
    checkNote = text; clearTimeout(noteT);
    noteT = setTimeout(() => { checkNote = ''; paintUpdate(); }, 4000);
  }
  function finishManual(s) {
    if (!manualCheck || s.state === 'checking') return;
    manualCheck = false;
    if (s.state === 'current') showNote('Up to date');
    else if (s.state === 'error') showNote('Couldn’t check');
    // A new version: the text turns into the red Update badge, same as when Daybook finds it by itself.
  }
  $('checkMini').addEventListener('click', async () => {
    if (upd && OFFERED.includes(upd.state)) { openUpdDialog(); return; }
    if (manualCheck) return;
    manualCheck = true; checkNote = ''; paintUpdate();
    const s = await api.updates.check();
    upd = s; finishManual(s); paintUpdate();
  });
  $('updGo').addEventListener('click', async () => {
    if (!upd) return;
    if (upd.state === 'available') {
      askRestart = true;
      upd = await api.updates.download(); paintUpdate();
    } else if (upd.state === 'ready') {
      $('updGo').disabled = true; $('updGo').textContent = WEB ? 'Updating…' : 'Restarting…';
      api.updates.install();
    }
  });
  function onUpdate(s) {
    const was = upd && upd.state;
    upd = s; finishManual(s); paintUpdate();
    // The download this window asked for is done: ask to restart and install.
    if (s.state === 'ready' && was !== 'ready' && askRestart) { askRestart = false; openUpdDialog(); }
    if (s.state === 'available' && s.message) askRestart = false;
  }
  $('checkUpd').addEventListener('click', async () => {
    if (upd && OFFERED.includes(upd.state)) { openUpdDialog(); return; }
    upd = await api.updates.check(); paintUpdate();
  });
  function paintSettings(s) {
    $('startOpt').hidden = !s.canStartAtLogin;
    $('startAtLogin').checked = !!s.startAtLogin;
    paintQuickKey(s);
  }
  $('startAtLogin').addEventListener('change', async (e) => {
    const on = await api.app.setStartAtLogin(e.target.checked);
    toast(on ? 'Daybook will start with your computer' : 'Daybook won’t start with your computer');
  });
  api.app.onSettings(paintSettings);
  api.ui.onShowUpdate(() => openSettings('about'));

  // ---------- colors ----------
  // App colors: a background and a text color for every window (saved per computer).
  // The other colors (cards, lines, faint text) are mixed from those two so everything stays readable.
  const THEME_KEY = 'daybook.theme';
  const APP_PRESETS = [
    { name: 'Default', bg: null, fg: null },
    { name: 'Paper', bg: '#f7f3ea', fg: '#2b2620' },
    { name: 'Mint', bg: '#e9f4ee', fg: '#14281f' },
    { name: 'Slate', bg: '#1e2530', fg: '#d9e0ea' },
    { name: 'Night', bg: '#0e1013', fg: '#e8e8e8' },
    { name: 'Navy', bg: '#0f1b2d', fg: '#e3ecf7' },
    { name: 'Black', bg: '#000000', fg: '#f2f2f2', sheet: '#000000' }, // cards black too
  ];
  const ACCENTS = [
    { name: 'Blue (default)', c: null }, { name: 'Teal', c: '#0f8b8d' }, { name: 'Green', c: '#2e8540' }, { name: 'Purple', c: '#7048e8' },
    { name: 'Pink', c: '#d63384' }, { name: 'Red', c: '#d93025' }, { name: 'Orange', c: '#e8590c' }, { name: 'Gold', c: '#c99a06' },
  ];
  const STICKY_PRESETS = [
    { name: 'Yellow', bg: '#fff4b8', fg: '#2b2614' },
    { name: 'Pink', bg: '#ffd6e5', fg: '#3a1626' },
    { name: 'Blue', bg: '#d6ecff', fg: '#10283d' },
    { name: 'Green', bg: '#d9f5d6', fg: '#173315' },
    { name: 'Purple', bg: '#e8dcff', fg: '#2a1b45' },
    { name: 'Orange', bg: '#ffe0c2', fg: '#3d2210' },
    { name: 'Graphite', bg: '#2b2f36', fg: '#eef0f3' },
  ];
  const isDark = (hex) => {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
  };
  // Fonts: three come with Daybook, the rest are standard on Windows (others fall back to the default).
  const FONTS = ['IBM Plex Sans', 'Segoe UI', 'Calibri', 'Arial', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Cambria', 'Times New Roman', 'Instrument Serif', 'Consolas', 'IBM Plex Mono', 'Segoe Print', 'Comic Sans MS'];
  const fontStack = (f) => (f ? '"' + f + '", "IBM Plex Sans", system-ui, sans-serif' : '');
  function fillFonts(sel, current) {
    sel.textContent = '';
    for (const f of FONTS) {
      const o = el('option', null, f === 'IBM Plex Sans' ? 'IBM Plex Sans (default)' : f);
      o.value = f; o.style.fontFamily = fontStack(f); sel.append(o);
    }
    sel.value = current || 'IBM Plex Sans';
  }
  let theme = { bg: null, fg: null, sheet: null };
  function loadTheme() { try { theme = { bg: null, fg: null, ...JSON.parse(localStorage.getItem(THEME_KEY) || '{}') }; } catch (_) { theme = { bg: null, fg: null }; } }
  function applyTheme() {
    const r = document.documentElement.style;
    const props = ['--bg', '--sheet', '--ink', '--muted', '--rule', '--accent-soft', '--trade-soft', 'color-scheme'];
    if (theme.font && theme.font !== 'IBM Plex Sans') r.setProperty('--body', fontStack(theme.font)); else r.removeProperty('--body');
    if (!theme.bg || !theme.fg) {
      props.forEach((p) => r.removeProperty(p));
      if (theme.sheet) r.setProperty('--sheet', theme.sheet);
      applyAccent(r);
      return;
    }
    r.setProperty('--bg', theme.bg);
    r.setProperty('--ink', theme.fg);
    if (isDark(theme.bg)) r.setProperty('--sheet', 'color-mix(in srgb, ' + theme.bg + ' 92%, #ffffff)');
    else r.setProperty('--sheet', 'color-mix(in srgb, ' + theme.bg + ' 40%, #ffffff)');
    r.setProperty('--muted', 'color-mix(in srgb, ' + theme.fg + ' 62%, ' + theme.bg + ')');
    r.setProperty('--rule', 'color-mix(in srgb, ' + theme.fg + ' 16%, ' + theme.bg + ')');
    r.setProperty('--accent-soft', 'color-mix(in srgb, var(--accent) 18%, ' + theme.bg + ')');
    r.setProperty('--trade-soft', 'color-mix(in srgb, var(--trade) 18%, ' + theme.bg + ')');
    r.setProperty('color-scheme', isDark(theme.bg) ? 'dark' : 'light');
    // Text background: the cards the notes sit on and the writing boxes.
    if (theme.sheet) r.setProperty('--sheet', theme.sheet);
    applyAccent(r);
  }
  // Theme color: the highlight used for the logo, selected buttons, the Today tag, Add and the clock.
  function applyAccent(r) {
    if (!theme.accent) { r.removeProperty('--accent'); r.removeProperty('--on-accent'); return; }
    r.setProperty('--accent', theme.accent);
    r.setProperty('--accent-soft', 'color-mix(in srgb, ' + theme.accent + ' 18%, var(--bg))');
    r.setProperty('--on-accent', isDark(theme.accent) ? '#ffffff' : '#111111');
  }
  function saveTheme(t) {
    theme = t;
    try { localStorage.setItem(THEME_KEY, JSON.stringify(theme)); } catch (_) {}
    applyTheme(); paintColorsDialog();
  }
  function swatch(p, current, onPick) {
    const b = el('button', 'swatch'); b.type = 'button'; b.title = p.name;
    b.setAttribute('aria-label', p.name);
    b.setAttribute('aria-pressed', String(current));
    const chip = el('span', 'chip-c');
    if (p.bg) { chip.style.background = p.bg; chip.style.color = p.fg; chip.textContent = 'Aa'; } else { chip.classList.add('default'); chip.textContent = 'Aa'; }
    b.append(chip, el('span', 'sw-name', p.name));
    b.addEventListener('click', onPick);
    return b;
  }
  const cs = getComputedStyle(document.documentElement);
  // The notebook's current look (note background, text color, font) as a sticky note style.
  function notebookStyle() {
    const probe = el('span'); probe.hidden = true; document.documentElement.append(probe);
    const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const hex = (v) => {
      probe.style.color = 'var(' + v + ')';
      g.fillStyle = getComputedStyle(probe).color; g.fillRect(0, 0, 1, 1); // resolves mixed colors too
      return '#' + [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('');
    };
    const s = { bg: hex('--sheet'), fg: hex('--ink'), font: theme.font && theme.font !== 'IBM Plex Sans' ? theme.font : null };
    probe.remove();
    return s;
  }
  function paintColorsDialog() {
    const box = $('appSwatches'); box.textContent = '';
    for (const p of APP_PRESETS) box.append(swatch(p, p.bg === theme.bg && p.fg === theme.fg && (p.sheet || null) === (theme.sheet || null), () => saveTheme({ ...theme, bg: p.bg, fg: p.fg, sheet: p.sheet || null })));
    fillFonts($('appFont'), theme.font);
    const acc = $('accentSwatches'); acc.textContent = '';
    for (const a of ACCENTS) {
      const b = swatch({ name: a.name, bg: a.c || null, fg: null }, (a.c || null) === (theme.accent || null), () => saveTheme({ ...theme, accent: a.c }));
      const chip = b.querySelector('.chip-c'); chip.textContent = ''; chip.className = 'chip-c dot-c';
      chip.style.background = a.c || '#2b55c9';
      acc.append(b);
    }
    $('appAccent').value = theme.accent || resolved('--accent');
    $('appBg').value = theme.bg || toHex(cs.getPropertyValue('--bg'));
    $('appFg').value = theme.fg || toHex(cs.getPropertyValue('--ink'));
    $('appSheet').value = theme.sheet || resolved('--sheet');
    paintSaved();
  }
  // The color a token actually shows as (tokens can be mixes), as #rrggbb.
  function resolved(token) {
    const p = el('span'); p.style.background = 'var(' + token + ')'; p.hidden = false; p.style.position = 'absolute'; document.body.append(p);
    const c = getComputedStyle(p).backgroundColor; p.remove();
    let m = (c.match(/[\d.]+/g) || ['255', '255', '255']).map(Number);
    if (c.startsWith('color(')) m = m.map((n) => n * 255); // color-mix results come back as color(srgb r g b) with 0 to 1 values
    return '#' + m.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  $('appAccent').addEventListener('input', (e) => saveTheme({ ...theme, accent: e.target.value }));
  $('appSheet').addEventListener('input', (e) => saveTheme({ ...theme, sheet: e.target.value }));
  function toHex(c) { c = c.trim(); return /^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff'; }
  $('appFont').addEventListener('change', (e) => saveTheme({ ...theme, font: e.target.value }));
  $('appBg').addEventListener('input', (e) => saveTheme({ ...theme, bg: e.target.value, fg: theme.fg || toHex(cs.getPropertyValue('--ink')) }));
  $('appFg').addEventListener('input', (e) => saveTheme({ ...theme, bg: theme.bg || toHex(cs.getPropertyValue('--bg')), fg: e.target.value }));
  $('appReset').addEventListener('click', () => saveTheme({ bg: null, fg: null, sheet: null, font: null, accent: null }));
  window.addEventListener('storage', (e) => { if (e.key === THEME_KEY) { loadTheme(); applyTheme(); if ($('settingsDialog').open) paintColorsDialog(); } });
  loadTheme(); applyTheme();

  // Saved styles: name the current colors + font and switch back to them any time (saved per computer).
  const SAVED_KEY = 'daybook.savedStyles';
  const STYLE_FIELDS = ['bg', 'fg', 'sheet', 'font', 'accent'];
  function pickStyle(t) {
    const o = {};
    for (const k of STYLE_FIELDS) { let v = t && t[k] ? String(t[k]) : null; if (v && k !== 'font') v = v.toLowerCase(); o[k] = v; }
    if (o.font === 'IBM Plex Sans') o.font = null;
    if (!o.bg || !o.fg) { o.bg = null; o.fg = null; } // colors only count as a pair
    return o;
  }
  const sameStyle = (a, b) => { a = pickStyle(a); b = pickStyle(b); return STYLE_FIELDS.every((k) => a[k] === b[k]); };
  function loadSaved() {
    try { const v = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => x && x.name && x.style) : []; } catch (_) { return []; }
  }
  function storeSaved(list) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch (_) {} paintSaved(); }
  let savedNoteT = null;
  function savedNote(msg, undo) {
    const n = $('savedNote'); n.textContent = msg; n.hidden = false;
    if (undo) { const b = el('button', 'linkbtn undo', 'Undo'); b.type = 'button'; b.addEventListener('click', () => { undo(); n.hidden = true; }); n.append(b); }
    clearTimeout(savedNoteT); savedNoteT = setTimeout(() => { n.hidden = true; }, undo ? 8000 : 2500);
  }
  function paintSaved() {
    const list = loadSaved(), box = $('savedSwatches'); box.textContent = '';
    $('savedEmpty').hidden = list.length > 0;
    list.forEach((s, i) => {
      const st = pickStyle(s.style);
      const b = swatch({ name: s.name, bg: st.bg, fg: st.fg }, sameStyle(st, theme), () => { saveTheme({ ...theme, ...st }); savedNote('Using “' + s.name + '”.'); });
      b.title = 'Use “' + s.name + '”';
      const chip = b.querySelector('.chip-c');
      if (st.font) chip.style.fontFamily = fontStack(st.font);
      if (st.sheet && !st.bg) { chip.classList.remove('default'); chip.style.background = st.sheet; chip.style.color = 'var(--ink)'; }
      if (st.accent) { const d = el('span', 'acc'); d.style.background = st.accent; chip.append(d); }
      const del = el('button', 'saved-del', '×'); del.type = 'button';
      del.title = 'Delete “' + s.name + '”'; del.setAttribute('aria-label', 'Delete saved style ' + s.name);
      del.addEventListener('click', () => {
        const now = loadSaved(), at = now.findIndex((x) => x.name === s.name);
        if (at < 0) return;
        const [gone] = now.splice(at, 1); storeSaved(now);
        savedNote('Deleted “' + gone.name + '”.', () => { const l = loadSaved(); if (!l.some((x) => x.name === gone.name)) { l.splice(Math.min(at, l.length), 0, gone); storeSaved(l); } });
      });
      const wrap = el('span', 'saved-item'); wrap.append(b, del); box.append(wrap);
    });
  }
  function saveCurrentStyle() {
    const list = loadSaved(), input = $('styleName');
    let name = input.value.trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!name) { let n = list.length + 1; while (list.some((x) => x.name.toLowerCase() === ('style ' + n))) n++; name = 'Style ' + n; }
    const style = pickStyle(theme);
    const at = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
    if (at >= 0) { list[at] = { name: list[at].name, style }; storeSaved(list); savedNote('Updated “' + list[at].name + '”.'); }
    else { list.push({ name, style }); storeSaved(list); savedNote('Saved “' + name + '”.'); }
    input.value = '';
  }
  $('saveStyle').addEventListener('click', saveCurrentStyle);
  $('styleName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrentStyle(); } });
  window.addEventListener('storage', (e) => { if (e.key === SAVED_KEY && $('settingsDialog').open) paintSaved(); });

  // Sticky note colors: each sticky keeps its own, saved with the window.
  let stickyStyle = { bg: params.get('bg') || STICKY_PRESETS[0].bg, fg: params.get('fg') || STICKY_PRESETS[0].fg, font: params.get('font') || null };
  function applySticky() {
    document.body.style.setProperty('--note', stickyStyle.bg);
    document.body.style.setProperty('--note-ink', stickyStyle.fg);
    document.body.style.setProperty('--note-muted', 'color-mix(in srgb, ' + stickyStyle.fg + ' 65%, ' + stickyStyle.bg + ')');
    $('stBg').value = stickyStyle.bg; $('stFg').value = stickyStyle.fg;
    if (stickyStyle.font) document.body.style.setProperty('--body', fontStack(stickyStyle.font)); else document.body.style.removeProperty('--body');
    if ($('stFont').options.length === 0 || $('stFont').value !== (stickyStyle.font || 'IBM Plex Sans')) fillFonts($('stFont'), stickyStyle.font);
    const box = $('stickySwatches'); box.textContent = '';
    const own = notebookStyle();
    box.append(swatch({ name: 'Match notebook', ...own }, own.bg === stickyStyle.bg && own.fg === stickyStyle.fg, () => setSticky(notebookStyle())));
    for (const p of STICKY_PRESETS) box.append(swatch(p, p.bg === stickyStyle.bg && p.fg === stickyStyle.fg, () => setSticky({ ...stickyStyle, bg: p.bg, fg: p.fg })));
  }
  function setSticky(s) { stickyStyle = s; applySticky(); api.windows.setStyle(s); }
  $('stBg').addEventListener('input', (e) => setSticky({ ...stickyStyle, bg: e.target.value }));
  $('stFg').addEventListener('input', (e) => setSticky({ ...stickyStyle, fg: e.target.value }));
  $('stFont').addEventListener('change', (e) => setSticky({ ...stickyStyle, font: e.target.value === 'IBM Plex Sans' ? null : e.target.value }));

  // Zoom: per window, remembered. Ctrl+= / Ctrl+- / Ctrl+0 and Ctrl+mouse wheel work too.
  const paintZoom = (z) => document.querySelectorAll('.zoom .zval').forEach((b) => { b.textContent = Math.round(z * 100) + '%'; });
  document.querySelectorAll('.zoom [data-zoom]').forEach((b) => b.addEventListener('click', async () => paintZoom(await api.windows.zoom(Number(b.dataset.zoom)))));
  api.windows.onZoom(paintZoom);
  api.windows.zoom(null).then(paintZoom);
  if (WEB) $('zoomHint').textContent = 'Zoom out to fit more on the screen. A folding phone keeps one zoom for the outside screen and another for when it’s open.';
  if (VIEW === 'note') applySticky();

  // Lock a sticky note so its text can't be changed by accident. Locking is one click; unlocking
  // takes two: the lock widens to "Confirm unlock" and a second click unlocks.
  let stickyLocked = VIEW === 'note' && params.get('locked') === '1';
  let lockConfirm = false, lockT = null;
  function paintLock() {
    const b = $('lockBtn');
    b.classList.toggle('locked', stickyLocked);
    b.classList.toggle('confirm', lockConfirm);
    b.setAttribute('aria-pressed', String(stickyLocked));
    const t = !stickyLocked ? 'Lock this note so its text can’t be changed by accident' : lockConfirm ? 'Click again to unlock this note' : 'Locked. Click to unlock.';
    b.title = t; b.setAttribute('aria-label', t);
    document.body.classList.toggle('note-locked', stickyLocked);
  }
  function cancelConfirm() { if (!lockConfirm) return; clearTimeout(lockT); lockConfirm = false; paintLock(); }
  $('lockBtn').addEventListener('click', () => {
    if (!stickyLocked) {
      const a = document.activeElement;
      if (a && a.classList && a.classList.contains('text')) a.blur(); // keeps what was typed
      stickyLocked = true; api.windows.lock(true); paintLock(); render(); toast('Note locked');
    } else if (!lockConfirm) {
      lockConfirm = true; paintLock();
      clearTimeout(lockT); lockT = setTimeout(cancelConfirm, 4000);
    } else {
      clearTimeout(lockT); lockConfirm = false; stickyLocked = false;
      api.windows.lock(false); paintLock(); render(); toast('Note unlocked');
    }
  });
  document.addEventListener('pointerdown', (e) => { if (lockConfirm && !e.target.closest('#lockBtn')) cancelConfirm(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancelConfirm(); });
  if (VIEW === 'note') paintLock();

  $('colorsBtn').addEventListener('click', () => {
    if (VIEW === 'note') { const bar = $('stickyColors'); bar.hidden = !bar.hidden; $('colorsBtn').setAttribute('aria-pressed', String(!bar.hidden)); return; }
    openSettings();
  });


  // See-through slider, for this window only.
  function wireOpacity(slider, pct) {
    let t = null;
    const show = (v) => { slider.value = String(Math.round(v * 100)); pct.textContent = Math.round(v * 100) + '%'; };
    api.windows.opacity(null).then(show);
    slider.addEventListener('input', () => {
      const v = Number(slider.value) / 100; pct.textContent = slider.value + '%';
      clearTimeout(t); t = setTimeout(() => api.windows.opacity(v), 30);
    });
  }
  wireOpacity($('stOpacity'), $('stOpacityPct'));
  wireOpacity($('winOpacity'), $('winOpacityPct'));

  // ---------- composer: one writing box per column, each stamps its line with the current time ----------
  // The first box (Notes) is always there; the others are made for each column when side by side.
  function paintComposers() {
    const box = document.querySelector('.composers');
    const keep = new Map([...box.querySelectorAll('form.compose.extra')].map((f) => [f.dataset.col, f]));
    for (const c of cols.slice(1)) {
      let f = keep.get(c.id);
      if (!f) {
        f = el('form', 'compose extra'); f.dataset.col = c.id;
        const ta = el('textarea'); ta.rows = 1;
        const add = el('button', 'add', 'Add'); add.type = 'submit'; add.disabled = true;
        f.append(el('span', 'clock', $('form').querySelector('.clock').textContent), ta, add);
        wireCompose(f);
      }
      keep.delete(c.id);
      tint(f, c.id);
      const ta = f.querySelector('textarea');
      ta.placeholder = 'Add to ' + c.name + '…'; ta.setAttribute('aria-label', 'New line in ' + c.name);
      box.append(f); // in column order
    }
    for (const f of keep.values()) f.remove();
    document.body.style.setProperty('--ncols', String(cols.length));
  }
  for (const form of document.querySelectorAll('form.compose')) wireCompose(form);
  function wireCompose(form) {
    const ta = form.querySelector('textarea'), add = form.querySelector('.add');
    // Pictures (paste, drop or the picture button), talk to type, and voice notes.
    const send = async (v, atts) => { const line = await api.notes.add(v, form.dataset.col, atts); if (line) { freshId = line.id; form.dispatchEvent(new Event('daybook-sent')); } };
    const m = media.wireCompose(form, send);
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; add.disabled = !ta.value.trim() && !m.pending().length; };
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ta.value.replace(/\s+$/, '');
      const atts = m.pending();
      if (!v.trim() && !atts.length) return;
      ta.value = ''; m.clear(); grow(); ta.focus();
      await send(v, atts);
    });
  }

  // A small list of columns next to a line's ⇄ button.
  function colMenu(anchor, options, pick) {
    closeColMenu();
    const m = el('div', 'colmenu'); m.setAttribute('role', 'menu');
    for (const c of options) {
      const b = tint(el('button', 'colmenu-item', c.name), c.id); b.type = 'button'; b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => { closeColMenu(); pick(c); });
      m.append(b);
    }
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
    m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
    m.querySelector('button').focus();
    setTimeout(() => document.addEventListener('pointerdown', closeColMenuOutside, true), 0);
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeColMenu(); anchor.focus(); } });
  }
  function closeColMenuOutside(e) { if (!e.target.closest('.colmenu')) closeColMenu(); }
  function closeColMenu() {
    document.querySelectorAll('.colmenu').forEach((x) => x.remove());
    document.removeEventListener('pointerdown', closeColMenuOutside, true);
  }
  addEventListener('scroll', closeColMenu, true);

  // ---------- header controls ----------
  $('search').addEventListener('input', (e) => { query = e.target.value.trim(); render(); paintSearchBtn(); });
  // Phones: search is a magnifying glass; tapping it opens the search box under the top bar.
  function paintSearchBtn() {
    const open = document.body.classList.contains('searching');
    $('searchBtn').setAttribute('aria-expanded', String(open));
    $('searchBtn').setAttribute('aria-pressed', String(open || !!query));
  }
  function openSearch(on) {
    document.body.classList.toggle('searching', on);
    if (on) $('search').focus();
    else if (query) { $('search').value = ''; query = ''; render(); }
    paintSearchBtn();
  }
  $('searchBtn').addEventListener('click', () => openSearch(!document.body.classList.contains('searching')));
  $('search').addEventListener('blur', () => { if (!$('search').value.trim()) setTimeout(() => { if (document.activeElement !== $('search') && !$('search').value.trim()) openSearch(false); }, 150); });
  $('search').addEventListener('keydown', (e) => { if (e.key === 'Escape') openSearch(false); });
  api.ui.onFind(() => { document.body.classList.remove('bar-away'); $('search').focus(); $('search').select(); });
  function paintFmt() {
    document.querySelectorAll('.seg [data-fmt]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.fmt === '24') === use24)));
  }
  function setFmt(on24) {
    use24 = on24;
    try { localStorage.setItem(PREF_KEY, use24 ? '24' : '12'); } catch (_) {}
    paintFmt(); tick(); render();
  }
  document.querySelectorAll('.seg [data-fmt]').forEach((b) => b.addEventListener('click', () => setFmt(b.dataset.fmt === '24')));
  window.addEventListener('storage', (e) => { if (e.key === PREF_KEY) { use24 = e.newValue !== '12'; paintFmt(); tick(); render(); } });
  const sideBySide = () => twoCols && cols.length > 1 && VIEW !== 'quick';
  function paintCols() {
    document.body.classList.toggle('two', sideBySide());
    $('setTwo').checked = twoCols;
    $('setTwo').disabled = cols.length < 2;
    $('cols').hidden = cols.length < 2;
    $('cols').setAttribute('aria-pressed', String(sideBySide()));
    $('cols').title = sideBySide() ? 'Show everything in one column' : 'Show ' + cols.map((c) => c.name).join(', ') + ' side by side';
  }
  function setTwo(on) {
    twoCols = on;
    try { localStorage.setItem(COLS_KEY, twoCols ? '2' : '1'); } catch (_) {}
    paintCols(); paintNames(); render();
  }
  $('cols').addEventListener('click', () => setTwo(!twoCols));
  $('setTwo').addEventListener('change', (e) => setTwo(e.target.checked));
  function paintNames() {
    const all = cols.map((c) => c.name).join(' | ');
    $('cols').textContent = all.length <= 26 ? all : cols.length + ' columns';
    $('cols').setAttribute('aria-label', 'Columns: ' + cols.map((c) => c.name).join(', '));
    // Phones show a small columns picture instead of the names.
    const ico = el('span', 'cols-ico'); ico.setAttribute('aria-hidden', 'true');
    ico.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="3" y="4.5" width="7.5" height="15" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="13.5" y="4.5" width="7.5" height="15" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>';
    const txt = el('span', 'cols-txt', $('cols').textContent);
    $('cols').textContent = ''; $('cols').append(ico, txt);
    $('entry').placeholder = sideBySide() ? 'Add to ' + cols[0].name + '…' : 'Write a note…';
    $('entry').setAttribute('aria-label', 'New line in ' + cols[0].name);
    paintColList();
    setTitle();
  }
  window.addEventListener('storage', (e) => { if (e.key === COLS_KEY) { twoCols = e.newValue === '2'; paintCols(); paintNames(); render(); } });

  // Settings → General → Columns: rename in place, × removes, + adds.
  function paintColList() {
    const ol = $('colList');
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#colList') ? document.activeElement.dataset.col : null;
    ol.textContent = '';
    cols.forEach((c, i) => {
      const li = tint(el('li', 'colitem'), c.id);
      const dot = el('span', 'coldot'); dot.setAttribute('aria-hidden', 'true');
      const inp = el('input'); inp.value = c.name; inp.maxLength = 24; inp.autocomplete = 'off'; inp.spellcheck = false;
      inp.dataset.col = c.id; inp.setAttribute('aria-label', 'Name of column ' + (i + 1));
      inp.addEventListener('change', () => rename(c.id, inp.value));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
      li.append(dot, inp);
      if (i === 0) li.append(el('span', 'colfirst', 'first'));
      else {
        const x = el('button', 'saved-del colx', '×'); x.type = 'button';
        x.title = 'Remove ' + c.name; x.setAttribute('aria-label', 'Remove column ' + c.name);
        x.addEventListener('click', () => removeColumn(c.id));
        li.append(x);
      }
      ol.append(li);
      if (focused === c.id) inp.focus();
    });
    $('addCol').disabled = cols.length >= MAX_COLS;
    $('addCol').title = cols.length >= MAX_COLS ? 'Up to ' + MAX_COLS + ' columns' : '';
  }
  let colNoteT = null;
  function colNote(msg, undo) {
    const n = $('colNote'); n.textContent = msg; n.hidden = false;
    if (undo) { const b = el('button', 'linkbtn undo', 'Undo'); b.type = 'button'; b.addEventListener('click', () => { undo(); n.hidden = true; }); n.append(b); }
    clearTimeout(colNoteT); colNoteT = setTimeout(() => { n.hidden = true; }, undo ? 10000 : 3000);
  }
  async function removeColumn(id) {
    const before = cols.slice(), gone = cols.find((c) => c.id === id);
    if (!gone) return;
    const n = lines.filter((l) => l.col === id).length;
    await setColumns(cols.filter((c) => c.id !== id));
    colNote('Removed “' + gone.name + '”.' + (n ? ' Its ' + n + (n === 1 ? ' note is' : ' notes are') + ' now in ' + cols[0].name + '.' : ''), () => setColumns(before));
  }
  $('addCol').addEventListener('click', async () => {
    if (cols.length >= MAX_COLS) return;
    let k = cols.length + 1;
    while (cols.some((c) => c.name.toLowerCase() === 'column ' + k)) k++;
    const id = 'c-' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5);
    await setColumns([...cols, { id, name: 'Column ' + k }]);
    await refresh();
    const inp = $('colList').querySelector('input[data-col="' + id + '"]');
    if (inp) { inp.focus(); inp.select(); }
    if (!twoCols) colNote('Added. Tick “Show columns side by side” to see it next to the others.');
  });

  // ---------- settings ----------
  // One Settings box with tabs. The gear opens the last tab you used (Style the first time);
  // the sync status opens Sync, and File → Check for Updates opens About.
  const TAB_KEY = 'daybook.settingsTab';
  function showTab(name) {
    document.querySelectorAll('#settingsDialog [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    document.querySelectorAll('#settingsDialog [data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
    try { localStorage.setItem(TAB_KEY, name); } catch (_) {}
  }
  document.querySelectorAll('#settingsDialog [data-tab]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tab === 'starred') { $('settingsDialog').close(); openStarred(); return; }
    showTab(b.dataset.tab); openedTab(b.dataset.tab);
  }));
  function openStarred() {
    if (!WEB) { api.windows.popout({ view: 'starred' }); return; }
    setStarredOnly(true);
  }
  // Phone: the main screen shows only starred notes, with a bar to go back.
  function setStarredOnly(on) {
    starredOnly = on;
    $('composer').hidden = on;
    let bar = $('starBar');
    if (on && !bar) {
      bar = el('div', 'starbar'); bar.id = 'starBar';
      const back = el('button', 'btn', '← All notes'); back.type = 'button';
      back.addEventListener('click', () => setStarredOnly(false));
      bar.append(el('span', 'starbar-title', '★ Starred notes'), back);
      $('main').prepend(bar);
    }
    if (!on && bar) bar.remove();
    setTitle(); render();
    document.scrollingElement.scrollTop = on ? 0 : document.scrollingElement.scrollHeight;
  }
  function openSettings(tab) {
    let last = null; try { last = localStorage.getItem(TAB_KEY); } catch (_) {}
    if (WEB && last === 'backups') last = null;
    showTab(tab || last || 'style');
    paintColorsDialog(); paintDialog(); paintFmt(); paintCols(); paintNames();
    if (tab || last) openedTab(tab || last);
    if (!$('settingsDialog').open) $('settingsDialog').showModal();
  }
  $('openFolder').addEventListener('click', () => api.app.openDataFolder());
  $('pad').addEventListener('click', () => api.windows.popout({ view: 'today' }));
  $('newWin').addEventListener('click', () => api.windows.newMain());
  $('closeWin').addEventListener('click', () => api.windows.close());
  $('dock').addEventListener('click', () => api.windows.dock());
  // The button says what the window is doing now: "Pinned" (stays on top) or "Pin" (click to keep on top).
  function paintPin(on) {
    $('pin').setAttribute('aria-pressed', String(on));
    $('pin').textContent = on ? 'Pinned' : 'Pin';
    $('pin').title = on ? 'On top of other windows. Click to stop keeping it on top.' : 'Keep this window on top of other windows';
  }
  $('pin').addEventListener('click', async () => {
    const on = await api.windows.pin($('pin').getAttribute('aria-pressed') !== 'true');
    paintPin(on);
    toast(on ? 'Pinned on top' : 'Unpinned');
  });

  // ---------- jump to a date ----------
  // A month at a time; days with notes are clickable. Weeks start on Sunday.
  function calendar(anchor) {
    if (document.querySelector('.calpop')) return closePop();
    const has = new Set(lines.filter((l) => !starredOnly || l.starred).map((l) => l.day));
    const box = el('div', 'pop calpop'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Jump to a date');
    // Start on the month you're looking at.
    const top = [...daysEl.querySelectorAll('.day')].find((d) => d.getBoundingClientRect().bottom > document.querySelector('header.top').offsetHeight + 20);
    let m = parseKey(top ? top.dataset.day : today); m.setDate(1);
    const keys = [...has].sort(), step = (n) => { m.setMonth(m.getMonth() + n); paint(); };
    const arrow = (t, label, n) => { const b = el('button', 'btn', t); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', () => step(n)); return b; };
    function paint() {
      box.textContent = '';
      const head = el('div', 'cal-head'), ym = keyOf(m).slice(0, 7);
      const prev = arrow('‹', 'Month before', -1), next = arrow('›', 'Month after', 1);
      prev.disabled = !keys.some((k) => k.slice(0, 7) < ym); next.disabled = ym >= today.slice(0, 7) && !keys.some((k) => k.slice(0, 7) > ym);
      head.append(prev, el('strong', null, m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })), next);
      const grid = el('div', 'cal-grid');
      for (let i = 0; i < 7; i++) grid.append(el('span', 'cal-wd', new Date(2023, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' })));
      const last = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      for (let d = 1; d <= last; d++) {
        const k = ym + '-' + pad(d), b = el('button', 'cal-day' + (k === today ? ' now' : ''), String(d)); b.type = 'button';
        b.disabled = !has.has(k); b.setAttribute('aria-label', fmtDate(k) + (b.disabled ? ', no notes' : ''));
        if (d === 1) b.style.gridColumnStart = String(m.getDay() + 1);
        b.addEventListener('click', () => { closePop(); goToDay(k); });
        grid.append(b);
      }
      box.append(head, grid);
    }
    paint();
    openPop(box, anchor);
  }
  function clearSearch() { if (query) { query = ''; $('search').value = ''; paintSearchBtn(); render(); } }
  function goTo(node) {
    if (!node) return;
    window.scrollTo({ top: Math.max(0, node.getBoundingClientRect().top + scrollY - document.querySelector('header.top').offsetHeight - 12) });
    node.classList.remove('flash'); void node.offsetWidth; node.classList.add('flash');
  }
  function goToDay(k) { clearSearch(); goTo(daysEl.querySelector('.day[data-day="' + k + '"]')); }
  $('calBtn').addEventListener('click', () => calendar($('calBtn')));

  // A small box under a button; a click elsewhere or Escape closes it.
  let popAnchor = null;
  function openPop(box, anchor) {
    closePop(); popAnchor = anchor;
    document.body.append(box);
    const r = anchor.getBoundingClientRect();
    box.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - box.offsetHeight - 8)) + 'px';
    box.style.left = Math.max(8, Math.min(r.right - box.offsetWidth, innerWidth - box.offsetWidth - 8)) + 'px';
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(); anchor.focus(); } });
    const f = box.querySelector('button:not(:disabled), input'); if (f) f.focus({ preventScroll: true });
  }
  function closePop() { document.querySelectorAll('.pop').forEach((x) => x.remove()); popAnchor = null; }
  document.addEventListener('pointerdown', (e) => { if (popAnchor && !e.target.closest('.pop') && !popAnchor.contains(e.target)) closePop(); }, true);

  // ---------- reminders ----------
  const localInput = (d) => keyOf(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  function fmtWhen(iso) {
    const k = keyOf(new Date(iso)), t = parseKey(today); t.setDate(t.getDate() + 1);
    return (k === today ? 'Today' : k === keyOf(t) ? 'Tomorrow' : fmtShort(k)) + ', ' + fmtTime(iso);
  }
  function remindChip(l) {
    const b = el('button', 'remind-chip' + (Date.parse(l.remind) <= Date.now() ? ' due' : '')); b.type = 'button';
    b.innerHTML = BELL; b.append(fmtWhen(l.remind)); b.title = 'Reminder. Click to change it.';
    if (VIEW === 'note') { b.disabled = true; b.title = 'Reminder. Change it from the note in Daybook.'; } // a sticky is too small for the menu
    b.addEventListener('click', (e) => { e.stopPropagation(); remindMenu(b, l); });
    return b;
  }
  function remindMenu(anchor, l) {
    const box = el('div', 'pop remindpop'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Remind me');
    const set = async (d) => { closePop(); await api.notes.remind(l.id, d ? d.toISOString() : null); toast(d ? 'Reminder set: ' + fmtWhen(d.toISOString()) : 'Reminder removed'); };
    const at = (days, h, mi = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, mi, 0, 0); return d; };
    const opts = [['In 30 minutes', new Date(Date.now() + 30 * 60000)], ['In 1 hour', new Date(Date.now() + 3600000)], ['Today at ' + fmtTime(at(0, 16).toISOString()), at(0, 16)], ['Tomorrow at ' + fmtTime(at(1, 9).toISOString()), at(1, 9)]];
    for (const [name, d] of opts) {
      if (d <= Date.now()) continue;
      const b = el('button', 'colmenu-item', name); b.type = 'button'; b.addEventListener('click', () => set(d)); box.append(b);
    }
    const row = el('form', 'remind-row'), inp = el('input'); inp.type = 'datetime-local'; inp.required = true; inp.setAttribute('aria-label', 'Date and time');
    inp.value = localInput(l.remind ? new Date(l.remind) : at(1, 9)); inp.min = localInput(new Date());
    const ok = el('button', 'btn primary', 'Set'); ok.type = 'submit';
    row.addEventListener('submit', (e) => { e.preventDefault(); const d = new Date(inp.value); if (!isNaN(d) && d > Date.now()) set(d); });
    row.append(inp, ok); box.append(row);
    if (l.remind) { const x = el('button', 'colmenu-item', 'Remove reminder'); x.type = 'button'; x.addEventListener('click', () => set(null)); box.append(x); }
    openPop(box, anchor);
  }
  // The pop-up window: every reminder that's due.
  async function paintDue() {
    const due = await api.reminders.due();
    daysEl.textContent = '';
    const head = el('div', 'due-head'), x = el('button', 'btn', '×'); x.type = 'button'; x.title = 'Close for now'; x.setAttribute('aria-label', x.title);
    x.addEventListener('click', () => api.reminders.close());
    const t = el('strong'); t.innerHTML = BELL; t.append(due.length > 1 ? due.length + ' reminders' : 'Reminder');
    head.append(t, x); daysEl.append(head);
    for (const l of due) {
      const c = el('article', 'due'), row = el('div', 'due-acts');
      const act = (name, fn, cls) => { const b = el('button', 'btn' + (cls || ''), name); b.type = 'button'; b.addEventListener('click', fn); row.append(b); };
      act('Done', () => api.notes.remind(l.id, null), ' primary');
      act('In 10 min', () => api.notes.remind(l.id, new Date(Date.now() + 600000).toISOString()));
      act('In 1 hour', () => api.notes.remind(l.id, new Date(Date.now() + 3600000).toISOString()));
      act('Open', () => api.reminders.open(l.id));
      c.append(el('div', 'due-text', l.text || 'A note with a picture or voice note'), el('div', 'due-when', 'Written ' + fmtShort(l.day) + ', ' + fmtTime(l.t)), row);
      daysEl.append(c);
    }
    requestAnimationFrame(() => api.reminders.fit(daysEl.offsetHeight + 2));
  }
  if (VIEW === 'remind') api.reminders.onDue(paintDue);
  if (VIEW === 'all' && api.reminders) api.reminders.onShowNote((id) => { clearSearch(); goTo(daysEl.querySelector('.line[data-id="' + CSS.escape(id) + '"]')); });

  // ---------- quick note ----------
  const keyLabel = (k) => k.replace('Control', 'Ctrl').replace('Super', 'Win').split('+').join(' + ');
  function paintQuickKey(s) {
    if (WEB || !s) return;
    $('quickOpt').hidden = false;
    $('quickKey').textContent = s.quickKey ? keyLabel(s.quickKey) : 'Off. Click to set one';
    $('quickOff').hidden = !s.quickKey;
    $('quickHint').textContent = s.quickKey && !s.quickKeyOk ? 'Another program is using this shortcut, so it won’t work here. Click it and press different keys.' : 'Press it in any program, type, and hit Enter. The note is stamped in Daybook and you’re back where you were. Click it to change the keys.';
  }
  // Click, then press the new keys. It needs Ctrl, Alt or the Windows key so normal typing never sets it off.
  $('quickKey').addEventListener('click', () => { $('quickKey').textContent = 'Press the new keys…'; $('quickKey').classList.add('listening'); });
  $('quickKey').addEventListener('blur', async () => { if (!$('quickKey').classList.contains('listening')) return; $('quickKey').classList.remove('listening'); paintQuickKey(await api.app.settings()); });
  $('quickKey').addEventListener('keydown', async (e) => {
    if (!$('quickKey').classList.contains('listening') || ['Control', 'Shift', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { $('quickKey').blur(); return; }
    const c = e.code, key = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F\d{1,2}$/.test(c) || c === 'Space' ? c : null;
    if (!key || !(e.ctrlKey || e.altKey || e.metaKey || /^F\d/.test(key))) { $('quickHint').textContent = 'Use Ctrl, Alt or the Windows key with a letter, number or Space, or an F key.'; return; }
    $('quickKey').classList.remove('listening');
    const r = await api.app.setQuickKey([e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+'));
    paintQuickKey(r);
    if (!r.ok) $('quickHint').textContent = 'Another program is using those keys. Try different ones.'; else toast('Shortcut changed');
  });
  $('quickOff').addEventListener('click', async () => paintQuickKey(await api.app.setQuickKey('')));
  if (VIEW === 'quick') {
    const f = $('form'), ta = $('entry');
    const sel = el('select', 'fontsel quick-col'); sel.id = 'quickCol'; sel.setAttribute('aria-label', 'Column');
    f.querySelector('.clock').after(sel); f.querySelector('.clock').hidden = true;
    const KEY = 'daybook.quickCol';
    const paintSel = () => { sel.textContent = ''; for (const c of cols) { const o = el('option', null, c.name); o.value = c.id; sel.append(o); } sel.value = colAt(localStorage.getItem(KEY)); sel.hidden = cols.length < 2; f.dataset.col = sel.value; };
    sel.addEventListener('change', () => { localStorage.setItem(KEY, sel.value); f.dataset.col = sel.value; ta.focus(); });
    const fit = () => requestAnimationFrame(() => api.quick.fit($('composer').offsetHeight + 2));
    new ResizeObserver(fit).observe($('composer'));
    api.quick.onOpen(async () => { cols = await api.notes.columns(); paintSel(); fit(); ta.focus(); });
    // Saved: put it away. A voice note is saved by its own button, so watch for the note itself.
    f.addEventListener('daybook-sent', () => api.quick.hide());
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !f.classList.contains('recording')) api.quick.hide(); });
    $('hint').textContent = 'Enter saves · Shift+Enter for a line break · Esc closes';
  }

  // ---------- export and backups (Settings) ----------
  function exportOpts() {
    const r = $('exRange').value, d = parseKey(today);
    let from = '', to = '';
    if (r === 'today') from = to = today;
    if (r === 'week') { d.setDate(d.getDate() - d.getDay()); from = keyOf(d); }
    if (r === 'month') from = today.slice(0, 8) + '01';
    if (r === 'pick') { from = $('exFrom').value; to = $('exTo').value; if (from && to && from > to) [from, to] = [to, from]; }
    return { from, to, col: $('exCol').value, starred: $('exStar').checked, use24 };
  }
  function paintExport() {
    const sel = $('exCol'), was = sel.value; sel.textContent = '';
    for (const c of [{ id: '', name: 'All columns' }, ...cols]) { const o = el('option', null, c.name); o.value = c.id; sel.append(o); }
    sel.value = [...sel.options].some((o) => o.value === was) ? was : '';
    $('exDates').hidden = $('exRange').value !== 'pick';
    if (!$('exFrom').value) $('exFrom').value = $('exTo').value = today;
    const o = exportOpts(), n = lines.filter((l) => (!o.from || l.day >= o.from) && (!o.to || l.day <= o.to) && (!o.col || colAt(l.col) === o.col) && (!o.starred || l.starred)).length;
    $('exCount').textContent = n ? n + (n === 1 ? ' note' : ' notes') : 'No notes match.';
    $('exPdf').disabled = $('exXlsx').disabled = !n;
    $('exPdf').hidden = WEB;
  }
  ['exRange', 'exFrom', 'exTo', 'exCol', 'exStar'].forEach((id) => $(id).addEventListener('change', paintExport));
  async function doExport(format) {
    const n = $('exNote'); n.hidden = false; n.textContent = 'Saving…';
    const r = await api.exportNotes({ ...exportOpts(), format });
    n.textContent = r.ok ? (r.file ? 'Saved to ' + r.file : 'Saved') : r.error ? 'Couldn’t save it: ' + r.error : r.empty ? 'No notes match.' : '';
    n.hidden = !n.textContent;
  }
  $('exPdf').addEventListener('click', () => doExport('pdf'));
  $('exXlsx').addEventListener('click', () => doExport('xlsx'));

  let bkName = null, bkDiff = [];
  async function paintBackups() {
    const list = await api.backups.list(), sel = $('bkList'); sel.textContent = '';
    for (const b of list) { const iso = new Date(b.time).toISOString(), o = el('option', null, fmtWeekday(keyOf(new Date(b.time))) + ', ' + fmtShort(keyOf(new Date(b.time))) + ', ' + fmtTime(iso) + ' · ' + b.notes + (b.notes === 1 ? ' note' : ' notes')); o.value = b.name; sel.append(o); }
    if (!list.length) { $('bkCount').textContent = 'No backups yet.'; $('bkLines').textContent = ''; $('bkAll').hidden = true; return; }
    sel.value = list.some((b) => b.name === bkName) ? bkName : list[0].name;
    await paintDiff();
  }
  async function paintDiff() {
    bkName = $('bkList').value; bkDiff = await api.backups.diff(bkName);
    const gone = bkDiff.filter((l) => l.deleted).length, ol = $('bkLines'); ol.textContent = '';
    $('bkCount').textContent = bkDiff.length ? gone + ' deleted and ' + (bkDiff.length - gone) + ' changed since then.' : 'Nothing has been deleted or changed since then.';
    $('bkAll').hidden = !gone;
    for (const l of bkDiff.slice(0, 200)) {
      const li = el('li'), b = el('button', 'btn', 'Bring back'); b.type = 'button';
      b.title = l.deleted ? 'Put this note back' : 'Go back to this wording';
      b.addEventListener('click', () => bringBack([l.id]));
      const tx = el('div', 'bk-text'); tx.append(el('span', 'muted', fmtShort(l.day) + ', ' + fmtTime(l.t) + (l.deleted ? ' · deleted' : ' · changed')), el('div', null, l.text || '(picture or voice note)'));
      if (!l.deleted) tx.append(el('div', 'muted', 'Now: ' + l.now));
      li.append(tx, b); ol.append(li);
    }
  }
  async function bringBack(ids) { const n = await api.backups.restore(bkName, ids); toast(n === 1 ? 'Note brought back' : n + ' notes brought back'); await paintBackups(); }
  $('bkList').addEventListener('change', paintDiff);
  $('bkAll').addEventListener('click', () => bringBack(bkDiff.filter((l) => l.deleted).map((l) => l.id)));
  if (WEB) $('backupsTab').hidden = true; // backups are kept on the computer
  function openedTab(name) { if (name === 'export') paintExport(); if (name === 'backups' && !WEB) paintBackups(); }

  // The top bar: away after scrolling down a bit, back after a few lines up (or at the very top).
  if (VIEW !== 'note') {
    const bar = document.querySelector('header.top'), NEED = 40; // pixels of scrolling one way
    let last = null, run = 0;
    const away = (on) => document.body.classList.toggle('bar-away', on);
    addEventListener('scroll', () => {
      const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight)); // ignores iPhone bounce
      if (last === null) { last = y; return; }
      const d = y - last; last = y;
      if (!d) return;
      run = Math.sign(d) === Math.sign(run) ? run + d : d;
      if (y < bar.offsetHeight || run <= -NEED) away(false);
      else if (run >= NEED && !bar.contains(document.activeElement) && !popAnchor) away(true);
    }, { passive: true });
    bar.addEventListener('focusin', () => away(false));
  }

  // Pinned sticky notes as a group: separate windows, connected windows, or all in one note.
  function paintGroup(s) {
    const b = $('groupBtn');
    b.hidden = !s || !s.pinned || (s.mode === 'separate' && s.count < 2);
    if (b.hidden) return;
    b.querySelector('.group-txt').textContent = s.mode === 'combined' ? 'Combined' : s.mode === 'connected' ? 'Connected' : 'Group';
    b.title = 'Keep your pinned sticky notes separate, connected, or combined in one note';
    b.setAttribute('aria-label', b.title);
  }
  // Twice: at first a scroll bar can make lines wrap that won't once the window is tall enough.
  async function fitSticky() {
    for (let i = 0; i < 2; i++) {
      await api.stickies.fit(document.querySelector('header.top').offsetHeight + daysEl.offsetHeight + 2);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (VIEW === 'note' && api.stickies) {
    $('groupBtn').addEventListener('click', () => api.stickies.menu());
    api.stickies.onChange(paintGroup);
    api.stickies.info().then(paintGroup);
    api.stickies.onNumber((n) => { // shown while you pick a window for a note
      let b = document.querySelector('.win-number');
      if (!n) { if (b) b.remove(); return; }
      if (!b) { b = el('div', 'win-number'); document.body.append(b); }
      b.textContent = String(n);
    });
    api.stickies.onNotes((ids) => { stickyIds = ids; refresh().then(fitSticky); });
  }

  function tick() { const t = fmtTime(new Date().toISOString()); document.querySelectorAll('.clock').forEach((c) => { c.textContent = t; }); }

  // ---------- start ----------
  (async function start() {
    today = await api.notes.today();
    // Column names used to be kept per computer; carry them over once (a list set anywhere else wins).
    try {
      const old = JSON.parse(localStorage.getItem('daybook.colNames') || 'null');
      if (old && !localStorage.getItem('daybook.colNamesMoved')) {
        await api.notes.setColumns([{ id: 'notes', name: old.notes || 'Notes' }, { id: 'trades', name: old.trades || 'Log' }], true);
        localStorage.setItem('daybook.colNamesMoved', '1');
      }
    } catch (_) {}
    cols = await api.notes.columns();
    setTitle(); paintFmt(); paintCols(); paintNames(); paintComposers(); tick(); setInterval(tick, 10000);
    if (POPOUT) paintPin(await api.windows.isPinned());
    syncStatus = await api.sync.status(); paintChip();
    paintSettings(await api.app.settings());
    version = await api.app.version(); upd = await api.updates.status(); paintUpdate();
    api.updates.onChange(onUpdate);
    await refresh();
    if (VIEW !== 'note') document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight;
    if (VIEW === 'note' && params.get('fit') === '1') requestAnimationFrame(async () => { void daysEl.offsetHeight; await document.fonts.ready; fitSticky(); }); // after the fonts are in, so lines wrap as they will stay
    if ((VIEW === 'all' || VIEW === 'today') && !TOUCH) entry.focus(); // on a phone, don't pop up the keyboard

    api.notes.onChange(refresh);
    api.notes.onDayChange((k) => { today = k; setTitle(); render(); });
    api.sync.onChange((s) => { syncStatus = s; paintChip(); });
  })();
})();
