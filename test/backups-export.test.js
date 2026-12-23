const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Store } = require('../src/store');
const { Backups } = require('../src/backups');
const core = require('../src/shared/notes-core');
const X = require('../src/shared/export');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'daybook-'));

test('backups: made when something changed, deleted and changed notes come back, newer notes stay', () => {
  const d = dir(), s = new Store(path.join(d, 'notes.json')), b = new Backups(path.join(d, 'backups'), s);
  assert.equal(b.make(), null, 'nothing to back up yet');
  const x = s.add('first', new Date(2026, 11, 1, 9)), y = s.add('second', new Date(2026, 11, 1, 10));
  const name = b.make(new Date(2026, 11, 1, 11));
  assert.equal(name, 'notes-2026-12-01-1100.json');
  assert.equal(b.make(new Date(2026, 11, 1, 12)), null, 'no change, no new backup');
  s.remove(x.id); s.edit(y.id, 'second, changed'); const z = s.add('newer');
  assert.deepEqual(b.diff(name).map((l) => [l.text, l.deleted]), [['second', false], ['first', true]]);
  const other = new Store(path.join(dir(), 'notes.json')); other.mergeIn(s.data); // another device saw the delete
  assert.equal(b.restore(name, [x.id, y.id]), 2);
  assert.deepEqual(s.list().map((l) => l.text), ['first', 'second', 'newer']);
  other.mergeIn(s.data);
  assert.deepEqual(other.list().map((l) => l.text), ['first', 'second', 'newer'], 'reaches other devices');
  assert.deepEqual(b.diff(name), []);
  assert.ok(z); assert.equal(b.read('../notes.json'), null);
});

test('backups: hourly ones for 2 days, then one a day for 90 days', () => {
  const d = dir(), s = new Store(path.join(d, 'notes.json')), b = new Backups(path.join(d, 'backups'), s);
  s.add('x'); fs.mkdirSync(b.dir);
  const now = new Date(2026, 11, 20, 12);
  for (const n of ['2026-12-20-1000', '2026-12-20-1100', '2026-12-10-0900', '2026-12-10-1700', '2026-08-01-0900']) fs.writeFileSync(path.join(b.dir, `notes-${n}.json`), '{"lines":{}}');
  b.tidy(now);
  assert.deepEqual(b.names().map((x) => x.name.slice(6, 21)), ['2026-12-20-1100', '2026-12-20-1000', '2026-12-10-1700']);
});

test('reminders: set, sync, survive an older Daybook, go away with the note', () => {
  const a = new Store(path.join(dir(), 'n.json')), b = new Store(path.join(dir(), 'n.json'));
  const l = a.add('call'); a.setRemind(l.id, '2026-12-24T14:00:00Z');
  b.mergeIn(a.data); assert.equal(b.list()[0].remind, '2026-12-24T14:00:00.000Z');
  const old = JSON.parse(JSON.stringify(a.data)); delete old.lines[l.id].remind; // older version drops it
  a.mergeIn(old); assert.ok(a.list()[0].remind);
  b.setRemind(l.id, null); a.mergeIn(b.data); assert.equal(a.list()[0].remind, null, 'Done on one clears the other');
  assert.equal(a.setRemind(l.id, 'nonsense'), false);
  a.setRemind(l.id, '2026-12-24T14:00:00Z'); a.remove(l.id); assert.equal(a.data.lines[l.id].remind, undefined);
});

test('export: picks by date, column and star; the spreadsheet keeps text as text', () => {
  const s = new Store(path.join(dir(), 'n.json'));
  s.add('=1+1 <b>&', new Date(2026, 11, 1, 9, 30)); const t = s.add('trade', new Date(2026, 11, 2, 9), 'trades'); s.add('gone col', new Date(2026, 11, 3, 9), 'c-gone'); s.setStarred(t.id, true);
  const cols = s.columns(), n = (o) => X.pick(s.list(), cols, o).map((l) => l.text);
  assert.deepEqual(n({ from: '2026-12-02' }), ['trade', 'gone col']);
  assert.deepEqual(n({ col: 'notes' }), ['=1+1 <b>&', 'gone col']);
  assert.deepEqual(n({ starred: true }), ['trade']);
  assert.equal(X.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const f = Buffer.from(X.xlsx(X.pick(s.list(), cols, {}))).toString();
  assert.ok(f.startsWith('PK')); assert.ok(f.includes('=1+1 &lt;b&gt;&amp;')); assert.ok(!f.includes('<f>'));
  assert.ok(X.html(X.pick(s.list(), cols, {}), { title: 'x' }).includes('=1+1 &lt;b&gt;&amp;'));
});
