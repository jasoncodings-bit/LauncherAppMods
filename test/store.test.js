const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/electron-stub');
const { tmpDir } = require('./helpers/fixtures');
const { create, merge3 } = require('../lib/store');

const DEFAULTS = { custom: [], favorites: [], hidden: [], played: {}, mods: {}, settings: { minimizeOnLaunch: true } };
// same normalize as main.js
const normalize = (d) => ({ ...DEFAULTS, ...d, settings: { ...DEFAULTS.settings, ...(d.settings || {}) } });
function make(dir = tmpDir('store')) {
  const file = path.join(dir, 'launcher-data.json');
  return { dir, file, store: create(() => file, normalize, () => structuredClone(DEFAULTS)) };
}
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('first run gives defaults; saves are written atomically with a .bak of the previous file', () => {
  const { file, store } = make();
  const d = store.load();
  assert.deepEqual(d, DEFAULTS);
  d.favorites.push('a');
  store.save(d);
  store.flushSync();
  assert.deepEqual(read(file).favorites, ['a']);
  const d2 = store.load();
  d2.favorites.push('b');
  store.save(d2);
  store.flushSync();
  assert.deepEqual(read(file).favorites, ['a', 'b']);
  assert.deepEqual(read(file + '.bak').favorites, ['a']);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), []);
});

for (const [name, content] of [['corrupt', '{"favorites": [1, 2'], ['empty', ''], ['whitespace', '  \n'], ['truncated', '{"favorites":["x"],"mods":{"a":{"files":[{"dest":"C:\\\\x"'], ['not an object', '[1,2,3]'], ['NUL bytes', '\0\0\0\0']]) {
  test(`${name} data file recovers from .bak and keeps a copy of the bad file`, async () => {
    const dir = tmpDir('store');
    const { file } = make(dir);
    fs.writeFileSync(file + '.bak', JSON.stringify({ ...DEFAULTS, favorites: ['from-bak'] }));
    fs.writeFileSync(file, content);
    const { store } = make(dir);
    assert.deepEqual(store.load().favorites, ['from-bak']);
    assert.equal(store.recovered, 'backup');
    if (content.trim()) assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')), 'bad copy kept');
    await new Promise((r) => setImmediate(r));
    store.flushSync();
    assert.deepEqual(read(file).favorites, ['from-bak'], 'recovered data written back');
    assert.deepEqual(read(file + '.bak').favorites, ['from-bak'], '.bak not replaced by the corrupt file');
  });
}

test('missing data file with a .bak recovers; both unusable gives defaults', () => {
  const dir = tmpDir('store');
  const { file } = make(dir);
  fs.writeFileSync(file + '.bak', JSON.stringify({ hidden: ['h'] }));
  assert.deepEqual(make(dir).store.load().hidden, ['h']);
  const dir2 = tmpDir('store');
  const { file: f2 } = make(dir2);
  fs.writeFileSync(f2, '{bad');
  fs.writeFileSync(f2 + '.bak', '{also bad');
  const s = make(dir2).store;
  assert.deepEqual(s.load(), DEFAULTS);
  assert.equal(s.recovered, 'defaults');
  void file;
});

test('concurrent load -> modify -> save merges instead of losing updates', () => {
  const { store } = make();
  const a = store.load();
  const b = store.load();
  const c = store.load();
  a.favorites.push('fav');
  a.settings.gridSize = 3;
  a.mods.m1 = { version: '1', files: [] };
  store.save(a);
  b.hidden.push('hid');
  b.settings.minimizeOnLaunch = false;
  b.mods.m2 = { version: '2', files: [] };
  b.played['steam:1'] = 5;
  store.save(b);
  c.favorites.push('fav2');
  store.save(c);
  const d = store.load();
  assert.deepEqual(d.favorites, ['fav', 'fav2']);
  assert.deepEqual(d.hidden, ['hid']);
  assert.deepEqual(d.settings, { minimizeOnLaunch: false, gridSize: 3 });
  assert.deepEqual(Object.keys(d.mods).sort(), ['m1', 'm2']);
  assert.equal(d.played['steam:1'], 5);
});

test('concurrent removal and addition in the same keyed list / object', () => {
  const { store } = make();
  const s0 = store.load();
  s0.custom = [{ id: 'c1', name: 'One' }, { id: 'c2', name: 'Two' }];
  s0.mods = { m1: { v: 1 }, m2: { v: 1 } };
  store.save(s0);
  const a = store.load();
  const b = store.load();
  a.custom = a.custom.filter((c) => c.id !== 'c1');
  delete a.mods.m1;
  store.save(a);
  b.custom.push({ id: 'c3', name: 'Three' });
  b.custom[1].name = 'Two (renamed)';
  b.mods.m3 = { v: 1 };
  store.save(b);
  const d = store.load();
  assert.deepEqual(d.custom, [{ id: 'c2', name: 'Two (renamed)' }, { id: 'c3', name: 'Three' }]);
  assert.deepEqual(Object.keys(d.mods).sort(), ['m2', 'm3']);
});

test('saving the same loaded object twice applies only later changes', () => {
  const { store } = make();
  const a = store.load();
  const b = store.load();
  a.favorites.push('x');
  store.save(a);
  b.hidden.push('y');
  store.save(b);
  b.hidden.push('z');
  store.save(b);
  assert.deepEqual(store.load().favorites, ['x']);
  assert.deepEqual(store.load().hidden, ['y', 'z']);
});

test('reset-style full overwrite: an object not from load() replaces everything (and is normalized)', () => {
  const { file, store } = make();
  const d = store.load();
  d.favorites = ['a'];
  d.githubToken = 'ENCRYPTED';
  d.settings.modRepo = 'x/y';
  d.mods.keep = { version: '1', files: [] };
  store.save(d);
  const stale = store.load(); // loaded before the reset
  const { mods } = store.load();
  store.save({ mods });
  const after = store.load();
  assert.deepEqual(after.favorites, []);
  assert.equal(after.githubToken, undefined);
  assert.deepEqual(after.settings, { minimizeOnLaunch: true }, 'settings exist after a reset');
  assert.deepEqual(after.custom, []);
  assert.deepEqual(after.played, {});
  assert.deepEqual(Object.keys(after.mods), ['keep']);
  // a save from an object loaded before the reset only re-applies what that caller changed
  stale.hidden.push('h');
  store.save(stale);
  assert.deepEqual(store.load().favorites, []);
  assert.deepEqual(store.load().hidden, ['h']);
  store.flushSync();
  assert.equal(read(file).githubToken, undefined);
});

test('a change made by another process on disk is picked up', () => {
  const dir = tmpDir('store');
  const one = make(dir);
  const d = one.store.load();
  d.favorites = ['one'];
  one.store.save(d);
  one.store.flushSync();
  const two = make(dir);
  const e = two.store.load();
  e.favorites.push('two');
  two.store.save(e);
  two.store.flushSync();
  assert.deepEqual(one.store.load().favorites, ['one', 'two']);
});

test('save rejects non-objects', () => {
  const { store } = make();
  assert.throws(() => store.save(null), TypeError);
  assert.throws(() => store.save([1]), TypeError);
});

test('merge3 unit cases', () => {
  assert.deepEqual(merge3({ a: 1 }, { a: 2 }, { a: 1, b: 1 }), { a: 2, b: 1 });
  assert.deepEqual(merge3({ a: 1, b: 1 }, { b: 1 }, { a: 1, b: 2 }), { b: 2 });
  assert.deepEqual(merge3({ l: [1, 2] }, { l: [2, 1] }, { l: [1, 2, 3] }), { l: [2, 1] }, 'reorder only: caller wins');
});
