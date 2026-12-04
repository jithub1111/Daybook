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
