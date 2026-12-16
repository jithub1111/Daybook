const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Store, merge } = require('../src/store');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'daybook-')), 'notes.json');

test('add stamps time and day, persists to disk', () => {
  const f = tmp(); const s = new Store(f);
  const l = s.add('hello', new Date(2026, 10, 16, 8, 30));
  assert.equal(l.day, '2026-11-16');
  assert.equal(new Store(f).list()[0].text, 'hello');
});

test('blank notes are ignored; edit to blank deletes', () => {
  const s = new Store(tmp());
  assert.equal(s.add('   '), null);
  const l = s.add('x'); s.edit(l.id, '  ');
  assert.equal(s.list().length, 0);
});

test('merge: newest edit wins, deletions stick, new lines from both sides kept', () => {
  const a = new Store(tmp()); const b = new Store(tmp());
  const shared = a.add('v1');
  b.mergeIn(a.data);
  a.edit(shared.id, 'edited on A');
  const onlyB = b.add('from B');
  b.data.lines[shared.id].updated -= 10; // B's copy is older
  const m = merge(a.data, b.data);
  const texts = Object.values(m.lines).filter(l => !l.deleted).map(l => l.text).sort();
  assert.deepEqual(texts, ['edited on A', 'from B']);
  b.mergeIn(m); b.remove(onlyB.id);
  a.mergeIn(b.data);
  assert.deepEqual(a.list().map(l => l.text), ['edited on A']);
  assert.equal(a.mergeIn(b.data), false, 'merging the same data again changes nothing');
});

test('corrupt file is kept aside, not overwritten', () => {
  const f = tmp(); fs.writeFileSync(f, '{nope');
  const s = new Store(f); s.add('new');
  assert.ok(fs.readdirSync(path.dirname(f)).some(n => n.includes('.broken-')));
});

test('trades column: same time stamp format, move keeps the stamp, old data defaults to notes', () => {
  const f = tmp(); const s = new Store(f);
  const when = new Date(2026, 11, 4, 9, 31);
  const tr = s.add('Bought 100 AAPL @ 191.20', when, 'trades');
  const nt = s.add('Market opened flat', when);
  assert.equal(tr.col, 'trades'); assert.equal(nt.col, 'notes');
  assert.equal(tr.t, nt.t);
  s.move(nt.id, 'trades');
  const moved = new Store(f).list().find(l => l.id === nt.id);
  assert.equal(moved.col, 'trades'); assert.equal(moved.t, when.toISOString());
  assert.equal(s.add('x', when, 'Not a column!').col, 'notes');
  const legacy = { version: 1, lines: { a: { id: 'a', day: '2026-11-16', t: '2026-11-16T13:00:00.000Z', text: 'old', updated: 1 } } };
  assert.equal(merge(legacy, { version: 1, lines: {} }).lines.a.col, 'notes');
});

test('collapsing a line is saved and merges like an edit', () => {
  const a = new Store(tmp()); const b = new Store(tmp());
  const l = a.add('a very long line');
  b.mergeIn(a.data);
  a.setCollapsed(l.id, true);
  assert.equal(a.list()[0].collapsed, true);
  b.mergeIn(a.data);
  assert.equal(b.list()[0].collapsed, true);
  assert.equal(a.setCollapsed(l.id, true), false, 'no change, no save');
});

test('undo delete brings a note back with its text, time and column', () => {
  const f = tmp(); const s = new Store(f);
  const l = s.add('keep me', new Date(2026, 11, 5, 9, 15), 'trades');
  s.remove(l.id);
  assert.equal(s.list().length, 0);
  assert.equal(s.restore(l.id, 'keep me'), true);
  const back = new Store(f).list();
  assert.equal(back.length, 1);
  assert.equal(back[0].text, 'keep me');
  assert.equal(back[0].t, l.t);
  assert.equal(back[0].col, 'trades');
  assert.equal(s.restore(l.id, 'keep me'), false, 'restoring a note that is not deleted does nothing');
  // The restore is newer than the delete, so it wins when another computer still has the delete.
  const other = JSON.parse(JSON.stringify(s.data)); other.lines[l.id].deleted = true; other.lines[l.id].updated -= 1;
  assert.equal(merge(s.data, other).lines[l.id].deleted, false);
});

test('a star is saved, listed and synced like other changes', () => {
  const f = tmp(); const s = new Store(f);
  const l = s.add('important for tomorrow');
  assert.equal(s.list()[0].starred, false);
  assert.equal(s.setStarred(l.id, true), true);
  assert.equal(s.setStarred(l.id, true), false);
  assert.equal(new Store(f).list()[0].starred, true);
  const older = JSON.parse(JSON.stringify(s.data)); older.lines[l.id].starred = false; older.lines[l.id].updated -= 1;
  assert.equal(merge(older, s.data).lines[l.id].starred, true);
});

test('a copy from an older Daybook without stars does not wipe a star', () => {
  const s = new Store(tmp());
  const l = s.add('x'); s.setStarred(l.id, true);
  const fromOld = JSON.parse(JSON.stringify(s.data)); delete fromOld.lines[l.id].starred;
  assert.equal(merge(s.data, fromOld).lines[l.id].starred, true);
  assert.equal(merge(fromOld, s.data).lines[l.id].starred, true);
});

test('columns: add, rename, remove; synced as one list; old versions do not lose a line\'s column', () => {
  const pc = new Store(tmp()); const phone = new Store(tmp());
  assert.deepEqual(pc.columns().map((c) => c.id), ['notes', 'trades']);
  const ideas = { id: 'c-ideas1', name: 'Ideas' };
  assert.ok(pc.setColumns([...pc.columns(), ideas]));
  assert.equal(pc.setColumns(pc.columns()), false, 'same list, no change');
  const l = pc.add('try the blue theme', new Date(), 'c-ideas1');
  assert.equal(l.col, 'c-ideas1');
  phone.mergeIn(pc.data);
  assert.deepEqual(phone.columns().map((c) => c.name), ['Notes', 'Log', 'Ideas']);
  assert.equal(phone.list()[0].col, 'c-ideas1');
  // rename on the phone wins over the older list on the PC
  phone.setColumns(phone.columns().map((c) => (c.id === 'trades' ? { ...c, name: 'Trades' } : c)));
  pc.mergeIn(phone.data);
  assert.equal(pc.columns()[1].name, 'Trades');
  // Notes always stays first and can't be dropped
  pc.setColumns([{ id: 'trades', name: 'Trades' }]);
  assert.deepEqual(pc.columns().map((c) => c.id), ['notes', 'trades']);
  // an older version puts the line in Notes without changing its time: the column is kept
  const old = JSON.parse(JSON.stringify(phone.data)); delete old.columns;
  for (const x of Object.values(old.lines)) x.col = 'notes';
  phone.mergeIn(old);
  assert.equal(phone.list()[0].col, 'c-ideas1');
  assert.equal(phone.columns().length, 3, 'a file without a column list keeps ours');
  // carrying over old per-computer names only fills in a list that was never set
  const fresh = new Store(tmp());
  assert.ok(fresh.setColumns([{ id: 'notes', name: 'Journal' }, { id: 'trades', name: 'Trades' }], true));
  assert.equal(fresh.setColumns([{ id: 'notes', name: 'X' }], true), false);
  const other = new Store(tmp()); other.setColumns([...other.columns(), ideas]);
  fresh.mergeIn(other.data);
  assert.deepEqual(fresh.columns().map((c) => c.name), ['Notes', 'Log', 'Ideas'], 'a list set on purpose beats carried-over names');
});

test('pictures and voice notes on a line: add, remove, keep through edits and merges', () => {
  const core = require('../src/shared/notes-core');
  const s = new Store(tmp());
  const pic = { id: core.newAttId(), kind: 'image', mime: 'image/png', w: 900, h: 520, size: 1234 };
  const voice = { id: core.newAttId(), kind: 'audio', mime: 'audio/webm;codecs=opus', dur: 2.3, size: 5000 };
  // a voice note with no words is a line of its own
  const v = s.add('', undefined, undefined, [voice]);
  assert.ok(v, 'line with only a recording is kept');
  assert.equal(s.list()[0].atts[0].dur, 2.3);
  // junk in an attachment is dropped
  const l = s.add('SPY chart', undefined, undefined, [pic, { id: '../../etc', kind: 'image' }, { id: 'abcdef1', kind: 'video' }]);
  assert.deepEqual(s.list().find((x) => x.id === l.id).atts.map((a) => a.id), [pic.id]);
  // clearing the words keeps a line that still has a picture
  s.edit(l.id, '  ');
  assert.ok(s.list().some((x) => x.id === l.id), 'picture keeps the line');
  // another device adds a second picture; both sides end up with it
  const other = new Store(tmp()); other.mergeIn(s.data);
  const pic2 = { ...pic, id: core.newAttId() };
  other.addAtts(l.id, [pic2]);
  s.mergeIn(other.data);
  assert.deepEqual(s.list().find((x) => x.id === l.id).atts.map((a) => a.id), [pic.id, pic2.id]);
  // removing the last picture of a line with no words removes the line
  s.removeAtt(l.id, pic.id); s.removeAtt(l.id, pic2.id);
  assert.ok(!s.list().some((x) => x.id === l.id));
  // undo brings it back with its picture
  s.restore(l.id, '', [pic2]);
  assert.deepEqual(s.list().find((x) => x.id === l.id).atts.map((a) => a.id), [pic2.id]);
  assert.equal(new Store(s.file).list().length, 2, 'saved to disk');
});
