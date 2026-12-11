const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require('./helpers/electron-stub');
const { safeRel, isInside, checkArchiveEntries } = require('../lib/mods');
const { createEnv, RAW } = require('./helpers/mods-env');

test('safeRel: normal paths are normalized', () => {
  assert.equal(safeRel('BepInEx/plugins/Mod.dll'), 'BepInEx/plugins/Mod.dll');
  assert.equal(safeRel('BepInEx\\plugins\\Mod.dll'), 'BepInEx/plugins/Mod.dll');
  assert.equal(safeRel('./a/./b/../c.dll'), 'a/c.dll');
  assert.equal(safeRel('a/b/'), 'a/b');
  assert.equal(safeRel(''), '');
  assert.equal(safeRel(null), '');
  assert.equal(safeRel('.'), '');
  assert.equal(safeRel('/BepInEx/plugins'), 'BepInEx/plugins'); // leading slash = relative to the game folder
  assert.equal(safeRel('..foo/x'), '..foo/x'); // a name that merely starts with dots
});

test('safeRel: rejects traversal, drive letters, UNC, streams and Windows-rewritten names', () => {
  for (const bad of [
    '..', '../x', 'a/../../x', '..\\..\\Windows\\System32\\evil.dll', 'a\\..\\..\\x',
    'C:/Windows/evil.dll', 'C:\\Windows\\evil.dll', 'c:evil.dll', 'D:', '\\\\server\\share\\x', '//server/share/x',
    'file.dll:stream', 'a\0b', 'x/evil.dll.', 'x/evil.dll ', 'dir./x', 'a/<b>', 'a|b', 'what?.dll', '*.dll',
  ]) assert.throws(() => safeRel(bad), /Unsafe path/, bad);
});

test('isInside: containment, case-insensitivity, prefix tricks', () => {
  const root = path.resolve('C:\\Games\\Foo');
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(root, path.join(root, 'a', 'b.dll')), true);
  assert.equal(isInside(root, 'c:\\games\\foo\\x.dll'), true);
  assert.equal(isInside(root, 'C:\\Games\\Foo\\..foo'), true);
  assert.equal(isInside(root, 'C:\\Games\\FooBar\\x.dll'), false);
  assert.equal(isInside(root, 'C:\\Games\\Foo\\..\\Bar'), false);
  assert.equal(isInside(root, 'D:\\Games\\Foo\\x'), false);
  assert.equal(isInside(root, 'C:\\Games'), false);
  assert.equal(isInside('C:\\', 'C:\\x\\y'), true);
  assert.equal(isInside(root, ''), false);
  assert.equal(isInside(root, undefined), false);
});

test('checkArchiveEntries: zip-slip names are refused', () => {
  assert.doesNotThrow(() => checkArchiveEntries(['BepInEx/', 'BepInEx/core/BepInEx.dll', 'winhttp.dll', '.doorstop_version', '']));
  for (const bad of ['../evil.dll', 'BepInEx/../../evil.dll', '..\\evil.dll', '/etc/x', 'C:/Windows/x', 'C:x', '\\\\srv\\x'])
    assert.throws(() => checkArchiveEntries(['ok.txt', bad]), /unsafe entry/, bad);
});

test('fetchMods: unsafe mod.json paths mark the mod broken; good mods parse', async () => {
  const env = createEnv();
  const tree = { tree: [
    ...['good', 'trav', 'drive', 'ipath', 'abs', '__proto__', 'ads'].map((d) => ({ type: 'blob', path: `${d}/mod.json` })),
    { type: 'blob', path: 'good/Mod.dll' }, { type: 'blob', path: 'good/README.md' }, { type: 'blob', path: 'good/thumbnail.png' },
    { type: 'blob', path: 'abs/x.dll' }, { type: 'blob', path: 'ads/x.dll' },
  ] };
  const json = (o) => JSON.stringify(o);
  const routes = {
    'https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1': json(tree),
    [`${RAW}good/mod.json`]: '\uFEFF' + json({ name: 'Good', game: 'Test Game', version: 2, installPath: 'BepInEx/plugins', link: 'javascript:alert(1)' }),
    [`${RAW}trav/mod.json`]: json({ name: 'Trav', files: ['../../evil.dll'] }),
    [`${RAW}drive/mod.json`]: json({ name: 'Drive', files: ['C:/Windows/System32/evil.dll'] }),
    [`${RAW}ipath/mod.json`]: json({ name: 'IPath', installPath: '..\\..\\Windows' }),
    [`${RAW}abs/mod.json`]: json({ name: 'Abs', files: ['/x.dll'] }),
    [`${RAW}__proto__/mod.json`]: json({ name: 'Proto' }),
    [`${RAW}ads/mod.json`]: json({ name: 'ADS', files: ['x.dll:evil'] }),
  };
  Object.assign(env.fileRoutes, routes);
  const { mods } = await env.mods.fetchMods();
  const by = Object.fromEntries(mods.map((m) => [m.id, m]));
  assert.equal(by.good.broken, undefined);
  assert.deepEqual(by.good.files, ['Mod.dll']);
  assert.equal(by.good.installPath, 'BepInEx/plugins');
  assert.equal(by.good.version, '2');
  assert.equal(by.good.link, '');
  assert.equal(by.good.gameId, 'steam:100');
  assert.equal(by.good.fileUrls, undefined, 'download URLs stay in main');
  for (const id of ['trav', 'drive', 'ipath', '__proto__', 'ads']) assert.equal(by[id].broken, true, id);
  assert.deepEqual(by.abs.files, ['x.dll']);
  assert.equal(Object.getPrototypeOf(env.store.load().mods), Object.prototype);
});

test('getModsList: falls back to the offline copy when GitHub fails', async () => {
  const env = createEnv();
  env.fileRoutes['https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1'] = JSON.stringify({ tree: [{ type: 'blob', path: 'm/mod.json' }, { type: 'blob', path: 'm/a.dll' }] });
  env.fileRoutes[`${RAW}m/mod.json`] = JSON.stringify({ name: 'M', game: 'Test Game' });
  assert.equal((await env.mods.getModsList()).ok, true);
  delete env.fileRoutes['https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1'];
  const r = await env.mods.getModsList();
  assert.equal(r.ok, true);
  assert.equal(r.offline, true);
  assert.deepEqual(r.mods.map((m) => m.id), ['m']);
});

test('installMod: entries that escape the game folder are refused even if they bypass fetchMods', async () => {
  const outside = path.join(require('os').tmpdir(), `launchpad-outside-${process.pid}.txt`);
  for (const [files, extra] of [
    [{ '../../outside.txt': 'x' }, {}],
    [{ [outside]: 'x' }, {}],
    [{ 'C:x.txt': 'x' }, {}],
    [{ 'a.txt': 'x' }, { installPath: '../..' }],
    [{ 'a.txt': 'x' }, { installPath: 'C:/Windows' }],
  ]) {
    const env = createEnv({ gameFiles: { 'Game.exe': 'exe' } });
    const m = env.mod('bad', files, extra);
    env.setMods([m]);
    await assert.rejects(env.mods.installMod('bad'), /Unsafe|outside/, JSON.stringify([files, extra]));
    assert.deepEqual(env.listAll(), ['Game.exe']);
    assert.equal(require('fs').existsSync(outside), false);
    assert.equal(env.fetch.seen.length, 0, 'nothing downloaded');
  }
});
