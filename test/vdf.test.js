const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, writeTree, binaryVdf } = require('./helpers/fixtures');
const { parseVdf, scanSteamLibraries } = require('../lib/steam-scan');
const { parseBinaryVdf } = require('../lib/vdf-binary');
const steamx = require('../lib/steam-extras');

const LIBRARYFOLDERS = `"libraryfolders"
{
\t"0"
\t{
\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"
\t\t"label"\t\t""
\t\t"apps"
\t\t{
\t\t\t"228980"\t\t"1234"
\t\t}
\t}
}`;

test('text VDF: nested objects, escaped backslashes, empty values', () => {
  const v = parseVdf(LIBRARYFOLDERS);
  assert.equal(v.libraryfolders['0'].path, 'C:\\Program Files (x86)\\Steam');
  assert.equal(v.libraryfolders['0'].label, '');
  assert.deepEqual(v.libraryfolders['0'].apps, { 228980: '1234' });
});

test('text VDF: escaped quotes inside values', () => {
  const v = parseVdf('"a" { "name" "Say \\"hi\\"" }');
  assert.equal(v.a.name, 'Say "hi"');
});

test('text VDF: unbalanced braces and junk do not throw', () => {
  assert.doesNotThrow(() => parseVdf('} } "a" "b" } "c" { "d" "e"'));
  const v = parseVdf('} } "a" "b" } "c" { "d" "e"');
  assert.equal(v.a, 'b');
  assert.equal(v.c.d, 'e');
  assert.deepEqual(parseVdf(''), {});
  assert.deepEqual(parseVdf('{ "x" "y" }'), {});
});

test('text VDF: __proto__ keys cannot change the prototype', () => {
  const v = parseVdf('"__proto__" { "polluted" "1" } "ok" "1"');
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(v.ok, '1');
});

// ---------- binary VDF (shortcuts.vdf) ----------
const SHORTCUTS = {
  shortcuts: {
    0: { appid: -1234567890, AppName: 'My Game', Exe: '"C:\\Games\\My Game\\game.exe"', StartDir: '"C:\\Games\\My Game\\"', icon: '', LaunchOptions: '-windowed', IsHidden: 0, tags: { 0: 'favorite' } },
    1: { appid: 42, appname: 'Hidden One', exe: 'C:\\x\\hidden.exe', StartDir: '', IsHidden: 1 },
    2: { appid: 43, AppName: '', Exe: 'C:\\nameless.exe' },
  },
};

test('binary VDF: parses a real-shaped shortcuts.vdf', () => {
  const v = parseBinaryVdf(binaryVdf(SHORTCUTS));
  assert.equal(v.shortcuts['0'].AppName, 'My Game');
  assert.equal(v.shortcuts['0'].appid, -1234567890);
  assert.equal(v.shortcuts['0'].tags['0'], 'favorite');
  assert.equal(v.shortcuts['1'].IsHidden, 1);
});

test('binary VDF: parseShortcuts normalizes names, quotes, appid and hidden flag', () => {
  const list = steamx.parseShortcuts(binaryVdf(SHORTCUTS));
  assert.equal(list.length, 2); // the nameless one is dropped
  assert.deepEqual(list[0], {
    appid: (-1234567890) >>> 0, name: 'My Game', exe: 'C:\\Games\\My Game\\game.exe', startDir: 'C:\\Games\\My Game\\',
    launchOptions: '-windowed', icon: '', hidden: false,
  });
  assert.equal(list[1].name, 'Hidden One');
  assert.equal(list[1].hidden, true);
});

test('binary VDF: other value types (float, uint64, int64, wide string)', () => {
  const b = Buffer.concat([
    Buffer.from([0x03]), Buffer.from('f\0'), (() => { const x = Buffer.alloc(4); x.writeFloatLE(1.5); return x; })(),
    Buffer.from([0x07]), Buffer.from('u\0'), (() => { const x = Buffer.alloc(8); x.writeBigUInt64LE(18446744073709551615n); return x; })(),
    Buffer.from([0x0a]), Buffer.from('i\0'), (() => { const x = Buffer.alloc(8); x.writeBigInt64LE(-5n); return x; })(),
    Buffer.from([0x05]), Buffer.from('w\0'), Buffer.from('hé\0', 'utf16le'),
    Buffer.from([0x08]),
  ]);
  assert.deepEqual(parseBinaryVdf(b), { f: 1.5, u: '18446744073709551615', i: '-5', w: 'hé' });
});

test('binary VDF: truncated, unknown-type and too-deep input throws cleanly', () => {
  const full = binaryVdf(SHORTCUTS);
  assert.throws(() => parseBinaryVdf(full.subarray(0, 20)), /Unterminated|Unexpected end/);
  assert.throws(() => parseBinaryVdf(Buffer.from([0x02, 0x61, 0x00, 0x01])), /Unexpected end/);
  assert.throws(() => parseBinaryVdf(Buffer.from([0x09, 0x61, 0x00])), /Unknown type/);
  const deep = Buffer.concat([...Array(70)].map(() => Buffer.from([0x00, 0x61, 0x00])));
  assert.throws(() => parseBinaryVdf(deep), /Too deeply nested/);
  // a missing final terminator is tolerated
  assert.deepEqual(parseBinaryVdf(Buffer.from([0x01, 0x61, 0x00, 0x62, 0x00])), { a: 'b' });
});

test('binary VDF: __proto__ key does not pollute', () => {
  const v = parseBinaryVdf(Buffer.from([0x00, ...Buffer.from('__proto__\0'), 0x01, ...Buffer.from('x\0y\0'), 0x08, 0x08]));
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
  assert.equal(({}).x, undefined);
});

// ---------- Steam library scanning against a fake Steam folder ----------
function manifest(appid, name, installdir, flags = 4, extra = '') {
  return `"AppState"\n{\n\t"appid"\t\t"${appid}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"${flags}"\n\t"installdir"\t\t"${installdir}"\n\t"SizeOnDisk"\t\t"1000"\n\t"LastPlayed"\t\t"1700000000"\n${extra}}\n`;
}

test('Steam scan: libraries, manifests, art, skips', async () => {
  const steam = tmpDir('steam');
  const lib2 = tmpDir('steamlib');
  const esc = (p) => p.replace(/\\/g, '\\\\');
  writeTree(steam, {
    'steamapps/libraryfolders.vdf': `"libraryfolders"\n{\n "0" { "path" "${esc(steam)}" }\n "1" { "path" "${esc(lib2)}" }\n "2" { "path" "C:\\\\does\\\\not\\\\exist" }\n "3" { "path" "relative\\\\x" }\n}`,
    'steamapps/appmanifest_100.acf': manifest(100, 'Alpha', 'Alpha'),
    'steamapps/appmanifest_200.acf': manifest(200, 'Steamworks Common Redistributables', 'Steamworks Shared'),
    'steamapps/appmanifest_300.acf': manifest(300, 'Half Installed', 'Half', 2),
    'steamapps/appmanifest_400.acf': manifest(400, 'Escaper', '..\\\\..\\\\..\\\\Windows'),
    'steamapps/appmanifest_500.acf': '{{{ not a manifest',
    'steamapps/appmanifest_abc.acf': manifest(1, 'Ignored name pattern', 'x'),
    'appcache/librarycache/100/library_600x900.jpg': 'img',
    'appcache/librarycache/100/sub/library_hero.jpg': 'img',
    'appcache/librarycache/600_header.jpg': 'img',
  });
  writeTree(lib2, { 'steamapps/appmanifest_600.acf': manifest(600, 'Beta', 'Beta Game') });

  const games = await scanSteamLibraries(steam);
  const byId = Object.fromEntries(games.map((g) => [g.id, g]));
  assert.deepEqual(Object.keys(byId).sort(), ['steam:100', 'steam:400', 'steam:600']);
  assert.equal(byId['steam:100'].installDir, path.join(steam, 'steamapps', 'common', 'Alpha'));
  assert.equal(byId['steam:100'].lastPlayed, 1700000000 * 1000);
  assert.equal(byId['steam:100'].size, 1000);
  assert.match(byId['steam:100'].art.cover, /^file:\/\/.*library_600x900\.jpg$/);
  assert.match(byId['steam:100'].art.hero, /sub\/library_hero\.jpg$/);
  assert.match(byId['steam:600'].art.header, /600_header\.jpg$/); // flat (old client) layout
  assert.equal(byId['steam:600'].installDir, path.join(lib2, 'steamapps', 'common', 'Beta Game'));
  // an installdir that climbs out of steamapps/common gives no folder (so mods can't target it)
  assert.equal(byId['steam:400'].installDir, '');
});

test('Steam scan: no Steam folder / empty folder', async () => {
  assert.deepEqual(await scanSteamLibraries(null), []);
  assert.deepEqual(await scanSteamLibraries(tmpDir('empty')), []);
});

// ---------- Steam extras: active user, playtime, shortcuts ----------
test('Steam extras: active user, playtime and shortcuts from a fake userdata folder', async () => {
  const steam = tmpDir('steamx');
  const gameDir = tmpDir('shortcutgame');
  const exe = path.join(gameDir, 'game.exe');
  fs.writeFileSync(exe, 'MZ');
  writeTree(steam, {
    'config/loginusers.vdf': '"users" { "76561197960265829" { "AccountName" "a" "MostRecent" "0" "Timestamp" "5" } "76561197960265830" { "AccountName" "b" "MostRecent" "1" "Timestamp" "1" } }',
    'userdata/101/config/localconfig.vdf': '',
    'userdata/102/config/localconfig.vdf': '"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "100" { "Playtime" "90" "LastPlayed" "1700000000" } "200" { "foo" "bar" } } } } } }',
    'userdata/102/config/shortcuts.vdf': binaryVdf({ shortcuts: {
      0: { appid: 7, AppName: 'Real', Exe: `"${exe}"`, StartDir: `"${gameDir}"`, LaunchOptions: '' },
      1: { appid: 8, AppName: 'Url One', Exe: 'steam://rungameid/1' },
      2: { appid: 9, AppName: 'Dupe', Exe: exe },
      3: { appid: 10, AppName: 'Hidden', Exe: exe, IsHidden: 1, LaunchOptions: '-x' },
    } }),
    'userdata/102/config/grid/7p.png': 'img',
  });
  const user = steamx.getActiveSteamUser(steam, parseVdf);
  assert.deepEqual(user, { accountId: '102', steamId64: '76561197960265830' });
  const pt = steamx.readSteamPlaytime(steam, '102', parseVdf);
  assert.deepEqual(pt.get('100'), { playtime: 90, lastPlayed: 1700000000000 });
  assert.equal(pt.has('200'), false);

  const list = await steamx.scanSteamShortcuts(steam, '102', new Set(), { iconFor: async () => 'icon', fileUrl: (p) => 'file:' + p });
  assert.deepEqual(list.map((g) => g.name), ['Real']);
  assert.equal(list[0].id, 'shortcut:7');
  assert.equal(list[0].workDir, gameDir);
  assert.equal(list[0].missing, false);
  assert.match(list[0].art.cover, /7p\.png$/);
  // a Launchpad custom game with the same exe is not listed twice
  assert.deepEqual(await steamx.scanSteamShortcuts(steam, '102', new Set([steamx.normExe(exe)]), { iconFor: async () => null, fileUrl: String }), []);
});

test('Steam extras: missing files give empty results', () => {
  const steam = tmpDir('steamnone');
  assert.equal(steamx.getActiveSteamUser(steam, parseVdf), null);
  assert.equal(steamx.readSteamPlaytime(steam, '1', parseVdf).size, 0);
  assert.equal(steamx.toAccountId('76561197960265830'), '102');
  assert.equal(steamx.toAccountId('nope'), null);
});
