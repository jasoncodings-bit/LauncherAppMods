const test = require('node:test');
const assert = require('node:assert/strict');
const col = require('../lib/collections');

const names = (r) => r.collections.map((c) => c.name);

test('create, rename, remove', () => {
  const data = {};
  const a = col.create(data, '  Couch   co-op\n');
  assert.equal(a.ok, true);
  assert.equal(a.collection.name, 'Couch co-op');
  assert.match(a.collection.id, /^col_/);
  assert.deepEqual(a.collection.games, []);
  assert.ok(a.collection.created > 0);
  assert.equal(col.create(data, 'Backlog').ok, true);
  assert.deepEqual(data.collections.map((c) => c.name), ['Couch co-op', 'Backlog']);

  const r = col.rename(data, a.collection.id, 'Party');
  assert.equal(r.ok, true);
  assert.deepEqual(names(r), ['Party', 'Backlog']);
  assert.equal(col.rename(data, a.collection.id, 'PARTY').ok, true, 'renaming to its own name in another case is fine');
  assert.equal(col.rename(data, 'col_missing', 'X').ok, false);

  const d = col.remove(data, a.collection.id);
  assert.equal(d.ok, true);
  assert.deepEqual(names(d), ['Backlog']);
  assert.equal(col.remove(data, 'col_missing').ok, true);
});

test('name validation', () => {
  const data = {};
  for (const bad of ['', '   ', '\n\t', null, 42, {}]) assert.equal(col.create(data, bad).ok, false, String(bad));
  assert.equal(col.create(data, 'x'.repeat(col.MAX_NAME + 1)).ok, false);
  assert.equal(col.create(data, 'x'.repeat(col.MAX_NAME)).ok, true);
  assert.equal(col.create(data, 'Favs').ok, true);
  const dup = col.create(data, ' favs ');
  assert.equal(dup.ok, false);
  assert.match(dup.error, /already exists/);
  const b = col.create(data, 'Other');
  assert.equal(col.rename(data, b.collection.id, 'FAVS').ok, false);
  assert.equal(col.rename(data, b.collection.id, '').ok, false);
  assert.equal(data.collections.find((c) => c.id === b.collection.id).name, 'Other');
});

test('collection count limit', () => {
  const data = {};
  for (let i = 0; i < col.MAX_COLLECTIONS; i++) assert.equal(col.create(data, `C${i}`).ok, true);
  const r = col.create(data, 'One more');
  assert.equal(r.ok, false);
  assert.equal(data.collections.length, col.MAX_COLLECTIONS);
});

test('toggleGame adds and removes', () => {
  const data = {};
  const { collection } = col.create(data, 'A');
  const on = col.toggleGame(data, collection.id, 'steam:10');
  assert.equal(on.ok, true);
  assert.equal(on.added, true);
  assert.deepEqual(on.collections[0].games, ['steam:10']);
  const off = col.toggleGame(data, collection.id, 'steam:10');
  assert.equal(off.added, false);
  assert.deepEqual(off.collections[0].games, []);
  assert.equal(col.toggleGame(data, 'col_nope', 'steam:10').ok, false);
  for (const bad of [null, 42, '', { id: 1 }]) assert.equal(col.toggleGame(data, collection.id, bad).ok, false);
});

test('toggleGame and setMembership respect the per-collection game limit', () => {
  const games = Array.from({ length: col.MAX_GAMES }, (_, i) => `g:${i}`);
  const data = { collections: [{ id: 'col_full', name: 'Full', games, created: 1 }, { id: 'col_b', name: 'B', games: [], created: 1 }] };
  assert.equal(col.toggleGame(data, 'col_full', 'g:new').ok, false);
  assert.equal(col.toggleGame(data, 'col_full', 'g:0').ok, true, 'removing still works when full');
  assert.equal(col.toggleGame(data, 'col_full', 'g:0').ok, true);
  assert.equal(col.setMembership(data, 'g:new', ['col_full', 'col_b']).ok, false);
  assert.deepEqual(data.collections[1].games, [], 'a refused change leaves everything as it was');
});

test('setMembership puts a game in exactly the listed collections', () => {
  const data = {};
  const a = col.create(data, 'A').collection.id;
  const b = col.create(data, 'B').collection.id;
  const c = col.create(data, 'C').collection.id;
  col.toggleGame(data, c, 'epic:x');
  const r = col.setMembership(data, 'epic:x', [a, b, 'col_unknown', 'garbage', 7]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.collections.map((x) => x.games), [['epic:x'], ['epic:x'], []]);
  const again = col.setMembership(data, 'epic:x', [a]);
  assert.deepEqual(again.collections.map((x) => x.games), [['epic:x'], [], []]);
  assert.equal(col.setMembership(data, 'epic:x', 'nope').ok, false);
  assert.equal(col.setMembership(data, null, [a]).ok, false);
});

test('removeGame takes a game out of every collection', () => {
  const data = { collections: [{ id: 'col_a', name: 'A', games: ['x', 'y'] }, { id: 'col_b', name: 'B', games: ['x'] }] };
  col.removeGame(data, 'x');
  assert.deepEqual(data.collections.map((c) => c.games), [['y'], []]);
});

test('garbage on disk is cleaned up, never thrown on', () => {
  for (const junk of [null, undefined, 'x', 42, {}, [null, 1, 'a']]) {
    assert.deepEqual(col.normalize(junk), []);
    const data = { collections: junk };
    assert.equal(col.create(data, 'Fresh').ok, true, String(junk));
  }
  const list = col.normalize([
    { id: 'col_ok', name: '  Good\u0007one ', games: ['a', 'a', 5, null, 'b'], created: 'soon' },
    { id: 'col_ok', name: 'Duplicate id', games: [] },
    { id: 'bad id', name: 'Bad id', games: [] },
    { id: 'col_noname', name: '   ', games: [] },
    { id: 'col_long', name: 'y'.repeat(200), games: 'nope' },
  ]);
  assert.deepEqual(list, [
    { id: 'col_ok', name: 'Good one', games: ['a', 'b'], created: 0 },
    { id: 'col_long', name: 'y'.repeat(col.MAX_NAME), games: [], created: 0 },
  ]);
});

test('register: IPC handlers save only successful changes', async () => {
  const handlers = new Map();
  let data = { collections: [] };
  let saves = 0;
  col.register({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    loadData: () => structuredClone(data),
    saveData: (d) => { saves++; data = d; },
  });
  for (const ch of ['list', 'create', 'rename', 'remove', 'toggleGame', 'setMembership']) assert.ok(handlers.has(`collections:${ch}`), ch);
  const call = (ch, ...a) => handlers.get(`collections:${ch}`)({}, ...a);
  const made = await call('create', 'Mine');
  assert.equal(made.ok, true);
  assert.equal(saves, 1);
  assert.equal((await call('create', '')).ok, false);
  assert.equal(saves, 1);
  await call('toggleGame', made.collection.id, 'steam:1');
  assert.deepEqual(await call('list'), [{ ...made.collection, games: ['steam:1'] }]);
});
