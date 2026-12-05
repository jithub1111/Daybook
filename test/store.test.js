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
  assert.equal(s.add('x', when, 'bogus').col, 'notes');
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
