const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, writeTree } = require('./helpers/fixtures');
const { parseRegOutput, subkeys } = require('../lib/registry');
const stores = require('../lib/stores');
const { matchersFor, isSpecificDir, createRunningMonitor } = require('../lib/running');

const GOG_ROOT = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games';

test('parseRegOutput: keys, value types, (Default), CRLF', () => {
  const out = [
    '',
    'HKEY_CURRENT_USER\\Software\\Valve\\Steam',
    '    RunningAppID    REG_DWORD    0x1b8',
    '    SteamPath    REG_SZ    c:/program files (x86)/steam',
    '    (Default)    REG_SZ    ',
    '    Big    REG_QWORD    0x10',
    '    Empty    REG_SZ',
    '',
    'HKEY_CURRENT_USER\\Software\\Valve\\Steam\\Apps\\440',
    '    Running    REG_DWORD    0x1',
    '    Name    REG_SZ    Team Fortress 2    with   spaces',
    '',
    'HKEY_CURRENT_USER\\Software\\Valve\\Steam\\Apps\\440\\Deeper',
    'junk line',
  ].join('\r\n');
  const t = parseRegOutput(out);
  const steam = t['HKEY_CURRENT_USER\\Software\\Valve\\Steam'];
  assert.equal(steam.RunningAppID, 440);
  assert.equal(steam.SteamPath, 'c:/program files (x86)/steam');
  assert.equal(steam[''], '');
  assert.equal(steam.Big, 16);
  assert.equal(steam.Empty, '');
  assert.equal(t['HKEY_CURRENT_USER\\Software\\Valve\\Steam\\Apps\\440'].Name, 'Team Fortress 2    with   spaces');
  assert.deepEqual(subkeys(t, 'hkey_current_user\\software\\valve\\steam\\apps').map((s) => s.name), ['440']);
  assert.deepEqual(parseRegOutput(''), {});
});

test('GOG: games from registry trees, DLC skipped, duplicates skipped', async () => {
  const dir = tmpDir('gog');
  writeTree(dir, { 'Witcher/witcher3.exe': 'MZ', 'Other/bin/other.exe': 'MZ' });
  const tree = {
    [GOG_ROOT]: {},
    [`${GOG_ROOT}\\1207664643`]: { gameName: 'The Witcher 3', path: path.join(dir, 'Witcher'), exe: path.join(dir, 'Witcher', 'witcher3.exe'), launchParam: '-skip' },
    [`${GOG_ROOT}\\1207664644`]: { gameName: 'Witcher DLC', path: path.join(dir, 'Witcher'), exe: path.join(dir, 'Witcher', 'dlc.exe'), dependsOn: '1207664643' },
    [`${GOG_ROOT}\\2`]: { GAMENAME: 'Other', path: path.join(dir, 'Other'), launchCommand: `"${path.join(dir, 'Other', 'bin', 'other.exe')}" -fullscreen` },
    [`${GOG_ROOT}\\3`]: { gameName: 'No exe', path: path.join(dir, 'Nothing') },
    [`${GOG_ROOT}\\4`]: { gameName: 'Gone', exe: 'C:\\nope\\gone.exe' },
    [`${GOG_ROOT}\\2\\Nested`]: { gameName: 'Nested key is not a game' },
  };
  const games = await stores.gogGamesFromTrees([{ root: GOG_ROOT, tree }], new Set(), { iconFor: async () => 'icon' });
  const by = Object.fromEntries(games.map((g) => [g.name, g]));
  assert.deepEqual(Object.keys(by).sort(), ['Gone', 'Other', 'The Witcher 3']);
  assert.equal(by['The Witcher 3'].id, 'gog:1207664643');
  assert.equal(by['The Witcher 3'].args, '-skip');
  assert.equal(by.Other.exePath, path.join(dir, 'Other', 'bin', 'other.exe'));
  assert.equal(by.Other.args, '-fullscreen');
  assert.equal(by.Gone.missing, true);
  assert.equal(by.Gone.icon, null);
  // a game already in the library under the same exe is skipped
  const skip = new Set([require('../lib/steam-extras').normExe(path.join(dir, 'Witcher', 'witcher3.exe'))]);
  const again = await stores.gogGamesFromTrees([{ root: GOG_ROOT, tree }], skip, { iconFor: async () => null });
  assert.equal(again.some((g) => g.name === 'The Witcher 3'), false);
});

test('splitCommand', () => {
  assert.deepEqual(stores.splitCommand('"C:\\a b\\g.exe" -x -y'), ['C:\\a b\\g.exe', '-x -y']);
  assert.deepEqual(stores.splitCommand('C:\\ab\\g.exe -x'), ['C:\\ab\\g.exe', '-x']);
  assert.deepEqual(stores.splitCommand(''), ['', '']);
});

test('Ubisoft: installs + uninstall names; missing folders and non-numeric ids skipped', () => {
  const dir = tmpDir('ubi');
  fs.mkdirSync(path.join(dir, 'AC'), { recursive: true });
  const I = stores.UBI_INSTALLS;
  const installs = {
    [I]: {},
    [`${I}\\635`]: { InstallDir: dir.replace(/\\/g, '/') + '/AC/' },
    [`${I}\\636`]: { InstallDir: 'C:/does/not/exist/' },
    [`${I}\\abc`]: { InstallDir: dir },
  };
  const uninstall = { [`${stores.UNINSTALL}\\Uplay Install 635`]: { DisplayName: "Assassin's Creed" } };
  const games = stores.ubisoftGamesFromTrees(installs, uninstall);
  assert.equal(games.length, 1);
  assert.equal(games[0].name, "Assassin's Creed");
  assert.equal(games[0].installDir, path.join(dir, 'AC'));
  assert.equal(games[0].launchUrl, 'uplay://launch/635/0');
});

test('running: matchers only use specific folders', () => {
  assert.equal(isSpecificDir('C:\\'), false);
  assert.equal(isSpecificDir('C:\\Games'), false);
  assert.equal(isSpecificDir('C:\\Games\\Foo'), true);
  assert.equal(isSpecificDir(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'x')), false);
  assert.deepEqual(matchersFor({ source: 'custom', exePath: 'C:\\G\\x\\Game.EXE', installDir: 'C:\\G\\x' }), { exes: ['c:\\g\\x\\game.exe'], dirs: [] });
  assert.deepEqual(matchersFor({ source: 'epic', installDir: 'C:\\Epic\\Games\\Fortnite\\' }).dirs, ['c:\\epic\\games\\fortnite\\']);
  assert.deepEqual(matchersFor({ source: 'gog', installDir: 'C:\\' }).dirs, []);
  assert.deepEqual(matchersFor({ source: 'custom', exePath: 'C:\\x\\run.bat' }).exes, []);
});

test('running monitor: flush records a session into playtime', () => {
  let data = { played: {} };
  const sent = [];
  const mon = createRunningMonitor({ getGames: () => new Map(), loadData: () => structuredClone(data), saveData: (d) => { data = d; }, send: (...a) => sent.push(a) });
  assert.deepEqual(mon.running(), []);
  mon.flush(); // nothing running: nothing recorded
  assert.equal(data.playtime, undefined);
  mon.stop();
});
