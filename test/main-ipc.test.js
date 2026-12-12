// Loads main.js under the Electron stub and drives its IPC handlers like the renderer would.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const stub = require('./helpers/electron-stub');
const { response } = require('./helpers/fixtures');
const { splitArgs } = require('../lib/launch');
const { sanitizeCustom } = require('../lib/ipc-guards');

const TOKEN = 'github_pat_' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(2);
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.endsWith('/rate_limit')) return response(200, { resources: { core: { limit: 5000, remaining: 4999, reset: 1 } } });
  if (url.endsWith('/user')) return response(200, { login: 'someone' });
  return response(404, 'nope');
};
require('../main.js');
const { invoke, calls } = stub;

test('GitHub token never comes back over IPC, never sits in settings or on disk in plain text', async () => {
  const set = await invoke('github:setToken', TOKEN);
  assert.equal(set.ok, true);
  assert.equal(set.hasToken, true);
  const outputs = [set, await invoke('github:status'), await invoke('shell:getInfo'), await invoke('setSetting', 'gridSize', 2), await invoke('toggleList', 'favorites', 'x')];
  for (const o of outputs) assert.ok(!JSON.stringify(o).includes(TOKEN), JSON.stringify(o));
  assert.ok(!('githubToken' in (await invoke('shell:getInfo')).settings));
  require('../lib/store'); // flush pending writes
  await new Promise((r) => setTimeout(r, 50));
  const ud = stub.paths.userData;
  const all = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : all.push(p); } };
  walk(ud);
  require('../lib/log').flushSync();
  for (const f of all) assert.ok(!fs.readFileSync(f, 'utf8').includes(TOKEN), f);
  const cleared = await invoke('github:clearToken');
  assert.equal(cleared.hasToken, false);
});

test('openUrl only opens https', async () => {
  calls.openExternal.length = 0;
  for (const bad of ['http://x.com', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'steam://run/1', 'ms-settings:', 'https://u:p@x.com/', 'C:\\x.exe', null, 42, { href: 'https://x' }])
    assert.equal(await invoke('openUrl', bad), false, String(bad));
  assert.equal(await invoke('openUrl', 'https://store.steampowered.com/app/1'), true);
  assert.deepEqual(calls.openExternal, ['https://store.steampowered.com/app/1']);
});

test('setSetting refuses protected/odd keys', async () => {
  for (const k of ['steamPath', 'modRepo', '__proto__', 'constructor x', 42]) {
    const s = await invoke('setSetting', k, 'C:\\evil');
    assert.ok(!Object.values(s).includes('C:\\evil'), String(k));
  }
  assert.equal((await invoke('setSetting', 'minimizeOnLaunch', false)).minimizeOnLaunch, false);
});

test('launch / openFolder / mods IPC with junk ids', async () => {
  for (const id of [null, 42, { id: 'x' }, '../../x', 'steam:1']) {
    assert.equal((await invoke('launch', id)).ok, false);
    assert.equal((await invoke('installMod', id)).ok, false);
  }
  calls.openPath.length = 0;
  await invoke('openFolder', 'C:\\Windows');
  assert.deepEqual(calls.openPath, []);
});

test('saveCustom validates paths and cannot hijack ids', async () => {
  await assert.rejects(invoke('saveCustom', { name: 'x', path: 'relative\\game.exe' }));
  await assert.rejects(invoke('saveCustom', { name: 'x', path: '' }));
  const id = await invoke('saveCustom', { id: 'steam:440', name: 'x', path: 'C:\\Games\\x.exe', args: '-a' });
  assert.match(id, /^custom:/);
  assert.equal(await invoke('saveCustom', { id, name: 'renamed', path: 'C:\\Games\\x.exe' }), id);
  assert.throws(() => sanitizeCustom({ path: 'C:\\a\0b.exe' }));
});

test('splitArgs: quoting and odd input', () => {
  assert.deepEqual(splitArgs('-a "b c" -path="C:\\My Games" ""'), ['-a', 'b c', '-path=C:\\My Games', '']);
  assert.deepEqual(splitArgs(undefined), []);
  assert.deepEqual(splitArgs('  x\t\ty  '), ['x', 'y']);
});

test('collections, activity, running and theme IPC are wired', async () => {
  const made = await invoke('collections:create', 'Weekend');
  assert.equal(made.ok, true);
  assert.equal((await invoke('collections:toggleGame', made.collection.id, 'custom:zzz')).added, true);
  const lib = await invoke('getCachedLibrary');
  if (lib) assert.ok(Array.isArray(lib.collections) && Array.isArray(lib.runningDetails));
  await invoke('removeCustom', 'custom:zzz');
  assert.deepEqual((await invoke('collections:list')).find((c) => c.id === made.collection.id).games, []);
  assert.equal((await invoke('collections:remove', made.collection.id)).ok, true);

  assert.deepEqual(await invoke('running:get'), []);
  const act = await invoke('activity:get', Date.now() - 864e5);
  assert.ok(Array.isArray(act.sessions) && Array.isArray(act.running) && 'since' in act);

  require('electron').systemPreferences.accent = '0078D4FF';
  assert.deepEqual(await invoke('theme:get'), { systemAccent: '#0078d4' });
  require('electron').systemPreferences.accent = null;
  assert.deepEqual(await invoke('theme:get'), { systemAccent: null });
});

test('setSetting validates accent and libraryView', async () => {
  assert.equal((await invoke('setSetting', 'accent', 'cobalt')).accent, 'cobalt');
  assert.equal((await invoke('setSetting', 'accent', 'neon')).accent, 'cobalt');
  assert.equal((await invoke('setSetting', 'libraryView', 'list')).libraryView, 'list');
  assert.equal((await invoke('setSetting', 'libraryView', 'table')).libraryView, 'list');
});
