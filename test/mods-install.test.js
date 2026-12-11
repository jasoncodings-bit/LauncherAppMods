const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/electron-stub');
const { createEnv } = require('./helpers/mods-env');
const { tmpDir, makeZip } = require('./helpers/fixtures');

const GAME = {
  'Game.exe': 'exe',
  'Game_Data/Managed/Assembly-CSharp.dll': 'ORIGINAL',
  'BepInEx/core/BepInEx.dll': 'core',
};
const rec = (env, id) => env.store.load().mods[id];

test('install -> uninstall round trip restores a replaced game file', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('patch', { 'Game_Data/Managed/Assembly-CSharp.dll': 'PATCHED', 'BepInEx/plugins/Patch.dll': 'PLUGIN' })]);
  const before = env.listAll();

  const r = await env.mods.installMod('patch');
  assert.deepEqual(r, { bepinex: false });
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'PATCHED');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll.launchpad-backup'), 'ORIGINAL');
  assert.equal(env.read('BepInEx/plugins/Patch.dll'), 'PLUGIN');
  const x = rec(env, 'patch');
  assert.equal(x.gameId, 'steam:100');
  assert.equal(x.files.length, 2);
  assert.equal(x.files[0].backup, path.join(env.gameDir, 'Game_Data/Managed/Assembly-CSharp.dll.launchpad-backup'));
  assert.equal(x.files[1].backup, null);
  assert.equal(env.mods.decorateMods()[0].installedVersion, '1');

  await env.mods.uninstallMod('patch');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
  assert.deepEqual(env.listAll(), before);
  assert.equal(rec(env, 'patch'), undefined);
});

test('installMod honours installPath', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('p', { 'Sub/Mod.dll': 'M' }, { installPath: 'BepInEx/plugins' })]);
  await env.mods.installMod('p');
  assert.equal(env.read('BepInEx/plugins/Sub/Mod.dll'), 'M');
});

test('update of an installed mod: old files go, game original survives both versions', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('m', { 'Game_Data/Managed/Assembly-CSharp.dll': 'V1', 'BepInEx/plugins/Old.dll': 'old' })]);
  await env.mods.installMod('m');
  env.setMods([env.mod('m', { 'Game_Data/Managed/Assembly-CSharp.dll': 'V2', 'BepInEx/plugins/New.dll': 'new' }, { version: '2' })]);
  await env.mods.installMod('m');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'V2');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll.launchpad-backup'), 'ORIGINAL');
  assert.equal(env.has('BepInEx/plugins/Old.dll'), false);
  assert.equal(env.read('BepInEx/plugins/New.dll'), 'new');
  assert.equal(rec(env, 'm').version, '2');
  await env.mods.uninstallMod('m');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
  assert.deepEqual(env.listAll(), Object.keys(GAME).sort());
});

test('update whose download fails leaves the installed version alone', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('m', { 'BepInEx/plugins/A.dll': 'v1' })]);
  await env.mods.installMod('m');
  const v2 = env.mod('m', { 'BepInEx/plugins/A.dll': 'v2', 'BepInEx/plugins/B.dll': 'b' }, { version: '2' });
  env.setMods([v2]);
  delete env.fileRoutes[v2.fileUrls['BepInEx/plugins/B.dll']]; // 404
  await assert.rejects(env.mods.installMod('m'), /Download failed for BepInEx\/plugins\/B\.dll/);
  assert.equal(env.read('BepInEx/plugins/A.dll'), 'v1');
  assert.equal(rec(env, 'm').version, '1');
});

test('a write failing halfway rolls everything back (including the replaced game file)', async () => {
  let n = 0;
  const env = createEnv({
    gameFiles: GAME,
    writeFile: (p, buf) => {
      if (++n === 2) { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; }
      fs.writeFileSync(p, buf);
    },
  });
  // second file replaces a game file: its backup is taken, then the write fails
  env.setMods([env.mod('m', { 'BepInEx/plugins/A.dll': 'a', 'Game_Data/Managed/Assembly-CSharp.dll': 'PATCHED', 'BepInEx/plugins/C.dll': 'c' })]);
  await assert.rejects(env.mods.installMod('m'), /disk full/);
  assert.deepEqual(env.listAll(), Object.keys(GAME).sort());
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
  assert.equal(rec(env, 'm'), undefined);
});

test('EPERM while writing gives the friendly message', async () => {
  const env = createEnv({ gameFiles: GAME, writeFile: () => { const e = new Error('nope'); e.code = 'EPERM'; throw e; } });
  env.setMods([env.mod('m', { 'BepInEx/plugins/A.dll': 'a' })]);
  await assert.rejects(env.mods.installMod('m'), /Windows blocked writing to the game folder/);
  assert.deepEqual(env.listAll(), Object.keys(GAME).sort());
});

test('a leftover .launchpad-backup is never overwritten', async () => {
  const env = createEnv({ gameFiles: { ...GAME, 'config.ini': 'CURRENT', 'config.ini.launchpad-backup': 'OLDER' } });
  env.setMods([env.mod('m', { 'config.ini': 'MOD' })]);
  await env.mods.installMod('m');
  assert.equal(env.read('config.ini'), 'MOD');
  assert.equal(env.read('config.ini.launchpad-backup'), 'OLDER');
  assert.equal(env.read('config.ini.launchpad-backup.2'), 'CURRENT');
  await env.mods.uninstallMod('m');
  assert.equal(env.read('config.ini'), 'CURRENT');
  assert.equal(env.read('config.ini.launchpad-backup'), 'OLDER');
  assert.equal(env.has('config.ini.launchpad-backup.2'), false);
});

test('two mods writing the same file: the second is refused', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('a', { 'Game_Data/Managed/Assembly-CSharp.dll': 'A' }), env.mod('b', { 'Game_Data/Managed/Assembly-CSharp.dll': 'B' }, { name: 'Mod B' })]);
  await env.mods.installMod('a');
  await assert.rejects(env.mods.installMod('b'), /already installed by a/);
  await env.mods.uninstallMod('a');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
  await env.mods.installMod('b');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'B');
});

test('concurrent installs and uninstalls are serialized and all recorded', async () => {
  const env = createEnv({ gameFiles: { ...GAME, 'one.cfg': '1', 'two.cfg': '2' } });
  env.setMods([env.mod('a', { 'one.cfg': 'A', 'BepInEx/plugins/A.dll': 'a' }), env.mod('b', { 'two.cfg': 'B', 'BepInEx/plugins/B.dll': 'b' })]);
  await Promise.all([env.mods.installMod('a'), env.mods.installMod('b'), env.mods.installMod('a')]);
  const mods = env.store.load().mods;
  assert.deepEqual(Object.keys(mods).sort(), ['a', 'b']);
  assert.equal(env.read('one.cfg.launchpad-backup'), '1', 'the reinstall did not back up the mod over the original');
  assert.equal(env.has('one.cfg.launchpad-backup.2'), false);
  // a favourite saved by someone else while the installs ran is kept
  const d = env.store.load(); d.favorites.push('steam:100'); env.store.save(d);
  await Promise.all([env.mods.uninstallMod('a'), env.mods.uninstallMod('b')]);
  assert.deepEqual(env.store.load().mods, {});
  assert.deepEqual(env.store.load().favorites, ['steam:100']);
  assert.deepEqual(env.listAll(), [...Object.keys(GAME), 'one.cfg', 'two.cfg'].sort());
  assert.equal(env.read('one.cfg'), '1');
});

test('install through a junction that leaves the game folder is refused', async () => {
  const env = createEnv({ gameFiles: { 'Game.exe': 'x', 'BepInEx/core/BepInEx.dll': 'c' } });
  const outside = tmpDir('outside');
  fs.symlinkSync(outside, path.join(env.gameDir, 'BepInEx', 'plugins'), 'junction');
  env.setMods([env.mod('m', { 'BepInEx/plugins/Evil.dll': 'x' })]);
  await assert.rejects(env.mods.installMod('m'), /outside the game folder/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('uninstall that cannot remove a file keeps it on record', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('m', { 'BepInEx/plugins/A.dll': 'a', 'BepInEx/plugins/B.dll': 'b' })]);
  await env.mods.installMod('m');
  // B.dll replaced by a non-empty folder: rm without recursion fails, like a locked file
  fs.rmSync(path.join(env.gameDir, 'BepInEx/plugins/B.dll'));
  fs.mkdirSync(path.join(env.gameDir, 'BepInEx/plugins/B.dll'));
  fs.writeFileSync(path.join(env.gameDir, 'BepInEx/plugins/B.dll/keep.txt'), 'k');
  await assert.rejects(env.mods.uninstallMod('m'), /Windows blocked removing/);
  assert.equal(env.has('BepInEx/plugins/A.dll'), false);
  assert.deepEqual(rec(env, 'm').files.map((f) => path.basename(f.dest)), ['B.dll']);
});

test('uninstall never deletes recorded files outside the game folder', async () => {
  const env = createEnv({ gameFiles: GAME });
  const victim = path.join(tmpDir('victim'), 'important.txt');
  fs.writeFileSync(victim, 'keep me');
  const d = env.store.load();
  d.mods.evil = { gameId: 'steam:100', version: '1', files: [{ dest: victim, backup: null }, { dest: path.join(env.gameDir, '..', 'x'), backup: null }] };
  env.store.save(d);
  await env.mods.uninstallMod('evil');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep me');
  assert.equal(rec(env, 'evil'), undefined);
});

test('ids that are Object.prototype names are not mods', async () => {
  const env = createEnv({ gameFiles: GAME });
  await assert.doesNotReject(env.mods.uninstallMod('constructor'));
  await assert.rejects(env.mods.installMod('__proto__'), /Mod not found/);
  await assert.rejects(env.mods.installMod({ id: 1 }), /Mod not found/);
  const r = await env.invoke('setModEnabled', 'toString', false);
  assert.deepEqual(r, { ok: false, error: 'That mod isn’t installed.' });
});

// ---------- enable / disable ----------
test('disable/enable a Launchpad mod that replaced a game file, then uninstall while disabled', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('m', { 'Game_Data/Managed/Assembly-CSharp.dll': 'PATCHED', 'BepInEx/plugins/M.dll': 'M' })]);
  await env.mods.installMod('m');

  let r = await env.invoke('setModEnabled', 'm', false);
  assert.equal(r.ok, true);
  assert.equal(r.mods[0].disabled, true);
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll.disabled'), 'PATCHED');
  assert.equal(env.has('Game_Data/Managed/Assembly-CSharp.dll.launchpad-backup'), false);
  assert.equal(env.read('BepInEx/plugins/M.dll.disabled'), 'M');

  r = await env.invoke('setModEnabled', 'm', true);
  assert.equal(r.ok, true);
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'PATCHED');
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll.launchpad-backup'), 'ORIGINAL');
  assert.equal(env.read('BepInEx/plugins/M.dll'), 'M');

  await env.invoke('setModEnabled', 'm', false);
  await env.mods.uninstallMod('m');
  assert.deepEqual(env.listAll(), Object.keys(GAME).sort());
  assert.equal(env.read('Game_Data/Managed/Assembly-CSharp.dll'), 'ORIGINAL');
});

test('updating a disabled mod keeps it disabled', async () => {
  const env = createEnv({ gameFiles: GAME });
  env.setMods([env.mod('m', { 'BepInEx/plugins/M.dll': 'v1' })]);
  await env.mods.installMod('m');
  await env.invoke('setModEnabled', 'm', false);
  env.setMods([env.mod('m', { 'BepInEx/plugins/M.dll': 'v2' }, { version: '2' })]);
  await env.mods.installMod('m');
  assert.equal(rec(env, 'm').disabled, true);
  assert.equal(env.read('BepInEx/plugins/M.dll.disabled'), 'v2');
  assert.equal(env.has('BepInEx/plugins/M.dll'), false);
});

test('manual plugins: list, disable, enable; traversal and tracked files refused', async () => {
  const env = createEnv({ gameFiles: { ...GAME, 'BepInEx/plugins/Manual.dll': 'man', 'BepInEx/plugins/sub/Deep.dll': 'deep', 'secret.dll': 's' } });
  env.setMods([env.mod('lp', { 'BepInEx/plugins/Tracked.dll': 't' })]);
  await env.mods.installMod('lp');

  let r = await env.invoke('getInstalledMods', 'steam:100');
  const g = r.games[0];
  assert.deepEqual(g.plugins.map((p) => p.rel), ['Manual.dll', path.join('sub', 'Deep.dll')]);
  assert.deepEqual(g.mods.map((m) => m.id), ['lp']);
  assert.equal(g.bepinex.installed, true);

  r = await env.invoke('setPluginEnabled', 'steam:100', 'Manual.dll', false);
  assert.equal(r.ok, true);
  assert.equal(env.read('BepInEx/plugins/Manual.dll.disabled'), 'man');
  r = await env.invoke('getInstalledMods', 'steam:100');
  assert.equal(r.games[0].plugins.find((p) => p.name === 'Manual.dll').enabled, false);
  r = await env.invoke('setPluginEnabled', 'steam:100', 'Manual.dll.disabled', true);
  assert.equal(r.ok, true);
  assert.equal(env.read('BepInEx/plugins/Manual.dll'), 'man');

  for (const rel of ['..\\..\\secret.dll', '../../secret.dll', path.join(env.gameDir, 'secret.dll'), '', null]) {
    r = await env.invoke('setPluginEnabled', 'steam:100', rel, false);
    assert.equal(r.ok, false, String(rel));
  }
  assert.equal(env.read('secret.dll'), 's');
  r = await env.invoke('setPluginEnabled', 'steam:100', 'Tracked.dll', false);
  assert.match(r.error, /belongs to a Launchpad mod/);
  r = await env.invoke('setPluginEnabled', 'steam:999', 'Manual.dll', false);
  assert.match(r.error, /Couldn’t find the game’s folder/);
});

test('openBepInEx only opens known folders inside the game', async () => {
  const env = createEnv({ gameFiles: { ...GAME, 'BepInEx/plugins/x.dll': 'x' } });
  assert.equal((await env.invoke('openBepInEx', 'steam:100', 'plugins')).ok, true);
  assert.deepEqual(env.opened, [path.join(env.gameDir, 'BepInEx', 'plugins')]);
  assert.equal((await env.invoke('openBepInEx', 'steam:100', '..\\..')).ok, false);
  assert.equal((await env.invoke('openBepInEx', 'steam:100', 'C:\\Windows')).ok, false);
  assert.equal(env.opened.length, 1);
});

// ---------- Remove BepInEx ----------
test('Remove BepInEx removes only the BepInEx folder and loader files', async () => {
  const env = createEnv({ gameFiles: {
    ...GAME, 'winhttp.dll': 'loader', 'doorstop_config.ini': 'cfg', '.doorstop_version': '4', 'changelog.txt': 'log',
    'BepInEx/config/BepInEx.cfg': 'c', 'BepInEx/plugins/Manual.dll': 'm', 'version.dll': 'game-owned', 'Game_Data/winhttp.dll': 'deep',
  } });
  const keep = tmpDir('linked-plugins');
  fs.writeFileSync(path.join(keep, 'precious.dll'), 'p');
  fs.symlinkSync(keep, path.join(env.gameDir, 'BepInEx', 'linked'), 'junction');
  env.setMods([env.mod('in', { 'BepInEx/plugins/In.dll': 'i' }), env.mod('both', { 'BepInEx/plugins/Both.dll': 'b', 'both.cfg': 'x' })]);
  await env.mods.installMod('in');
  await env.mods.installMod('both');

  const r = await env.invoke('removeBepInEx', 'steam:100');
  assert.equal(r.ok, true);
  assert.equal(r.removedMods, 1);
  assert.deepEqual(env.listAll(), ['Game.exe', 'Game_Data/Managed/Assembly-CSharp.dll', 'Game_Data/winhttp.dll', 'both.cfg', 'changelog.txt', 'version.dll']);
  assert.equal(fs.readFileSync(path.join(keep, 'precious.dll'), 'utf8'), 'p', 'junction target untouched');
  const mods = env.store.load().mods;
  assert.deepEqual(Object.keys(mods), ['both']);
  assert.deepEqual(mods.both.files.map((f) => path.basename(f.dest)), ['both.cfg']);
  assert.equal((await env.invoke('removeBepInEx', 'steam:100')).ok, false);
});

// ---------- BepInEx auto-setup (real Windows tar.exe, fake download) ----------
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const RELEASES = 'https://api.github.com/repos/BepInEx/BepInEx/releases?per_page=20';
const ZIP_URL = 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_win_x64_5.4.23.6.zip';
const UNITY = { 'Game.exe': Buffer.alloc(512), 'Game_Data/globalgamemanagers': 'x' };

function bepEnv(zip) {
  const env = createEnv({ gameFiles: UNITY });
  env.fileRoutes[RELEASES] = JSON.stringify([{ tag_name: 'v5.4.23.6', prerelease: false, draft: false, assets: [{ name: 'BepInEx_win_x64_5.4.23.6.zip', browser_download_url: ZIP_URL }] }]);
  env.fileRoutes[ZIP_URL] = zip;
  env.setMods([env.mod('plug', { 'MyPlugin.dll': 'P' }, { loader: 'BepInEx5', installPath: 'BepInEx/plugins' })]);
  return env;
}

test('BepInEx auto-setup unpacks the release and installs the plugin', { skip: !fs.existsSync(TAR) && 'no tar.exe' }, async () => {
  const env = bepEnv(makeZip({ 'BepInEx/': '', 'BepInEx/core/': '', 'BepInEx/core/BepInEx.dll': 'core', 'winhttp.dll': 'w', 'doorstop_config.ini': 'd', '.doorstop_version': '4' }));
  const r = await env.mods.installMod('plug');
  assert.deepEqual(r, { bepinex: true });
  assert.equal(env.read('BepInEx/core/BepInEx.dll'), 'core');
  assert.equal(env.read('winhttp.dll'), 'w');
  assert.equal(env.read('BepInEx/plugins/MyPlugin.dll'), 'P');
  assert.deepEqual(fs.readdirSync(env.tempDir), [], 'zip and staging folder cleaned up');
});

test('BepInEx archive with a ../ entry is refused before anything is unpacked', { skip: !fs.existsSync(TAR) && 'no tar.exe' }, async () => {
  const env = bepEnv(makeZip({ 'BepInEx/core/BepInEx.dll': 'core', '../../zipslip-evil.txt': 'evil' }));
  await assert.rejects(env.mods.installMod('plug'), /unsafe entry/);
  assert.deepEqual(env.listAll(), ['Game.exe', 'Game_Data/globalgamemanagers']);
  for (const d of [path.dirname(env.gameDir), path.dirname(path.dirname(env.gameDir)), env.tempDir, path.dirname(env.tempDir)])
    assert.equal(fs.existsSync(path.join(d, 'zipslip-evil.txt')), false);
  assert.deepEqual(fs.readdirSync(env.tempDir), []);
  assert.equal(env.store.load().mods.plug, undefined);
});

test('BepInEx archive without the core dll is reported, game folder untouched', { skip: !fs.existsSync(TAR) && 'no tar.exe' }, async () => {
  const env = bepEnv(makeZip({ 'readme.txt': 'nothing here' }));
  await assert.rejects(env.mods.installMod('plug'), /didn’t unpack properly/);
  assert.deepEqual(env.listAll(), ['Game.exe', 'Game_Data/globalgamemanagers']);
});

test('BepInEx setup refuses IL2CPP and non-Unity games', async () => {
  const env = createEnv({ gameFiles: { 'Game.exe': 'x', 'GameAssembly.dll': 'x' } });
  env.setMods([env.mod('plug', { 'P.dll': 'P' }, { loader: 'BepInEx5' })]);
  await assert.rejects(env.mods.installMod('plug'), /IL2CPP/);
  const env2 = createEnv({ gameFiles: { 'Game.exe': 'x' } });
  env2.setMods([env2.mod('plug', { 'P.dll': 'P' }, { requires: 'BepInEx 5' })]);
  await assert.rejects(env2.mods.installMod('plug'), /Unity game/);
  assert.equal(env2.fetch.seen.length, 0);
});
